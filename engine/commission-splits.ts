import { Hono } from "hono";
import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import type {
	CommissionShareInput,
	CommissionShareKind,
	DealCommissionWrite,
} from "../shared/deals.ts";
import { answerNextRead, Refusal, refuse } from "./answer.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import type { DatabaseEnv } from "./reader.ts";
import {
	type Fitted,
	fit,
	fitting,
	isChangeId,
	isOneOf,
	isStoredText,
	isUuid,
	optional,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const amount = (v: unknown): v is string =>
	typeof v === "string" && /^\d{1,12}(?:\.\d{1,2})?$/.test(v);
const share = (v: unknown): v is string =>
	typeof v === "string" && /^(?:0(?:\.\d{1,5})?|1(?:\.0{1,5})?)$/.test(v);
const positiveShare = (v: unknown): v is string => share(v) && Number(v) > 0;
const outsideShare = fitting({
	party_id: isUuid,
	kind: (v: unknown): v is CommissionShareKind =>
		isOneOf(["referral", "brokerage", "other"], v),
	share: positiveShare,
});
const tier = { from_volume: orNull(amount), agent_share: share };
type Tier = Fitted<typeof tier>;
const versioned = { idempotency_key: isUuid, base_version: orNull(isChangeId) };
const settings = {
	...versioned,
	partner_user: isStoredText,
	partner_share: (v: unknown): v is string => share(v) && Number(v) <= 0.5,
	brokerage: (v: unknown): v is { party_id: string } | { name: string } =>
		fitting({ party_id: isUuid })(v) || fitting({ name: isStoredText })(v),
	tiers: (v: unknown): v is Tier[] =>
		Array.isArray(v) && v.every(fitting(tier)),
};
const commission = {
	...versioned,
	gross: orNull(amount),
	expected: orNull(amount),
	fee_rate: optional(orNull(positiveShare)),
	closing_share: orNull(share),
	agent_share: orNull(share),
	shares: optional(
		(v: unknown): v is CommissionShareInput[] =>
			Array.isArray(v) && v.every(outsideShare),
	),
};

const planVersion = (user: string | Expression<string>) => sql<number | null>`(
	select max(c.id)::float8 from change c
	where (c.table_name = 'commission_tier' and c.record ->> 'user_id' = ${user}::text)
		or (c.table_name = 'brokerage_split_tier' and (
			c.record in (select jsonb_build_object('id', b.id) from brokerage_split_tier b where b.user_id = ${user})
			or c.old_value ->> 'user_id' = ${user}::text))
)`;

export const commissionVersion = (deal: string | Expression<string>) => sql<
	number | null
>`(
	select max(c.id)::float8 from change c
	where (c.table_name = 'commission' and c.record = jsonb_build_object('deal_id', ${deal}::uuid))
		or (c.table_name = 'commission_share' and (
			c.record in (select jsonb_build_object('id', s.id) from commission_share s where s.deal_id = ${deal}::uuid)
			or c.old_value ->> 'deal_id' = ${deal}::uuid::text
			or c.new_value ->> 'deal_id' = ${deal}::uuid::text))
)`;

async function readPlans(db: Transaction<DB>) {
	const { rows: partners } = await sql<{
		user: string;
		partner_user: string | null;
		partner_share: string | null;
		brokerage: { party_id: string; name: string } | null;
		tiers: Tier[];
		closed_volume: string;
		next_agent_share: string | null;
		base_version: number | null;
	}>`
		select u.slug as "user", partner.slug as partner_user, (1 - t.closing_share)::text as partner_share,
			case when p.id is not null then json_build_object('party_id', p.id, 'name', p.name) end as brokerage,
			coalesce((select json_agg(json_build_object('from_volume', b.from_volume::text, 'agent_share', b.agent_share::text)
				order by b.from_volume) from brokerage_split_tier b where b.user_id = u.id), '[]') as tiers,
			round(v.total, 2)::text as closed_volume,
			(select b.agent_share::text from brokerage_split_tier b where b.user_id = u.id and b.from_volume <= v.total
				order by b.from_volume desc limit 1) as next_agent_share,
			${planVersion(sql.ref("u.id"))} as base_version
		from app_user u
		left join commission_tier t on t.user_id = u.id and t.from_deal = 1
		left join app_user partner on partner.id = t.partner_user_id
		left join brokerage_split_tier first_tier on first_tier.user_id = u.id and first_tier.from_volume = 0
		left join party p on p.id = first_tier.brokerage_party_id
		cross join lateral (
			select coalesce(sum(gross), 0.00) as total from commission_closed_deal where owner_user_id = u.id
		) v
		where u.is_account_partner order by u.slug`.execute(db);
	return { partners };
}

async function checkVersion(
	tx: Transaction<DB>,
	version: RawBuilder<number | null>,
	base: number | null,
) {
	const { current_version } = await tx
		.selectNoFrom(version.as("current_version"))
		.executeTakeFirstOrThrow();
	if (current_version !== base)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
}

async function partnerId(tx: Transaction<DB>, slug: string) {
	const partner = await tx
		.selectFrom("app_user")
		.select("id")
		.where("slug", "=", slug)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (!partner) throw new SaveRefusal(new Refusal(400, "unknown_owner"));
	return partner.id;
}

async function brokerageId(
	tx: Transaction<DB>,
	brokerage: Fitted<typeof settings>["brokerage"],
) {
	if ("name" in brokerage) {
		const company = await tx
			.insertInto("party")
			.values({
				kind: "company",
				name: brokerage.name.trim(),
				changed_at: sql<string>`now()`,
			})
			.returning("id")
			.executeTakeFirstOrThrow();
		return company.id;
	}
	const company = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", brokerage.party_id)
		.where("kind", "=", "company")
		.executeTakeFirst();
	if (!company)
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", { fields: ["brokerage"] }),
		);
	return company.id;
}

async function savePlan(
	tx: Transaction<DB>,
	request: Fitted<typeof settings> & { user: string },
) {
	const user_id = await partnerId(tx, request.user);
	const partner_user_id = await partnerId(tx, request.partner_user);
	await sql`select pg_advisory_xact_lock(hashtextextended('commission_tier ' || ${user_id}, 0))`.execute(
		tx,
	);
	await sql`select pg_advisory_xact_lock(hashtextextended('brokerage_split_tier ' || ${user_id}, 0))`.execute(
		tx,
	);
	const version = planVersion(user_id);
	await checkVersion(tx, version, request.base_version);
	const brokerage_party_id = await brokerageId(tx, request.brokerage);
	const changed_at = sql<string>`now()`;
	await tx
		.deleteFrom("commission_tier")
		.where("user_id", "=", user_id)
		.execute();
	await tx
		.insertInto("commission_tier")
		.values({
			user_id,
			partner_user_id,
			from_deal: 1,
			closing_share: sql<string>`1 - ${request.partner_share}::numeric`,
			changed_at,
		})
		.execute();
	await tx
		.deleteFrom("brokerage_split_tier")
		.where("user_id", "=", user_id)
		.execute();
	if (request.tiers.length)
		await tx
			.insertInto("brokerage_split_tier")
			.values(
				request.tiers.map((t) => ({
					...t,
					user_id,
					brokerage_party_id,
					created_at: changed_at,
					changed_at,
				})),
			)
			.execute();
	await sql`set constraints commission_ladder_holds, brokerage_split_holds immediate`.execute(
		tx,
	);
	return tx
		.selectNoFrom([sql.lit(true).as("ok"), version.as("base_version")])
		.executeTakeFirstOrThrow();
}

async function saveCommission(
	tx: Transaction<DB>,
	request: DealCommissionWrite & { deal_id: string },
) {
	const {
		deal_id,
		gross,
		expected,
		fee_rate,
		closing_share,
		agent_share,
		shares,
	} = request;
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "deal_not_found"));
	const version = commissionVersion(deal_id);
	await checkVersion(tx, version, request.base_version);
	const fields = {
		gross,
		expected:
			expected ??
			(fee_rate ? await expectedCommission(tx, deal_id, fee_rate) : null),
		fee_rate,
		closing_share,
		agent_share,
	};
	await tx
		.insertInto("commission")
		.values({ deal_id, ...fields, changed_at: sql<string>`now()` })
		.onConflict((c) => c.column("deal_id").doUpdateSet(fields))
		.execute();
	if (shares !== undefined) await replaceOutsideShares(tx, deal_id, shares);
	await sql`set constraints commission_adds_up, commission_ladder_holds immediate`.execute(
		tx,
	);
	return tx
		.selectNoFrom([sql.lit(true).as("ok"), version.as("base_version")])
		.executeTakeFirstOrThrow();
}

async function replaceOutsideShares(
	tx: Transaction<DB>,
	deal_id: string,
	shares: CommissionShareInput[],
) {
	if (shares.length) {
		const recipients = shares.map(({ party_id }) => party_id);
		const { rows } = await sql<{ missing: boolean }>`
			select exists (
				select from unnest(${recipients}::uuid[]) as recipient(id)
				where not exists (select from party where id = recipient.id)
			) as missing
		`.execute(tx);
		if (rows[0]?.missing)
			throw new SaveRefusal(
				new Refusal(422, "invalid_field_value", { fields: ["shares"] }),
			);
	}
	await tx
		.deleteFrom("commission_share")
		.where("deal_id", "=", deal_id)
		.execute();
	if (shares.length)
		await tx
			.insertInto("commission_share")
			.values(
				shares.map((part) => ({
					...part,
					deal_id,
					changed_at: sql<string>`now()`,
				})),
			)
			.execute();
}

async function expectedCommission(
	tx: Transaction<DB>,
	deal: string,
	rate: string,
) {
	const { rows } = await sql<{ expected: string | null }>`
		with target_size as (
			select coalesce((min_sf + max_sf) / 2, min_sf, max_sf) as sf
			from space_need where deal_id = ${deal} and coalesce(min_sf, max_sf) is not null
			order by created_at desc, id desc limit 1
		), rent_terms as (
			(select 1 as priority, l.rent_per_sf_yr, l.term_months, l.free_rent_months, l.escalation_pct, suites.sf
			from current_lease l
			cross join lateral (
				select case when count(*) = 0 then (select sf from target_size)
					when count(*) = count(s.area_sf) then sum(s.area_sf) end as sf
				from lease_suite ls join suite s on s.id = ls.suite_id
				where ls.lease_version_id = l.id
			) suites
			where l.deal_id = ${deal} and l.rent_per_sf_yr is not null and l.term_months is not null
			order by l.executed_on desc nulls last, l.created_at desc, l.id desc limit 1)
			union all
			(select distinct on (o.status) case when o.status = 'accepted' then 2 else 3 end,
				o.rent_per_sf_yr, o.term_months, o.free_rent_months, o.escalation_pct, suites.sf
			from offer o
			left join lateral (
				select case when count(*) = 0 then (select sf from target_size)
					when count(*) = count(s.area_sf) then sum(s.area_sf) end as sf
				from lease_version l
				join lease_suite ls on ls.lease_version_id = l.id join suite s on s.id = ls.suite_id
				where l.id = (select v.id from lease_version v where v.offer_id = o.id
					order by v.created_at desc, v.id desc limit 1)
			) suites on true
			where o.deal_id = ${deal} and o.status in ('accepted', 'open')
			order by o.status, o.round desc)
		), bases as (
			select t.priority, t.rent_per_sf_yr * t.sf * rent.weighted_months as value_times_twelve
			from rent_terms t
			cross join lateral (
				select sum(
					greatest(0, least(12, t.term_months - 12::bigint * year)
						- greatest(0, t.free_rent_months - 12::bigint * year))
					* power(1 + coalesce(t.escalation_pct, 0) / 100, year)
				) as weighted_months
				from generate_series(0, (t.term_months - 1) / 12) as years(year)
			) rent
			where t.rent_per_sf_yr > 0 and t.term_months > 0 and t.sf > 0
				and t.free_rent_months is not null
				and (t.term_months <= 12 or t.escalation_pct is not null)
			union all
			select 4, closed_value * 12 from deal where id = ${deal}
		)
		-- Apply the rate before dividing by 12 so a repeating decimal cannot move a half-cent.
		select nullif(round(value_times_twelve * ${rate}::numeric / 12, 2), 0)::text as expected
		from bases where value_times_twelve > 0 order by priority limit 1
	`.execute(tx);
	return rows[0]?.expected ?? null;
}

export const commissionSplits = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/commission-splits", (c) =>
		answerNextRead(c, "read-commission-splits", readPlans),
	)
	.post("/commission-splits/:user", (c) =>
		answerNextSave(
			c,
			"save-commission-splits",
			(body) => {
				const parsed = fit(body, settings, [
					"idempotency_key",
					"base_version",
					"partner_user",
					"partner_share",
					"brokerage",
					"tiers",
				]);
				return parsed instanceof Refusal
					? parsed
					: { ...parsed, user: c.req.param("user") };
			},
			savePlan,
		),
	)
	.post("/deals/:deal/commission", async (c) => {
		const deal_id = c.req.param("deal");
		if (!isUuid(deal_id)) return refuse(c, new Refusal(404, "deal_not_found"));
		return answerNextSave(
			c,
			"save-deal-commission",
			(body) => {
				const parsed = fit(body, commission, [
					"idempotency_key",
					"base_version",
					"gross",
					"expected",
					"closing_share",
					"agent_share",
				]);
				return parsed instanceof Refusal ? parsed : { ...parsed, deal_id };
			},
			saveCommission,
		);
	});
