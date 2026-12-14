begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Each new attempt's grounded evidence, written once beside it. A missing row means the attempt predates this table.
-- It keeps its parent's stamps and change record, and its own grants, so raw history stays separate.
create table if not exists document_extraction_projection (
	extraction_id uuid primary key references document_extraction (id),
	source_id uuid unique references document_extraction (id),
	coverage text,
	grounded jsonb,
	check (source_id is distinct from extraction_id),
	check ((source_id is null) = (coverage is not null)),
	check (coverage in ('complete', 'partial', 'no_text', 'unavailable', 'unknown')),
	check ((grounded is not null) = (source_id is not null or coverage in ('complete', 'partial', 'unknown'))),
	check (grounded is null or (
		jsonb_typeof(grounded) = 'object' and grounded @> '{"v":1}'
		and jsonb_typeof(grounded -> 'readings') = 'array'
		and jsonb_typeof(grounded -> 'problems') = 'array') is true)
);

alter table document_extraction_projection enable row level security;
revoke all on document_extraction_projection from public, engine_reader, engine;
grant select, insert on document_extraction_projection to engine;

-- Mail capture projects its own attempt on a current filed PDF from this partner's mailbox.
drop policy if exists mail_capture_projects on document_extraction_projection;
create policy mail_capture_projects on document_extraction_projection for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture'
	and nullif(current_setting('engine.user_id', true), '') is not null
	and exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and e.changed_by_job = 'mail_capture'
			and e.changed_for_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and exists (
				select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
				where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
			and case e.method
				when 'pdf_text' then e.model is null and document_extraction_projection.source_id is null
					and e.status = case when document_extraction_projection.coverage in ('complete', 'partial', 'unknown')
						then 'produced' else document_extraction_projection.coverage end
				when 'structured_extraction' then e.model is not null and e.status = 'receipt_only'
					and exists (
						select from document_extraction s
						where s.id = document_extraction_projection.source_id and s.method = 'pdf_text'
							and s.status = 'produced' and s.document_id = e.document_id and s.deal_id = e.deal_id
							and s.text_format_version = e.text_format_version)
				else false
			end)
);

-- Partners read every shared filed PDF. A job reads only through its own partner's mailbox.
drop policy if exists current_pdf_projection on document_extraction_projection;
create policy current_pdf_projection on document_extraction_projection for select to engine using (
	exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and (knowledge_partner() is not null
				or current_setting('engine.job', true) = 'mail_capture' and exists (
					select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
					where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid)))
);

-- The owner bypasses row security, so the view repeats the partner and current filed PDF checks.
create or replace view next_partner.lease_projection with (security_barrier = true) as
select d.deal_id, d.id as document_id, e.id as extraction_id, p.coverage,
	p.grounded as pdf_grounded, s.grounded as structured_grounded
from document d
cross join lateral (
	select pdf.id, pdf.text_format_version from document_extraction pdf
	where pdf.document_id = d.id and pdf.deal_id = d.deal_id and pdf.method = 'pdf_text'
	order by pdf.extracted_at desc, pdf.id desc
	limit 1
) e
left join document_extraction_projection p on p.extraction_id = e.id and p.source_id is null
left join (document_extraction_projection s
	join document_extraction r on r.id = s.extraction_id and r.method = 'structured_extraction'
		and r.status = 'receipt_only')
	on s.source_id = e.id and r.document_id = d.id and r.deal_id = d.deal_id
		and r.text_format_version = e.text_format_version
where knowledge_partner() is not null and d.deal_id is not null and d.content_type = 'application/pdf'
	and not exists (select from document successor where successor.supersedes_id = d.id);

revoke all on next_partner.lease_projection from public, engine;
grant select on next_partner.lease_projection to engine_reader;

commit;
