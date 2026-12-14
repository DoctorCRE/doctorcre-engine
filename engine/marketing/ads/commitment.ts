import { type RawBuilder, sql } from "kysely";

// ad_month_commitment keeps only the readings of an ad once it stops. Until a reading
// taken after the stop arrives, the rest of its total cap stays committed.
export const monthCommitment = (firstDay: RawBuilder<unknown>) => sql<string>`(
	ad_month_commitment(${firstDay}) + (
		select coalesce(sum(greatest(v.lifetime_cap_cents - coalesce(spent.cents, 0), 0)), 0)
		from ad a
		join ad_approval p on p.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (p.ad_id, p.version)
		join ad_handoff h on h.ad_id = a.id and h.step = 'activated'
		cross join lateral (
			select sum(latest.spend_cents) as cents from (
				select distinct on (day) spend_cents from ad_spend_reading
				where ad_id = a.id order by day, read_at desc
			) latest
		) spent
		where a.status in ('stopped', 'ended', 'failed')
			and v.starts_at < (${firstDay} + interval '1 month')::timestamp at time zone 'America/Chicago'
			and v.ends_at > ${firstDay}::timestamp at time zone 'America/Chicago'
			and not exists (select from ad_spend_reading r where r.ad_id = a.id and r.read_at >= a.final_at)
	)
)`;
