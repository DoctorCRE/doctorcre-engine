begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_chat_share (
	id uuid primary key default gen_random_uuid(),
	conversation_id uuid not null,
	owner_user_id uuid not null,
	recipient_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default clock_timestamp(),
	revoked_at timestamptz,
	check (owner_user_id <> recipient_user_id),
	constraint doc_chat_share_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_chat_share_recipient foreign key (recipient_user_id, is_account_partner)
		references app_user (id, is_account_partner)
);
create index if not exists doc_chat_share_conversation on doc_chat_share (conversation_id);

alter table doc_chat_share
	add column if not exists approved_history jsonb not null default '[]' check (jsonb_typeof(approved_history) = 'array'),
	add column if not exists withheld_turn_count integer not null default 0 check (withheld_turn_count >= 0);
alter table doc_turn
	add column if not exists share_sources jsonb check (jsonb_typeof(share_sources) = 'array');

alter table doc_chat_share enable row level security;
drop policy if exists doc_chat_share_read on doc_chat_share;
drop policy if exists doc_chat_share_create on doc_chat_share;
drop policy if exists doc_chat_share_revoke on doc_chat_share;
create policy doc_chat_share_read on doc_chat_share for select to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and (
		owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		or (revoked_at is null
			and recipient_user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
	)
);
create policy doc_chat_share_create on doc_chat_share for insert to engine with check (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
create policy doc_chat_share_revoke on doc_chat_share for update to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and revoked_at is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
) with check (revoked_at is not null);
revoke all on doc_chat_share from public, engine_reader;
-- The recipient can read metadata. The history is only available through its live projection.
revoke select on doc_chat_share from engine;
grant select (id, conversation_id, owner_user_id, recipient_user_id, is_account_partner, created_at, revoked_at) on doc_chat_share to engine;
grant insert (id, conversation_id, owner_user_id, recipient_user_id, approved_history, withheld_turn_count) on doc_chat_share to engine;
grant update (revoked_at) on doc_chat_share to engine;

-- Keep every observed source, even when the final answer cites only some of them.
create or replace function remember_doc_share_sources() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.state = 'working' then
		if new.claim_id = old.claim_id and old.share_sources is null then
			return new;
		end if;
		-- A batch may have removed a source before the claim was stored.
		if (new.claim_state ->> 'reads')::int - coalesce((old.claim_state ->> 'reads')::int, 0) > 1
				and new.claim_id = old.claim_id then
			new.share_sources := null;
			return new;
		end if;
		select coalesce(jsonb_agg(distinct ref), '[]'::jsonb) into new.share_sources
		from (
			select value as ref from jsonb_array_elements(
				case when new.claim_id = old.claim_id then coalesce(old.share_sources, '[]'::jsonb)
					else '[]'::jsonb end)
			union all
			select coalesce(source -> 'ref', 'null'::jsonb)
				from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			union all
			select jsonb_build_object('kind', 'mail_priority_review', 'id', new.owner_user_id)
				where new.claim_state @> '{"saw_mail_priority_review":true}'::jsonb
			union all
			-- An email read can also return other messages from the owner's thread.
			select jsonb_build_object('kind', 'email', 'id', related.activity_id)
			from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			join email e on e.activity_id::text = source #>> '{ref,id}'
			join email related on related.conversation_id = e.conversation_id
			join email_mailbox m on (m.activity_id, m.user_id) = (related.activity_id, new.owner_user_id)
			where source #>> '{ref,kind}' = 'email'
		) sources;
	elsif new.state <> 'answered' then
		new.share_sources := null;
	end if;
	return new;
end $$;

revoke all on function remember_doc_share_sources() from public;
create or replace trigger remember_doc_share_sources before update of claim_state on doc_turn
	for each row execute function remember_doc_share_sources();

create or replace function doc_share_visible_turns(history jsonb, recipient uuid)
returns jsonb language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb)
	from (
		select turn, position, bool_and(
			case when jsonb_typeof(turn -> 'evidence') = 'array' then not exists (
				select from jsonb_array_elements(turn -> 'evidence') evidence
				cross join lateral (
					select evidence ->> 'kind' as kind,
						case when pg_input_is_valid(evidence ->> 'id', 'uuid')
							then (evidence ->> 'id')::uuid end as id
				) ref
				where not case kind
					when 'deal' then exists (select from deal where deal.id = ref.id)
					when 'client' then exists (select from client where party_id = ref.id)
					when 'lead' then exists (
						select from party_role r where party_id = ref.id and role = 'lead'
						and stage not in ('active_deal', 'closed_won') and lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
$$;

revoke all on function doc_share_visible_turns(jsonb, uuid) from public;
grant execute on function doc_share_visible_turns(jsonb, uuid) to engine;

-- Hold the active share through continuation creation so revoke and continue have one order.
create or replace function read_doc_chat_share(wanted_share uuid)
returns table (turns jsonb, withheld_turn_count integer)
language sql security definer set search_path = pg_catalog, next, pg_temp as $$
	with active as materialized (
		select approved_history, s.withheld_turn_count
		from doc_chat_share s
		where s.id = wanted_share and s.revoked_at is null
			and s.recipient_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and nullif(current_setting('engine.job', true), '') is null
		for share
	), projected as materialized (
		select doc_share_visible_turns(approved_history, nullif(current_setting('engine.user_id', true), '')::uuid) as visible,
			active.withheld_turn_count + jsonb_array_length(approved_history) as total
		from active
	)
	select visible, total - jsonb_array_length(visible) from projected;
$$;

revoke all on function read_doc_chat_share(uuid) from public;
grant execute on function read_doc_chat_share(uuid) to engine;

commit;
