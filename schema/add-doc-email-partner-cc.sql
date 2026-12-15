begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
lock table reply_draft_release in share row exclusive mode;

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
				and new.manifest ->> 'cc' = (
					select min(e.address::text)
					from app_user u join party_email e on e.party_id = u.id
					where u.is_account_partner and u.id <> d.owner_user_id and e.is_primary and e.label = 'work'
					having count(*) = 1
				)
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
						and previous.manifest ->> 'cc' = new.manifest ->> 'cc'
				) end)
		) then
		raise check_violation using constraint = 'doc_email_release_approval', message = 'A copy needs the exact approval or a failed predecessor';
	end if;
	return new;
end $$;

create or replace function matches_doc_email_sent_copy(manifest jsonb, wanted uuid) returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from email e where e.activity_id = wanted and e.subject = manifest ->> 'subject'
			and jsonb_typeof(manifest -> 'cc') = 'string'
			and (select array_agg(array[r.kind::text, r.address::text] order by r.kind::text desc)
				from email_recipient r where r.activity_id = wanted)
				= case when manifest ->> 'cc' = '' then array[array['to', manifest ->> 'to']]
					else array[array['to', manifest ->> 'to'], array['cc', manifest ->> 'cc']] end
	)
$$;

revoke execute on function matches_doc_email_sent_copy(jsonb, uuid) from public;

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
	if new.outcome = 'confirmed_sent' and not matches_doc_email_sent_copy(new.manifest, new.email_activity_id) then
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

create or replace function email_about_a_record() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted)
		and not exists (
			select from email e where e.activity_id = wanted
				and (exists (select from invoice_mailbox im where im.address = e.sender)
					or exists (select from payment_receipt_mailbox pm where pm.address = e.sender))
		)
		and not exists (
			select from email_mailbox m join activity a on a.id = m.activity_id
			where m.activity_id = wanted and a.changed_by_job = 'mail_capture'
		)
		and not exists (
			select from reply_draft_sent_capture c
			join reply_draft_release r using (mailbox_user_id)
			where c.email_activity_id = wanted
				and r.doc_email_draft_id is not null and r.dispatched_at is not null
				and matches_doc_email_sent_copy(r.manifest, wanted)
		) then
		raise check_violation using message = 'an email needs a record, a mail capture mailbox binding, a trusted accounting sender, or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

update reply_draft_release
set review_required_at = clock_timestamp(), claim_token = null, claim_expires_at = null
where doc_email_draft_id is not null and manifest ->> 'cc' = ''
	and outcome = 'pending' and dispatched_at is null and review_required_at is null;

commit;
