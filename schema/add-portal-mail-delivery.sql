begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists portal_mail_delivery (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid references deal,
	party_id uuid not null references party,
	email_address text not null check (btrim(email_address) <> ''),
	kind text not null check (kind in ('invite', 'sign_in', 'message', 'website', 'tour', 'file_request', 'file_reupload')),
	subject_ref uuid,
	sender_user_id uuid references app_user,
	retry_of uuid unique references portal_mail_delivery,
	status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
	error_code text,
	error_detail text check (char_length(error_detail) <= 200),
	attempted_at timestamptz not null default statement_timestamp(),
	sent_at timestamptz,
	created_at timestamptz not null default statement_timestamp(),
	check (case when kind = 'sign_in' then num_nonnulls(deal_id, subject_ref, sender_user_id) = 0
		else num_nonnulls(deal_id, subject_ref, sender_user_id) = 3 end),
	check (retry_of is null or kind not in ('invite', 'sign_in')),
	check ((status = 'sent') = (sent_at is not null)),
	check (case when status = 'failed' then error_code is not null
		else num_nonnulls(error_code, error_detail) = 0 end)
);
create unique index if not exists portal_mail_delivery_subject on portal_mail_delivery (deal_id, party_id, kind, subject_ref)
	where retry_of is null and subject_ref is not null;
create unique index if not exists portal_mail_delivery_invite_pending on portal_mail_delivery (deal_id, party_id)
	where kind = 'invite' and status = 'pending';
create index if not exists portal_mail_delivery_contact on portal_mail_delivery (party_id, deal_id, attempted_at desc, id desc);

alter table portal_mail_delivery enable row level security;
alter table portal_mail_delivery force row level security;
do $$
begin
	if not exists (select from pg_policy where polrelid = 'portal_mail_delivery'::regclass and polname = 'portal_owner') then
		execute format('create policy portal_owner on portal_mail_delivery to %I
			using (current_user = pg_get_userbyid((select relowner from pg_class where oid = ''next.portal_mail_delivery''::regclass)))', current_user);
	end if;
	if not exists (select from pg_policy where polrelid = 'portal_mail_delivery'::regclass and polname = 'portal_partner') then
		create policy portal_partner on portal_mail_delivery to engine using (current_user = 'engine');
	end if;
end $$;

grant select, insert on portal_mail_delivery to engine;
grant update (status, sent_at, error_code, error_detail) on portal_mail_delivery to engine;
grant select (created_at) on portal_session to engine;

commit;
