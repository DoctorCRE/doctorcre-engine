\set ON_ERROR_STOP on
set lock_timeout = '1s';
set search_path = next, pg_temp;

do $$
begin
	if not exists (select from pg_constraint where conrelid = 'critical_date'::regclass
		and conname = 'critical_date_document_on_deal') then
		alter table critical_date add constraint critical_date_document_on_deal
			foreign key (document_id, deal_id) references document (id, deal_id) not valid;
	end if;
end $$;

alter table critical_date validate constraint critical_date_document_on_deal;

-- A failed concurrent build can leave an invalid index with this name.
select 'drop index concurrently next.critical_date_document_once'
from pg_index
where indexrelid = to_regclass('next.critical_date_document_once') and not indisvalid
\gexec

create unique index concurrently if not exists critical_date_document_once on critical_date (document_id, kind, due_on)
	where document_id is not null;

reset search_path;
reset lock_timeout;
