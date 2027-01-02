begin;
set local search_path = next, pg_temp;
set local engine.job = 'lead_stage';
set local engine.user_id = '';

create or replace function apply_lead_stage_move() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.changed_by_job is not null and (new.strength = 'weak' or (new.to_stage = 'archived' and not exists (
		select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = new.party_id and dp.role = 'client'
			and ((ds.cohort = 'open' and not ds.parked) or ds.cohort = 'closed_won')
			and new.evidence_ref = 'deal:' || dp.deal_id
	))) then
		raise exception 'weak evidence and archiving without a client deal wait for a direct user'
			using errcode = 'check_violation', constraint = 'lead_stage_move_needs_user';
	end if;
	if new.changed_by_job is not null and new.changed_for_user_id is null and new.to_stage <> 'archived' and not (
		new.from_stage = 'new' and new.to_stage = 'qualified'
		or new.from_stage = 'qualified' and new.to_stage = 'outreach_active'
		or new.from_stage = 'outreach_active' and new.to_stage = 'engaged'
		or new.from_stage = 'engaged' and new.to_stage in ('nurture', 'opportunity')) then
		raise exception 'a job follows the lead funnel'
			using errcode = 'check_violation', constraint = 'lead_stage_move_job_funnel';
	end if;
	-- The conditional update holds the lead, so a stale proposal cannot overwrite another move.
	update party_role set stage = new.to_stage
	where party_id = new.party_id and role = 'lead' and stage = new.from_stage;
	if not found then
		raise exception 'the lead has moved since this evidence was proposed'
			using errcode = 'check_violation', constraint = 'lead_stage_move_current_stage';
	end if;
	return null;
end $$;

create or replace function active_lead_on_deal(wanted uuid) returns uuid
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select dp.party_id
	from deal_party dp join party_role r using (party_id)
	where dp.deal_id = wanted and dp.role = 'client' and r.role = 'lead' and r.stage is distinct from 'archived'
$$;
revoke execute on function active_lead_on_deal(uuid) from public;

create or replace function graduate_client_lead() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	client_id uuid;
begin
	if tg_table_name = 'deal_phase_change' then
		client_id := active_lead_on_deal(new.deal_id);
	elsif tg_table_name = 'deal' then
		client_id := active_lead_on_deal(new.id);
	else
		client_id := new.party_id;
	end if;

	insert into lead_stage_move (party_id, from_stage, to_stage, strength, evidence_ref, reason)
	select r.party_id, r.stage, 'archived', 'strong', 'deal:' || dp.deal_id, 'Client on an open or won deal'
	from party_role r join deal_party dp using (party_id) join deal_state ds using (deal_id)
	where r.party_id = client_id and r.role = 'lead' and r.stage is distinct from 'archived'
		and dp.role = 'client' and ((ds.cohort = 'open' and not ds.parked) or ds.cohort = 'closed_won')
	order by dp.deal_id limit 1 for no key update of r;
	return null;
end $$;
revoke execute on function graduate_client_lead() from public;

grant execute on function active_lead_on_deal(uuid) to engine;

drop trigger if exists graduate_client_lead on deal_party;
drop trigger if exists graduate_client_lead on deal_phase_change;
drop trigger if exists graduate_client_lead on deal;
drop trigger if exists graduate_client_lead on party_role;
-- The client can be linked before a lost phase or an imported outcome in the same transaction.
create constraint trigger graduate_client_lead after insert or update on deal_party
	initially deferred for each row when (new.role = 'client') execute function graduate_client_lead();
create constraint trigger graduate_client_lead after insert or update on deal_phase_change
	initially deferred for each row when (active_lead_on_deal(new.deal_id) is not null)
	execute function graduate_client_lead();
create constraint trigger graduate_client_lead after update of parking_reason on deal
	initially deferred for each row when (old.parking_reason is not null and new.parking_reason is null)
	execute function graduate_client_lead();
create constraint trigger graduate_client_lead after insert or update of stage, party_id, role on party_role
	initially deferred for each row when (new.role = 'lead' and new.stage is distinct from 'archived')
	execute function graduate_client_lead();

insert into lead_stage_move (party_id, from_stage, to_stage, strength, evidence_ref, reason)
select distinct on (r.party_id) r.party_id, r.stage, 'archived', 'strong', 'deal:' || dp.deal_id, 'Client on an open or won deal'
from party_role r join deal_party dp using (party_id) join deal_state ds using (deal_id)
where r.role = 'lead' and r.stage is distinct from 'archived'
	and dp.role = 'client' and ((ds.cohort = 'open' and not ds.parked) or ds.cohort = 'closed_won')
order by r.party_id, dp.deal_id;

commit;
