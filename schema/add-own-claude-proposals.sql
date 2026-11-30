-- Apply as the migration owner after installing Own Claude OAuth.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Keep this section in sync with next.sql.
create table if not exists claude_proposal (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	owner_is_partner boolean generated always as (true) stored,
	grant_id uuid not null,
	issuer text not null check (issuer ~ '^https://[^/?#]+$'),
	resource text not null check (resource ~ '^https://[^/?#]+/mcp$'),
	request_id uuid not null,
	request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
	deal_id uuid not null,
	action jsonb not null check (jsonb_typeof(action) = 'object'
		and action ?& array['deal_id', 'kind']
		and action->'deal_id' = to_jsonb(deal_id)
		and action->'kind' in ('"add_deal_note"', '"set_next_step"',
			'"complete_deal_actions"', '"add_critical_date"', '"mark_paid"')),
	evidence jsonb not null check (case when jsonb_typeof(evidence) = 'array' then
		jsonb_array_length(evidence) between 1 and 5 and evidence @>
			jsonb_build_array(jsonb_build_object('kind', 'deal', 'id', deal_id))
		else false end),
	step_evidence jsonb not null default '[]' check (case when jsonb_typeof(step_evidence) = 'array' then
		jsonb_array_length(step_evidence) between 0 and 2 else false end),
	save_key uuid not null unique default gen_random_uuid(),
	created_at timestamptz not null default statement_timestamp(),
	expires_at timestamptz not null default (statement_timestamp() + interval '30 minutes'),
	status text not null default 'pending' check (status in ('pending', 'saved', 'denied', 'expired', 'stale', 'refused', 'revoked')),
	check (expires_at = created_at + interval '30 minutes'),
	unique (grant_id, request_id),
	foreign key (owner_user_id, owner_is_partner) references app_user (id, is_account_partner)
);

-- The writer locks the same grant row as revocation without access to auth tables.
create or replace function lock_claude_proposal_grant(token_digest text, app_origin text, audience text)
returns table (owner_user_id uuid, grant_id uuid, slug text, has_scope boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
	locked_grant uuid;
	access_expires_at timestamptz;
begin
	select g.id, t.expires_at into locked_grant, access_expires_at
	from doctorcre_auth.claude_token t
	join doctorcre_auth.claude_grant g on g.id = t.grant_id
	where t.digest = token_digest and t.kind = 'access'
		and g.revoked_at is null and g.issuer = app_origin and g.resource = audience
	for update of g;

	return query
	select g.partner_id, g.id, p.slug, 'mcp:propose' = any(g.scopes)
	from doctorcre_auth.claude_grant g
	join doctorcre_auth.partner p on p.app_user_id = g.partner_id
	where g.id = locked_grant and g.expires_at > clock_timestamp()
		and access_expires_at > clock_timestamp();
end $$;
revoke all on function lock_claude_proposal_grant(text, text, text) from public;
grant execute on function lock_claude_proposal_grant(text, text, text) to engine;

-- The auth schema is installed separately. Use its grant row to prove ownership and order inserts with revocation.
create or replace function guard_claude_proposal() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if (to_jsonb(old) - 'status' - 'owner_is_partner') is distinct from
			(to_jsonb(new) - 'status' - 'owner_is_partner')
			or (old.status <> 'pending' and new.status <> old.status) then
			raise exception 'a Claude proposal keeps its original request and terminal state'
				using errcode = 'check_violation';
		end if;
	elsif new.status <> 'pending' or not exists (
		select from doctorcre_auth.claude_grant g
		join doctorcre_auth.partner p on p.app_user_id = g.partner_id
		where g.id = new.grant_id and g.partner_id = new.owner_user_id
			and g.issuer = new.issuer and g.resource = new.resource
			and 'mcp:propose' = any(g.scopes)
			and g.revoked_at is null and g.expires_at > clock_timestamp()
		for update of g
	) then
		raise exception 'a Claude proposal needs its live proposal grant'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
revoke all on function guard_claude_proposal() from public;
create or replace trigger guard_claude_proposal before insert or update on claude_proposal
	for each row execute function guard_claude_proposal();

alter table claude_proposal enable row level security;
drop policy if exists claude_proposal_owner on claude_proposal;
create policy claude_proposal_owner on claude_proposal for select to engine
	using (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
drop policy if exists claude_proposal_create on claude_proposal;
create policy claude_proposal_create on claude_proposal for insert to engine
	with check (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and grant_id = nullif(current_setting('engine.claude_grant_id', true), '')::uuid);
drop policy if exists claude_proposal_decide on claude_proposal;
create policy claude_proposal_decide on claude_proposal for update to engine
	using (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
revoke all on claude_proposal from public, engine_reader;
grant select on claude_proposal to engine;
grant insert (owner_user_id, grant_id, issuer, resource, request_id, request_hash,
	deal_id, action, evidence, step_evidence) on claude_proposal to engine;
grant update (status) on claude_proposal to engine;

commit;
