-- Apply as the migration owner after partner-auth.sql on existing auth stores.
begin;
set local lock_timeout = '1s';

create table if not exists doctorcre_auth.claude_continuation (
	digest text primary key check (digest ~ '^[A-Za-z0-9_-]{43}$'),
	browser_digest text not null check (browser_digest ~ '^[A-Za-z0-9_-]{43}$'),
	partner_id uuid references doctorcre_auth."user" (partner_user_id) on delete cascade,
	session_id text,
	client_id text not null check (length(client_id) between 1 and 2048),
	client_name text not null check (length(client_name) between 1 and 128),
	callback text not null check (callback ~ '^https://[^?#]+$' or
		callback ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?/callback$'),
	issuer text not null check (issuer ~ '^https://[^/?#]+$'),
	resource text not null check (resource ~ '^https://[^/?#]+/mcp$'),
	scopes text[] not null check (cardinality(scopes) between 1 and 3
		and scopes <@ array['mcp:read', 'mcp:propose', 'offline_access']
		and cardinality(scopes) = ('mcp:read' = any(scopes))::int
			+ ('mcp:propose' = any(scopes))::int + ('offline_access' = any(scopes))::int),
	state text not null check (length(state) between 1 and 1024),
	challenge text not null check (challenge ~ '^[A-Za-z0-9_-]{43}$'),
	created_at timestamptz not null,
	expires_at timestamptz not null check (expires_at = created_at + interval '10 minutes'),
	check ((partner_id is null) = (session_id is null))
);

create table if not exists doctorcre_auth.claude_code (
	digest text primary key check (digest ~ '^[A-Za-z0-9_-]{43}$'),
	partner_id uuid not null references doctorcre_auth."user" (partner_user_id) on delete cascade,
	client_id text not null check (length(client_id) between 1 and 2048),
	client_name text not null check (length(client_name) between 1 and 128),
	callback text not null check (callback ~ '^https://[^?#]+$' or
		callback ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?/callback$'),
	issuer text not null check (issuer ~ '^https://[^/?#]+$'),
	resource text not null check (resource ~ '^https://[^/?#]+/mcp$'),
	scopes text[] not null check (cardinality(scopes) between 1 and 3
		and scopes <@ array['mcp:read', 'mcp:propose', 'offline_access']
		and cardinality(scopes) = ('mcp:read' = any(scopes))::int
			+ ('mcp:propose' = any(scopes))::int + ('offline_access' = any(scopes))::int),
	challenge text not null check (challenge ~ '^[A-Za-z0-9_-]{43}$'),
	created_at timestamptz not null,
	expires_at timestamptz not null check (expires_at = created_at + interval '1 minute')
);

create table if not exists doctorcre_auth.claude_grant (
	id uuid primary key,
	partner_id uuid not null references doctorcre_auth."user" (partner_user_id) on delete cascade,
	client_id text not null check (length(client_id) between 1 and 2048),
	client_name text not null check (length(client_name) between 1 and 128),
	callback text not null check (callback ~ '^https://[^?#]+$' or
		callback ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?/callback$'),
	issuer text not null check (issuer ~ '^https://[^/?#]+$'),
	resource text not null check (resource ~ '^https://[^/?#]+/mcp$'),
	scopes text[] not null check (cardinality(scopes) between 1 and 3
		and scopes <@ array['mcp:read', 'mcp:propose', 'offline_access']
		and cardinality(scopes) = ('mcp:read' = any(scopes))::int
			+ ('mcp:propose' = any(scopes))::int + ('offline_access' = any(scopes))::int),
	created_at timestamptz not null,
	expires_at timestamptz not null check (expires_at = created_at + interval '720 hours'),
	revoked_at timestamptz check (revoked_at >= created_at),
	unique (id, expires_at)
);

create index if not exists claude_grant_partner on doctorcre_auth.claude_grant (partner_id);

create table if not exists doctorcre_auth.claude_token (
	digest text primary key check (digest ~ '^[A-Za-z0-9_-]{43}$'),
	grant_id uuid not null,
	grant_expires_at timestamptz not null,
	kind text not null check (kind in ('access', 'refresh')),
	created_at timestamptz not null,
	expires_at timestamptz not null check (expires_at > created_at and expires_at <= grant_expires_at),
	spent_at timestamptz check (spent_at is null or (kind = 'refresh' and spent_at >= created_at and spent_at < expires_at)),
	check (expires_at = case when kind = 'refresh' then grant_expires_at
		else least(grant_expires_at, created_at + interval '5 minutes') end),
	foreign key (grant_id, grant_expires_at) references doctorcre_auth.claude_grant (id, expires_at) on delete cascade
);

create index if not exists claude_token_grant on doctorcre_auth.claude_token (grant_id);
create unique index if not exists claude_token_current_refresh on doctorcre_auth.claude_token (grant_id)
	where kind = 'refresh' and spent_at is null;

revoke all on doctorcre_auth.claude_continuation, doctorcre_auth.claude_code,
	doctorcre_auth.claude_grant, doctorcre_auth.claude_token from public;
grant select, insert, delete on doctorcre_auth.claude_continuation, doctorcre_auth.claude_code to engine_partner_auth;
grant update (partner_id, session_id) on doctorcre_auth.claude_continuation to engine_partner_auth;
grant select, insert on doctorcre_auth.claude_grant, doctorcre_auth.claude_token to engine_partner_auth;
grant update (revoked_at) on doctorcre_auth.claude_grant to engine_partner_auth;
grant update (spent_at) on doctorcre_auth.claude_token to engine_partner_auth;

commit;
