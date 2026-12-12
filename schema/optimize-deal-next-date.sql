-- Run as the next and next_partner view owner.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace view deal_next_date with (security_invoker = true) as
	select distinct on (s.deal_id) s.deal_id, s.due_on from next_step s
	where s.deal_id is not null and s.item_title is null and (s.status = 'open' or (
		(s.id, s.done_at) in (select p.next_step_id, p.decided_at from proposal p where p.keeps_deal_date)
		and not exists (select from next_step newer where newer.deal_id = s.deal_id
			and newer.item_title is null and newer.created_at > s.done_at
			and (newer.call_activity_id is not null) = (s.call_activity_id is not null))))
	order by s.deal_id, (s.call_activity_id is not null), s.created_at desc, s.id desc;

create or replace view next_partner.deal_next_date as
	select distinct on (s.deal_id) s.deal_id, s.due_on from next_partner.next_step s
	where s.deal_id is not null and s.item_title is null and (s.status = 'open' or (
		(s.id, s.done_at) in (select p.next_step_id, p.decided_at from next_partner.proposal p where p.keeps_deal_date)
		and not exists (select from next_partner.next_step newer where newer.deal_id = s.deal_id
			and newer.item_title is null and newer.created_at > s.done_at
			and (newer.call_activity_id is not null) = (s.call_activity_id is not null))))
	order by s.deal_id, (s.call_activity_id is not null), s.created_at desc, s.id desc;

commit;
