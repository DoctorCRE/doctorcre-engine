\set ON_ERROR_STOP on
set lock_timeout = '1s';

select format('drop index concurrently %s', indexrelid::regclass)
from pg_index
where not indisvalid and indexrelid in (
	to_regclass('next.doc_conversation_title_trgm'),
	to_regclass('next.doc_turn_question_trgm'),
	to_regclass('next.doc_turn_answer_text_trgm')
)
\gexec

create index concurrently if not exists doc_conversation_title_trgm
	on next.doc_conversation using gin (title public.gin_trgm_ops);
create index concurrently if not exists doc_turn_question_trgm
	on next.doc_turn using gin (question public.gin_trgm_ops) where state <> 'cancelled';
create index concurrently if not exists doc_turn_answer_text_trgm
	on next.doc_turn using gin ((answer ->> 'text') public.gin_trgm_ops) where state <> 'cancelled';

reset lock_timeout;
