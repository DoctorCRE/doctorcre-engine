\set ON_ERROR_STOP on
set search_path = next, pg_temp;
set lock_timeout = '50ms';
set statement_timeout = '30s';

select 'drop index concurrently next.outside_id_by_deal'
from pg_index
where indexrelid = to_regclass('next.outside_id_by_deal') and not indisvalid
\gexec

create index concurrently if not exists outside_id_by_deal
	on next.outside_id (deal_id, source, value) where deal_id is not null;
