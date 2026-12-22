-- Background Doc failures keep a short reason code that Home and the scoreboard count;
-- prose from the model or an older Mac link moves to failure_detail (#4064).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;
select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '', true);

alter table doc_work add column if not exists failure_detail text check (failure_detail ~ '\S');

update doc_work set failure_detail = coalesce(failure_detail, failure), failure = 'model_failed'
where failure !~ '^[a-z][a-z0-9_]{0,63}$';

alter table doc_work
	drop constraint if exists doc_work_failure_check,
	drop constraint if exists doc_work_failure_code,
	add constraint doc_work_failure_code check (failure ~ '^[a-z][a-z0-9_]{0,63}$') not valid,
	drop constraint if exists doc_work_failure_detail_state,
	add constraint doc_work_failure_detail_state check (failure_detail is null or state = 'failed') not valid;

grant update (failure_detail) on doc_work to engine;

commit;

alter table next.doc_work validate constraint doc_work_failure_code;
alter table next.doc_work validate constraint doc_work_failure_detail_state;
