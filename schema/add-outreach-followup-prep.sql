-- Record each sent touch's Message-ID and move cold follow-ups to 14 and 30 days after touch 1 (#3788).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table lead_outreach_send add column if not exists sent_message_id text;
alter table lead_outreach_send drop constraint if exists lead_outreach_send_message_id;
alter table lead_outreach_send add constraint lead_outreach_send_message_id check (sent_message_id is null or (sent_at is not null
	and sent_message_id ~ '\S' and sent_message_id !~ '^[[:space:]<>]|[[:space:]<>]$|[\r\n]')) not valid;
alter table lead_outreach_send validate constraint lead_outreach_send_message_id;
grant update (scheduled_for, status, sent_at, sent_item_id, sent_message_id, failure_reason) on lead_outreach_send to engine;

select set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', '', true);

update lead_sequence_step set delay_days = case step_order when 2 then 14 else 30 end
where (step_order = 2 and delay_days < 14) or (step_order = 3 and delay_days < 30);

-- Queued follow-ups keep their Central wall time and move to the first weekday on or after the
-- day the new delay allows, counted from touch 1's calendar day as the scheduler does.
with target as (
	select s.id, s.scheduled_for at time zone 'America/Chicago' as wall,
		(coalesce(first.sent_at, first.scheduled_for) at time zone 'America/Chicago')::date + step.delay_days as earliest
	from lead_outreach_send s
	join lead_sequence_enrollment e on e.id = s.enrollment_id
	join lead_sequence_step step on step.sequence_id = e.sequence_id and step.step_order = s.step_order
	join lead_outreach_send first on first.enrollment_id = s.enrollment_id and first.step_order = 1
	where s.status = 'queued' and s.step_order > 1
),
moved as (
	select id, wall + make_interval(days => earliest - wall::date) as wall
	from target where wall::date < earliest
)
update lead_outreach_send s
set scheduled_for = (moved.wall + make_interval(days => case extract(isodow from moved.wall)
	when 6 then 2 when 7 then 1 else 0 end)) at time zone 'America/Chicago'
from moved where s.id = moved.id;

commit;
