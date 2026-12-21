begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A partner's "Not mine" choice keeps matching background Doc work out of their own queue until they undo it.
create table if not exists doc_exclusion_rule (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default next.knowledge_partner() references app_user(id),
	scope text not null check (scope in ('sender_email', 'sender_domain', 'deal', 'work_kind')),
	match_value text not null,
	label text not null check (label ~ '\S' and char_length(label) <= 200),
	reason text not null check (reason ~ '\S' and char_length(reason) <= 500),
	source_card_id text check (source_card_id ~ '\S' and char_length(source_card_id) <= 200),
	hit_count integer not null default 0 check (hit_count >= 0),
	last_matched_at timestamptz check (isfinite(last_matched_at)),
	created_at timestamptz not null default now(),
	revoked_at timestamptz check (isfinite(revoked_at)),
	constraint doc_exclusion_rule_match check (
		match_value = lower(btrim(match_value)) and char_length(match_value) <= 320 and case scope
			when 'sender_email' then match_value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
			when 'sender_domain' then match_value ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'
			when 'deal' then match_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
			else match_value ~ '^[a-z][a-z_]{0,63}$' end)
);
create unique index if not exists doc_exclusion_rule_active_uidx on doc_exclusion_rule (owner_user_id, scope, match_value)
	where revoked_at is null;

alter table doc_exclusion_rule enable row level security;
drop policy if exists doc_exclusion_rule_owner on doc_exclusion_rule;
create policy doc_exclusion_rule_owner on doc_exclusion_rule for all to engine
	using (owner_user_id = next.knowledge_partner())
	with check (owner_user_id = next.knowledge_partner());
drop policy if exists doc_exclusion_rule_job_read on doc_exclusion_rule;
create policy doc_exclusion_rule_job_read on doc_exclusion_rule for select to engine
	using (current_setting('engine.job', true) = 'doc_work' and revoked_at is null);
drop policy if exists doc_exclusion_rule_job_hit on doc_exclusion_rule;
create policy doc_exclusion_rule_job_hit on doc_exclusion_rule for update to engine
	using (current_setting('engine.job', true) = 'doc_work' and revoked_at is null)
	with check (current_setting('engine.job', true) = 'doc_work' and revoked_at is null);

revoke all on doc_exclusion_rule from public, engine_reader;
grant select on doc_exclusion_rule to engine;
grant insert (scope, match_value, label, reason, source_card_id) on doc_exclusion_rule to engine;
grant update (hit_count, last_matched_at, revoked_at) on doc_exclusion_rule to engine;
commit;
