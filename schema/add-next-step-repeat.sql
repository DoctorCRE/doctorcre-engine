begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table next_step
	add column if not exists repeat_cadence text,
	add column if not exists repeat_anchor_on date,
	add column if not exists repeat_predecessor_id uuid;

do $$ begin
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_repeat_shape'
	) then
		alter table next_step add constraint next_step_repeat_shape check (
			(repeat_cadence is null and repeat_anchor_on is null)
			or (repeat_cadence is not null and repeat_cadence in ('every_week', 'every_2_weeks', 'every_month', 'every_quarter', 'every_year')
				and due_on is not null and isfinite(due_on) and repeat_anchor_on is not null and isfinite(repeat_anchor_on)
				and item_title is null and call_activity_id is null));
	end if;
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_repeat_predecessor'
	) then
		alter table next_step add constraint next_step_repeat_predecessor
			foreign key (repeat_predecessor_id) references next_step;
	end if;
end $$;

-- Undo expires a successor and frees its slot while keeping its link in history.
create unique index if not exists next_step_repeat_one_successor on next_step (repeat_predecessor_id)
	where repeat_predecessor_id is not null and resolution is distinct from 'expired';

create or replace function set_next_step_repeat_anchor() returns trigger
language plpgsql as $$
declare
	prior_anchor date;
begin
	if new.repeat_cadence is null then
		new.repeat_anchor_on := null;
	elsif tg_op = 'INSERT' then
		new.repeat_anchor_on := coalesce(new.repeat_anchor_on, new.due_on);
	elsif new.due_on is distinct from old.due_on or new.repeat_cadence is distinct from old.repeat_cadence then
		if new.repeat_cadence is not distinct from old.repeat_cadence then
			select coalesce((old_value->>'repeat_anchor_on')::date, old.repeat_anchor_on) into prior_anchor
			from change where id = nullif(current_setting('engine.next_step_undo_move_version', true), '')::bigint
				and table_name = 'next_step' and record = jsonb_build_object('id', old.id)
				and action = 'update' and old_value - array['due_on', 'repeat_anchor_on'] = '{}'::jsonb
				and (old_value->>'due_on')::date = new.due_on
				and (new_value->>'due_on')::date = old.due_on;
		end if;
		new.repeat_anchor_on := coalesce(prior_anchor, new.due_on);
	end if;
	return new;
end $$;

create or replace trigger set_next_step_repeat_anchor before insert or update of due_on, repeat_cadence on next_step
	for each row execute function set_next_step_repeat_anchor();

create or replace trigger next_step_default_owner before insert on next_step
	for each row when (new.owner_party_id is null and new.repeat_predecessor_id is null) execute function next_step_default_owner();

create or replace function next_step_repeat_due(anchor_on date, after_on date, cadence text) returns date
language plpgsql immutable strict as $$
declare
	days int := case cadence when 'every_week' then 7 when 'every_2_weeks' then 14 end;
	months int := case cadence when 'every_month' then 1 when 'every_quarter' then 3 when 'every_year' then 12 end;
	elapsed_months int;
	candidate date;
begin
	if anchor_on > after_on then return anchor_on; end if;
	if days is not null then
		return anchor_on + days * ((after_on - anchor_on) / days + 1);
	end if;
	elapsed_months := ((extract(year from after_on) - extract(year from anchor_on)) * 12
		+ extract(month from after_on) - extract(month from anchor_on))::int / months * months;
	candidate := (anchor_on + make_interval(months => elapsed_months))::date;
	if candidate > after_on then return candidate; end if;
	return (anchor_on + make_interval(months => elapsed_months + months))::date;
end $$;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

revoke execute on function set_next_step_repeat_anchor(), next_step_repeat_due(date, date, text),
	complete_next_step(uuid, timestamptz, text) from public;
grant execute on function next_step_repeat_due(date, date, text), complete_next_step(uuid, timestamptz, text) to engine;
grant insert (repeat_cadence, repeat_anchor_on, repeat_predecessor_id) on next_step to engine;
grant update (repeat_cadence) on next_step to engine;

create or replace view next_partner.next_step as
	select s.call_activity_id, s.call_contact_party_id, s.call_kind, s.changed_at, s.changed_by_job,
		s.changed_by_user_id, s.changed_for_user_id, s.created_at, s.deal_id, s.done_at, s.due_on, s.hold_until,
		s.home_call_follow_up_id, s.home_step_id, s.id, s.item_bullets, s.item_title, s.owner_party_id, s.party_id,
		s.property_id, s.resolution, s.resolution_event_id, s.resolved_at, s.source_ref,
		s.status, s.what, s.call_evidence_quote, s.resolution_reason, s.repeat_cadence, s.repeat_predecessor_id
	from next_step s;

create or replace function decide_proposal() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	current_phase text;
	phase_started_at timestamptz;
	move_at timestamptz;
	today date;
	sender_name text;
	sender_address email_address;
	lead_party_id uuid;
	held_step next_step%rowtype;
begin
	if tg_op = 'INSERT' then
		if new.status <> 'pending' or new.decided_by_user_id is not null or new.decided_at is not null
			or acting_job is distinct from new.proposed_by_job then
			raise exception 'a job creates a pending proposal' using errcode = 'check_violation', constraint = 'proposal_starts_pending';
		end if;
		if new.kind = 'email_lead' and (acting_job <> 'mail_capture' or acting_user is null or not exists (
			select from candidate where id = new.candidate_id and source = 'outlook-intake' and status = 'unreviewed'
			and changed_for_user_id = acting_user and source_row->>'address' is not null
		)) then
			raise exception 'mail capture proposes an unreviewed candidate for its mailbox owner'
				using errcode = 'check_violation', constraint = 'email_lead_proposal_source';
		end if;
		if new.kind = 'workflow_step' and acting_job <> 'workflow_suggestions' then
			raise exception 'the workflow suggestions job proposes the next checklist step'
				using errcode = 'check_violation', constraint = 'workflow_step_proposal_source';
		end if;
		if new.kind = 'next_step_done' then
			perform from deal where id = new.deal_id for no key update;
			select * into held_step from next_step where id = new.next_step_id and deal_id = new.deal_id for no key update;
			new.step_seen_at := held_step.changed_at;
			if not exists (select from proposal where kind = new.kind and activity_id = new.activity_id
					and deal_id = new.deal_id and next_step_id = new.next_step_id)
				and (acting_user is null or held_step.owner_party_id is distinct from acting_user
					or held_step.status <> 'open' or held_step.item_title is not null
					or held_step.due_on is null or held_step.due_on >= (select
						(happened_at at time zone 'America/Chicago')::date from activity where id = new.activity_id)) then
				raise exception 'a hold names the sponsoring partner''s overdue open step'
					using errcode = 'check_violation', constraint = 'proposal_step_overdue';
			end if;
		end if;
		return new;
	end if;
	if old.status <> 'pending' or new.status not in ('accepted', 'dismissed') then
		raise exception 'a pending proposal is decided once' using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if acting_job is not null or acting_user is null then
		raise exception 'only a direct user decides a proposal' using errcode = 'check_violation', constraint = 'proposal_user_decides';
	end if;
	new.decided_by_user_id := acting_user;
	new.decided_at := clock_timestamp();
	if new.kind = 'next_step_done' then
		perform from deal where id = new.deal_id for update;
		perform from next_step where deal_id = new.deal_id and (status = 'open' or id = new.next_step_id)
			order by id for no key update;
		select * into held_step from next_step where id = new.next_step_id;
		if held_step.owner_party_id is distinct from acting_user then
			raise exception 'the step owner decides the hold'
				using errcode = 'check_violation', constraint = 'proposal_step_owner_decides';
		end if;
		if new.status = 'dismissed' then return new; end if;
		if held_step.status <> 'open' or held_step.changed_at is distinct from new.step_seen_at then
			raise exception 'the held step has changed'
				using errcode = 'check_violation', constraint = 'proposal_step_changed';
		end if;
		new.keeps_deal_date := new.activity_kind in ('call', 'meeting') and new.next_step_id = (
			select id from next_step where deal_id = new.deal_id and status = 'open' and item_title is null
			order by created_at desc, id desc limit 1);
		perform complete_next_step(new.next_step_id, new.decided_at, null);
		return new;
	end if;
	if new.kind = 'email_lead' then
		if acting_user is distinct from old.changed_for_user_id then
			raise exception 'the mailbox owner decides the email lead'
				using errcode = 'check_violation', constraint = 'email_lead_owner_decides';
		end if;
		select name, source_row->>'address' into sender_name, sender_address from candidate
			where id = new.candidate_id and status = 'unreviewed' for update;
		if not found then
			raise exception 'the email lead candidate is already reviewed'
				using errcode = 'check_violation', constraint = 'email_lead_candidate_pending';
		end if;
		if new.status = 'dismissed' then
			update candidate set status = 'declined', reason = coalesce(new.dismiss_reason, 'Dismissed by mailbox owner')
			where id = new.candidate_id;
		else
			perform pg_advisory_xact_lock(hashtextextended(sender_address, 0));
			if exists (select from party_email where address = sender_address) then
				raise exception 'a contact already has the sender address'
					using errcode = 'check_violation', constraint = 'email_lead_sender_known';
			end if;
			insert into party (kind, name, how_found) values ('person', sender_name, 'inbound') returning id into lead_party_id;
			insert into party_email (party_id, address, label, is_primary) values (lead_party_id, sender_address, 'work', true);
			insert into party_role (party_id, role, stage, owner_user_id) values (lead_party_id, 'lead', 'new', acting_user);
			update candidate set status = 'promoted', promoted_party_id = lead_party_id where id = new.candidate_id;
		end if;
		return new;
	end if;
	if new.status = 'dismissed' then return new; end if;
	case new.kind
	when 'log_call' then
		if exists (select from activity where id = new.activity_id and changed_by_job = 'old_system'
			and changed_by_user_id is null and changed_for_user_id is null) then
			insert into activity (id, kind, happened_at, summary)
			select new.id, 'note', happened_at, new.what from activity where id = new.activity_id;
			insert into activity_about (activity_id, deal_id, party_id)
			values (new.id, new.deal_id, new.party_id);
		else
			update activity set summary = case when summary is null or summary = '' then new.what
				else summary || E'\n\n' || new.what end
			where id = new.activity_id;
		end if;
	when 'next_step', 'workflow_step' then
		new.merged_step_id := nullif(current_setting('engine.proposal_merged_step', true), '')::uuid;
		if new.merged_step_id is not null then return new; end if;
		-- The decision can override the step owner without changing the suggestion.
		insert into next_step (id, what, owner_party_id, due_on, deal_id, party_id, property_id,
			call_activity_id, call_evidence_quote)
		values (new.id, new.what, coalesce(nullif(current_setting('engine.proposal_step_owner', true), '')::uuid, new.owner_party_id),
			new.due_on, new.deal_id, new.party_id, new.property_id,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.activity_id end,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.evidence end);
	when 'phase_move' then
		-- Two acceptances cannot both pass the stale-phase check.
		perform from deal where id = new.deal_id for update;
		select phase, happened_at into current_phase, phase_started_at
			from deal_phase_change where deal_id = new.deal_id order by happened_at desc limit 1;
		if current_phase is distinct from new.from_phase then
			raise exception 'the deal has moved' using errcode = 'check_violation', constraint = 'proposal_current_phase';
		end if;
		move_at := new.decided_at;
		if new.phase_on is not null then
			today := (move_at at time zone 'America/Chicago')::date;
			if new.phase_on > today or new.phase_on < (phase_started_at at time zone 'America/Chicago')::date then
				raise exception 'phase date falls outside the current phase'
					using errcode = 'check_violation', constraint = 'proposal_phase_date';
			end if;
			move_at := greatest(phase_started_at + interval '1 microsecond',
				case when new.phase_on = today then move_at
					else new.phase_on::timestamp at time zone 'America/Chicago' end);
		end if;
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values (new.deal_id, move_at, new.to_phase, new.reason);
	when 'file_to_deal', 'possible_new_deal' then
		new.filed_deal_id := coalesce(new.filed_deal_id, new.deal_id);
		perform from deal where id = new.filed_deal_id for update;
		select phase into current_phase from deal_phase_change where deal_id = new.filed_deal_id order by happened_at desc limit 1;
		if new.filed_deal_id is null or current_phase in ('closed', 'dead') then
			raise exception 'filing needs an open deal' using errcode = 'check_violation', constraint = 'proposal_filing_open_deal';
		end if;
		if new.filing_reason is null and deal_filing_reason(new.activity_id, new.filed_deal_id) is not null then
			raise exception 'a corrected filing needs a reason' using errcode = 'check_violation', constraint = 'proposal_filing_reason';
		end if;
		delete from activity_about where activity_id = new.activity_id and deal_id <> new.filed_deal_id;
		insert into activity_about (activity_id, deal_id) values (new.activity_id, new.filed_deal_id) on conflict do nothing;
	when 'new_lead' then
		update party set how_found = new.how_found, how_found_detail = null where id = new.party_id
			and (how_found is null or (how_found = 'not_recorded' and new.how_found <> 'not_recorded'));
		insert into party_role (party_id, role, stage) values (new.party_id, 'lead', new.to_stage);
	when 'lead_stage_move' then
		insert into lead_stage_move (id, party_id, from_stage, to_stage, activity_id, evidence_ref, strength, reason)
		values (new.id, new.party_id, new.from_stage, new.to_stage, new.activity_id, new.evidence, new.strength, new.reason);
	end case;
	return new;
end $$;

commit;
