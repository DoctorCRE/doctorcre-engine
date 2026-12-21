begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Decision 5 / 02-D5: background doc_work fills a deal's empty kind, reason, market or closed value
-- from clear evidence, never over a value already there, under Doc handled with Undo.
create table if not exists doc_handled_deal_fact (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	field_name text not null check (field_name in ('kind', 'reason', 'market_id', 'closed_value')),
	filled_value text not null check (filled_value ~ '\S' and char_length(filled_value) <= 200),
	display_value text not null check (display_value ~ '\S' and char_length(display_value) <= 300),
	evidence_summary text not null check (evidence_summary ~ '\S' and char_length(evidence_summary) <= 500),
	source_activity_id uuid references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	unique (doc_work_id, deal_id, field_name),
	constraint doc_handled_deal_fact_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_deal_fact_owner on doc_handled_deal_fact (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_deal_fact_deal on doc_handled_deal_fact (deal_id, field_name);

alter table doc_handled_deal_fact enable row level security;
drop policy if exists doc_handled_deal_fact_owner on doc_handled_deal_fact;
create policy doc_handled_deal_fact_owner on doc_handled_deal_fact
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_deal_fact_job_read on doc_handled_deal_fact;
create policy doc_handled_deal_fact_job_read on doc_handled_deal_fact
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_deal_fact_job on doc_handled_deal_fact;
create policy doc_handled_deal_fact_job on doc_handled_deal_fact
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_deal_fact.doc_work_id
				and w.owner_user_id = doc_handled_deal_fact.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_deal_fact from public, engine_reader;
grant select on doc_handled_deal_fact to engine, engine_reader;
grant insert on doc_handled_deal_fact to engine;

-- Applied while the deal still holds the filled value and Doc's fill is that field's latest change.
create or replace function doc_handled_deal_fact_state(handled doc_handled_deal_fact)
returns text
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select case
		when handled.undone_at is not null then 'undone'
		when (
			select case handled.field_name
				when 'kind' then d.kind
				when 'reason' then d.reason
				when 'market_id' then d.market_id::text
				when 'closed_value' then d.closed_value::text
			end
			from deal d where d.id = handled.deal_id
		) is distinct from handled.filled_value then 'changed'
		when (
			select c.changed_by_job = 'doc_work' and c.changed_by_user_id is null and c.changed_at = handled.handled_at
			from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', handled.deal_id)
				-- A target town chosen since in Doc's market keeps that market, even once the town is cleared.
				and (c.new_value ? handled.field_name or handled.field_name = 'market_id' and c.new_value ? 'market_city')
			order by c.id desc limit 1
		) then 'applied'
		else 'changed'
	end
$$;
revoke all on function doc_handled_deal_fact_state(doc_handled_deal_fact) from public;
grant execute on function doc_handled_deal_fact_state(doc_handled_deal_fact) to engine, engine_reader;

create or replace function write_auto_deal_fact(p_deal_id uuid, p_field_name text, p_value text)
returns table (status text, filled_value text, display_value text)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target deal;
	canonical text;
	label text;
begin
	if nullif(current_setting('engine.job', true), '') is distinct from 'doc_work'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended doc work can fill a missing deal fact';
	end if;
	select * into target from deal where id = p_deal_id for no key update;
	if not found then
		raise no_data_found using message = 'deal not found';
	end if;
	case p_field_name
		when 'kind' then
			select k.slug, k.label into canonical, label from deal_kind k where k.slug = p_value;
		when 'reason' then
			select r.slug, r.label into canonical, label from deal_reason r where r.slug = p_value;
		when 'market_id' then
			select m.id::text, m.name into canonical, label from market m where m.id = p_value::uuid;
		when 'closed_value' then
			select v::text, '$' || to_char(v, case when v = trunc(v) then 'FM999,999,999,990' else 'FM999,999,999,990.00' end)
			into canonical, label
			from (select p_value::numeric(14, 2) as v) amount
			where v > 0 and v <> 'NaN';
		else
			raise check_violation using message = 'Doc fills only a deal kind, reason, market or closed value',
				constraint = 'doc_handled_deal_fact_field_name_check';
	end case;
	if canonical is null then
		raise foreign_key_violation using message = 'a filled deal fact names a known value';
	end if;
	if (case p_field_name
		when 'kind' then target.kind
		when 'reason' then target.reason
		when 'market_id' then target.market_id::text
		else target.closed_value::text
	end) is not null then
		return query select 'preserved'::text, null::text, null::text;
		return;
	end if;
	update deal set
		kind = case when p_field_name = 'kind' then canonical else kind end,
		reason = case when p_field_name = 'reason' then canonical else reason end,
		market_id = case when p_field_name = 'market_id' then canonical::uuid else market_id end,
		closed_value = case when p_field_name = 'closed_value' then canonical::numeric(14, 2) else closed_value end
	where id = p_deal_id;
	return query select 'saved'::text, canonical, label;
end $$;
revoke all on function write_auto_deal_fact(uuid, text, text) from public;
grant execute on function write_auto_deal_fact(uuid, text, text) to engine;

create or replace function undo_doc_handled_deal_fact(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_deal_fact;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a filled deal fact';
	end if;
	select * into handled from doc_handled_deal_fact
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	select * into handled from doc_handled_deal_fact
	where id = p_id and owner_user_id = partner for update;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	if doc_handled_deal_fact_state(handled) <> 'applied' then
		return 'version_conflict';
	end if;
	update deal set
		kind = case when handled.field_name = 'kind' then null else kind end,
		reason = case when handled.field_name = 'reason' then null else reason end,
		market_id = case when handled.field_name = 'market_id' then null else market_id end,
		closed_value = case when handled.field_name = 'closed_value' then null else closed_value end
	where id = handled.deal_id;
	update doc_handled_deal_fact
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_deal_fact(uuid) from public;
grant execute on function undo_doc_handled_deal_fact(uuid) to engine;

alter table doc_preference_signal drop constraint if exists doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip', 'undo_playbook_step', 'undo_deal_fact') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	) not valid;
commit;

alter table next.doc_preference_signal validate constraint doc_preference_signal_source;
