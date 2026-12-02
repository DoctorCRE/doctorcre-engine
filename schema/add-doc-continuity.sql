-- Keep in step with the Doc multi-model continuity section of schema/next.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_turn add column if not exists working_state jsonb;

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

commit;
