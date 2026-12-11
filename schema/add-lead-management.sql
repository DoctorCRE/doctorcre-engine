\set ON_ERROR_STOP on
set search_path = next, pg_temp;

select format('drop index concurrently %s', indexrelid::regclass)
from pg_index
where not indisvalid and indexrelid in (
	to_regclass('next.candidate_status_source'),
	to_regclass('next.candidate_email'),
	to_regclass('next.candidate_status_segment'),
	to_regclass('next.candidate_status_vertical')
)
\gexec

create index concurrently if not exists candidate_status_source on candidate (status, source);
create index concurrently if not exists candidate_email on candidate (
	(lower(coalesce(source_row->>'email', source_row#>>'{pool,email}', source_row->>'address')))
);
create index concurrently if not exists candidate_status_segment on candidate (
	status, (lower(coalesce(source_row->>'segment', source_row#>>'{pool,segment}')))
);
create index concurrently if not exists candidate_status_vertical on candidate (
	status, (lower(coalesce(source_row->>'vertical', source_row#>>'{pool,vertical}')))
);

begin;

create or replace function candidate_review() returns trigger
language plpgsql as $$
declare
	needs_user boolean := new.status in ('promoted', 'declined');
begin
	if tg_op = 'UPDATE' then
		if old.status in ('promoted', 'declined') and new.status is distinct from old.status
			or old.status = 'declined' and new.reason is distinct from old.reason then
			raise exception 'a promoted or declined candidate stays decided'
				using errcode = 'check_violation', constraint = 'candidate_decision_final';
		end if;
		if old.status = 'promoted' and new.promoted_party_id is distinct from old.promoted_party_id
			and not exists (select from merged_party where id = old.promoted_party_id and survivor_id = new.promoted_party_id
				and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
			raise exception 'only a merge moves a promoted candidate to another lead'
				using errcode = 'check_violation', constraint = 'candidate_promotion_stays';
		end if;
		if old.status <> 'unreviewed' and (new.source_row, new.name, new.qualification, new.estimated_lease_on, new.lease_estimate_source)
			is distinct from (old.source_row, old.name, old.qualification, old.estimated_lease_on, old.lease_estimate_source) then
			raise exception 'only an unreviewed candidate receives refreshed source facts'
				using errcode = 'check_violation', constraint = 'candidate_refresh_unreviewed';
		end if;
		if old.status = new.status then return null; end if;
		if new.status = 'promoted' and old.status <> 'unreviewed' then
			raise exception 'only an unreviewed candidate is promoted'
				using errcode = 'check_violation', constraint = 'candidate_unreviewed_promotes';
		end if;
		needs_user := needs_user or old.status = 'suppressed';
	end if;
	if needs_user and coalesce(new.changed_by_user_id, new.changed_for_user_id) is null then
		raise exception 'a user promotes, declines or reopens a candidate'
			using errcode = 'check_violation', constraint = 'candidate_user_decides';
	end if;
	return null;
end $$;

insert into job (slug, label) values
	('lead_radar', 'Lead radar capture'),
	('lead_outreach', 'Lead outreach automation')
on conflict (slug) do nothing;

create table if not exists lead_radar_source (
	id text primary key,
	name text not null,
	adapter text not null,
	enabled boolean not null default false,
	cadence text not null check (cadence in ('weekly', 'quarterly', 'manual')),
	last_run_id uuid,
	last_status text check (last_status in ('ok', 'failed', 'skipped')),
	last_ok_at timestamptz,
	items_last_run integer not null default 0 check (items_last_run >= 0)
);

create table if not exists lead_radar_run (
	id uuid primary key default gen_random_uuid(),
	run_key uuid not null unique,
	source_id text not null references lead_radar_source,
	request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
	started_at timestamptz not null,
	finished_at timestamptz not null check (finished_at >= started_at),
	items_new integer not null default 0 check (items_new >= 0),
	items_updated integer not null default 0 check (items_updated >= 0),
	signals_added integer not null default 0 check (signals_added >= 0)
);

do $$ begin
	alter table lead_radar_source add constraint lead_radar_source_last_run_fkey
		foreign key (last_run_id) references lead_radar_run;
exception when duplicate_object then null;
end $$;

create index if not exists lead_radar_run_source_finished on lead_radar_run (source_id, finished_at desc, id);
create index if not exists lead_radar_run_finished on lead_radar_run (finished_at desc, id);

create table if not exists candidate_signal (
	id uuid primary key default gen_random_uuid(),
	candidate_id uuid not null references candidate,
	source_id text not null references lead_radar_source,
	signal_kind text not null check (signal_kind ~ '\S'),
	signal_date date,
	summary text not null check (summary ~ '\S'),
	source_url text,
	payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
	unique nulls not distinct (candidate_id, source_id, signal_kind, signal_date)
);

create table if not exists candidate_email_check (
	email text primary key check (email = lower(btrim(email)) and email ~ '\S'),
	status text not null check (status in ('unverified', 'mx_ok', 'verified', 'role_address', 'invalid')),
	provider text not null check (provider ~ '\S'),
	checked_at timestamptz not null,
	mx_host text,
	reason text
);

create table if not exists lead_sequence (
	id uuid primary key default gen_random_uuid(),
	slug text not null unique check (slug ~ '\S'),
	name text not null check (name ~ '\S'),
	play_category text not null check (play_category in (
		'lease_renewal', 'associate', 'startup', 'expansion', 'relocating', 'transition', 'unclassified')),
	vertical text check (vertical in (
		'dental', 'medical', 'aprn', 'optometry', 'chiropractic', 'therapy', 'behavioral', 'podiatry', 'veterinary', 'other')),
	description text not null default '',
	active boolean not null default true,
	updated_at timestamptz not null default now(),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_sequence_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table if not exists lead_sequence_step (
	id uuid primary key default gen_random_uuid(),
	sequence_id uuid not null references lead_sequence,
	step_order integer not null check (step_order > 0),
	delay_days integer not null check (delay_days >= 0),
	subject_template text not null check (subject_template ~ '\S' and subject_template !~ '[\r\n]'),
	body_template text not null check (body_template ~ '\S'),
	offer_label text not null check (offer_label ~ '\S'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	unique (sequence_id, step_order),
	constraint lead_sequence_step_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table if not exists lead_sequence_enrollment (
	id uuid primary key default gen_random_uuid(),
	sequence_id uuid not null references lead_sequence,
	candidate_id uuid references candidate,
	party_id uuid references party,
	owner_user_id uuid not null references app_user,
	recipient_email text not null check (
		recipient_email = lower(btrim(recipient_email)) and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
	status text not null default 'draft_batch' check (status in (
		'draft_batch', 'active', 'paused', 'completed', 'stopped_reply', 'stopped_bounce', 'stopped_dnc', 'stopped_manual')),
	approved_by_user_id uuid references app_user,
	approved_at timestamptz,
	batch_id uuid not null,
	stop_reason text,
	stopped_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_sequence_enrollment_has_prospect check (num_nonnulls(candidate_id, party_id) >= 1),
	constraint lead_sequence_enrollment_approval check ((approved_by_user_id is null) = (approved_at is null)
		and (status <> 'active' or approved_at is not null)),
	constraint lead_sequence_enrollment_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create unique index if not exists lead_sequence_enrollment_active_email
	on lead_sequence_enrollment (recipient_email) where status = 'active';
create index if not exists lead_sequence_enrollment_batch on lead_sequence_enrollment (batch_id, owner_user_id);
create index if not exists lead_sequence_enrollment_candidate on lead_sequence_enrollment (candidate_id);
create index if not exists lead_sequence_enrollment_party on lead_sequence_enrollment (party_id);
create index if not exists lead_sequence_enrollment_sequence on lead_sequence_enrollment (sequence_id);

create table if not exists lead_outreach_send (
	id uuid primary key default gen_random_uuid(),
	enrollment_id uuid not null references lead_sequence_enrollment,
	step_order integer not null check (step_order > 0),
	owner_user_id uuid not null references app_user,
	recipient_email text not null check (
		recipient_email = lower(btrim(recipient_email)) and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
	subject text not null check (subject ~ '\S' and subject !~ '[\r\n]'),
	body text not null check (body ~ '\S'),
	scheduled_for timestamptz not null,
	status text not null default 'queued' check (status in ('queued', 'dispatched', 'sent', 'failed', 'cancelled', 'bounced')),
	sent_at timestamptz,
	sent_item_id text,
	failure_reason text,
	body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	unique (enrollment_id, step_order),
	constraint lead_outreach_send_receipt check (
		(sent_at is null) = (sent_item_id is null) and (status <> 'sent' or sent_at is not null)),
	constraint lead_outreach_send_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create index if not exists lead_outreach_send_owner_schedule on lead_outreach_send (owner_user_id, scheduled_for, id);
create index if not exists lead_outreach_send_bounce on lead_outreach_send (owner_user_id, changed_at)
	where status = 'bounced';

create table if not exists lead_outreach_control (
	owner_user_id uuid primary key references app_user,
	daily_cap integer not null default 5 check (daily_cap between 0 and 15),
	paused boolean not null default false,
	allow_mx_only boolean not null default true,
	pause_reason text,
	updated_at timestamptz not null default now(),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_outreach_control_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table if not exists lead_walkin_log (
	id uuid primary key default gen_random_uuid(),
	candidate_id uuid references candidate,
	party_id uuid references party,
	owner_user_id uuid not null references app_user,
	visited_at timestamptz not null,
	staff_contact_name text,
	outcome text not null check (outcome in (
		'spoke_staff', 'met_office_mgr', 'met_doctor', 'left_materials', 'not_interested', 'wrong_address')),
	notes text,
	next_visit_on date,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_walkin_log_has_prospect check (num_nonnulls(candidate_id, party_id) >= 1),
	constraint lead_walkin_log_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create index if not exists lead_walkin_log_candidate on lead_walkin_log (candidate_id, visited_at desc);
create index if not exists lead_walkin_log_party on lead_walkin_log (party_id, visited_at desc);

do $$
declare
	table_name text;
begin
	foreach table_name in array array['lead_sequence', 'lead_sequence_step', 'lead_sequence_enrollment',
		'lead_outreach_send', 'lead_outreach_control', 'lead_walkin_log'] loop
		execute format('create or replace trigger stamp_change before insert or update on %I
			for each row execute function stamp_change()', table_name);
		execute format('create or replace trigger record_change after insert or update or delete on %I
			for each row execute function record_change(%L)', table_name,
			case when table_name = 'lead_outreach_control' then 'owner_user_id' else 'id' end);
	end loop;
end $$;

grant select on lead_radar_source, lead_radar_run, candidate_signal, candidate_email_check, lead_sequence,
	lead_sequence_step, lead_sequence_enrollment, lead_outreach_send, lead_outreach_control, lead_walkin_log
	to engine, engine_reader;
grant insert on lead_radar_run, candidate_signal, candidate_email_check, lead_sequence_enrollment,
	lead_outreach_send, lead_outreach_control, lead_walkin_log to engine;
grant update (last_run_id, last_status, last_ok_at, items_last_run) on lead_radar_source to engine;
grant update (status, provider, checked_at, mx_host, reason) on candidate_email_check to engine;
grant update (name, description, active, updated_at) on lead_sequence to engine;
grant update (delay_days, subject_template, body_template, offer_label) on lead_sequence_step to engine;
grant update (party_id, status, approved_by_user_id, approved_at, stop_reason, stopped_at) on lead_sequence_enrollment to engine;
grant update (scheduled_for, status, sent_at, sent_item_id, failure_reason) on lead_outreach_send to engine;
grant update (daily_cap, paused, allow_mx_only, pause_reason, updated_at) on lead_outreach_control to engine;

insert into lead_radar_source (id, name, adapter, enabled, cadence) values
	('nppes-weekly', 'CMS NPPES weekly provider file', 'nppes', true, 'weekly'),
	('costar-lease-csv', 'CoStar lease-event CSV', 'costar-csv', true, 'manual'),
	('pecos-quarterly', 'CMS PECOS quarterly file', 'pecos', false, 'quarterly'),
	('fl-doh-licensure', 'Florida health licensure', 'fl-doh-licensure', false, 'manual')
on conflict (id) do nothing;

do $$
declare
	previous_job text := coalesce(current_setting('engine.job', true), '');
	previous_user text := coalesce(current_setting('engine.user_id', true), '');
begin
	perform set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', '', true);
	with seeded as (
		insert into lead_sequence (slug, name, play_category, description) values
			('dental-opto-associates', 'Dental and Optometry Associates', 'associate',
				'Planning an independent dental or optometry office.'),
			('medical-aprn-associates', 'Medical and APRN Associates', 'associate',
				'Comparing first-office options for a medical practice.'),
			('practice-owner-expansion', 'Practice Owners and Second Locations', 'expansion',
				'Comparing corridors and occupancy costs for a second location.'),
			('practice-transitions', 'Practice Transitions and Exits', 'transition',
				'Preparing the lease or property for a practice handoff.'),
			('startup-practices', 'Startups and New Formations', 'startup',
				'Building an opening budget and timeline for a new practice.')
		on conflict (slug) do nothing
		returning id, slug
	)
	insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label)
	select seeded.id, touch.step_order, touch.delay_days, touch.subject, touch.body
		|| E'\n\nBest regards,\n{{partner_name}}\n\nIf you prefer no further emails, reply and I will close the loop.', touch.offer
	from seeded join (values
		('dental-opto-associates', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

Our team works with dental and optometry professionals along the Gulf Coast on their real estate plans for startups and independent offices, and we are currently working on a couple of projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help you — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('dental-opto-associates', 2, 7, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up in case an independent office is on your radar in the next year or two.

Before comparing asking rents, we are happy to walk through total rent, build-out, and equipment layout math around {{city}} so you know what a first office actually takes.

No pressure at all — everything stays strictly confidential, and we are glad to talk whenever the timing makes sense.$body$, 'Startup Budget'),
		('dental-opto-associates', 3, 18, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

Whenever you start thinking about a target opening window around {{city}}, feel free to reply anytime and we will gladly map the search and build-out timeline with you.$body$, 'Timeline Audit'),
		('medical-aprn-associates', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

Our team works with medical professionals along the Gulf Coast on their real estate plans for startups and first offices, and we are currently active on a couple of projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

Please let me know if you have a few minutes to talk soon — we would be glad to learn about your plans.$body$, 'Confidential Consult'),
		('medical-aprn-associates', 2, 8, 'Re: {{city}} market', $body${{first_name}},

Just checking back in case launching your own clinic or comparing a first suite is on your horizon.

We are glad to compare small medical suites around {{city}} on monthly occupancy cost, room layout, and parking before you ever step onto a tour.

Everything stays completely confidential — just let us know a good time to talk.$body$, 'Lease Math Review'),
		('medical-aprn-associates', 3, 20, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If an independent office or first suite ever comes up down the road around {{city}}, reply anytime and we will be glad to help.$body$, 'Timeline Audit'),
		('practice-owner-expansion', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

Our team works with healthcare practice owners along the Gulf Coast on second locations, relocations, and growth plans, including active projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property for their next office.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help {{practice_name}} — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('practice-owner-expansion', 2, 7, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up in case an additional location, renewal, or purchase is on the table for {{practice_name}}.

We can put together a quick side-by-side of owning versus leasing around {{city}} so you can weigh upfront cash and five-year occupancy cost before anything goes public.

Happy to keep it strictly confidential — just let us know whenever it is convenient to talk.$body$, 'Own-vs-Lease Model'),
		('practice-owner-expansion', 3, 21, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If {{practice_name}} ever looks at another corridor, a renewal, or buying a building around {{city}}, reply anytime and we will be glad to help.$body$, 'Site Shortlist'),
		('practice-transitions', 1, 0, 'Confidential — {{practice_name}}', $body$*Confidential*

{{first_name}},

Good to connect with you.

Our team works with healthcare practice owners along the Gulf Coast on lease strategy and property planning ahead of a transition, partnership, or exit.

We stand in a fiduciary role and do not charge our clients a fee when representing healthcare practices on their lease or real estate negotiations.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

If a future transition is anywhere on your horizon, we are glad to talk confidentially — just let us know a good time.$body$, 'Confidential Consult'),
		('practice-transitions', 2, 8, 'Re: Confidential — {{practice_name}}', $body${{first_name}},

Just checking back in case lease assignment terms, renewal options, or real estate ownership structure are coming up ahead of a handoff.

Reviewing those dates well before a buyer or landlord gets involved usually protects the most value and keeps the conversation quiet.

No rush at all — just let us know if you would like a few minutes to talk through your timeline.$body$, 'Timeline Audit'),
		('practice-transitions', 3, 22, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

Whenever you start lining up the lease or property side of a future handoff, feel free to reply anytime and we will be glad to help confidentially.$body$, 'Handoff Checklist'),
		('startup-practices', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

Our team works with healthcare professionals along the Gulf Coast on locating space and negotiating terms for startups and new practices, including active projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help with {{practice_name}} — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('startup-practices', 2, 7, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up as your plans for {{practice_name}} take shape.

We can separate rent, tenant improvement allowance, and free rent into a clean opening budget for {{city}} so you see the real cash needed before day one.

Everything stays strictly confidential — please let me know if you have a few minutes to talk soon.$body$, 'Startup Budget'),
		('startup-practices', 3, 19, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If you want to map out when to tour, sign, and build out around {{city}} for your target opening month, reply anytime and we will be glad to help.$body$, 'Timeline Audit')
	) as touch(slug, step_order, delay_days, subject, body, offer) using (slug);
	perform set_config('engine.job', previous_job, true), set_config('engine.user_id', previous_user, true);
end $$;

commit;
