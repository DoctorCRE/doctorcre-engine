import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	NationalAccountAddReceipt,
	NationalAccountAddRequest,
	NationalAccountOwner,
	NationalAccountOwnerReceipt,
	NationalAccountOwnerRequest,
} from "../../shared/deals.ts";
import type { NationalAccountRollup } from "../../shared/national-accounts.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { userId } from "../next-save.ts";
import { partyMatchFields } from "../party-match.ts";
import {
	fit,
	isBoolean,
	isChangeId,
	isText,
	isUuid,
	optional,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { latestChange } from "../seen-change.ts";
import { currentAccountLocations } from "./national-market.ts";
import { stepEvidenceOf } from "./plan-read.ts";
import { type EvidenceRow, settleSteps } from "./step-evidence.ts";

const isAccountOwner = (value: unknown): value is NationalAccountOwner =>
	value === "joe" || value === "dell";

const NEW_ACCOUNT = {
	idempotency_key: isUuid,
	name: isText,
	owner: isAccountOwner,
	company_id: optional(isUuid),
	force_new: optional(isBoolean),
};

const CHANGE_OWNER = {
	idempotency_key: isUuid,
	owner: isAccountOwner,
	base_version: isChangeId,
};

const today = sql<string>`(now() at time zone 'America/Chicago')::date`;

function parseNewAccount(
	body: JsonObject,
): NationalAccountAddRequest | Refusal {
	const request = fit(body, NEW_ACCOUNT, ["idempotency_key", "name", "owner"]);
	if (request instanceof Refusal) return request;
	if (request.company_id && request.force_new !== undefined)
		return new Refusal(400, "invalid_field_value", {
			fields: ["company_id", "force_new"],
		});
	return { ...request, name: request.name.trim() };
}

function parseOwner(
	account_client_id: string,
	body: JsonObject,
): (NationalAccountOwnerRequest & { account_client_id: string }) | Refusal {
	if (!isUuid(account_client_id)) return new Refusal(404, "not_found");
	const request = fit(body, CHANGE_OWNER, [
		"idempotency_key",
		"owner",
		"base_version",
	]);
	return request instanceof Refusal
		? request
		: { ...request, account_client_id };
}

async function accountCompany(
	tx: Transaction<DB>,
	{
		name,
		company_id,
		force_new,
	}: Exclude<ReturnType<typeof parseNewAccount>, Refusal>,
) {
	if (company_id) {
		const company = await tx
			.selectFrom("party")
			.select(["id", "name"])
			.where("id", "=", company_id)
			.where("kind", "=", "company")
			.forUpdate()
			.executeTakeFirst();
		if (!company) throw new SaveRefusal(new Refusal(404, "not_found"));
		return company;
	}
	await sql`select pg_advisory_xact_lock(hashtextextended('national account name:' || lower(${name}), 0))`.execute(
		tx,
	);
	if (!force_new) {
		const candidates = await tx
			.selectFrom("party")
			.select(["id", "name"])
			.select(partyMatchFields)
			.where("kind", "=", "company")
			.where(sql`lower(name)`, "=", sql`lower(${name})`)
			.orderBy("id")
			.execute();
		if (candidates.length)
			throw new SaveRefusal(
				new Refusal(409, "account_name_exists", { candidates }),
			);
	}
	return tx
		.insertInto("party")
		.values({ kind: "company", name, changed_at: sql<string>`now()` })
		.returning(["id", "name"])
		.executeTakeFirstOrThrow();
}

async function addAccount(
	tx: Transaction<DB>,
	request: Exclude<ReturnType<typeof parseNewAccount>, Refusal>,
) {
	const { owner } = request;
	const owner_id = await userId(tx, owner);
	const { id, name } = await accountCompany(tx, request);
	const {
		rows: [added],
	} = await sql<{ account_client_id: string }>`
		with account_role as (
			insert into party_role (party_id, role)
			values (${id}::uuid, 'national_account')
			on conflict (party_id, role) do nothing
			returning party_id
		), account as (
			insert into national_account (party_id)
			select party_id from account_role returning party_id
		)
		insert into national_account_owner (account_id, owner_id, started_on)
		select party_id, ${owner_id}::uuid, ${today} from account
		returning account_id as account_client_id`.execute(tx);
	if (!added)
		throw new SaveRefusal(new Refusal(409, "already_national_account"));
	return { ...added, name, owner } satisfies NationalAccountAddReceipt;
}

async function changeOwner(
	tx: Transaction<DB>,
	{
		account_client_id,
		owner,
		base_version,
	}: Exclude<ReturnType<typeof parseOwner>, Refusal>,
): Promise<NationalAccountOwnerReceipt> {
	await sql`select pg_advisory_xact_lock(hashtextextended('national account owner:' || ${account_client_id}::uuid::text, 0))`.execute(
		tx,
	);
	const account = await tx
		.selectFrom("national_account")
		.select("party_id")
		.where("party_id", "=", account_client_id)
		.executeTakeFirst();
	if (!account) throw new SaveRefusal(new Refusal(404, "not_found"));
	const owner_id = await userId(tx, owner);
	const {
		rows: [current],
	} = await sql<{
		id: string;
		owner_id: string;
		started_today: boolean;
	}>`select id, owner_id, started_on = ${today} as started_today
		from national_account_owner where account_id = ${account_client_id}::uuid
		and daterange(started_on, ended_on) @> ${today}`.execute(tx);
	const version = current
		? ((await latestChange(tx, "national_account_owner", current.id)) ?? 0)
		: 0;
	if (base_version !== version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version: version }),
		);
	if (current?.owner_id === owner_id) return { account_client_id, owner };

	// Daily periods cannot end on their start date. Change history keeps a replaced owner.
	if (current?.started_today)
		await tx
			.deleteFrom("national_account_owner")
			.where("id", "=", current.id)
			.execute();
	else if (current)
		await tx
			.updateTable("national_account_owner")
			.set({ ended_on: today })
			.where("id", "=", current.id)
			.execute();
	await sql`insert into national_account_owner (account_id, owner_id, started_on, ended_on)
		values (${account_client_id}::uuid, ${owner_id}::uuid, ${today}, null)`.execute(
		tx,
	);
	return { account_client_id, owner };
}

const isTodoKey = (value: string) => /^[a-z][a-z0-9_]*$/.test(value);

function parseRollup(params: URLSearchParams) {
	const refused = checkFields(params, ["on", "checks"]);
	if (refused) return refused;
	const on = params.get("on");
	const checks = params.get("checks")?.split(",") ?? null;
	if (on !== null && !isCalendarDate(on))
		return new Refusal(400, "invalid_field_value", { fields: ["on"] });
	if (checks && !checks.every(isTodoKey))
		return new Refusal(400, "invalid_field_value", { fields: ["checks"] });
	return { on, checks };
}

type RollupLocation = NationalAccountRollup["locations"][number];
type RollupDeal = RollupLocation["deals"][number];
type UnsettledRollup = Omit<NationalAccountRollup, "locations"> & {
	locations: (Omit<RollupLocation, "deals"> & {
		deals: (RollupDeal & { step_evidence: EvidenceRow[] })[];
	})[];
};

// A step the partners have not checked is still missing unless recorded evidence proves it.
function settleRollup({
	locations,
	...rollup
}: UnsettledRollup): NationalAccountRollup {
	const unproved = ["open", "conflict"];
	return {
		...rollup,
		locations: locations.map((place) => ({
			...place,
			deals: place.deals.map(({ step_evidence, missing, ...deal }) => {
				const open = new Set(
					settleSteps({
						today: rollup.on,
						steps: missing,
						evidence: step_evidence,
						progress: [],
					}).flatMap((step) =>
						unproved.includes(step.state) ? [step.todo_key] : [],
					),
				);
				return {
					...deal,
					missing: missing.filter((step) => open.has(step.todo_key)),
				};
			}),
		})),
	};
}

// A deal belongs to the account its location was in on the day it was referred, so a transfer never moves earlier referrals.
const rollupOf = (
	account: string,
	{ on, checks }: Exclude<ReturnType<typeof parseRollup>, Refusal>,
) => sql<UnsettledRollup>`
	with day as (
		select coalesce(${on}::date, ${today}) as on
	), member as (
		select b.location_id, p.name, b.started_on
		from client_brand b join party p on p.id = b.location_id cross join day
		where b.brand_id = ${account}::uuid and daterange(b.started_on, b.ended_on) @> day.on
	), referred as (
		select m.location_id, d.id as deal_id, d.name, u.slug as owner, d.market_id,
			s.phase, ph.label as phase_label, s.cohort, referral.on as referred_on
		from member m
		join deal_party c on c.party_id = m.location_id and c.role = 'client'
		join deal d on d.id = c.deal_id
		join app_user u on u.id = d.owner_user_id
		join deal_state s on s.deal_id = d.id
		left join phase ph on ph.slug = s.phase
		cross join lateral (select (d.created_at at time zone 'America/Chicago')::date as on) referral
		cross join day
		where referral.on <= day.on
			and exists (select from client_brand h where h.location_id = m.location_id
				and h.brand_id = ${account}::uuid and daterange(h.started_on, h.ended_on) @> referral.on)
	), location_deal as (
		select r.location_id, jsonb_agg(jsonb_build_object(
			'deal_id', r.deal_id, 'name', r.name, 'owner', r.owner, 'referred_on', r.referred_on,
			'phase', r.phase, 'phase_label', r.phase_label, 'cohort', r.cohort,
			'missing', coalesce((select jsonb_agg(jsonb_build_object('todo_key', w.todo_key, 'label', w.label) order by w.n)
				from workflow_steps_for_deal(r.deal_id) with ordinality
					as w(workflow_id, version, selector, template_state, phase, position, todo_key, label, n)
				left join deal_todo_progress t on (t.deal_id, t.todo_key) = (r.deal_id, w.todo_key)
				where t.completed_at is null and t.skip_reason is null
					and (${checks}::text[] is null or w.todo_key = any(${checks}::text[]))), '[]'),
			'step_evidence', ${stepEvidenceOf(sql`r.deal_id`)},
			'files', coalesce((select jsonb_agg(f.name order by f.name) from document f
				where f.deal_id = r.deal_id and not exists (select from document n where n.supersedes_id = f.id)), '[]')
		) order by r.referred_on, r.deal_id) as deals
		from referred r group by r.location_id
	), overlap as (
		select r.market_id, k.name as market, jsonb_agg(distinct r.location_id order by r.location_id) as location_ids
		from referred r join market k on k.id = r.market_id
		where r.cohort = 'open'
		group by r.market_id, k.name
		having count(distinct r.location_id) > 1
	)
	select day.on::text as on, (select name from party where id = ${account}::uuid) as name,
		coalesce((select jsonb_agg(jsonb_build_object('location_id', m.location_id, 'name', m.name,
			'member_since', m.started_on, 'deals', coalesce(l.deals, '[]')) order by m.name, m.location_id)
			from member m left join location_deal l using (location_id)), '[]') as locations,
		coalesce((select jsonb_agg(to_jsonb(o) order by o.market, o.market_id) from overlap o), '[]') as territory_overlaps
	from day`;

export const nationalAccounts = new Hono<NextSaveEnv>()
	.get("/markets", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		return answerNextRead(c, "read-markets", (db) =>
			db
				.selectFrom("market")
				.select(["id as market_id", "name"])
				.orderBy("name")
				.execute(),
		);
	})
	.get("/national-accounts/:account/locations", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const account = c.req.param("account");
		if (!isUuid(account)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-national-account-locations", async (db) => {
			const brand = await db
				.selectFrom("national_account")
				.select("party_id")
				.where("party_id", "=", account)
				.executeTakeFirst();
			if (!brand) return new Refusal(404, "not_found");

			return currentAccountLocations(db, account)
				.innerJoin("party as p", "p.id", "b.location_id")
				.select(["p.id as party_id", "p.name", "p.kind"])
				.orderBy("p.name")
				.execute();
		});
	})
	.get("/national-accounts/:account/rollup", async (c) => {
		const query = parseRollup(new URL(c.req.url).searchParams);
		if (query instanceof Refusal) return refuse(c, query);
		const account = c.req.param("account");
		if (!isUuid(account)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-national-account-rollup", async (db) => {
			const brand = await db
				.selectFrom("national_account")
				.select("party_id")
				.where("party_id", "=", account)
				.executeTakeFirst();
			if (!brand) return new Refusal(404, "not_found");
			const { rows } = await rollupOf(account, query).execute(db);
			return rows[0] && settleRollup(rows[0]);
		});
	})
	.post("/national-accounts", (c) =>
		answerNextSave(
			c,
			"add-national-account",
			parseNewAccount,
			addAccount,
			(result) => (result.replayed ? 200 : 201),
		),
	)
	.post("/national-accounts/:account/owner", (c) =>
		answerNextSave(
			c,
			"change-national-account-owner",
			(body) => parseOwner(c.req.param("account"), body),
			changeOwner,
		),
	);
