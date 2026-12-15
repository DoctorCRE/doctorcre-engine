begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table proposal
	add column filed_party_id uuid,
	add column filed_party_role text,
	add constraint proposal_filed_party_id_fkey foreign key (filed_party_id) references party not valid,
	add constraint proposal_filed_party check (
		(filed_party_id is null and filed_party_role is null) or
		(filed_party_id is not null and filed_party_role is not null and filed_party_role in ('client', 'lead')
			and status = 'accepted' and activity_kind = 'email' and kind in ('file_to_deal', 'possible_new_deal')
			and coalesce(filing_scope, 'deal') in ('deal', 'both')
			and filed_deal_id is null and filed_vendor_id is null and filing_reason is null)
	) not valid;

grant update (filed_party_id, filed_party_role) on proposal to engine;

create function decide_party_filing() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := knowledge_partner();
begin
	if tg_op = 'UPDATE' and old.status = 'accepted'
		and (new.status, new.filed_party_role, new.filing_reason, new.dismiss_reason, new.filed_deal_id, new.filed_vendor_id)
			is not distinct from (old.status, old.filed_party_role, old.filing_reason, old.dismiss_reason, old.filed_deal_id, old.filed_vendor_id)
		and exists (select from merged_party where id = old.filed_party_id and survivor_id = new.filed_party_id
			and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
		return new;
	end if;
	if tg_op <> 'UPDATE' or old.status <> 'pending' or new.status <> 'accepted' then
		raise check_violation using constraint = 'proposal_final';
	end if;
	if actor is null or actor is distinct from old.ball_user_id or not exists (
		select from email_mailbox where activity_id = old.activity_id and user_id = actor
	) then
		raise check_violation using constraint = 'proposal_user_decides';
	end if;
	if new.filed_party_role = 'client' then
		perform from party_role r join client c using (party_id)
		where r.party_id = new.filed_party_id and r.role = 'client' for share;
	else
		perform from party_role r where r.party_id = new.filed_party_id and r.role = 'lead'
			and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
			and not exists (select from client where party_id = r.party_id)
			and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
		for share;
	end if;
	if not found then
		raise check_violation using constraint = 'proposal_filing_party';
	end if;
	new.decided_by_user_id := actor;
	new.decided_at := clock_timestamp();
	insert into activity_about (activity_id, party_id) values (new.activity_id, new.filed_party_id) on conflict do nothing;
	return new;
end $$;
revoke execute on function decide_party_filing() from public;

create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.status not in ('superseded', 'withdrawn') and new.filed_vendor_id is null
		and new.filed_party_id is null and new.filed_party_role is null) execute function decide_proposal();

create or replace trigger decide_vendor_filing before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.filed_vendor_id is not null and new.filed_party_id is null and new.filed_party_role is null)
	execute function decide_vendor_filing();

create trigger decide_party_filing before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.filed_party_id is not null or new.filed_party_role is not null)
	execute function decide_party_filing();

commit;

begin;
set local lock_timeout = '1s';
alter table next.proposal
	validate constraint proposal_filed_party_id_fkey,
	validate constraint proposal_filed_party;
commit;
