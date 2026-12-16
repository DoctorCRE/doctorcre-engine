begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A filed PDF with any email link stays mailbox-scoped for mail capture.
drop policy if exists mail_capture_projects on document_extraction_projection;
create policy mail_capture_projects on document_extraction_projection for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture'
	and exists (select from app_user u
		where u.id = nullif(current_setting('engine.user_id', true), '')::uuid and u.is_account_partner)
	and exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and e.changed_by_job = 'mail_capture'
			and e.changed_for_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and (not exists (select from email_document ed where ed.document_id = d.id)
				or exists (
					select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
					where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid))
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

drop policy if exists current_pdf_projection on document_extraction_projection;
create policy current_pdf_projection on document_extraction_projection for select to engine using (
	exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and (knowledge_partner() is not null
				or current_setting('engine.job', true) = 'mail_capture'
				and exists (select from app_user u
					where u.id = nullif(current_setting('engine.user_id', true), '')::uuid and u.is_account_partner)
				and (not exists (select from email_document ed where ed.document_id = d.id)
					or exists (
						select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid))))
);

commit;
