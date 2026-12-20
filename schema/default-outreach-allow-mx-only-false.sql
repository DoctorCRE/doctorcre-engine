begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table lead_outreach_control alter column allow_mx_only set default false;

commit;
