\set ON_ERROR_STOP on
set lock_timeout = '1s';

begin;
set local search_path = next, pg_temp;

insert into job (slug, label) values ('doc_work', 'Doc background work')
on conflict (slug) do nothing;

create table if not exists doc_event (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	occurrence_key text not null unique check (occurrence_key ~ '\S'),
	kind text not null check (kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list'
	)),
	owner_user_id uuid not null references app_user,
	record_kind text not null check (record_kind ~ '\S'),
	record_id uuid not null,
	source_version text not null check (source_version ~ '\S'),
	detected_at timestamptz not null default now() check (isfinite(detected_at)),
	expires_at timestamptz check (isfinite(expires_at)),
	job_id uuid
);
create index if not exists doc_event_owner_recent on doc_event (owner_user_id, detected_at desc);
create index if not exists doc_event_owner_record on doc_event (owner_user_id, kind, record_kind, record_id);

create table if not exists doc_work (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	event_id uuid not null unique references doc_event(id),
	owner_user_id uuid not null references app_user,
	lane text not null default 'background' check (lane = 'background'),
	state text not null default 'queued' check (
		state in ('queued', 'working', 'ready', 'approved', 'rejected', 'nothing_to_do', 'expired', 'failed')
	),
	attempts smallint not null default 0 check (attempts >= 0),
	run_ceiling_seconds integer not null check (run_ceiling_seconds > 0),
	spend_ceiling_cents integer not null check (spend_ceiling_cents >= 0),
	expires_at timestamptz check (isfinite(expires_at)),
	claim_id uuid,
	claim_until timestamptz check (isfinite(claim_until)),
	renewed_at timestamptz check (isfinite(renewed_at)),
	runner text check (runner in ('mac', 'backup')),
	spent_cents integer not null default 0 check (spent_cents >= 0),
	title text check (title ~ '\S'),
	why_now text check (why_now ~ '\S'),
	finished_at timestamptz check (isfinite(finished_at)),
	decided_at timestamptz check (isfinite(decided_at)),
	decided_by_user_id uuid references app_user,
	reject_reason text check (reject_reason in ('already_handled', 'not_needed', 'wrong_record', 'too_early', 'other')),
	reject_note text check (reject_note ~ '\S'),
	failure text check (failure ~ '\S'),
	constraint doc_work_claim check (
		(state = 'working' and claim_id is not null and claim_until is not null and runner is not null)
		or (state <> 'working' and claim_id is null and claim_until is null)
	),
	constraint doc_work_result check (
		state not in ('ready', 'approved', 'rejected')
		or (title is not null and why_now is not null and finished_at is not null)
	),
	constraint doc_work_decision check (
		case when state in ('approved', 'rejected') then decided_at is not null and decided_by_user_id is not null
			else decided_at is null and decided_by_user_id is null end
		and (state = 'rejected') = (reject_reason is not null)
	),
	constraint doc_work_reject_note_reason check (reject_note is null or reject_reason is not null),
	constraint doc_work_failed_reason check (state <> 'failed' or failure is not null)
);
create index if not exists doc_work_owner_state on doc_work (owner_user_id, state, created_at);
create index if not exists doc_work_owner_lane_working on doc_work (owner_user_id, lane) where state = 'working';

do $$ begin
	if not exists (select from pg_constraint where conrelid = 'doc_event'::regclass and conname = 'doc_event_job_id_fkey') then
		alter table doc_event add constraint doc_event_job_id_fkey foreign key (job_id) references doc_work(id)
			deferrable initially deferred;
	end if;
end $$;

create table if not exists doc_brief (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null references app_user,
	on_date date not null,
	body jsonb not null check (jsonb_typeof(body) = 'object' and octet_length(body::text) <= 6144),
	sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
	built_at timestamptz not null default now() check (isfinite(built_at)),
	unique (owner_user_id, on_date)
);

alter table proposal add column if not exists doc_work_id uuid;
alter table reply_draft add column if not exists doc_work_id uuid;
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'proposal'::regclass and conname = 'proposal_doc_work_id_fkey') then
		alter table proposal add constraint proposal_doc_work_id_fkey
			foreign key (doc_work_id) references doc_work(id) not valid;
	end if;
	if not exists (select from pg_constraint where conrelid = 'reply_draft'::regclass and conname = 'reply_draft_doc_work_id_fkey') then
		alter table reply_draft add constraint reply_draft_doc_work_id_fkey
			foreign key (doc_work_id) references doc_work(id) not valid;
	end if;
end $$;

alter table doc_preference_signal add column if not exists job_kind text check (job_kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list'
));
alter table doc_preference_signal drop constraint doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	) not valid;
grant insert (job_kind) on doc_preference_signal to engine;

alter table doc_event enable row level security;
alter table doc_work enable row level security;
alter table doc_brief enable row level security;

drop policy if exists doc_event_owner on doc_event;
create policy doc_event_owner on doc_event for select to engine using (owner_user_id = knowledge_partner());
drop policy if exists doc_event_job on doc_event;
create policy doc_event_job on doc_event to engine using (current_setting('engine.job', true) = 'doc_work');

drop policy if exists doc_work_owner on doc_work;
create policy doc_work_owner on doc_work for select to engine using (owner_user_id = knowledge_partner());
drop policy if exists doc_work_decide on doc_work;
create policy doc_work_decide on doc_work for update to engine
	using (owner_user_id = knowledge_partner() and state = 'ready')
	with check (owner_user_id = knowledge_partner() and decided_by_user_id = owner_user_id
		and state in ('approved', 'rejected'));
drop policy if exists doc_work_job_read on doc_work;
create policy doc_work_job_read on doc_work for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_work_job_add on doc_work;
create policy doc_work_job_add on doc_work for insert to engine
	with check (current_setting('engine.job', true) = 'doc_work' and state = 'queued');
drop policy if exists doc_work_job_change on doc_work;
create policy doc_work_job_change on doc_work for update to engine
	using (current_setting('engine.job', true) = 'doc_work' and state not in ('approved', 'rejected'))
	with check (current_setting('engine.job', true) = 'doc_work' and state not in ('approved', 'rejected'));

drop policy if exists doc_brief_owner on doc_brief;
create policy doc_brief_owner on doc_brief for select to engine using (owner_user_id = knowledge_partner());
drop policy if exists doc_brief_job on doc_brief;
create policy doc_brief_job on doc_brief to engine using (current_setting('engine.job', true) = 'doc_work');

revoke all on doc_event, doc_work, doc_brief from public, engine_reader;
grant select, insert on doc_event, doc_work, doc_brief to engine;
grant update (job_id) on doc_event to engine;
grant update (state, attempts, claim_id, claim_until, renewed_at, runner, spent_cents, title, why_now,
	finished_at, decided_at, decided_by_user_id, reject_reason, reject_note, failure) on doc_work to engine;
grant update (body, sources, built_at) on doc_brief to engine;

create or replace function doc_brief_work()
returns table (id uuid, state text, decided_at timestamptz, reject_reason text)
language sql stable security invoker
begin atomic
	select w.id, w.state, w.decided_at, w.reject_reason from doc_work w
	where w.owner_user_id = knowledge_partner() and w.state in ('ready', 'rejected');
end;
revoke all on function doc_brief_work() from public, engine_reader;
grant execute on function doc_brief_work() to engine;

commit;

alter table next.proposal validate constraint proposal_doc_work_id_fkey;
alter table next.reply_draft validate constraint reply_draft_doc_work_id_fkey;
alter table next.doc_preference_signal validate constraint doc_preference_signal_source;

-- An interrupted concurrent build can leave an invalid index under the same name.
select format('drop index concurrently %s', indexrelid::regclass)
from pg_index
where indexrelid in (to_regclass('next.proposal_doc_work'), to_regclass('next.reply_draft_doc_work'))
	and not indisvalid
\gexec
create index concurrently if not exists proposal_doc_work on next.proposal (doc_work_id) where doc_work_id is not null;
create index concurrently if not exists reply_draft_doc_work on next.reply_draft (doc_work_id) where doc_work_id is not null;

reset lock_timeout;
