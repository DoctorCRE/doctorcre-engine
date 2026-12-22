import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { jsonObjectFrom } from "kysely/helpers/postgres";
import {
	LEASE_DATE_PROPOSALS_VERSION,
	type LeaseDateProposal,
	type LeaseDateProposalsRead,
} from "../../shared/lease-review.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import type { FieldValue } from "./lease-candidate.ts";
import { projectedCandidate, selectionOf } from "./lease-projection.ts";
import { selectDealState } from "./next-board.ts";

const renewalOf = (
	db: Transaction<DB>,
	lease: Expression<string | null>,
	scope: "open" | "open_or_won" = "open_or_won",
) =>
	jsonObjectFrom(
		selectDealState(db)
			.clearSelect()
			.select(["d.id as deal_id", "d.name"])
			.where("d.renews_lease_id", "=", lease)
			.where("p.phase", "is distinct from", "dead")
			.where((eb) =>
				eb.or([
					eb("imported.outcome", "is distinct from", "lost"),
					eb("imported.phase_at", "is distinct from", eb.ref("p.happened_at")),
				]),
			)
			.$if(scope === "open", (query) =>
				query.where("state.cohort", "=", "open"),
			)
			.orderBy("d.created_at", "desc")
			.orderBy("d.id", "desc")
			.limit(1),
	).as("renewed_by");

// lease_ending keeps the latest amendment and removes leases already replaced
// by a signed successor. An open renewal still needs the partner's attention.
export function leaseDecisions(db: Transaction<DB>, asOf = new Date()) {
	const today = sql<string>`(${asOf.toISOString()}::timestamptz at time zone 'America/Chicago')::date`;
	const notice = db
		.selectFrom("lease_option as o")
		.select("o.notice_on")
		.where("o.kind", "=", "renewal")
		.where("o.notice_on", ">=", today)
		.where("o.lease_version_id", "=", sql<string>`l.id`)
		.orderBy("o.notice_on")
		.limit(1);
	const decision = sql<string>`coalesce(upcoming.notice_on, l.expiration_on)`;
	return db
		.selectFrom("lease_ending as l")
		.leftJoinLateral(notice.as("upcoming"), (join) => join.onTrue())
		.innerJoin("party as tenant", "tenant.id", "l.party_id")
		.innerJoin("party_role as r", (join) =>
			join.onRef("r.party_id", "=", "l.party_id").on("r.role", "=", "client"),
		)
		.innerJoin("property as p", "p.id", "l.property_id")
		.select([
			"l.lease_id",
			"l.id as lease_version_id",
			"l.expiration_on",
			"tenant.id as tenant_party_id",
			"tenant.name as tenant_name",
			"p.address",
			"upcoming.notice_on",
			sql<number>`${decision} - ${today}`.as("days_left"),
		])
		.select((eb) => renewalOf(db, eb.ref("l.lease_id")))
		.where("l.expiration_on", ">=", today)
		.where(decision, "<=", sql<string>`${today} + interval '24 months'`)
		.orderBy(decision)
		.orderBy("l.lease_id");
}

export function readLeasesEnding(db: Transaction<DB>, asOf: Date) {
	const today = sql<string>`(${asOf.toISOString()}::timestamptz at time zone 'America/Chicago')::date`;
	return db
		.selectFrom("lease_ending as l")
		.innerJoin("party as tenant", "tenant.id", "l.party_id")
		.innerJoin("property as p", "p.id", "l.property_id")
		.select([
			"l.lease_id",
			"l.id as lease_version_id",
			"l.expiration_on",
			"tenant.id as tenant_party_id",
			"tenant.name as tenant_name",
			"p.id as property_id",
			"p.name as property_name",
			"p.address",
		])
		.select((eb) => [
			sql<string[]>`array(select o.notice_on::text from lease_option o
				where o.lease_version_id = ${eb.ref("l.id")} order by o.number)`.as(
				"option_notice_days",
			),
			renewalOf(db, eb.ref("l.lease_id"), "open"),
		])
		.where("l.expiration_on", ">=", today)
		.where(
			"l.expiration_on",
			"<=",
			sql<string>`${today} + interval '24 months'`,
		)
		.orderBy("l.expiration_on")
		.orderBy("l.lease_id")
		.execute();
}

type ProposalRow = Omit<LeaseDateProposal, "read_dates" | "review_href"> & {
	sha256: string;
	projection: unknown;
};

const foundDate = (field: FieldValue) =>
	field.status === "found" ? field.value : null;

// One current lease file per closed won deal that has no lease version yet: the latest
// lease or amendment, or another file whose text already reads as a lease.
// Files are picked for all eligible deals at once, so files elsewhere never multiply the work.
async function leaseDateProposals(
	db: Transaction<DB>,
): Promise<LeaseDateProposalsRead> {
	const { rows } = await sql<ProposalRow>`
		with eligible as (
			select d.id, d.name, client.id as client_id, client.name as client_name
			from deal d
			join deal_state s on s.deal_id = d.id and s.outcome = 'won'
			join deal_party dp on dp.deal_id = d.id and dp.role = 'client'
			join party client on client.id = dp.party_id
			where not exists (select from lease l join lease_version v on v.lease_id = l.id where l.deal_id = d.id)
		), current_file as (
			select distinct on (f.deal_id) f.deal_id, f.id, f.name, f.kind, f.sha256, to_jsonb(g) as projection
			from document f
			join eligible on eligible.id = f.deal_id
			left join next_partner.lease_projection g on g.document_id = f.id
			where not exists (select from document successor where successor.supersedes_id = f.id)
				and (f.kind in ('lease', 'amendment')
					or g.pdf_grounded -> 'readings' <> '[]'::jsonb
					or g.structured_grounded -> 'readings' <> '[]'::jsonb)
			order by f.deal_id, f.created_at desc, f.id desc
		)
		select eligible.id as deal_id, eligible.name as deal_name, eligible.client_id as client_party_id,
			eligible.client_name, f.id as document_id, f.name as document_name,
			f.kind as document_kind, f.sha256, f.projection,
			coalesce(latest.status, 'pending') as extraction_status
		from eligible
		join current_file f on f.deal_id = eligible.id
		left join lateral (
			select e.status from document_extraction e
			where e.document_id = f.id and e.deal_id = f.deal_id
				and e.method <> 'markdown' and e.status <> 'receipt_only'
			order by e.extracted_at desc, e.id desc limit 1
		) latest on true
		order by eligible.client_name, eligible.name, eligible.id
	`.execute(db);
	return {
		schema_version: LEASE_DATE_PROPOSALS_VERSION,
		items: rows.map(({ sha256, projection, ...row }) => {
			const { terms } = projectedCandidate(
				{ document_id: row.document_id, sha256 },
				selectionOf(projection ?? undefined),
			).candidate;
			return {
				...row,
				read_dates: {
					executed_on: foundDate(terms.executed_on),
					commencement_on: foundDate(terms.commencement_on),
					expiration_on: foundDate(terms.expiration_on),
				},
				review_href: `/deals?deal=${row.deal_id}`,
			};
		}),
	};
}

export const clientLeases = new Hono<DatabaseEnv>()
	.get("/clients/:client/leases", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const client = c.req.param("client");
		if (!isUuid(client)) return refuse(c, new Refusal(404, "not_found"));

		return answerNextRead(c, "read-client-leases", (db) =>
			db
				.selectFrom("lease as l")
				.innerJoin("party_role as r", (join) =>
					join
						.onRef("r.party_id", "=", "l.party_id")
						.on("r.role", "=", "client"),
				)
				.innerJoin("property as p", "p.id", "l.property_id")
				.leftJoin("current_lease as v", "v.lease_id", "l.id")
				.select(["l.id as lease_id", "p.address", "v.expiration_on"])
				.select((eb) => renewalOf(db, eb.ref("l.id")))
				.where("l.party_id", "=", client)
				.orderBy("p.address")
				.orderBy("v.expiration_on", (order) => order.desc().nullsLast())
				.orderBy("l.id")
				.execute(),
		);
	})
	.get("/lease-decisions", async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const invalid = checkFields(params, ["lease_id"]);
		if (invalid) return refuse(c, invalid);
		const lease = params.get("lease_id");
		if (lease !== null && !isUuid(lease))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["lease_id"] }),
			);
		c.header("Cache-Control", "private, no-store");
		return answerNextRead(c, "read-client-leases", (db) => {
			const query = leaseDecisions(db);
			return (lease ? query.where("l.lease_id", "=", lease) : query).execute();
		});
	})
	.get("/leases-ending", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		return answerNextRead(c, "read-client-leases", (db) =>
			readLeasesEnding(db, new Date()),
		);
	})
	.get("/lease-date-proposals", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		c.header("Cache-Control", "private, no-store");
		return answerNextRead(c, "read-client-leases", leaseDateProposals);
	});
