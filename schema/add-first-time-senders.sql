begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Mail from a sender no record knows stays private to its mailbox and files nothing (decision 2026-12-20).
create table if not exists first_time_sender_email (
	mailbox_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	message_id text not null check (message_id ~ '\S'),
	sender text not null check (sender = lower(btrim(sender)) and sender like '%_@_%'),
	sender_name text,
	subject text not null,
	preview text not null check (char_length(preview) <= 280),
	received_at timestamptz not null,
	recorded_at timestamptz not null default now(),
	state text not null default 'new' check (state in ('new', 'kept', 'not_ours')),
	primary key (mailbox_user_id, message_id),
	foreign key (mailbox_user_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists first_time_sender_email_sender on first_time_sender_email (mailbox_user_id, sender);
create index if not exists first_time_sender_email_recorded on first_time_sender_email (mailbox_user_id, recorded_at);

alter table first_time_sender_email enable row level security;
drop policy if exists first_time_sender_email_owner on first_time_sender_email;
create policy first_time_sender_email_owner on first_time_sender_email for select to engine
	using (mailbox_user_id = knowledge_partner());
drop policy if exists first_time_sender_email_decide on first_time_sender_email;
create policy first_time_sender_email_decide on first_time_sender_email for update to engine
	using (mailbox_user_id = knowledge_partner()) with check (mailbox_user_id = knowledge_partner());
drop policy if exists first_time_sender_email_capture on first_time_sender_email;
create policy first_time_sender_email_capture on first_time_sender_email for select to engine
	using (current_setting('engine.job', true) = 'mail_capture'
		and mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
drop policy if exists first_time_sender_email_record on first_time_sender_email;
create policy first_time_sender_email_record on first_time_sender_email for insert to engine
	with check (current_setting('engine.job', true) = 'mail_capture'
		and mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid and state <> 'kept');
revoke all on first_time_sender_email from public, engine_reader;
grant select, insert on first_time_sender_email to engine;
grant update (state) on first_time_sender_email to engine;
commit;
