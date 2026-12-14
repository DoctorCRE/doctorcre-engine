import { type RawBuilder, sql } from "kysely";

/** When Meta stopped delivering the ad: null while it runs or while its stop awaits Meta's confirmation. */
export const deliveryEnd = (ad: string) => sql<string | null>`(
	select case when bool_or(c.outcome = 'pending') then null
		else greatest(${sql.ref(`${ad}.final_at`)}, max(c.settled_at)) end
	from ad_control c
	where c.ad_id = ${sql.ref(`${ad}.id`)} and c.action = 'stop' and c.outcome in ('pending', 'applied')
)`;

/** The Central day a reading must cover: the day delivery ended, or today while the ad runs. */
export const coveredDay = (
	ended: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) => sql`coalesce((${ended} at time zone 'America/Chicago')::date, ${today})`;

// ad_month_commitment keeps only the readings of an ad once it stops. Until Meta has
// confirmed the stop and a reading of that day taken after it arrives, the rest of
// its total cap stays committed.
export const monthCommitment = (firstDay: RawBuilder<unknown>) => sql<string>`(
	ad_month_commitment(${firstDay}) + (
		select coalesce(sum(greatest(v.lifetime_cap_cents - coalesce(spent.cents, 0), 0)), 0)
		from ad a
		join ad_approval p on p.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (p.ad_id, p.version)
		join ad_handoff h on h.ad_id = a.id and h.step = 'activated'
		cross join lateral (select ${deliveryEnd("a")} as at) ended
		cross join lateral (
			select sum(latest.spend_cents) as cents from (
				select distinct on (day) spend_cents from ad_spend_reading
				where ad_id = a.id order by day, read_at desc
			) latest
		) spent
		where a.status in ('stopped', 'ended', 'failed')
			and v.starts_at < (${firstDay} + interval '1 month')::timestamp at time zone 'America/Chicago'
			and v.ends_at > ${firstDay}::timestamp at time zone 'America/Chicago'
			and not exists (
				select from ad_spend_reading r
				where r.ad_id = a.id and r.day = (ended.at at time zone 'America/Chicago')::date
					and r.read_at >= ended.at
			)
	)
)`;
