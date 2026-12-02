-- Keep this migration in step with next.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table proposal
	add column if not exists ball_user_id uuid,
	add column if not exists routing_revision integer not null default 0 check (routing_revision >= 0),
	add column if not exists ball_is_account_partner boolean generated always as (true) stored;
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'proposal'::regclass and conname = 'proposal_ball_partner') then
		alter table proposal add constraint proposal_ball_partner
			foreign key (ball_user_id, ball_is_account_partner) references app_user (id, is_account_partner);
	end if;
end $$;
create index if not exists proposal_ball_user on proposal (ball_user_id) where ball_user_id is not null;

create or replace view next_partner.proposal as
	select p.activity_id, p.activity_kind, p.call_deal_id, p.candidate_id, p.changed_at, p.changed_by_job,
		p.changed_by_user_id, p.changed_for_user_id, p.created_at, p.deal_id, p.decided_at, p.decided_by_user_id,
		p.due_on, p.due_source, p.filed_deal_id, p.filed_vendor_id, p.filing_reason,
		p.filing_scope, p.from_phase, p.from_stage, p.held_deal_id, p.how_found, p.id, p.keeps_deal_date, p.kind,
		p.lead_role, p.merged_step_id, p.next_step_id, p.owner_party_id, p.party_id, p.phase_on, p.phase_stated,
		p.property_id, p.proposed_by_job, p.status, p.step_seen_at, p.strength, p.superseded_reason, p.to_phase,
		p.to_stage, p.evidence, p.reason, p.dismiss_reason, p.what, p.ball_user_id, p.routing_revision
	from next.proposal p;

-- Mail stays in its recorded mailboxes. An imported source without mailbox rows
-- uses the same shared scope as the Home review.
create or replace function proposal_partner_can_route(proposal_kind text, source_id uuid, partner_id uuid) returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select exists (select from app_user where id = partner_id and is_account_partner)
		and proposal_kind not in ('email_lead', 'next_step_done', 'log_call', 'workflow_step')
		and (not exists (select from email_mailbox where activity_id = source_id)
			or exists (select from email_mailbox where activity_id = source_id and user_id = partner_id));
$$;

create or replace function proposal_ball_holder(proposal_kind text, deal_id uuid, source_id uuid, handoff_user_id uuid,
	assigned_user_id uuid default null, legacy_call_user_id uuid default null) returns uuid
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(
		case when proposal_partner_can_route(proposal_kind, source_id, handoff_user_id) then handoff_user_id end,
		(select id from app_user where proposal_kind = 'next_step' and id = assigned_user_id and is_account_partner),
		(select partner.id
			from app_user partner
			left join deal d on d.id = proposal_ball_holder.deal_id
			left join activity source on source.id = source_id and source.kind = 'call'
			left join (
				select array_agg(distinct u.id) as partners
				from email_recipient r
				join party_email e on e.address = r.address
				join app_user u on u.id = e.party_id and u.is_account_partner
				where r.activity_id = source_id and r.kind = 'to'
			) addressed on true
			where proposal_partner_can_route(proposal_kind, source_id, partner.id)
			order by (source.id is not null and partner.id = coalesce(source.call_owner_user_id, legacy_call_user_id)) desc nulls last,
				(partner.id = d.owner_user_id) desc nulls last,
				(cardinality(addressed.partners) = 1 and partner.id = addressed.partners[1]) desc nulls last,
				partner.id
			limit 1));
$$;

create or replace function stamp_proposal_handoff() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.ball_user_id is not null or new.routing_revision <> 0 then
			raise check_violation using constraint = 'proposal_handoff';
		end if;
		return new;
	end if;
	if new.ball_user_id is not distinct from old.ball_user_id then return new; end if;
	if old.status <> 'pending' or new.status <> 'pending'
		or knowledge_partner() is distinct from proposal_ball_holder(
			old.kind, old.deal_id, old.activity_id, old.ball_user_id, old.owner_party_id,
			case when old.proposed_by_job = 'old_system' then old.changed_for_user_id end)
		or proposal_partner_can_route(old.kind, old.activity_id, new.ball_user_id) is not true
		or new.ball_user_id = knowledge_partner() then
		raise check_violation using constraint = 'proposal_handoff';
	end if;
	new.routing_revision := old.routing_revision + 1;
	return new;
end $$;

create or replace trigger proposal_handoff before insert or update of ball_user_id on proposal
	for each row execute function stamp_proposal_handoff();

alter table partner_ask
	add column if not exists proposal_id uuid references proposal on delete cascade,
	add column if not exists cleared_at timestamptz,
	drop constraint partner_ask_source,
	drop constraint if exists partner_ask_clear_linked,
	add constraint partner_ask_source check (
		(num_nonnulls(note_id, step_id) = 1 or (note_id is null and step_id is null and proposal_id is not null))
		and (step_id is null) = (assignment_change_id is null)),
	add constraint partner_ask_clear_linked check (cleared_at is null or proposal_id is not null);
create index if not exists partner_ask_proposal on partner_ask (proposal_id) where proposal_id is not null;

create or replace function guard_partner_ask_proposal() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	perform from proposal p where p.id = new.proposal_id and p.status = 'pending'
		and (new.note_id is not null or new.step_id is not null or p.deal_id = new.deal_id)
		for share;
	if not found then
		raise check_violation using constraint = 'partner_ask_pending_proposal';
	end if;
	return new;
end $$;

create or replace trigger partner_ask_pending_proposal before insert or update of proposal_id on partner_ask
	for each row when (new.proposal_id is not null)
	execute function guard_partner_ask_proposal();

create or replace function clear_proposal_asks() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update partner_ask set cleared_at = clock_timestamp()
	where proposal_id = new.id and cleared_at is null
		and (new.status <> 'pending' or recipient_id <> new.ball_user_id);
	return null;
end $$;

create or replace trigger clear_proposal_asks after update of status, ball_user_id on proposal
	for each row when (old.status = 'pending'
		and (new.status <> 'pending' or old.ball_user_id is distinct from new.ball_user_id))
	execute function clear_proposal_asks();

revoke execute on function proposal_ball_holder(text, uuid, uuid, uuid, uuid, uuid),
	stamp_proposal_handoff(), guard_partner_ask_proposal(), clear_proposal_asks() from public;
grant execute on function proposal_partner_can_route(text, uuid, uuid), proposal_ball_holder(text, uuid, uuid, uuid, uuid, uuid) to engine, engine_reader;
grant update (ball_user_id) on proposal to engine;
grant insert (proposal_id) on partner_ask to engine;

commit;
