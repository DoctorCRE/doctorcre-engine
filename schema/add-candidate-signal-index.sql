\set ON_ERROR_STOP on
set lock_timeout = '1s';

-- An interrupted concurrent build leaves an invalid index that "if not exists" would keep.
select 'drop index concurrently next.candidate_signal_by_candidate'
from pg_index
where indexrelid = to_regclass('next.candidate_signal_by_candidate') and not indisvalid
\gexec

create index concurrently if not exists candidate_signal_by_candidate
	on next.candidate_signal (candidate_id, signal_date desc nulls last, id desc);

reset lock_timeout;
