begin;
set local search_path = next, pg_temp;
set local engine.job = 'doc_work';
set local engine.user_id = '';

alter table doc_event drop constraint doc_event_kind_check,
	add constraint doc_event_kind_check check (kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered', 'email_filed',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
	'outreach_followup_draft'
)) not valid;
alter table doc_preference_signal drop constraint doc_preference_signal_job_kind_check,
	add constraint doc_preference_signal_job_kind_check check (job_kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered', 'email_filed',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
	'outreach_followup_draft'
)) not valid;

alter table proposal drop constraint proposal_decision_whole,
	add constraint proposal_decision_whole check (
		(status = 'pending' and decided_by_user_id is null and decided_at is null)
		or (status in ('accepted', 'dismissed') and decided_by_user_id is not null and decided_at is not null)
		or (status = 'superseded' and decided_at is not null and kind in ('file_to_deal', 'possible_new_deal'))
		or (status = 'withdrawn' and ((kind = 'workflow_step' and todo_key is not null)
			or (kind = 'next_step' and activity_kind = 'email' and deal_id is not null))
			and decided_by_user_id is null and decided_at is not null)) not valid;

create or replace function supersede_filing() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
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
	if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and acting_job in ('doc_work', 'mail_capture')
		and new.kind = 'file_to_deal' and exists (select from activity_about f
			where f.activity_id = new.activity_id and f.deal_id is not null) then
		new.superseded_reason := 'Filed to deal';
	elsif tg_op = 'UPDATE' and pg_trigger_depth() = 2 and acting_job is null
		and current_setting('engine.attention_holder_settlement', true) is distinct from 'on'
		and new.kind = 'file_to_deal' and not answered and old.proposed_by_job = 'mail_capture'
		and old.ball_user_id = knowledge_partner() and proposal_partner_can_route(old, acting_user)
		and exists (
			select from activity_about f join change c on c.table_name = 'activity_about' and c.action = 'insert'
				and c.record = jsonb_build_object('activity_id', f.activity_id, 'deal_id', f.deal_id,
					'party_id', null, 'property_id', null, 'created_at', f.created_at)
			where f.activity_id = new.activity_id and f.deal_id <> new.deal_id
				and c.changed_by_user_id = acting_user and c.saved_in = pg_current_xact_id()
		) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filed to deal';
	elsif tg_op = 'UPDATE' and acting_job is null and acting_user is not null and exists (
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

create or replace function settle_filed_requests() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := knowledge_partner();
begin
	if pg_trigger_depth() > 1 and nullif(current_setting('engine.job', true), '') is null then return null; end if;
	if current_setting('engine.job', true) in ('mail_capture', 'doc_work') then
		actor := coalesce(nullif(current_setting('engine.user_id', true), '')::uuid,
			(select owner_user_id from deal where id = new.deal_id));
	end if;
	if actor is not null and exists (
		select from email e where e.activity_id = new.activity_id
			and not exists (select from party_email pe join app_user u on u.id = pe.party_id
				where pe.address = e.sender and u.is_account_partner)
			and not exists (select from activity_about a where a.activity_id = e.activity_id and a.deal_id <> new.deal_id)
	) then
		update proposal p set status = 'superseded'
		where p.activity_id = new.activity_id and p.status = 'pending' and p.kind = 'file_to_deal'
			and p.deal_id <> new.deal_id and p.proposed_by_job = 'mail_capture'
			and p.ball_user_id = actor and proposal_partner_can_route(p, actor);
	end if;
	update proposal p set status = 'superseded'
	where p.activity_id = new.activity_id and p.status = 'pending'
		and (p.kind = 'file_to_deal' and p.deal_id = new.deal_id
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal'
				and p.created_at <= new.created_at);
	return null;
end $$;

create or replace function withdraw_workflow_suggestion() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' and old.status = 'pending' and old.kind = 'next_step'
		and (pg_trigger_depth() > 1 or current_user = (select pg_get_userbyid(relowner) from pg_class where oid = tg_relid)) then
		new.decided_at := clock_timestamp();
		new.withdrawn_reason := 'Replaced by a newer suggestion';
		return new;
	end if;
	if tg_op <> 'UPDATE' or old.status <> 'pending' or old.kind <> 'workflow_step' or old.todo_key is null
		or current_setting('engine.job', true) is distinct from 'workflow_suggestions'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise exception 'Only the workflow suggestions job can withdraw a pending keyed suggestion'
			using errcode = 'check_violation', constraint = 'proposal_withdrawal_actor';
	end if;
	new.decided_at := clock_timestamp();
	new.withdrawn_reason := coalesce(new.withdrawn_reason, 'To-do is no longer eligible for this deal');
	return new;
end $$;

revoke execute on function withdraw_workflow_suggestion(), supersede_filing(), settle_filed_requests() from public;

with ranked as (
	select p.id, row_number() over (
		partition by p.deal_id, e.conversation_id, case when e.conversation_id is null then p.activity_id end
		order by a.happened_at desc, p.created_at desc, p.id desc
	) as position
	from proposal p join email e using (activity_id) join activity a on a.id = p.activity_id
	where p.status = 'pending' and p.kind = 'next_step' and p.activity_kind = 'email' and p.deal_id is not null
)
update proposal p set status = 'withdrawn' from ranked r where r.id = p.id and r.position > 1;

create or replace function replace_pending_step() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	thread text;
	prior uuid;
begin
	select conversation_id into thread from email where activity_id = new.activity_id;
	perform pg_advisory_xact_lock(hashtextextended('step:' || new.deal_id || ':' || coalesce(thread, new.activity_id::text), 0));

	-- A retry conflicts with the original payload even after a decision. Leave its successor alone.
	if exists (select from proposal p where p.kind = new.kind and p.activity_id = new.activity_id
		and p.deal_id = new.deal_id and (p.what, p.owner_party_id, p.due_on)
			is not distinct from (new.what, new.owner_party_id, new.due_on)) then
		return new;
	end if;
	select p.id into prior from proposal p join email e using (activity_id)
	where p.deal_id = new.deal_id and p.status = 'pending' and p.kind = 'next_step' and p.activity_kind = 'email'
		and (p.activity_id = new.activity_id or e.conversation_id = thread)
	for update of p;
	if prior is not null then
		if exists (select from proposal p join activity a on a.id = p.activity_id
			where p.id = prior and a.happened_at > (select happened_at from activity where id = new.activity_id)) then
			return null;
		end if;
		update proposal set status = 'withdrawn' where id = prior;
	end if;
	return new;
end $$;
revoke execute on function replace_pending_step() from public;
create or replace trigger replace_pending_step before insert on proposal
	for each row when (new.kind = 'next_step' and new.activity_kind = 'email' and new.deal_id is not null)
	execute function replace_pending_step();

commit;

alter table next.doc_event validate constraint doc_event_kind_check;
alter table next.doc_preference_signal validate constraint doc_preference_signal_job_kind_check;
alter table next.proposal validate constraint proposal_decision_whole;

create unique index concurrently if not exists proposal_one_pending_email_step on next.proposal (deal_id, activity_id)
	where status = 'pending' and kind = 'next_step' and activity_kind = 'email' and deal_id is not null;
