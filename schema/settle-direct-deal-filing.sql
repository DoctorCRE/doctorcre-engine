-- Filing an email to a deal settles the filing requests it answers (#3081). Existing rows are left as they are.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table proposal
	drop constraint if exists proposal_superseded_reason,
	add constraint proposal_superseded_reason check ((case when status = 'superseded' then
		superseded_reason = 'Filed to deal'
		or superseded_reason = case when decided_by_user_id is null then 'Moved to Leads' else 'Filing decided' end
		else superseded_reason is null end) is true) not valid;

create or replace function supersede_filing() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	answered boolean := new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at >= new.created_at);
begin
	if new.kind not in ('file_to_deal', 'possible_new_deal')
		or (tg_op = 'UPDATE' and old.status <> 'pending') or (tg_op = 'INSERT' and not answered) then
		raise exception 'only a pending filing can be superseded'
			using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if tg_op = 'UPDATE' and acting_job is null and acting_user is not null and exists (
		select from proposal p where p.activity_id = new.activity_id
			and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed')
			and p.decided_by_user_id = acting_user
	) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filing decided';
	elsif tg_op = 'UPDATE' and acting_job = 'mail_capture'
		and exists (select from lead_email_source where activity_id = new.activity_id) then
		new.superseded_reason := 'Moved to Leads';
	elsif answered then
		new.decided_by_user_id := case when acting_job is null then acting_user end;
		new.superseded_reason := 'Filed to deal';
	else
		raise exception 'the email needs a filing decision or a lead link'
			using errcode = 'check_violation', constraint = 'proposal_filing_supersede';
	end if;
	new.decided_at := clock_timestamp();
	return new;
end $$;

-- A request the email's deal filing already answers is saved settled. A question asked after the filing is a correction.
create or replace function settle_answered_request() returns trigger
language plpgsql as $$
begin
	if new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at > new.created_at) then
		new.status := 'superseded';
	end if;
	return new;
end $$;

-- Named to run after decide_proposal checks the new request and before supersede_filing settles it.
create or replace trigger settle_answered_request before insert on proposal
	for each row when (new.status = 'pending' and new.kind in ('file_to_deal', 'possible_new_deal'))
	execute function settle_answered_request();

-- The Engine's writers take the email lock before anything else. A link another trigger writes, such as Doc's
-- Sent copy, takes it here, before its deal reference is checked, so it queues behind a decision on that deal.
create or replace function lock_filed_email() returns trigger
language plpgsql as $$
begin
	if pg_trigger_depth() > 1 then
		perform pg_advisory_xact_lock(hashtextextended('email ' || coalesce(e.message_id, e.activity_id::text), 0))
		from email e where e.activity_id = new.activity_id;
	end if;
	return new;
end $$;

create or replace trigger lock_filed_email before insert on activity_about
	for each row when (new.deal_id is not null) execute function lock_filed_email();

-- A partner's filing decision writes its link from its own trigger and settles the other requests once it is saved.
create or replace function settle_filed_requests() returns trigger
language plpgsql as $$
begin
	if pg_trigger_depth() > 1 and nullif(current_setting('engine.job', true), '') is null then return null; end if;
	update proposal p set status = 'superseded'
	where p.activity_id = new.activity_id and p.status = 'pending'
		and (p.kind = 'file_to_deal' and p.deal_id = new.deal_id
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal'
				and p.created_at <= new.created_at);
	return null;
end $$;

create or replace trigger settle_filed_requests after insert on activity_about
	for each row when (new.deal_id is not null) execute function settle_filed_requests();

commit;

alter table next.proposal validate constraint proposal_superseded_reason;
