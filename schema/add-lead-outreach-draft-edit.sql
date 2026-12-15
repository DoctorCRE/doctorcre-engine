begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A partner's own wording for one touch of a drafted enrollment, sent in place of the filled template.
create table if not exists lead_outreach_draft_edit (
	enrollment_id uuid not null references lead_sequence_enrollment on delete cascade,
	step_order integer not null check (step_order > 0),
	subject text not null check (subject ~ '\S' and subject !~ '[\r\n]'),
	body text not null check (body ~ '\S'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	primary key (enrollment_id, step_order),
	constraint lead_outreach_draft_edit_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);
create or replace trigger stamp_change before insert or update on lead_outreach_draft_edit
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on lead_outreach_draft_edit
	for each row execute function record_change('enrollment_id', 'step_order');
grant select on lead_outreach_draft_edit to engine, engine_reader;
grant insert, update (subject, body) on lead_outreach_draft_edit to engine;
commit;
