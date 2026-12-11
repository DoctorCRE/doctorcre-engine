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
		|| E'\n\n{{partner_name}}\n\nIf you prefer no further emails, reply and I will close the loop.', touch.offer
	from seeded join (values
		('dental-opto-associates', 1, 0, 'Planning an office in {{city}}', $body$Hi {{first_name}},

If an independent office is on your horizon, I can put together a startup budget that separates rent, build-out, and equipment. Would a short outline for {{city}} help?$body$, 'Startup Budget'),
		('dental-opto-associates', 2, 7, 'An office build-out question', $body$Hi {{first_name}},

Before comparing asking rents, it helps to price the plumbing, power, and equipment layout each space needs. I can walk through two example layouts so you can compare the total cost.$body$, 'Build-Out Comparison'),
		('dental-opto-associates', 3, 18, 'An opening timeline for {{city}}', $body$Hi {{first_name}},

If you have a target opening month, I can work backward through site selection, lease review, and build-out to see when the search should start.$body$, 'Timeline Audit'),
		('medical-aprn-associates', 1, 0, 'First office options in {{city}}', $body$Hi {{first_name}},

If you are weighing a first office, I can compare a small medical suite and a shared suite on monthly cost and room layout. Would that help you set a budget?$body$, 'Lease Math Review'),
		('medical-aprn-associates', 2, 8, 'What a medical suite needs', $body$Hi {{first_name}},

I can send a short checklist for exam rooms, accessible entrances, and parking. It is useful to have those requirements in hand before a tour.$body$, 'Tour Checklist'),
		('medical-aprn-associates', 3, 20, 'Working backward from opening day', $body$Hi {{first_name}},

If your plans are taking shape, I can map the lease, permitting, and improvement dates against the month you want to open.$body$, 'Timeline Audit'),
		('practice-owner-expansion', 1, 0, 'Comparing second-office locations', $body$Hi {{first_name}},

If a second location is on the table for {{practice_name}}, I can compare two {{city}} corridors on drive times, parking, and occupancy costs. Is that a comparison you would use?$body$, 'Corridor Comparison'),
		('practice-owner-expansion', 2, 7, 'Own or lease the next office', $body$Hi {{first_name}},

I can model the cash needed up front and the five-year occupancy cost for owning versus leasing a second office. A target suite size is enough to start.$body$, 'Own-vs-Lease Model'),
		('practice-owner-expansion', 3, 21, 'A second-office shortlist', $body$Hi {{first_name}},

If you have a preferred area around {{city}}, I can outline the tradeoffs among existing medical suites, conversions, and new construction.$body$, 'Site Shortlist'),
		('practice-transitions', 1, 0, 'Lease questions before a handoff', $body$Hi {{first_name}},

If a practice handoff is on your horizon, I can help identify which lease dates, assignment terms, and landlord approvals belong on your timeline. Would a short review help?$body$, 'Timeline Audit'),
		('practice-transitions', 2, 8, 'The property in a practice transition', $body$Hi {{first_name}},

If the practice and property have separate ownership plans, I can compare the occupancy costs a buyer would see under a lease or a purchase.$body$, 'Own-vs-Lease Model'),
		('practice-transitions', 3, 22, 'A checklist for the real estate handoff', $body$Hi {{first_name}},

I can send a short list of the lease documents and property questions a buyer will likely ask, so you can gather them before discussions begin.$body$, 'Handoff Checklist'),
		('startup-practices', 1, 0, 'An opening budget for {{practice_name}}', $body$Hi {{first_name}},

If you are setting up a practice in {{city}}, I can help estimate what a first suite will cost before and after you open. Would a simple budget with rent and build-out on separate lines help?$body$, 'Startup Budget'),
		('startup-practices', 2, 7, 'Comparing build-out terms', $body$Hi {{first_name}},

A landlord allowance and free rent affect different parts of the opening budget. I can show how both change the cash you need before opening.$body$, 'Lease Math Review'),
		('startup-practices', 3, 19, 'When to start the site search', $body$Hi {{first_name}},

With a target opening month, I can estimate when you need to tour, sign a lease, and begin work on the space.$body$, 'Timeline Audit')
	) as touch(slug, step_order, delay_days, subject, body, offer) using (slug);
	perform set_config('engine.job', previous_job, true), set_config('engine.user_id', previous_user, true);
end $$;

commit;
