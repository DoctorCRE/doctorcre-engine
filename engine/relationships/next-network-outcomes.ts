import { type RawBuilder, sql, type Transaction } from "kysely";
import type { RelationshipOutcomes } from "../../shared/relationship-outcomes.ts";
import { heldParties } from "../contact-holds.ts";
import { relationshipCoverageCohorts } from "../deals/national-market.ts";
import type { DB } from "../next-database.d.ts";
import { activeDates } from "./next-network-paths.ts";

const minimumCohort = 3;

const unavailableParties = sql`
	(${heldParties})
	union select party_id from party_role where role = 'vendor' and disposition in ('parked', 'avoid')
	union select party_id from next_step where party_id is not null
		and status = 'open' and hold_until > current_date`;

const gaps = sql`
	select m.name as market, c.vertical, missing.roles as missing
	from market m cross join lateral (${relationshipCoverageCohorts(sql.ref("m.id"), minimumCohort)}) c
	cross join lateral (
		select array_agg(needed.label order by needed.position) as roles
		from (values ('lender', 'lender', 1), ('attorney', 'counsel', 2),
			('contractor', 'contractor', 3)) needed(role, label, position)
		where not exists (
			select from party_role pr
			join vendor_vertical v on v.party_id = pr.party_id and lower(v.vertical) = lower(c.vertical)
			join party_territory pt on pt.party_id = pr.party_id and ${activeDates}
			join territory_piece p on p.territory_id = pt.territory_id
			where pr.role = needed.role
				and (p.market_id = m.id or exists (
					select from market_county mc where mc.market_id = m.id
						and left(mc.county_fips, 2) = p.state_fips
				))
				and not exists (select from unavailable u where u.party_id = pr.party_id)
		)
	) missing where missing.roles is not null`;

const disclosed = (contributors: RawBuilder<unknown>, value = contributors) =>
	sql`case when ${contributors} = 0 then to_jsonb('unknown'::text)
		when ${contributors} < ${minimumCohort} then to_jsonb('private'::text)
		else to_jsonb(${value}) end`;

const referrals = sql`
	with credited as (
		select distinct on (vendor_id, made_by, introduced_party_id, introduced_on,
				case when introduced_on is null then id end)
			i.*, case when made_by = 'team' then 'outbound' else 'inbound' end as direction,
			case when made_by = 'vendor' then introduced_party_id else vendor_id end as meeting_party
		from introduction i where confirmed and (introduced_on is null or introduced_on <= current_date)
		order by vendor_id, made_by, introduced_party_id, introduced_on,
			case when introduced_on is null then id end, (deal_id is null), created_at, id
	), cohorts as (
		select i.direction, count(*) as introductions from credited i
		left join client_brand b on b.location_id = i.introduced_party_id
			and daterange(b.started_on, b.ended_on) @> coalesce(i.introduced_on, current_date)
		group by i.direction
		having count(distinct i.vendor_id) >= ${minimumCohort}
			and count(distinct coalesce(b.brand_id, i.introduced_party_id)) >= ${minimumCohort}
	), linked_deals as (
		select i.direction, i.deal_id, min(i.introduced_on) as first_introduction,
			bool_or(exists (
				select from activity_about linked join activity a on a.id = linked.activity_id
				where linked.deal_id = i.deal_id and a.kind = 'meeting'
					and a.happened_at <= now()
					and (a.happened_at at time zone 'America/Chicago')::date >= i.introduced_on
					and exists (select from activity_about attendee
						where attendee.activity_id = a.id and attendee.party_id = i.meeting_party)
			)) as met,
			bool_or(case when i.made_by = 'vendor' then exists (
				select from deal_todo_progress p where p.deal_id = i.deal_id
					and p.todo_key = 'representation' and p.settled and p.skip_reason is null
					and p.completed_at <= now()
					and (p.completed_at at time zone 'America/Chicago')::date >= i.introduced_on
			) else exists (
				select from deal_party dp join role r on r.slug = dp.role
				where dp.deal_id = i.deal_id and dp.party_id = i.vendor_id
					and (r.slug = 'vendor' or r.category_of = 'vendor')
					and (dp.created_at at time zone 'America/Chicago')::date >= i.introduced_on
			) end) as engaged
		from credited i join cohorts c on c.direction = i.direction
		where i.deal_id is not null and i.introduced_on is not null
		group by i.direction, i.deal_id
	)
	select c.direction, c.introductions,
		${disclosed(sql`count(*) filter (where d.met)`)} as meetings,
		${disclosed(sql`count(*) filter (where d.engaged)`)} as engagements,
		${disclosed(sql`count(*) filter (where s.outcome is not null)`, sql`count(*) filter (where s.outcome = 'won')`)} as wins,
		${disclosed(sql`count(p.received)`, sql`sum(p.received)`)} as collected_receipts
	from cohorts c left join linked_deals d on d.direction = c.direction
	left join deal_state s on s.deal_id = d.deal_id and s.closed_on between d.first_introduction and current_date
	left join lateral (
		select sum(amount) as received from commission_payment
		where deal_id = d.deal_id and received_on between d.first_introduction and current_date
	) p on true
	group by c.direction, c.introductions`;

const conversations = sql`
	select maker.name as "with", recipient.name as about, offer.offered_at, offer.id
	from (
		select distinct on (l.other_party_id)
			l.*, coalesce(l.started_on::timestamptz, l.created_at) as offered_at
		from party_link l where l.kind = 'can_introduce' and ${activeDates}
			and not exists (select from unavailable u where u.party_id in (l.party_id, l.other_party_id))
			and not exists (select from introduction i where i.confirmed
				and ((i.vendor_id, i.introduced_party_id) = (l.party_id, l.other_party_id)
					or (i.vendor_id, i.introduced_party_id) = (l.other_party_id, l.party_id)))
		order by l.other_party_id, offered_at desc, l.id
	) offer
	join party maker on maker.id = offer.party_id
	join party recipient on recipient.id = offer.other_party_id
	where btrim(maker.name) <> '' and btrim(recipient.name) <> ''
	order by offer.offered_at desc, offer.id limit 3`;

export const relationshipOutcomes = sql<RelationshipOutcomes>`
	(with unavailable as (${unavailableParties})
	select jsonb_build_object(
		'gaps', coalesce((select jsonb_agg(to_jsonb(g) order by g.vertical, g.market) from (${gaps}) g), '[]'),
		'referrals', coalesce((select jsonb_agg(to_jsonb(r) order by r.direction) from (${referrals}) r), '[]'),
		'conversations', coalesce((select jsonb_agg(to_jsonb(c) - array['id','offered_at']
			order by c.offered_at desc, c.id) from (${conversations}) c), '[]')))`;

export async function readRelationshipOutcomes(db: Transaction<DB>) {
	const { report } = await db
		.selectNoFrom(relationshipOutcomes.as("report"))
		.executeTakeFirstOrThrow();
	return report;
}
