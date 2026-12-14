begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A filed message can report two distinct rounds. Keep the original quote inside mailbox scope.
create table if not exists deal_mail_change (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references deal,
	activity_id uuid not null references email,
	kind text not null check (kind in ('offer', 'tour')),
	evidence text not null check (length(evidence) between 10 and 2000),
	report jsonb not null check (jsonb_typeof(report) = 'object'),
	report_hash text not null check (report_hash ~ '^[0-9a-f]{64}$'),
	original jsonb check (jsonb_typeof(original) = 'object'),
	decision text not null check (decision in ('pending', 'filed', 'duplicate', 'dismiss', 'round', 'replace', 'separate')),
	offer_id uuid,
	tour_plan_id uuid references tour_plan,
	decided_at timestamptz,
	decided_by uuid references app_user,
	unique (deal_id, activity_id, kind, report_hash),
	foreign key (offer_id, deal_id) references offer (id, deal_id),
	check (num_nonnulls(decided_at, decided_by) =
		case when decision in ('pending', 'filed', 'duplicate') then 0 else 2 end),
	check (case when kind = 'offer' then tour_plan_id is null and decision not in ('replace', 'separate')
		else offer_id is null and decision <> 'round' end),
	check (num_nonnulls(offer_id, tour_plan_id) = case when decision in ('pending', 'dismiss') then 0 else 1 end)
);

create index if not exists deal_mail_change_pending on deal_mail_change (deal_id, created_at) where decision = 'pending';
alter table deal_mail_change enable row level security;
drop policy if exists mail_capture_reports on deal_mail_change;
create policy mail_capture_reports on deal_mail_change for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture' and decision in ('pending', 'filed', 'duplicate')
);
drop policy if exists mail_capture_read on deal_mail_change;
create policy mail_capture_read on deal_mail_change for select to engine using (
	current_setting('engine.job', true) = 'mail_capture'
);
drop policy if exists review_filed_mail on deal_mail_change;
create policy review_filed_mail on deal_mail_change to engine, engine_reader using (
	exists (select from email_mailbox m join activity_about a on a.activity_id = m.activity_id
		where m.activity_id = deal_mail_change.activity_id and a.deal_id = deal_mail_change.deal_id
			and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
) with check (
	decided_by = nullif(current_setting('engine.user_id', true), '')::uuid
	and decision in ('round', 'replace', 'separate', 'dismiss')
);

grant select on deal_mail_change to engine, engine_reader;
grant insert (deal_id, activity_id, kind, evidence, report, report_hash, original, decision, offer_id, tour_plan_id)
	on deal_mail_change to engine;
grant update (decision, decided_by, decided_at, offer_id, tour_plan_id) on deal_mail_change to engine;

commit;
