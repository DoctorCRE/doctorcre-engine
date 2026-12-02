-- Keep in step with the Doc multi-model continuity section of schema/next.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_turn add column if not exists working_state jsonb;
alter table doc_turn add column if not exists continuity_sources_complete boolean not null default false
	constraint doc_turn_continuity_sources_complete
	check (not continuity_sources_complete or (state = 'answered' and share_sources is not null));
grant update (continuity_sources_complete) on doc_turn to engine;

create or replace function valid_doc_working_state(snapshot jsonb) returns boolean
language plpgsql immutable strict set search_path = pg_catalog as $$
declare
	uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
	slug_pattern constant text := '^[a-z][a-z0-9_-]{0,62}$';
	positive_integer constant jsonpath := 'strict $ ? (@.type() == "number" && @ >= 1 && @ <= 2147483647 && @ == @.floor())';
	group_name text;
	group_limit integer;
	entry jsonb;
	choice jsonb;
begin
	if jsonb_typeof(snapshot) <> 'object' then return false; end if;
	if (snapshot -> 'version' = '1'::jsonb
		and snapshot - array['version', 'active_entities', 'hypotheses', 'verified_refs', 'pending_decisions'] = '{}'::jsonb
	) is not true then return false; end if;

	for group_name, group_limit in values
		('active_entities', 8), ('hypotheses', 8), ('verified_refs', 16), ('pending_decisions', 8)
	loop
		if jsonb_typeof(snapshot -> group_name) is distinct from 'array' then return false; end if;
		if jsonb_array_length(snapshot -> group_name) > group_limit then return false; end if;
	end loop;

	if (select count(*) from jsonb_array_elements(snapshot -> 'verified_refs') as ref
		where ref ->> 'kind' = 'knowledge') > 6 then return false; end if;

	foreach group_name in array array['active_entities', 'hypotheses', 'verified_refs'] loop
		for entry in select value from jsonb_array_elements(snapshot -> group_name) loop
			if jsonb_typeof(entry) <> 'object' then return false; end if;
			if (jsonb_typeof(entry -> 'id') = 'string' and entry ->> 'id' collate "C" ~ uuid_pattern
				and jsonb_path_exists(entry -> 'last_position', positive_integer)
				and case group_name
					when 'active_entities' then entry ->> 'kind' in ('party', 'deal')
					when 'hypotheses' then entry ->> 'kind' in ('party', 'deal', 'offer')
					else entry ->> 'kind' in ('party', 'deal', 'offer', 'activity_link', 'email', 'knowledge')
				end
			) is not true then return false; end if;

			if group_name = 'verified_refs' then
				if jsonb_typeof(entry -> 'revision') is distinct from 'object' then return false; end if;
				if (case when entry ->> 'kind' = 'knowledge' then
					(entry -> 'revision') - 'version' = '{}'::jsonb
					and jsonb_path_exists(entry #> '{revision,version}', positive_integer)
				else
					(entry -> 'revision') - 'change_sha256' = '{}'::jsonb
					and jsonb_typeof(entry #> '{revision,change_sha256}') = 'string'
					and entry #>> '{revision,change_sha256}' collate "C" ~ '^[0-9a-f]{64}$'
				end) is not true then return false; end if;
				entry := entry - 'revision';
			end if;
			if entry - array['kind', 'id', 'last_position'] <> '{}'::jsonb then return false; end if;
		end loop;
	end loop;

	for entry in select value from jsonb_array_elements(snapshot -> 'pending_decisions') loop
		if jsonb_typeof(entry) <> 'object' then return false; end if;
		if (entry - array['kind', 'key', 'resolved_choices', 'slot_keys'] = '{}'::jsonb
			and jsonb_typeof(entry -> 'key') = 'string'
			and case entry ->> 'kind'
				when 'template' then entry ->> 'key' collate "C" ~ '^[a-z][a-z0-9_]{0,62}$'
				when 'draft' then entry ->> 'key' collate "C" ~ uuid_pattern
				else false
			end
			and jsonb_typeof(entry -> 'resolved_choices') = 'array'
			and jsonb_typeof(entry -> 'slot_keys') = 'array'
		) is not true then return false; end if;
		if jsonb_array_length(entry -> 'resolved_choices') > 8
			or jsonb_array_length(entry -> 'slot_keys') > 8 then return false; end if;
		for choice in select value from jsonb_array_elements(entry -> 'resolved_choices') loop
			if jsonb_typeof(choice) <> 'object' then return false; end if;
			if (choice - array['key', 'value'] = '{}'::jsonb
				and jsonb_typeof(choice -> 'key') = 'string' and choice ->> 'key' collate "C" ~ slug_pattern
				and jsonb_typeof(choice -> 'value') = 'string' and choice ->> 'value' collate "C" ~ slug_pattern
				and not ((entry -> 'slot_keys') ? (choice ->> 'key'))
			) is not true then return false; end if;
		end loop;
		if exists (select from jsonb_array_elements(entry -> 'slot_keys') as slot
			where jsonb_typeof(slot) <> 'string' or slot #>> '{}' collate "C" !~ slug_pattern
		) then return false; end if;
	end loop;
	return true;
end $$;

revoke all on function valid_doc_working_state(jsonb) from public;
grant execute on function valid_doc_working_state(jsonb) to engine;

do $$
begin
	if not exists (select from pg_constraint where conrelid = 'doc_turn'::regclass
		and conname = 'doc_turn_working_state_bytes') then
		alter table doc_turn add constraint doc_turn_working_state_bytes
			check (octet_length(convert_to(working_state::text, 'UTF8')) <= 2048);
	end if;
	if not exists (select from pg_constraint where conrelid = 'doc_turn'::regclass
		and conname = 'doc_turn_working_state_shape') then
		alter table doc_turn add constraint doc_turn_working_state_shape check (
			working_state is null or (state = 'answered' and valid_doc_working_state(working_state))
		);
	end if;
end $$;
grant update (working_state) on doc_turn to engine;

create or replace function keep_doc_working_state() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
	raise check_violation using constraint = 'doc_turn_working_state_immutable',
		message = 'An answered Doc turn keeps its working state';
end;
$$;

revoke all on function keep_doc_working_state() from public;
create or replace trigger keep_doc_working_state before update of working_state on doc_turn
	for each row when (old.state = 'answered' and old.working_state is distinct from new.working_state)
	execute function keep_doc_working_state();


do $$
begin
	create type doc_native_provider as enum ('claude', 'codex');
exception when duplicate_object then null;
end $$;

create or replace function valid_doc_observed_sources(sources jsonb) returns boolean
language sql immutable strict set search_path = pg_catalog
return case when jsonb_typeof(sources) = 'array' then (
	select count(*) = count(distinct ref)
		and coalesce(bool_and((case when jsonb_typeof(ref) = 'object' then
			ref - array['kind', 'id'] = '{}'::jsonb
			and jsonb_typeof(ref -> 'kind') = 'string'
			and ref ->> 'kind' collate "C" ~ '^[a-z][a-z0-9_]*$'
			and jsonb_typeof(ref -> 'id') = 'string'
			and ref ->> 'id' collate "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
		end) is true), true)
	from jsonb_array_elements(sources) as ref
) else false end;

revoke all on function valid_doc_observed_sources(jsonb) from public;
grant execute on function valid_doc_observed_sources(jsonb) to engine;

create table if not exists doc_provider_thread (
	conversation_id uuid not null,
	owner_user_id uuid not null,
	provider doc_native_provider not null,
	native_session_id text not null check (native_session_id ~ '\S'),
	last_synced_turn_id uuid not null,
	link_credential_hash text not null check (link_credential_hash collate "C" ~ '^[0-9a-f]{64}$'),
	prompt_boundary text not null check (prompt_boundary ~ '\S'),
	observed_sources jsonb not null check (valid_doc_observed_sources(observed_sources)),
	expires_at timestamptz not null,
	stale_reason text check (stale_reason is null),
	primary key (conversation_id, provider),
	constraint doc_provider_thread_conversation foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_provider_thread_cursor foreign key (last_synced_turn_id, owner_user_id, conversation_id)
		references doc_turn (id, owner_user_id, conversation_id) on delete cascade
);

alter table doc_provider_thread enable row level security;
drop policy if exists doc_provider_thread_owner on doc_provider_thread;
create policy doc_provider_thread_owner on doc_provider_thread to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_provider_thread from public, engine_reader;
grant select, insert, delete on doc_provider_thread to engine;
grant update (native_session_id, last_synced_turn_id, link_credential_hash, prompt_boundary, observed_sources, expires_at)
	on doc_provider_thread to engine;

create or replace function doc_share_visible_turns_v2(history jsonb, recipient uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, next, pg_temp as $$
declare
	previous_actor text := coalesce(current_setting('engine.user_id', true), '');
	previous_job text := coalesce(current_setting('engine.job', true), '');
	visible jsonb;
begin
	perform set_config('engine.user_id', coalesce(recipient::text, ''), true);
	perform set_config('engine.job', '', true);
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb) into visible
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
					when 'party' then exists (select from party where party.id = ref.id)
						or exists (select from merged_party m join party p on p.id = m.survivor_id where m.id = ref.id)
					when 'offer' then exists (
						select from offer o join deal d on d.id = o.deal_id where o.id = ref.id
					)
					when 'activity_link' then exists (
						select from activity a join activity_about link on link.activity_id = a.id
						where a.id = ref.id and (a.kind <> 'email' or exists (
							select from email_mailbox m where m.activity_id = a.id and m.user_id = recipient
						))
					)
					when 'document' then exists (
						select from document d where d.id = ref.id
							and knowledge_source_accessible_to(recipient, null, d.id, d.deal_id)
					)
					when 'vendor' then exists (
						select from party_role r join party p on p.id = r.party_id
						where r.party_id = ref.id and r.role in ('vendor', 'corporate_vendor')
					)
					when 'reply_draft' then exists (
						select from reply_draft r where r.id = ref.id and r.owner_user_id = recipient
							and r.status = 'pending' and exists (
								select from email_mailbox m where m.activity_id = r.email_activity_id and m.user_id = recipient
							)
					)
					when 'doc_email_draft' then exists (
						select from doc_email_draft d where d.id = ref.id and d.owner_user_id = recipient
							and case d.target_kind
								when 'deal' then exists (select from deal where deal.id = d.target_id)
								else exists (select from party where party.id = d.target_id)
							end
					)
					when 'client' then exists (
						select from client c join party p on p.id = c.party_id where c.party_id = ref.id
					)
					when 'lead' then exists (
						select from party_role r join party p on p.id = r.party_id
						where r.party_id = ref.id and r.role = 'lead'
						and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						join party p on p.id = pc.person_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					when 'knowledge' then exists (
						select from knowledge_item i
						join knowledge_revision r on r.item_id = i.id
						where i.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and (
								not (evidence ? 'version')
								or (
									pg_input_is_valid(evidence ->> 'version', 'integer')
									and r.version = (evidence ->> 'version')::integer
								)
							)
							and exists (
								select from knowledge_source s
								where (s.item_id, s.version) = (r.item_id, r.version)
									and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
							)
					)
					when 'knowledge_source' then exists (
						select from knowledge_source s
						join knowledge_item i on i.id = s.item_id
						join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version)
						where s.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
	perform set_config('engine.user_id', previous_actor, true);
	perform set_config('engine.job', previous_job, true);
	return visible;
end $$;

revoke all on function doc_share_visible_turns_v2(jsonb, uuid) from public;
grant execute on function doc_share_visible_turns_v2(jsonb, uuid) to engine;

-- The lock owner can bypass RLS, so a separate role with engine's grants checks the evidence.
do $$
declare
	schema_name name := current_schema();
begin
	begin
		create role engine_doc_share nologin;
		grant engine to engine_doc_share with inherit true, set false;
	exception when duplicate_object or unique_violation then null;
	end;
	if not pg_has_role('engine_doc_share', 'engine', 'USAGE')
		or pg_has_role('engine', 'engine_doc_share', 'MEMBER')
		or pg_has_role('engine_reader', 'engine_doc_share', 'MEMBER')
		or exists (select from pg_roles where rolname = 'engine_doc_share'
			and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
		or exists (select from pg_auth_members where member = 'engine_doc_share'::regrole
			and roleid <> 'engine'::regrole)
	then
		raise exception 'role engine_doc_share holds rights beyond its grants';
	end if;
	if not pg_has_role(current_user, 'engine_doc_share', 'SET')
		or not pg_has_role(current_user, 'engine_doc_share', 'USAGE')
	then
		execute format('grant engine_doc_share to %I with inherit true, set true', current_user);
	end if;
	execute format('grant create on schema %I to engine_doc_share', schema_name);
	alter function doc_share_visible_turns_v2(jsonb, uuid) owner to engine_doc_share;
	execute format('revoke create on schema %I from engine_doc_share', schema_name);
	execute format('grant execute on function doc_share_visible_turns_v2(jsonb, uuid) to %I', current_user);
end $$;

-- Hold the active share through continuation creation so revoke and continue have one order.
create or replace function read_doc_chat_share_v2(wanted_share uuid)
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
		select doc_share_visible_turns_v2(approved_history, nullif(current_setting('engine.user_id', true), '')::uuid) as visible,
			active.withheld_turn_count + jsonb_array_length(approved_history) as total
		from active
	)
	select visible, total - jsonb_array_length(visible) from projected;
$$;

revoke all on function read_doc_chat_share_v2(uuid) from public;
grant execute on function read_doc_chat_share_v2(uuid) to engine;

commit;
