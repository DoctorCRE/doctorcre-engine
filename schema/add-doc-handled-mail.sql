begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_handled_mail (
	change_id bigint primary key references change (id),
	owner_user_id uuid not null,
	activity_id uuid not null,
	reason text not null check (reason in ('conversation', 'compound', 'client', 'studio', 'judgment')),
	foreign key (activity_id, owner_user_id) references email_mailbox (activity_id, user_id) on delete cascade
);
create index if not exists doc_handled_mail_owner on doc_handled_mail (owner_user_id, change_id desc);

alter table doc_handled_mail enable row level security;
drop policy if exists doc_handled_mail_owner on doc_handled_mail;
create policy doc_handled_mail_owner on doc_handled_mail for select to engine
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_mail_capture on doc_handled_mail;
create policy doc_handled_mail_capture on doc_handled_mail for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture'
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and exists (
		select from change c join activity_about a on a.activity_id = doc_handled_mail.activity_id
			and a.deal_id = (c.new_value->>'deal_id')::uuid
		where c.id = doc_handled_mail.change_id and c.table_name = 'activity_about'
			and c.saved_in = pg_current_xact_id() and c.action = 'insert'
			and c.changed_by_job = 'mail_capture' and c.changed_for_user_id = doc_handled_mail.owner_user_id
			and c.new_value @> jsonb_build_object('activity_id', a.activity_id, 'created_at', a.created_at)
	)
);
revoke all on doc_handled_mail from public, engine_reader;
grant insert, select on doc_handled_mail to engine;
commit;
