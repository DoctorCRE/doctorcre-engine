-- Install after the Doc skill sessions and managed reply releases.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_email_draft (
	id uuid primary key,
	owner_user_id uuid not null,
	conversation_id uuid not null,
	target_kind text not null check (target_kind in ('deal', 'lead', 'vendor')),
	target_id uuid not null,
	recipients email_address[] not null check (
		cardinality(recipients) between 1 and 50 and array_position(recipients, null) is null),
	subject text not null check (subject ~ '\S' and char_length(subject) <= 998),
	body text not null check (body ~ '\S'),
	version integer not null default 1 check (version > 0),
	approval_id uuid unique references save_receipt (idempotency_key) deferrable initially deferred,
	unique (id, owner_user_id),
	foreign key (id, owner_user_id) references doc_turn (id, owner_user_id),
	foreign key (conversation_id, owner_user_id) references doc_conversation (id, owner_user_id)
);
create index if not exists doc_email_draft_conversation on doc_email_draft (conversation_id);

create or replace function doc_email_destination(draft doc_email_draft) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select exists (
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
	)
$$;

create or replace function keep_doc_email_draft() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.approval_id is not null or new.version <> 1
			or not exists (
				select from doc_turn t where t.id = new.id and t.owner_user_id = new.owner_user_id
					and t.conversation_id = new.conversation_id and t.state = 'answered'
					and t.context ->> 'kind' = new.target_kind and t.context ->> 'id' = new.target_id::text
					and t.context ->> 'skill' = case new.target_kind
						when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
					and t.answer #>> '{proposal,kind}' = 'new_email'
					and t.answer #>> '{proposal,target,ref,kind}' = new.target_kind
					and t.answer #>> '{proposal,target,ref,id}' = new.target_id::text
					and (t.answer #> '{proposal,recipients}', t.answer #>> '{proposal,subject}', t.answer #>> '{proposal,body}')
						= (to_jsonb(new.recipients), new.subject, new.body)
			) then
			raise check_violation using constraint = 'doc_email_draft_origin', message = 'A Doc email draft needs its exact answered skill turn';
		end if;
	elsif old.approval_id is not null or new.version <> old.version + 1 then
		raise check_violation using constraint = 'doc_email_draft_frozen', message = 'A Doc email approval freezes the current edits';
	end if;
	if cardinality(new.recipients) <> (select count(distinct address) from unnest(new.recipients) address) then
		raise check_violation using constraint = 'doc_email_draft_recipients', message = 'Each recipient gets one exact copy';
	end if;
	return new;
end $$;

create or replace trigger doc_email_draft_facts before insert or update on doc_email_draft
	for each row execute function keep_doc_email_draft();

alter table doc_email_draft enable row level security;
drop policy if exists doc_email_draft_owner on doc_email_draft;
create policy doc_email_draft_owner on doc_email_draft to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_email_draft_mailbox_job on doc_email_draft;
create policy doc_email_draft_mailbox_job on doc_email_draft for select to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and current_setting('engine.job', true) = 'mail_capture'
);
revoke all on doc_email_draft from public, engine_reader;
grant select on doc_email_draft to engine;
grant insert (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body) on doc_email_draft to engine;
grant update (recipients, subject, body, version, approval_id) on doc_email_draft to engine;

alter table reply_draft_release
	add column if not exists doc_email_draft_id uuid,
	add column if not exists home_draft_id uuid generated always as (
		case when doc_email_draft_id is null then draft_id end) stored,
	add column if not exists doc_filing_added boolean not null default false,
	add column if not exists doc_refusal_reason text;

alter table reply_draft_release
	drop constraint if exists reply_draft_release_draft_id_mailbox_user_id_fkey,
	drop constraint if exists reply_draft_release_home_draft_fkey,
	drop constraint if exists reply_draft_release_doc_draft_fkey,
	drop constraint if exists doc_email_release_refusal,
	add constraint reply_draft_release_home_draft_fkey
		foreign key (home_draft_id, mailbox_user_id) references reply_draft (id, owner_user_id),
	add constraint reply_draft_release_doc_draft_fkey
		foreign key (doc_email_draft_id, mailbox_user_id) references doc_email_draft (id, owner_user_id),
	add constraint doc_email_release_refusal check (
		doc_refusal_reason is null or (doc_email_draft_id is not null and dispatched_at is null
			and outcome = 'failed' and doc_refusal_reason in ('destination_unavailable', 'recipient_blocked')));

create unique index if not exists doc_email_release_recipient_revision
	on reply_draft_release (doc_email_draft_id, (manifest ->> 'to'), approved_revision)
	where doc_email_draft_id is not null;

alter policy reply_draft_release_engine on reply_draft_release using (
	doc_email_draft_id is null or
	(mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and coalesce(nullif(current_setting('engine.job', true), ''), 'mail_capture') = 'mail_capture')
);
grant insert (doc_email_draft_id) on reply_draft_release to engine;
grant update (doc_refusal_reason) on reply_draft_release to engine;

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
				and new.manifest ->> 'cc' = '' and new.manifest -> 'attachments' = '[]'::jsonb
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

drop trigger if exists reply_draft_release_facts on reply_draft_release;
create or replace trigger home_reply_release_approval before insert on reply_draft_release
	for each row when (new.doc_email_draft_id is null) execute function keep_reply_draft_release_facts();
create or replace trigger doc_email_release_approval before insert on reply_draft_release
	for each row when (new.doc_email_draft_id is not null) execute function keep_doc_email_release();
create or replace trigger doc_email_release_refusal before update of doc_refusal_reason on reply_draft_release
	for each row when (new.doc_email_draft_id is not null) execute function keep_doc_email_release();
create or replace trigger reply_draft_release_facts before update on reply_draft_release
	for each row execute function keep_reply_draft_release_facts();

create or replace function doc_email_approval_copies() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if cardinality(new.recipients) <> (
		select count(*) from reply_draft_release r
		where r.doc_email_draft_id = new.id and r.approved_revision = new.version
	) then
		raise check_violation using constraint = 'doc_email_approval_copies',
			message = 'Approval freezes one copy for each recipient';
	end if;
	return null;
end $$;

drop trigger if exists doc_email_approval_copies on doc_email_draft;
create constraint trigger doc_email_approval_copies after update on doc_email_draft
	deferrable initially deferred for each row when (new.approval_id is not null)
	execute function doc_email_approval_copies();

create or replace function file_doc_email_copy() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	draft doc_email_draft;
	filed_deal uuid;
	filed_party uuid;
begin
	select * into strict draft from doc_email_draft where id = new.doc_email_draft_id;
	filed_deal := case when draft.target_kind = 'deal' then draft.target_id end;
	filed_party := case when draft.target_kind <> 'deal' then draft.target_id end;
	if new.outcome = 'confirmed_sent' and not exists (
		select from email e where e.activity_id = new.email_activity_id
			and e.subject = new.manifest ->> 'subject'
			and (select array_agg(array[r.kind, r.address::text] order by r.position)
				from email_recipient r where r.activity_id = e.activity_id)
				= array[array['to', new.manifest ->> 'to']]
	) then
		new.outcome := 'pending';
		new.sent_item_id := null;
		new.sent_at := null;
		new.confirmed_at := null;
		new.email_activity_id := null;
		return new;
	end if;
	if new.outcome = 'confirmed_sent' and doc_email_destination(draft) then
		insert into activity_about (activity_id, deal_id, party_id)
			values (new.email_activity_id, filed_deal, filed_party)
			on conflict do nothing;
		new.doc_filing_added := found;
	elsif old.doc_filing_added and new.outcome = 'pending' then
		delete from activity_about a where a.activity_id = old.email_activity_id
			and (a.deal_id, a.party_id, a.property_id) is not distinct from (filed_deal, filed_party, null::uuid);
		new.doc_filing_added := false;
	end if;
	return new;
end $$;

create or replace trigger doc_email_file_copy before update of outcome, email_activity_id on reply_draft_release
	for each row when (new.doc_email_draft_id is not null
		and (old.outcome, old.email_activity_id) is distinct from (new.outcome, new.email_activity_id))
	execute function file_doc_email_copy();

create or replace function settle_doc_email_skill() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	draft doc_email_draft;
	finished_position integer;
	finished_at timestamptz;
begin
	select * into strict draft from doc_email_draft where id = new.doc_email_draft_id;
	select max(t.position) into finished_position
	from doc_turn t
	where (t.conversation_id, t.owner_user_id) = (draft.conversation_id, draft.owner_user_id)
		and t.state = 'answered' and (
			t.id = draft.id or (
				t.context #>> '{email_revision,draft_id}' = draft.id::text
				and t.answer #>> '{proposal,kind}' = 'new_email_revision'
			)
		);

	if new.outcome = 'confirmed_sent' and doc_email_destination(draft) then
		select max(copy.confirmed_at) into finished_at from (
			select distinct on (r.draft_id) r.outcome, r.email_activity_id, r.confirmed_at
			from reply_draft_release r where r.doc_email_draft_id = draft.id
			order by r.draft_id, r.approved_revision desc
		) copy
		having count(*) = cardinality(draft.recipients)
			and bool_and(copy.outcome = 'confirmed_sent' and copy.email_activity_id is not null);
	end if;

	update doc_skill_session s
	set completed_position = case when finished_at is not null then finished_position end,
		completed_at = finished_at
	where (s.conversation_id, s.owner_user_id) = (draft.conversation_id, draft.owner_user_id)
		and finished_position is not null
		and (
			(finished_at is not null and (s.completed_position is null or s.completed_position <= finished_position))
			or (finished_at is null and s.completed_position = finished_position)
		);
	return null;
end $$;

revoke all on function settle_doc_email_skill() from public;

create or replace trigger doc_email_skill_completion after update of outcome, email_activity_id on reply_draft_release
	for each row when (new.doc_email_draft_id is not null
		and (old.outcome = 'confirmed_sent' or new.outcome = 'confirmed_sent')
		and (old.outcome, old.email_activity_id) is distinct from (new.outcome, new.email_activity_id))
	execute function settle_doc_email_skill();

-- An unfiled Sent observation may wait in its own mailbox for the dispatch binding.
create index if not exists reply_draft_sent_capture_activity
	on reply_draft_sent_capture (email_activity_id) where email_activity_id is not null;

create or replace function email_about_a_record() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted)
		and not exists (
			select from reply_draft_sent_capture c
			join reply_draft_release r using (mailbox_user_id)
			join email e on e.activity_id = c.email_activity_id
			where c.email_activity_id = wanted
				and r.doc_email_draft_id is not null and r.dispatched_at is not null
				and e.subject = r.manifest ->> 'subject'
				and (select array_agg(array[er.kind, er.address::text] order by er.position)
					from email_recipient er where er.activity_id = wanted)
					= array[array['to', r.manifest ->> 'to']]
		) then
		raise check_violation using message = 'an email needs a record or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

revoke execute on function email_about_a_record(), doc_email_destination(doc_email_draft), keep_doc_email_draft(),
	keep_doc_email_release(), doc_email_approval_copies(), file_doc_email_copy() from public;
grant execute on function doc_email_destination(doc_email_draft) to engine;

commit;
