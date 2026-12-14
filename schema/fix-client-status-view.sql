begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A parked or ended deal is not active work. Read the canonical deal state instead of the raw latest phase.
create or replace view client_status as
select c.party_id, case
	when exists (select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = c.party_id and dp.role = 'client' and ds.cohort = 'open' and not ds.parked) then 'active_deal'
	when exists (select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = c.party_id and dp.role = 'client' and ds.cohort = 'closed_won') then 'past_client'
	else c.status end as status
from client c;

commit;
