begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_preference_signal (
	user_id uuid not null default next.knowledge_partner() references app_user(id),
	signal text not null,
	source_action_id text not null,
	observed_at timestamptz not null default clock_timestamp() check (isfinite(observed_at)),
	primary key (user_id, source_action_id, signal),
	constraint doc_preference_signal_source check (
		case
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
		end
	)
);
create index if not exists doc_preference_signal_recent on doc_preference_signal (user_id, signal, observed_at desc);

create table if not exists doc_preference_learning (
	user_id uuid primary key default next.knowledge_partner() references app_user(id),
	preference_revision uuid not null default gen_random_uuid(),
	decision text check (decision in ('used', 'dismissed', 'undone')),
	prior_value text check (prior_value in ('standard', 'short', 'detailed')),
	applied_revision uuid,
	constraint doc_preference_learning_receipt check (
		case when decision in ('used', 'undone') then applied_revision is not null
			else applied_revision is null and prior_value is null end
	)
);

alter table doc_preference_signal enable row level security;
alter table doc_preference_learning enable row level security;
drop policy if exists signal_read on doc_preference_signal;
create policy signal_read on doc_preference_signal for select to engine using (user_id = next.knowledge_partner());
drop policy if exists signal_add on doc_preference_signal;
create policy signal_add on doc_preference_signal for insert to engine with check (user_id = next.knowledge_partner());
drop policy if exists learning_read on doc_preference_learning;
create policy learning_read on doc_preference_learning for select to engine using (user_id = next.knowledge_partner());
drop policy if exists learning_add on doc_preference_learning;
create policy learning_add on doc_preference_learning for insert to engine with check (user_id = next.knowledge_partner());
drop policy if exists learning_change on doc_preference_learning;
create policy learning_change on doc_preference_learning for update to engine
	using (user_id = next.knowledge_partner()) with check (user_id = next.knowledge_partner());

revoke all on doc_preference_signal, doc_preference_learning from public, engine_reader;
grant select on doc_preference_signal, doc_preference_learning to engine;
grant insert (signal, source_action_id) on doc_preference_signal to engine;
grant insert (preference_revision, decision, prior_value, applied_revision),
	update (preference_revision, decision, prior_value, applied_revision) on doc_preference_learning to engine;

commit;
