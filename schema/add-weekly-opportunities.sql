set search_path = next, pg_temp;

create table if not exists lead_opportunity_review (
	activity_id uuid not null,
	review_kind text not null check (review_kind in ('qualification', 'trial')),
	party_id uuid not null references party,
	reviewer_id uuid not null,
	reviewer_is_partner boolean generated always as (true) stored,
	reviewed_at timestamptz not null default statement_timestamp(),
	evidence_on date not null check (isfinite(evidence_on)),
	reason text check (reason ~ '\S'),
	arm text check (arm in ('Consultation', 'Startup budget', 'Own-versus-lease model',
		'Lease timeline audit', 'Second-location comparison', 'Handoff checklist',
		'Relocation market brief', 'Opening timeline and budget', 'Lease math review')),
	timing text check (timing in ('confirmed', 'possible', 'unknown')),
	qualification_activity_id uuid generated always as (
		case when review_kind = 'qualification' then activity_id end
	) stored references activity,
	delivered_send_id uuid generated always as (
		case when review_kind = 'trial' then activity_id end
	) stored references lead_outreach_send,
	primary key (activity_id, review_kind),
	foreign key (reviewer_id, reviewer_is_partner) references app_user (id, is_account_partner),
	constraint lead_opportunity_review_classification check (
		(review_kind = 'qualification' and reason is not null and arm is null and timing is null)
		or (review_kind = 'trial' and reason is null and arm is not null and timing is not null))
);

create index if not exists lead_opportunity_review_party on lead_opportunity_review (party_id);
comment on table lead_opportunity_review is 'A partner-reviewed qualification or trial classification of one recorded activity.';

alter table lead_opportunity_review enable row level security;
drop policy if exists opportunity_review_read on lead_opportunity_review;
create policy opportunity_review_read on lead_opportunity_review for select to engine, engine_reader
	using (next.knowledge_partner() is not null);
drop policy if exists opportunity_review_add on lead_opportunity_review;
create policy opportunity_review_add on lead_opportunity_review for insert to engine
	with check (reviewer_id = next.knowledge_partner());
grant select on lead_opportunity_review to engine, engine_reader;
grant insert (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason, arm, timing)
	on lead_opportunity_review to engine;

reset search_path;
