\set ON_ERROR_STOP on
set lock_timeout = '1s';

-- An interrupted concurrent build leaves an invalid index that "if not exists" would keep.
select 'drop index concurrently next.document_extraction_latest_pdf'
from pg_index
where indexrelid = to_regclass('next.document_extraction_latest_pdf') and not indisvalid
\gexec

create index concurrently if not exists document_extraction_latest_pdf
	on next.document_extraction (document_id, extracted_at desc, id desc)
	where method = 'pdf_text';

reset lock_timeout;
