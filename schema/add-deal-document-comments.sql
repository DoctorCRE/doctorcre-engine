-- Install after add-doc-save-plans.sql. Shared filed-clause comments, Activity citations, and clause email draft origin (#1660).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists deal_document_comment (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	deal_id uuid not null,
	document_id uuid not null,
	content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
	extraction_id uuid not null references document_extraction (id),
	page integer not null check (page >= 1),
	utf16_start integer not null check (utf16_start >= 0),
	utf16_end integer not null check (utf16_end > utf16_start),
	quote text not null check (quote ~ '\S' and char_length(quote) <= 4000),
	comment text not null check (comment = btrim(comment) and comment ~ '\S' and char_length(comment) <= 4000),
	author_user_id uuid not null references app_user (id),
	revision integer not null default 1 check (revision >= 1),
	foreign key (document_id, deal_id) references document (id, deal_id)
);

create index if not exists deal_document_comment_deal_doc
	on deal_document_comment (deal_id, document_id, created_at, id);
create index if not exists deal_document_comment_extraction
	on deal_document_comment (extraction_id);

create table if not exists activity_document_citation (
	activity_id uuid primary key,
	activity_kind text not null generated always as ('note') stored,
	created_at timestamptz not null default now(),
	deal_id uuid not null,
	document_id uuid not null,
	content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
	extraction_id uuid not null references document_extraction (id),
	comment_id uuid references deal_document_comment (id) on delete set null,
	page integer not null check (page >= 1),
	utf16_start integer not null check (utf16_start >= 0),
	utf16_end integer not null check (utf16_end > utf16_start),
	quote text not null check (quote ~ '\S' and char_length(quote) <= 4000),
	foreign key (activity_id, activity_kind) references activity (id, kind),
	foreign key (activity_id, deal_id) references activity_about (activity_id, deal_id) deferrable initially deferred,
	foreign key (document_id, deal_id) references document (id, deal_id)
);

create index if not exists activity_document_citation_deal
	on activity_document_citation (deal_id, created_at desc, activity_id desc);
create index if not exists activity_document_citation_extraction
	on activity_document_citation (extraction_id);

create or replace function check_deal_document_anchor(
	p_deal_id uuid,
	p_document_id uuid,
	p_content_hash text,
	p_extraction_id uuid,
	p_page integer,
	p_quote text
) returns void
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if not exists (
		select from document d
		join document_extraction e on e.id = p_extraction_id
			and e.document_id = d.id and e.deal_id = d.deal_id
		where d.id = p_document_id and d.deal_id = p_deal_id
			and d.sha256 = p_content_hash
			and e.status = 'produced'
			and p_page between 1 and cardinality(e.pages)
			and strpos(e.pages[p_page], p_quote) > 0
	) then
		raise check_violation using constraint = 'deal_document_anchor_valid',
			message = 'A clause citation requires a produced extraction matching the deal, document hash, page and quote';
	end if;
end $$;

create or replace function keep_deal_document_comment() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	acting uuid := nullif(current_setting('engine.user_id', true), '')::uuid;
	running_job text := nullif(current_setting('engine.job', true), '');
begin
	if tg_op = 'INSERT' then
		if running_job is not null or acting is null or new.author_user_id is distinct from acting then
			raise check_violation using constraint = 'deal_document_comment_author_only',
				message = 'Only the signed-in partner can author a clause comment';
		end if;
		perform check_deal_document_anchor(
			new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page, new.quote
		);
		new.revision := 1;
		new.updated_at := new.created_at;
		return new;
	end if;
	if running_job is not null or acting is null or old.author_user_id is distinct from acting then
		raise check_violation using constraint = 'deal_document_comment_author_only',
			message = 'Only the comment author can edit or remove a clause comment';
	end if;
	if tg_op = 'DELETE' then
		return old;
	end if;
	if (new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page,
		new.utf16_start, new.utf16_end, new.quote, new.author_user_id, new.created_at)
		is distinct from (old.deal_id, old.document_id, old.content_hash, old.extraction_id, old.page,
		old.utf16_start, old.utf16_end, old.quote, old.author_user_id, old.created_at) then
		raise check_violation using constraint = 'deal_document_comment_anchor_immutable',
			message = 'A clause comment keeps its original extraction, range, quote and author';
	end if;
	new.revision := old.revision + 1;
	new.updated_at := now();
	return new;
end $$;

create or replace function keep_activity_document_citation() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	perform check_deal_document_anchor(
		new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page, new.quote
	);
	if new.comment_id is not null and not exists (
		select from deal_document_comment c
		where c.id = new.comment_id
			and c.deal_id = new.deal_id
			and c.document_id = new.document_id
			and c.content_hash = new.content_hash
			and c.extraction_id = new.extraction_id
			and c.page = new.page
			and c.utf16_start = new.utf16_start
			and c.utf16_end = new.utf16_end
			and c.quote = new.quote
	) then
		raise check_violation using constraint = 'activity_document_citation_comment_match',
			message = 'A note citation linked to a clause comment must match its exact anchor';
	end if;
	return new;
end $$;

create or replace trigger deal_document_comment_facts
	before insert or update or delete on deal_document_comment
	for each row execute function keep_deal_document_comment();

create or replace trigger activity_document_citation_facts
	before insert on activity_document_citation
	for each row execute function keep_activity_document_citation();

do $$
declare
	stamped text;
begin
	foreach stamped in array array['deal_document_comment', 'activity_document_citation'] loop
		execute format('alter table %1$I
			add column if not exists changed_by_user_id uuid references app_user,
			add column if not exists changed_by_job text references job,
			add column if not exists changed_for_user_id uuid references app_user,
			add column if not exists changed_at timestamptz not null', stamped);
		if not exists (select from pg_constraint where conrelid = stamped::regclass
			and conname = stamped || '_changed_by_a_user_or_a_job') then
			execute format('alter table %1$I add constraint %2$I
				check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
					and (changed_by_job is not null or changed_for_user_id is null))',
				stamped, stamped || '_changed_by_a_user_or_a_job');
		end if;
		execute format('create or replace trigger stamp_change before insert or update on %I
			for each row execute function stamp_change()', stamped);
	end loop;
end $$;

create or replace trigger record_change after insert or update or delete on deal_document_comment
	for each row execute function record_change('id');
create or replace trigger record_change after insert or update or delete on activity_document_citation
	for each row execute function record_change('activity_id');

-- Extend D-D3 outgoing email drafts to accept clause_comments drafts on a deal.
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
						and (
							t.context ->> 'skill' = case new.target_kind
								when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
							or (new.target_kind = 'deal' and t.context ->> 'skill' = 'clause_comments')
						)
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

revoke execute on function check_deal_document_anchor(uuid, uuid, text, uuid, integer, text),
	keep_deal_document_comment(), keep_activity_document_citation(),
	doc_email_destination(doc_email_draft), keep_doc_email_draft() from public;
grant execute on function check_deal_document_anchor(uuid, uuid, text, uuid, integer, text),
	doc_email_destination(doc_email_draft) to engine;

revoke all on deal_document_comment, activity_document_citation from public;
grant select, insert on deal_document_comment, activity_document_citation to engine;
grant select on deal_document_comment, activity_document_citation to engine_reader;
grant update (comment) on deal_document_comment to engine;
grant delete on deal_document_comment to engine;

commit;
