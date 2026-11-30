begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table doc_chat_share (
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
create index doc_chat_share_conversation on doc_chat_share (conversation_id);

alter table doc_chat_share enable row level security;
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
grant select on doc_chat_share to engine;
grant insert (id, conversation_id, owner_user_id, recipient_user_id) on doc_chat_share to engine;
grant update (revoked_at) on doc_chat_share to engine;

commit;
