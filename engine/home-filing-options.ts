import { Buffer } from "node:buffer";
import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	HomeFilingOptions,
	HomeFilingOptionsRequest,
} from "../shared/home-triage.ts";
import {
	filingDealJoins,
	filingScope,
	firstDeliveryVendor,
	rankMailFiling,
} from "./activity/filing-evidence.ts";
import { rankFilingChoices } from "./activity/link-ladder.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "./answer.ts";
import { attentionReleaseAllows } from "./attention-sweeps.ts";
import { readFilingDeals } from "./deals/next-read.ts";
import {
	authorizedProposalRoutes,
	mailFilingKinds,
	readProposal,
	visibleProposalDetail,
} from "./home-inbox-review.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { isOneOf, isStoredText, isUuid } from "./request-shape.ts";
import { sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { searchableLead } from "./search/records.ts";

type Tx = Transaction<DB>;
type Match = HomeFilingOptions["matches"][number];
type Ranked = HomeFilingOptions["suggested"][number] & { score: number };
const partyKinds = ["client", "lead", "vendor"] as const;
const pageSize = 50;

type Cursor = { query: string; name: string; kind: Match["kind"]; id: string };
type FilingQuery = Pick<
	HomeFilingOptionsRequest,
	"proposal_id" | "activity_id"
> & {
	q: string | null;
	kind: Match["kind"] | null;
	after: Cursor | null;
};

const encodeCursor = (cursor: Cursor) =>
	Buffer.from(new URLSearchParams(cursor).toString()).toString("base64url");

function decodeCursor(value: string): Cursor | null {
	if (!/^[A-Za-z0-9_-]{1,4096}$/.test(value)) return null;
	const params = new URLSearchParams(
		Buffer.from(value, "base64url").toString(),
	);
	const query = params.get("query");
	const name = params.get("name");
	const kind = params.get("kind");
	const id = params.get("id");
	if (
		!query ||
		!isStoredText(name) ||
		!isOneOf(partyKinds, kind) ||
		!isUuid(id)
	)
		return null;
	const cursor = { query, name, kind, id };
	return encodeCursor(cursor) === value ? cursor : null;
}

function parseQuery(params: URLSearchParams): FilingQuery | Refusal {
	const fields = ["proposal_id", "activity_id", "q", "kind", "after"];
	const invalid = checkFields(params, fields, {
		vocabularies: { kind: partyKinds },
	});
	if (invalid) return invalid;
	const duplicate = fields.filter((field) => params.getAll(field).length > 1);
	if (duplicate.length)
		return new Refusal(400, "invalid_field_value", { fields: duplicate });
	const proposal_id = params.get("proposal_id");
	const activity_id = params.get("activity_id");
	const kind = params.get("kind");
	const q = params.get("q")?.trim().toLowerCase() ?? null;
	const token = params.get("after");
	const after = token === null ? null : decodeCursor(token);
	if (
		!isUuid(proposal_id) ||
		!isUuid(activity_id) ||
		(q !== null && (!isStoredText(q) || q.length > 100)) ||
		(kind !== null && !isOneOf(partyKinds, kind)) ||
		(token !== null && !after)
	)
		return new Refusal(400, "invalid_field_value");
	return {
		proposal_id: proposal_id.toLowerCase(),
		activity_id: activity_id.toLowerCase(),
		kind,
		q,
		after,
	};
}

function filingQuestion(tx: Tx, user: string, query: FilingQuery) {
	return tx
		.selectFrom("proposal as p")
		.leftJoin("activity as a", "a.id", "p.activity_id")
		.leftJoin("next_step as step", "step.id", "p.next_step_id")
		.innerJoin(authorizedProposalRoutes.as("route"), (join) =>
			join
				.onRef("route.proposal_id", "=", "p.id")
				.on("route.ball_user_id", "=", user),
		)
		.where("p.id", "=", query.proposal_id)
		.where("p.activity_id", "=", query.activity_id)
		.where("p.activity_kind", "=", "email")
		.where("p.kind", "in", mailFilingKinds)
		.where(visibleProposalDetail(user, true))
		.where(
			sql<boolean>`${attentionReleaseAllows(
				user,
				"proposal",
				sql.ref("p.id"),
				new Date().toISOString(),
			)}`,
		)
		.where(sql<boolean>`not exists (select from home_mark m
			where m.user_id = ${user} and m.proposal_id = p.id
				and (m.disposition = 'dropped' or m.snoozed_until > now() or m.waiting_on_party_id is not null))`)
		.select([
			"p.deal_id",
			"route.routing_revision",
			sql<string>`coalesce(${filingScope("p")}, 'deal')`.as("scope"),
		])
		.executeTakeFirst();
}

async function partyPage(
	tx: Tx,
	kinds: readonly Match["kind"][],
	query: FilingQuery,
	fingerprint: string,
) {
	const { q, after, kind } = query;
	const name = sql`lower(regexp_replace(btrim(p.name), '[[:space:]]+', ' ', 'g')) collate "C"`;
	const domain = q?.replace(/^@/, "");
	const { rows } = await sql<Match & { sort_name: string }>`
		select r.role as kind, p.id, p.name, coalesce(employer.name, p.city) as context,
			${name} as sort_name
		from party_role r join party p on p.id = r.party_id
		left join lateral (
			select min(co.name) as name, bool_or(strpos(lower(co.name), ${q}) > 0) as matches
			from party_company pc join party co on co.id = pc.company_id
			where pc.person_id = p.id and (pc.started_on is null or pc.started_on <= current_date)
				and (pc.ended_on is null or pc.ended_on > current_date)
		) employer on true
		where r.role = any(${kind === null ? kinds : kinds.filter((role) => role === kind)}::text[])
			and (r.role = 'vendor' or ${searchableLead}
				or (r.role = 'client' and exists (select from client where party_id = p.id)))
			${
				q === null
					? sql``
					: sql`and (
				strpos(${name}, ${q}) > 0 or employer.matches
				or strpos(lower(p.city), ${q}) > 0
				or exists (select from party_email e where e.party_id = p.id and
					(lower(e.address::text) = ${q} or split_part(lower(e.address::text), '@', 2) = ${domain}))
			)`
			}
			${
				after
					? sql`and (${name}, r.role collate "C", p.id) >
				(${after.name}::text collate "C", ${after.kind}::text collate "C", ${after.id}::uuid)`
					: sql``
			}
		order by sort_name, r.role collate "C", p.id limit ${pageSize + 1}
	`.execute(tx);
	const page = rows.slice(0, pageSize);
	const last = page.at(-1);
	return {
		matches: page.map(({ sort_name: _name, ...match }) => match),
		next:
			rows.length > pageSize && last
				? encodeCursor({
						query: fingerprint,
						name: last.sort_name,
						kind: last.kind,
						id: last.id,
					})
				: null,
	};
}

async function dealDirectory(tx: Tx) {
	const { deals } = await readFilingDeals(tx);
	const fileable = new Set(deals.map(({ id }) => id));
	const { rows } = await sql<
		Omit<HomeFilingOptions["directory"][number], "fileable">
	>`
		select d.id, d.name, client.name as client, coalesce(state.phase, 'pending') as stage,
			coalesce(state.parked, false) as parked
		from deal d join deal_state state on state.deal_id = d.id
		left join lateral (
			select p.name from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id = d.id and dp.role = 'client' order by p.id limit 1
		) client on true
		order by lower(d.name) collate "C", d.id
	`.execute(tx);
	return rows.map((row) => ({ ...row, fileable: fileable.has(row.id) }));
}

async function rankedDeals(
	tx: Tx,
	mail: Parameters<typeof rankMailFiling>[0],
	directory: HomeFilingOptions["directory"],
	proposedDeal: string | null,
): Promise<Ranked[]> {
	const fileable = directory.filter((row) => row.fileable).map(({ id }) => id);
	const { rows } = await sql<Parameters<typeof rankMailFiling>[1][number]>`
		select d.id as deal_id, d.name, cl.name as client_name,
			coalesce(prop.properties, '[]') as properties
		from deal d ${filingDealJoins} and d.id = any(${fileable}::uuid[])
		order by d.id limit ${fileable.length}
	`.execute(tx);
	return rankMailFiling(mail, rows).flatMap(({ kind, id, name, score }) =>
		kind === "deal" && id
			? [
					{
						kind,
						id,
						name,
						score,
						why:
							id === proposedDeal
								? "Supports the proposed deal"
								: "Matches the message",
					},
				]
			: [],
	);
}

async function rankedVendors(
	tx: Tx,
	mail: { subject: string; sender: string },
): Promise<Ranked[]> {
	const verified = await firstDeliveryVendor(tx, mail.sender);
	const { rows } = await sql<{
		id: string;
		name: string;
		distinctive: boolean;
	}>`
		select p.id, p.name, count(*) over (partition by lower(p.name)) = 1 as distinctive
		from party_role r join party p on p.id = r.party_id where r.role = 'vendor' order by p.id
	`.execute(tx);
	const named = rankFilingChoices({
		text: mail.subject,
		deals: [],
		leads: [],
		vendors: rows.filter(
			({ id, distinctive }) => distinctive && id !== verified?.party_id,
		),
	});
	return [
		...rows
			.filter(({ id }) => id === verified?.party_id)
			.map(({ id, name }) => ({
				kind: "vendor" as const,
				id,
				name,
				why: "Verified sender",
				score: Number.POSITIVE_INFINITY,
			})),
		...named.flatMap(({ kind, id, name, score }) =>
			kind === "vendor" && id
				? [{ kind, id, name, score, why: "Named in the subject" }]
				: [],
		),
	];
}

async function initialOptions(
	tx: Tx,
	user: string,
	query: FilingQuery,
	proposedDeal: string | null,
	allowed: HomeFilingOptions["allowed"],
) {
	const detail = await readProposal(
		tx,
		user,
		query.proposal_id,
		undefined,
		query.activity_id,
	);
	if (
		detail instanceof Refusal ||
		!("source_activity" in detail) ||
		!isArguments(detail.source_activity) ||
		detail.source_activity.id !== query.activity_id
	)
		return new Refusal(404, "not_found");
	const mail = await tx
		.selectFrom("email")
		.select(["subject", "authored", "body", "sender"])
		.where("activity_id", "=", query.activity_id)
		.executeTakeFirst();
	if (!mail) return new Refusal(404, "not_found");
	const filed_deals = await tx
		.selectFrom("activity_about as link")
		.innerJoin("deal as d", "d.id", "link.deal_id")
		.select(["d.id", "d.name"])
		.where("link.activity_id", "=", query.activity_id)
		.orderBy("d.name")
		.orderBy("d.id")
		.execute();
	const directory = allowed.includes("deal") ? await dealDirectory(tx) : [];
	const message = { ...mail, subject: mail.subject ?? "" };
	const ranked = [
		...(allowed.includes("deal")
			? await rankedDeals(tx, message, directory, proposedDeal)
			: []),
		...(allowed.includes("vendor") ? await rankedVendors(tx, message) : []),
	];
	ranked.sort(
		(a, b) =>
			Number(b.kind === "deal" && b.id === proposedDeal) -
				Number(a.kind === "deal" && a.id === proposedDeal) || b.score - a.score,
	);
	const distinct = new Map(
		ranked.map(({ score: _score, ...choice }) => [
			`${choice.kind}:${choice.id}`,
			choice,
		]),
	);
	return {
		filed_deals,
		directory,
		suggested: [...distinct.values()].slice(0, 3),
	};
}

async function readOptions(
	tx: Tx,
	user: string,
	query: FilingQuery,
): Promise<HomeFilingOptions | Refusal> {
	const filing = await filingQuestion(tx, user, query);
	if (!filing) return new Refusal(404, "not_found");
	const { scope, routing_revision } = filing;
	const { proposal_id, activity_id, q, kind, after } = query;
	const fingerprint = sortedHash({
		proposal_id,
		activity_id,
		user,
		q,
		kind,
		scope,
		routing_revision,
	});
	if (after && after.query !== fingerprint)
		return new Refusal(400, "invalid_field_value", { fields: ["after"] });
	const allowed: HomeFilingOptions["allowed"] = [];
	const kinds: Match["kind"][] = [];
	if (scope !== "vendor") {
		allowed.push("deal");
		kinds.push("client", "lead");
	}
	if (scope !== "deal") {
		allowed.push("vendor");
		kinds.push("vendor");
	}
	const initial =
		q === null && kind === null && !after
			? await initialOptions(tx, user, query, filing.deal_id, allowed)
			: { directory: [], suggested: [], filed_deals: [] };
	if (initial instanceof Refusal) return initial;
	return {
		proposal_id,
		activity_id,
		routing_revision,
		allowed,
		...initial,
		...(await partyPage(tx, kinds, query, fingerprint)),
	};
}

export async function homeFilingOptions(c: Context<NextSaveEnv>) {
	const params = new URL(c.req.url).searchParams;
	if (params.has("cover"))
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	const query = parseQuery(params);
	if (query instanceof Refusal) return refuse(c, query);
	return answerNextRead(c, "read-proposal", (tx, user) =>
		readOptions(tx, user, query),
	);
}
