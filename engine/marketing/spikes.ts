import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { isCalendarDate } from "../calendar-date.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import type { WriterEnv } from "../save.ts";

const central = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
});

export function isLookbackDate(since: string | undefined): since is string {
	const today = central.format(new Date());
	return (
		isCalendarDate(since) &&
		since <= today &&
		Date.parse(today) - Date.parse(since) <= 31 * 86_400_000
	);
}

async function readSpikes(db: Transaction<DB>, since: string) {
	const { rows } = await sql<{
		source_id: string;
		kind: "deal_milestone" | "space_need" | "market_observation";
		practice_type: string | null;
		practice_stage: string | null;
		market: string | null;
		size_band: string | null;
		money_band: string | null;
		month: string;
		signal: string;
	}>`
		with activity as (
			select concat('milestone:', p.deal_id, ':', p.happened_at) as source_id,
				'deal_milestone' as kind, p.deal_id, p.happened_at as occurred_at,
				d.market_id, space.area, nullif(d.closed_value, 'NaN'::numeric) as money,
				case when d.reason = 'renewal' then 'renewal_' || p.phase else p.phase end as signal
			from deal_phase_change p join deal d on d.id = p.deal_id
			left join lateral (
				select coalesce(s.max_sf, s.min_sf) as area from space_need s
				where s.deal_id = d.id and s.created_at <= p.happened_at
				order by s.created_at desc, s.id limit 1
			) space on true
			where p.happened_at >= (${since}::date::timestamp at time zone 'America/Chicago')
				and p.happened_at <= now()
			union all
			select concat('space:', s.id), 'space_need', s.deal_id, s.created_at,
				coalesce(s.market_id, d.market_id), coalesce(s.max_sf, s.min_sf),
				s.max_rate_sf_yr, 'space_sought'
			from space_need s join deal d on d.id = s.deal_id
			where s.created_at >= (${since}::date::timestamp at time zone 'America/Chicago')
				and s.created_at <= now()
			union all
			select concat('offer:', o.id), 'market_observation', o.deal_id, o.offered_at,
				d.market_id, null, nullif(o.rent_per_sf_yr, 'NaN'::numeric),
				o.submarket_condition
			from offer o join deal d on d.id = o.deal_id
			where o.submarket_condition is not null
				and o.offered_at >= (${since}::date::timestamp at time zone 'America/Chicago')
				and o.offered_at <= now()
		)
		select a.source_id, a.kind, t.slug as practice_type, r.practice_stage,
			case when m.name ~ '^[[:alpha:]][[:alpha:] .''-]*$'
				and not exists (select from party account where lower(account.name) = lower(m.name))
				and not exists (select from property place where lower(place.address) = lower(m.name))
				then m.name end as market,
			case when a.area < 2000 then 'under_2000_sf'
				when a.area < 5000 then '2000_to_under_5000_sf'
				when a.area >= 5000 then '5000_sf_and_up' end as size_band,
			case when a.kind in ('space_need', 'market_observation') then
				case when a.money < 25 then 'under_25_usd_per_sf_yr'
					when a.money < 50 then '25_to_under_50_usd_per_sf_yr'
					when a.money >= 50 then '50_usd_per_sf_yr_and_up' end
				else case when a.money < 250000 then 'under_250000_usd'
					when a.money < 1000000 then '250000_to_under_1000000_usd'
					when a.money >= 1000000 then '1000000_usd_and_up' end
			end as money_band,
			to_char(a.occurred_at at time zone 'America/Chicago', 'YYYY-MM') as month,
			a.signal
		from activity a
		left join deal_party p on p.deal_id = a.deal_id and p.role = 'client'
		left join party_role r on r.party_id = p.party_id and r.role = 'client'
		left join client_vertical v on v.party_id = p.party_id
		left join practice_type t on t.label = v.vertical
		left join market m on m.id = a.market_id
		order by a.occurred_at, a.source_id
	`.execute(db);
	return Promise.all(
		rows.map(async (row) => ({
			spike_key: new Uint8Array(
				await crypto.subtle.digest(
					"SHA-256",
					new TextEncoder().encode(row.source_id),
				),
			).toHex(),
			kind: row.kind,
			practice_type: row.practice_type,
			practice_stage: row.practice_stage,
			market: row.market,
			size_band: row.size_band,
			money_band: row.money_band,
			month: row.month,
			signal: row.signal,
		})),
	);
}

export const marketingSpikes = new Hono<DatabaseEnv & WriterEnv>().get(
	"/marketing-spikes",
	async (c) => {
		const since = c.req.query("since");
		if (!isLookbackDate(since)) return c.json({ error: "invalid_since" }, 400);
		const database = c.env.DATABASE_WRITER ?? c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const spikes = await nextTransaction(
			database.connectionString,
			"job",
			async (db) => {
				await sql`set local engine.job = 'intake'`.execute(db);
				return readSpikes(db, since);
			},
		);
		return c.json({ spikes });
	},
);
