begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

create or replace view commission_split as
with closed as (
	select d.id as deal_id, row_number() over (partition by d.owner_user_id
		order by coalesce(imported.closed_on::timestamp at time zone 'America/Chicago', closure.happened_at), d.id) as number
	from deal d
	left join imported_deal_board imported on imported.deal_id = d.id
		and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		and not exists (
			select from deal_phase_change where deal_id = d.id and phase not in ('closed', 'invoiced')
				and happened_at > coalesce(imported.phase_at, '-infinity')
		)
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase <> 'closed'
		order by happened_at desc limit 1
	) last_nonclosed on true
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase = 'closed'
			and (last_nonclosed.happened_at is null or happened_at > last_nonclosed.happened_at)
		order by happened_at limit 1
	) closure on true
	where imported.closed_on is not null or closure.happened_at is not null
),
users as (
	select m.deal_id, d.owner_user_id, ladder.partner_user_id,
		coalesce(m.closing_share, (
			select t.closing_share from commission_tier t
			where t.user_id = d.owner_user_id and t.from_deal <= closed.number order by t.from_deal desc limit 1
		)) as closing_share,
		1 - coalesce((select sum(share) from commission_share where deal_id = m.deal_id), 0) as left_share
	from commission m
	join deal d on d.id = m.deal_id
	join lateral (select partner_user_id from commission_tier where user_id = d.owner_user_id limit 1) ladder on true
	left join closed using (deal_id)
),
parts as (
	select s.deal_id, s.party_id, s.kind, s.share, 0 as part, s.id
	from commission_share s join users u on u.deal_id = s.deal_id
	union all
	select deal_id, owner_user_id, 'closing_user', left_share * closing_share, 1, null from users
	union all
	select deal_id, partner_user_id, 'partner', left_share * (1 - closing_share), 2, null from users
)
-- Each amount is the cents its running share adds, so none is negative and together they are the gross.
select p.deal_id, p.party_id, p.kind, p.share,
	round(m.gross * sum(p.share) over running, 2) - round(m.gross * (sum(p.share) over running - p.share), 2) as amount
from parts p join commission m using (deal_id)
window running as (partition by p.deal_id order by p.part, p.id);

commit;
