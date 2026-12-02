\set ON_ERROR_STOP on
begin;
set local search_path = next, pg_temp;
set local lock_timeout = '50ms';
set local statement_timeout = '250ms';

alter table change add column if not exists saved_in xid8;
-- An audit trigger already running at cutover can insert without naming saved_in.
alter table change alter column saved_in set default pg_current_xact_id();

create or replace function record_change() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	stamp constant text[] := array['changed_by_user_id', 'changed_by_job', 'changed_for_user_id', 'changed_at'];
	hidden text[] := case when tg_table_name = 'deal_client_website' then stamp || array['password_hash'] else stamp end;
	was jsonb := to_jsonb(old) - hidden;
	became jsonb := to_jsonb(new) - hidden;
	whole jsonb := coalesce(was, became);
	row_key jsonb := coalesce((select jsonb_object_agg(k, whole -> k) from unnest(tg_argv) k), whole);
begin
	if tg_op = 'UPDATE' then
		select jsonb_object_agg(field, value), jsonb_object_agg(field, became -> field) into was, became
		from jsonb_each(was) as fields (field, value) where value is distinct from became -> field;
		-- A statement that changes nothing leaves no history.
		if was is null then
			return null;
		end if;
		if tg_table_name = 'weekly_review' then
			was := was || jsonb_build_object('week_of', whole -> 'week_of');
			became := became || jsonb_build_object('week_of', whole -> 'week_of');
		end if;
	end if;
	insert into change (table_name, record, action, old_value, new_value, merge_of, saved_in)
	values (tg_table_name, row_key, lower(tg_op), was, became, (
		-- Only a merge saved in this transaction, so a setting alone cannot pass a change off as a merge's.
		select id from merged_party where id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()
	), pg_current_xact_id());
	return null;
end $$;

create or replace view next_partner.deal_watch_change as
	select id, saved_in from next.change
	where saved_in is not null and action <> 'erase' and table_name in (
		'deal', 'deal_phase_change', 'next_step', 'critical_date', 'proposal', 'lease_version', 'lease_option'
	);

grant select on next_partner.deal_watch_change to engine_reader;

-- Capture the handoff while the column's table lock still excludes new audit inserts.
select pg_current_snapshot()::text as cutover_snapshot;
commit;

set search_path = next, pg_temp;
set lock_timeout = '50ms';
set statement_timeout = '30s';

select 'drop index concurrently next.change_deal_watch_saved_in'
from pg_index
where indexrelid = to_regclass('next.change_deal_watch_saved_in') and not indisvalid
\gexec
create index concurrently if not exists change_deal_watch_saved_in on change (saved_in)
	where saved_in is not null and action <> 'erase' and table_name in (
		'deal', 'deal_phase_change', 'next_step', 'critical_date', 'proposal', 'lease_version', 'lease_option'
	);
