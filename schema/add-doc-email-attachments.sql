-- Install after add-doc-new-email.sql and add-deal-document-comments.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_email_draft add column if not exists document_ids uuid[] not null default '{}';
alter table doc_email_draft drop constraint if exists doc_email_draft_document_ids_check;
alter table doc_email_draft add constraint doc_email_draft_document_ids_check check (
	cardinality(document_ids) <= 10 and array_position(document_ids, null) is null);
grant insert (document_ids) on doc_email_draft to engine;

create or replace function doc_email_destination(draft doc_email_draft) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select case
		when draft.plan_line_key is not null then
			draft.target_kind = 'deal' and exists (select from deal where id = draft.target_id)
		when draft.target_kind = 'deal' and exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id
				and t.conversation_id = draft.conversation_id
				and t.context ->> 'kind' = 'deal'
				and t.context ->> 'id' = draft.target_id::text
				and t.context ->> 'skill' = 'clause_comments'
		) then
			exists (select from deal where id = draft.target_id)
			and exists (
				select from doc_turn t
				where t.id = draft.id and t.owner_user_id = draft.owner_user_id
					and t.conversation_id = draft.conversation_id
					and t.context ->> 'kind' = 'deal'
					and t.context ->> 'id' = draft.target_id::text
					and t.context ->> 'skill' = 'clause_comments'
					and jsonb_typeof(t.context -> 'comments') = 'array'
					and jsonb_array_length(t.context -> 'comments') > 0
					and not exists (
						select from jsonb_array_elements(t.context -> 'comments') comment
						cross join lateral (
							select
								case when pg_input_is_valid(comment ->> 'document_id', 'uuid')
									then (comment ->> 'document_id')::uuid end as document_id,
								case when pg_input_is_valid(comment ->> 'extraction_id', 'uuid')
									then (comment ->> 'extraction_id')::uuid end as extraction_id,
								case when pg_input_is_valid(comment ->> 'page', 'integer')
									then (comment ->> 'page')::integer end as page,
								case when pg_input_is_valid(comment ->> 'start', 'integer')
									then (comment ->> 'start')::integer end as utf16_start,
								case when pg_input_is_valid(comment ->> 'end', 'integer')
									then (comment ->> 'end')::integer end as utf16_end,
								comment ->> 'content_hash' as content_hash,
								comment ->> 'quote' as quote
						) item
						where (
							item.document_id is not null
							and item.extraction_id is not null
							and item.page is not null
							and item.utf16_start is not null
							and item.utf16_end is not null
							and item.utf16_start >= 0
							and item.utf16_end > item.utf16_start
							and coalesce(item.quote, '') <> ''
							and exists (
								select from document d
								join document_extraction e on e.id = item.extraction_id
									and e.document_id = d.id and e.deal_id = d.deal_id
								where d.id = item.document_id
									and d.deal_id = draft.target_id
									and d.sha256 = item.content_hash
									and e.status = 'produced'
									and item.page between 1 and cardinality(e.pages)
									and strpos(e.pages[item.page], item.quote) > 0
							)
						) is not true
					)
			)
		when exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id
				and t.conversation_id = draft.conversation_id and t.context ->> 'skill' is null
		) then
			case draft.target_kind
				when 'deal' then exists (select from deal where id = draft.target_id)
				else exists (select from party_role where party_id = draft.target_id and role = draft.target_kind)
			end
		else exists (
			select from doc_skill_session s
			where s.conversation_id = draft.conversation_id and s.owner_user_id = draft.owner_user_id
				and case draft.target_kind
					when 'deal' then s.skill = 'requirement_email' and s.deal_id = draft.target_id
					when 'vendor' then s.skill = 'vendor_outreach' and s.vendor_id = draft.target_id
					when 'lead' then s.skill = 'lead_outreach' and s.lead_id = draft.target_id and exists (
						select from party_role r where r.party_id = s.lead_id and r.role = 'lead'
							and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
							and not exists (select from client where party_id = r.party_id)
							and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
					)
				end
		) end
$$;

create or replace function keep_doc_email_draft() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.approval_id is not null or new.version <> 1
			or not exists (
				select from doc_turn t where t.id = new.id and t.owner_user_id = new.owner_user_id
					and t.conversation_id = new.conversation_id and t.state = 'answered'
					and case when new.plan_line_key is null then
						(t.context ->> 'skill' is null or (
							t.context ->> 'kind' = new.target_kind and t.context ->> 'id' = new.target_id::text
							and (
								t.context ->> 'skill' = case new.target_kind
									when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
								or (new.target_kind = 'deal' and t.context ->> 'skill' = 'clause_comments')
							)
						))
						and t.answer #>> '{proposal,kind}' = 'new_email'
						and t.answer #>> '{proposal,target,ref,kind}' = new.target_kind
						and t.answer #>> '{proposal,target,ref,id}' = new.target_id::text
						and (t.answer #> '{proposal,recipients}', t.answer #>> '{proposal,subject}', t.answer #>> '{proposal,body}')
							= (to_jsonb(new.recipients), new.subject, new.body)
						and coalesce(t.answer #> '{proposal,document_ids}', '[]') = to_jsonb(new.document_ids)
					else new.target_kind = 'deal' and cardinality(new.document_ids) = 0
						and t.answer #>> '{proposal,kind}' = 'save_plan'
						and exists (
							select from save_receipt r
							cross join lateral jsonb_array_elements(t.answer #> '{proposal,lines}') as lines(line)
							where r.idempotency_key = new.plan_line_key and r.verb = 'doc-save-plan-line'
								and r.knowledge_user_id = t.owner_user_id
								and r.answer ->> 'confirmation_key' = t.confirmation_key::text
								and r.answer ->> 'line_id' = line ->> 'line_id'
								and line ->> 'kind' = 'requirement_email'
								and r.answer #>> '{result,kind}' = 'requirement_email'
								and r.answer #>> '{result,id}' = new.id::text
								and r.answer #>> '{result,deal_id}' = new.target_id::text
								and r.answer -> 'draft_fields' = jsonb_build_object(
									'recipients', to_jsonb(new.recipients), 'subject', new.subject, 'body', new.body)
								and (
									(line #>> '{target,ref,kind}' = 'deal' and line #>> '{target,ref,id}' = new.target_id::text)
									or exists (
										select from save_receipt d
										where d.idempotency_key = (r.answer ->> 'dependency_key')::uuid
											and d.verb = 'doc-save-plan-line' and d.knowledge_user_id = t.owner_user_id
											and d.answer ->> 'confirmation_key' = t.confirmation_key::text
											and d.answer ->> 'line_id' = line #>> '{target,line_id}'
											and d.answer #>> '{result,kind}' = 'new_deal'
											and d.answer #>> '{result,id}' = new.target_id::text
									)
								)
						)
					end
			) then
			raise check_violation using constraint = 'doc_email_draft_origin', message = 'A Doc email draft needs its exact answered skill turn or confirmed plan line';
		end if;
	elsif old.approval_id is not null or new.version <> old.version + 1 then
		raise check_violation using constraint = 'doc_email_draft_frozen', message = 'A Doc email approval freezes the current edits';
	end if;
	if cardinality(new.recipients) <> (select count(distinct address) from unnest(new.recipients) address) then
		raise check_violation using constraint = 'doc_email_draft_recipients', message = 'Each recipient gets one exact copy';
	end if;
	if cardinality(new.document_ids) <> (select count(distinct document) from unnest(new.document_ids) document) then
		raise check_violation using constraint = 'doc_email_draft_documents', message = 'Each document attaches once';
	end if;
	return new;
end $$;

-- A chat draft has no skill record behind it, so its recipients must be the target's own contacts.
create or replace function doc_email_known_recipients(draft doc_email_draft, recipients text[]) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with parties as (
		select party_id from deal_party where draft.target_kind = 'deal' and deal_id = draft.target_id
		union select draft.target_id where draft.target_kind <> 'deal'
	), contacts as (
		select party_id from parties
		union select link.person_id from party_company link join parties p on p.party_id = link.company_id
		where (link.started_on is null or link.started_on <= current_date)
			and (link.ended_on is null or link.ended_on > current_date)
	)
	select draft.plan_line_key is not null or draft.target_kind = 'vendor'
		or not exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id and t.context ->> 'skill' is null
		)
		or recipients <@ coalesce((
			select array_agg(e.address::text) from party_email e join contacts c on c.party_id = e.party_id
		), '{}')
$$;

create or replace function keep_doc_email_release() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if old.outcome <> 'pending' and old.doc_refusal_reason is distinct from new.doc_refusal_reason then
			raise check_violation using constraint = 'doc_email_release_refusal',
				message = 'A recorded dispatch refusal cannot be replaced';
		end if;
		return new;
	end if;
	if nullif(current_setting('engine.job', true), '') is not null
		or new.mailbox_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		or not exists (
			select from doc_email_draft d
			where d.id = new.doc_email_draft_id and d.owner_user_id = new.mailbox_user_id
				and (new.manifest ->> 'approval_id', new.manifest ->> 'subject', new.manifest ->> 'body',
					new.manifest ->> 'target_kind', new.manifest ->> 'target_id')
					= (d.approval_id::text, d.subject, d.body, d.target_kind, d.target_id::text)
				and new.manifest ->> 'to' = any(d.recipients::text[])
				and new.manifest ->> 'kind' = 'doc_new_email' and new.manifest ->> 'doc_email_draft_id' = d.id::text
				and new.manifest ->> 'cc' = ''
				and jsonb_array_length(new.manifest -> 'attachments') = cardinality(d.document_ids)
				and jsonb_path_query_array(new.manifest -> 'attachments', '$[*].document_id') = to_jsonb(d.document_ids)
				and (case when new.previous_attempt_id is null then
					new.approved_revision = d.version and new.attempt_id is null
				else new.attempt_id is not null and exists (
					select from reply_draft_release previous
					where previous.draft_id = new.draft_id and previous.doc_email_draft_id = d.id
						and previous.approved_revision = new.approved_revision - 1
						and previous.attempt_id = new.previous_attempt_id and previous.outcome = 'failed'
						and previous.manifest ->> 'to' = new.manifest ->> 'to'
				) end)
		) then
		raise check_violation using constraint = 'doc_email_release_approval', message = 'A copy needs the exact approval or a failed predecessor';
	end if;
	return new;
end $$;

revoke execute on function doc_email_destination(doc_email_draft), doc_email_known_recipients(doc_email_draft, text[]),
	keep_doc_email_draft(), keep_doc_email_release() from public;
grant execute on function doc_email_destination(doc_email_draft), doc_email_known_recipients(doc_email_draft, text[]) to engine;

commit;
