-- Apply as the migration owner after next.sql. Provision identities separately.
begin;
set local lock_timeout = '1s';

do $$ begin
	begin
		create role engine_partner_auth nologin;
	exception when duplicate_object or unique_violation then null;
	end;
	if exists (select from pg_roles where rolname = 'engine_partner_auth'
			and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
		or exists (select from pg_auth_members where member = 'engine_partner_auth'::regrole) then
		raise exception 'engine_partner_auth holds rights beyond its grants';
	end if;
end $$;

create schema doctorcre_auth;
revoke all on schema doctorcre_auth from public;

create table doctorcre_auth."user" (
	id text primary key,
	partner_user_id uuid not null unique references next.app_user (id),
	name text not null,
	email text not null unique,
	"emailVerified" boolean not null check ("emailVerified"),
	image text,
	"createdAt" timestamptz not null,
	"updatedAt" timestamptz not null
);

create table doctorcre_auth.account (
	id text primary key,
	"userId" text not null unique references doctorcre_auth."user" (id) on delete cascade,
	"providerId" text not null check ("providerId" = 'google'),
	"accountId" text not null unique check ("accountId" ~ '\S'),
	"accessToken" text check ("accessToken" is null),
	"refreshToken" text check ("refreshToken" is null),
	"idToken" text check ("idToken" is null),
	"accessTokenExpiresAt" timestamptz,
	"refreshTokenExpiresAt" timestamptz,
	scope text,
	password text check (password is null),
	"createdAt" timestamptz not null,
	"updatedAt" timestamptz not null
);

create table doctorcre_auth.session (
	id text primary key,
	"userId" text not null references doctorcre_auth."user" (id) on delete cascade,
	token text not null unique check (token ~ '\S'),
	origin text not null check (origin ~ '^https://[^/?#]+$'),
	"csrfToken" text not null check ("csrfToken" ~ '\S'),
	"googleAuthenticatedAt" timestamptz not null,
	"createdAt" timestamptz not null,
	"expiresAt" timestamptz not null,
	"updatedAt" timestamptz not null,
	"ipAddress" text,
	"userAgent" text,
	last_seen_at timestamptz,
	-- Keep in sync with add-agent-verify-session.sql.
	read_only boolean not null default false,
	check ("expiresAt" > "createdAt" and "expiresAt" <= "createdAt" + interval '720 hours'),
	check ("googleAuthenticatedAt" >= "createdAt" and "googleAuthenticatedAt" < "expiresAt"),
	constraint session_read_only_short
		check (not read_only or "expiresAt" <= "createdAt" + interval '30 minutes')
);
create index on doctorcre_auth.session ("userId");

create table doctorcre_auth.verification (
	id text primary key,
	identifier text not null,
	value text not null,
	"expiresAt" timestamptz not null,
	"createdAt" timestamptz not null,
	"updatedAt" timestamptz not null
);
create index on doctorcre_auth.verification (identifier);

create view doctorcre_auth.partner as
	select u.id as auth_user_id, p.id as app_user_id, p.slug, n.name as display
	from doctorcre_auth."user" u
	join doctorcre_auth.account a on a."userId" = u.id
	join next.app_user p on p.id = u.partner_user_id
	join next.party n on n.id = p.id
	where p.is_account_partner;

revoke execute on function public.tool_call_expire() from public;
revoke all on all tables in schema doctorcre_auth from public;
grant usage on schema doctorcre_auth to engine_partner_auth;
grant select on doctorcre_auth."user", doctorcre_auth.account, doctorcre_auth.partner to engine_partner_auth;
grant insert (id, "userId", "providerId", "accountId", "accessToken", "refreshToken", "idToken",
	"accessTokenExpiresAt", "refreshTokenExpiresAt", scope, "createdAt", "updatedAt")
	on doctorcre_auth.account to engine_partner_auth;
grant select, insert, delete on doctorcre_auth.session to engine_partner_auth;
grant update ("googleAuthenticatedAt", "updatedAt", last_seen_at) on doctorcre_auth.session to engine_partner_auth;
grant select, insert, update, delete on doctorcre_auth.verification to engine_partner_auth;

-- Keep in sync with add-own-claude-oauth.sql.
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
