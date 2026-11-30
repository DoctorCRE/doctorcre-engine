-- Install after add-doc-new-email.sql.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_email_draft
	add column if not exists plan_line_key uuid references save_receipt (idempotency_key);

create or replace function doc_email_destination(draft doc_email_draft) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select case when draft.plan_line_key is not null then
		draft.target_kind = 'deal' and exists (select from deal where id = draft.target_id)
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
						t.context ->> 'kind' = new.target_kind and t.context ->> 'id' = new.target_id::text
						and t.context ->> 'skill' = case new.target_kind
							when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
						and t.answer #>> '{proposal,kind}' = 'new_email'
						and t.answer #>> '{proposal,target,ref,kind}' = new.target_kind
						and t.answer #>> '{proposal,target,ref,id}' = new.target_id::text
						and (t.answer #> '{proposal,recipients}', t.answer #>> '{proposal,subject}', t.answer #>> '{proposal,body}')
							= (to_jsonb(new.recipients), new.subject, new.body)
					else new.target_kind = 'deal' and t.answer #>> '{proposal,kind}' = 'save_plan'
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
	return new;
end $$;

grant insert (plan_line_key) on doc_email_draft to engine;

commit;
