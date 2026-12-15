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

create or replace function check_opportunity_review_source() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
begin
	if new.review_kind = 'trial' and not exists (
		select from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		where s.id = new.activity_id and s.status = 'sent' and s.sent_item_id is not null
			and coalesce(c.promoted_party_id, e.party_id) = new.party_id
	) or new.review_kind = 'qualification' and not exists (
		select from activity a join activity_about link on link.activity_id = a.id
		where a.id = new.activity_id and link.party_id = new.party_id
			and (a.kind = 'meeting' or (a.kind = 'call' and a.reached)
				or (a.kind = 'email' and a.from_party_id = link.party_id and not exists (
					select from app_user u where u.is_account_partner and not exists (
						select from email_mailbox box where box.activity_id = a.id and box.user_id = u.id))))
	) then
		raise exception 'ineligible opportunity review source'
			using errcode = 'check_violation', constraint = 'opportunity_review_source';
	end if;
	return new;
end $$;

revoke all on function check_opportunity_review_source() from public;
drop trigger if exists opportunity_review_source on lead_opportunity_review;
create trigger opportunity_review_source before insert or update on lead_opportunity_review
	for each row execute function check_opportunity_review_source();

create index if not exists lead_opportunity_review_party on lead_opportunity_review (party_id);
comment on table lead_opportunity_review is 'A partner-reviewed qualification or trial classification of one recorded activity.';

create or replace function opportunity_review_source_accessible(source_id uuid) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select exists (
		select from activity a where a.id = source_id and
			(a.kind <> 'email' or exists (
				select from email_mailbox box where box.activity_id = a.id
					and box.user_id = next.knowledge_partner()
			))
	)
$$;

revoke all on function opportunity_review_source_accessible(uuid) from public;
grant execute on function opportunity_review_source_accessible(uuid) to engine, engine_reader;

alter table lead_opportunity_review enable row level security;
drop policy if exists opportunity_review_read on lead_opportunity_review;
create policy opportunity_review_read on lead_opportunity_review for select to engine, engine_reader
	using (next.knowledge_partner() is not null and
		(review_kind = 'trial' or next.opportunity_review_source_accessible(qualification_activity_id)));
drop policy if exists opportunity_review_add on lead_opportunity_review;
create policy opportunity_review_add on lead_opportunity_review for insert to engine
	with check (reviewer_id = next.knowledge_partner());
grant select on lead_opportunity_review to engine, engine_reader;
grant insert (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason, arm, timing)
	on lead_opportunity_review to engine;

reset search_path;
