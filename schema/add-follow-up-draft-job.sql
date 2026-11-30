-- Install before enabling the prepaid follow-up dispatcher.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

insert into job (slug, label) values ('follow_up_draft', 'Quiet email follow-up')
on conflict (slug) do nothing;

alter table doc_judgment_job add column if not exists follow_up_deal_id uuid references deal on delete cascade;
alter table doc_judgment_job drop constraint if exists doc_judgment_job_kind_check;
alter table doc_judgment_job add constraint doc_judgment_job_kind_check
	check (kind in ('email_summary', 'email_filing', 'email_split', 'introduction', 'follow_up_draft'));
alter table doc_judgment_job drop constraint if exists doc_judgment_job_follow_up_scope;
alter table doc_judgment_job add constraint doc_judgment_job_follow_up_scope
	check ((kind = 'follow_up_draft') = (follow_up_deal_id is not null));
create unique index if not exists doc_judgment_job_one_follow_up
	on doc_judgment_job (owner_user_id, activity_id) where kind = 'follow_up_draft';

alter policy doc_judgment_owner on doc_judgment_job to engine using (
	kind <> 'follow_up_draft'
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_judgment_follow_up_worker on doc_judgment_job;
create policy doc_judgment_follow_up_worker on doc_judgment_job to engine using (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'follow_up_draft'
);
drop policy if exists doc_judgment_follow_up_read on doc_judgment_job;
create policy doc_judgment_follow_up_read on doc_judgment_job for select to engine using (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
drop policy if exists doc_judgment_follow_up_queue on doc_judgment_job;
create policy doc_judgment_follow_up_queue on doc_judgment_job for insert to engine with check (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
drop policy if exists doc_judgment_insert_scope on doc_judgment_job;
create policy doc_judgment_insert_scope on doc_judgment_job as restrictive for insert to engine with check (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
grant insert (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id) on doc_judgment_job to engine;

create table if not exists follow_up_dispatch (
	singleton boolean primary key default true check (singleton),
	paused boolean not null default false,
	retry_at timestamptz
);
insert into follow_up_dispatch default values on conflict do nothing;
alter table follow_up_dispatch enable row level security;
drop policy if exists follow_up_dispatch_worker on follow_up_dispatch;
create policy follow_up_dispatch_worker on follow_up_dispatch to engine using (
	current_setting('engine.job', true) = 'follow_up_draft'
);
revoke all on follow_up_dispatch from public, engine_reader;
grant select, update (paused, retry_at) on follow_up_dispatch to engine;

commit;
