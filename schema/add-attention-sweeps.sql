set search_path = next, pg_catalog;

create or replace function valid_sweep_slots(slots text[]) returns boolean
language sql immutable
return array_ndims(slots) = 1 and cardinality(slots) > 0 and not exists (
	select from unnest(slots) as slot
	where slot is null or slot !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
) and slots = array(select distinct slot from unnest(slots) as slot order by slot);

grant execute on function valid_sweep_slots(text[]) to engine;

alter table user_preference add column if not exists sweep_slots text[] not null
	default array['08:00', '12:30', '16:30']
	constraint user_preference_sweep_slots check (valid_sweep_slots(sweep_slots));
grant update (sweep_slots) on user_preference to engine;

alter table home_update add column if not exists attention_urgent boolean not null default false
	check (not attention_urgent or kind = 'update');

alter table morning_digest_delivery
	alter column summary_on drop not null,
	add column if not exists attention_kind text
		check (attention_kind in ('urgent', 'critical_date', 'direct_handoff', 'deal_sweep', 'morning_sweep')),
	add column if not exists attention_count integer
		check (attention_count > 0);
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'morning_digest_delivery'::regclass
			and conname = 'morning_digest_attention') then
		alter table morning_digest_delivery add constraint morning_digest_attention check (
			(attention_kind is null and attention_count is null and summary_on is not null)
			or (attention_kind is not null and attention_count is not null
				and (summary_on is null or attention_kind in ('deal_sweep', 'morning_sweep'))
				and (attention_kind in ('deal_sweep', 'morning_sweep') or attention_count = 1))
		);
	end if;
end $$;
grant insert (attention_kind, attention_count),
	update (scheduled_for, attention_kind, attention_count) on morning_digest_delivery to engine;

create table if not exists attention_push_event (
	source_id uuid not null,
	user_id uuid not null references app_user,
	event_kind text not null check (event_kind in ('urgent', 'critical_date', 'direct_handoff', 'deal_activity', 'low_priority')),
	tier integer generated always as (
		case event_kind when 'deal_activity' then 2 when 'low_priority' then 3 else 1 end
	) stored,
	occurred_at timestamptz not null,
	primary key (user_id, source_id)
);

alter table attention_push_event enable row level security;
drop policy if exists attention_push_event_job on attention_push_event;
create policy attention_push_event_job on attention_push_event for all to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke all on attention_push_event from public, engine_reader;
grant select, delete on attention_push_event to engine;

create or replace function attention_quiet_end(at_time timestamptz, zone text, starts time, ends time)
returns timestamptz language sql stable strict
return (
	select max(quiet.ends_at)
	from generate_series(-1, 0) as days(day_offset)
	cross join lateral (select (at_time at time zone zone)::date + days.day_offset as day) local
	cross join lateral (
		select (local.day + starts) at time zone zone as starts_at,
			((local.day + case when starts > ends then 1 else 0 end) + ends) at time zone zone as ends_at
	) quiet
	where at_time >= quiet.starts_at and at_time < quiet.ends_at
);
grant execute on function attention_quiet_end(timestamptz, text, time, time) to engine;

create or replace function queue_attention_push_event() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	recipient uuid;
	event_kind text;
begin
	if tg_table_name = 'partner_ask' then
		if tg_op = 'INSERT' then
			if new.first_read_at is not null then return null; end if;
			recipient := new.recipient_id;
			event_kind := 'direct_handoff';
		elsif tg_op = 'DELETE' or new.first_read_at is not null then
			delete from attention_push_event where (user_id, source_id) = (old.recipient_id, old.id);
			return null;
		else
			return null;
		end if;
	else
		if tg_op = 'DELETE' or (tg_op = 'UPDATE' and new.read_at is not null) then
			delete from attention_push_event where (user_id, source_id) = (old.user_id, old.id);
			return null;
		end if;
		if tg_op <> 'INSERT' or new.read_at is not null
			or new.changed_by_job = 'old_system' or new.kind not in ('update', 'tour_feedback')
			or new.checklist_item_ref like 'contract-date-warning:%' then
			return null;
		end if;
		recipient := new.user_id;
		event_kind := case
			when new.checklist_item_ref like 'critical-date:%' then 'critical_date'
			when new.attention_urgent then 'urgent'
			when new.kind = 'tour_feedback' then 'low_priority'
			else 'deal_activity'
		end;
	end if;
	insert into attention_push_event (source_id, user_id, event_kind, occurred_at)
		select new.id, recipient, event_kind, new.created_at
		from user_preference pref join app_user u on u.id = pref.user_id
		where pref.user_id = recipient and pref.push_to_device and u.is_account_partner
		on conflict do nothing;
	return null;
end $$;

revoke all on function queue_attention_push_event() from public;
create or replace trigger queue_attention_home_update after insert or delete or update of read_at on home_update
	for each row execute function queue_attention_push_event();
create or replace trigger queue_attention_partner_ask after insert or delete or update of first_read_at on partner_ask
	for each row execute function queue_attention_push_event();
