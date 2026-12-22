-- Apply after the Engine from #4064 is live. Home and the scoreboard count failure reasons,
-- so prose from the model or an older Mac link moves to failure_detail.
begin;
set local search_path = next, pg_catalog;
select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '', true);

update doc_work set failure_detail = coalesce(failure_detail, failure), failure = 'model_failed'
where failure !~ '^[a-z][a-z0-9_]{0,63}$';

commit;

begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

alter table doc_work
	drop constraint if exists doc_work_failure_check,
	drop constraint if exists doc_work_failure_code,
	add constraint doc_work_failure_code check (failure ~ '^[a-z][a-z0-9_]{0,63}$') not valid;

commit;

alter table next.doc_work validate constraint doc_work_failure_code;
