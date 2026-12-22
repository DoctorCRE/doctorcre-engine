-- Apply before the Engine from #4064 deploys: the running Engine still writes prose into failure,
-- so the short-code rule waits for enforce-doc-work-failure-code.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table doc_work add column if not exists failure_detail text check (failure_detail ~ '\S');
alter table doc_work
	drop constraint if exists doc_work_failure_detail_state,
	add constraint doc_work_failure_detail_state check (failure_detail is null or state = 'failed') not valid;

grant update (failure_detail) on doc_work to engine;

commit;

alter table next.doc_work validate constraint doc_work_failure_detail_state;
