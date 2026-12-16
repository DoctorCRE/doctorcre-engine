import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { jsonObjectFrom } from "kysely/helpers/postgres";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isUuid } from "../uuid.ts";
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
	});
