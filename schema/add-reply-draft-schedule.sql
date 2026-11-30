-- Apply after add-reply-draft-release.sql and before the scheduled reply routes.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table reply_draft_release
	add column if not exists scheduled_for timestamptz,
	add column if not exists cancelled_at timestamptz;

alter table reply_draft_release drop constraint if exists reply_draft_release_schedule;
alter table reply_draft_release add constraint reply_draft_release_schedule check (
	(scheduled_for is null or (isfinite(scheduled_for) and ready_at <= scheduled_for
		and (dispatched_at is null or dispatched_at >= ready_at)))
	and (cancelled_at is null or (
		scheduled_for is not null and outcome = 'pending'
		and num_nonnulls(claim_token, dispatched_at, attempt_id) = 0)));

grant insert (scheduled_for, ready_at), update (ready_at, cancelled_at) on reply_draft_release to engine;

create or replace function reply_draft_delivery() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	by_owner boolean := acting_job is null and acting_user is not distinct from new.owner_user_id;
	editable constant text[] := array['subject', 'body', 'revision', 'changed_by_user_id', 'changed_by_job', 'changed_for_user_id', 'changed_at'];
	managed reply_draft_release;
begin
	if tg_op = 'INSERT' then
		if new.status <> 'pending' or new.revision <> 1 or acting_job is distinct from new.proposed_by_job then
			raise exception 'a job drafts a pending reply' using errcode = 'check_violation', constraint = 'reply_draft_starts_pending';
		end if;
		return new;
	end if;
	select * into managed from reply_draft_release where draft_id = old.id and approved_revision = old.revision;
	if found then
		if by_owner and managed.cancelled_at is not null and (old.status, new.status) = ('approved', 'pending')
			and (new.subject, new.body, new.email_activity_id, new.evidence, new.owner_user_id)
				is not distinct from (old.subject, old.body, old.email_activity_id, old.evidence, old.owner_user_id) then
			new.revision := old.revision + 1;
			new.decided_at := null;
			return new;
		end if;
		if by_owner and old.status = 'approved' and new.status = 'approved'
			and (managed.review_required_at is not null or (managed.outcome = 'failed'
				and (new.subject, new.body, new.to_address, new.cc_address)
					is not distinct from (old.subject, old.body, old.to_address, old.cc_address))) then
			new.revision := old.revision + 1;
			new.decided_at := now();
			return new;
		end if;
		raise check_violation using message = 'managed replies use their release and exact outcome evidence',
			constraint = 'reply_draft_managed_delivery';
	end if;
	if old.status <> 'pending' and exists (select from reply_draft_release where draft_id = old.id) then
		raise check_violation using message = 'a managed draft must keep its release',
			constraint = 'reply_draft_managed_delivery';
	end if;
	new.revision := old.revision + by_owner::integer;
	if (new.subject, new.body) is distinct from (old.subject, old.body)
		and not (by_owner and (old.status, new.status) in (('pending', 'pending'), ('pending', 'approved'), ('failed', 'approved'))) then
		raise exception 'only its owner edits a reply draft, before it goes out'
			using errcode = 'check_violation', constraint = 'reply_draft_owner_edits';
	end if;
	if by_owner and not (old.status = 'pending' or old.status = 'failed' and new.status = 'approved'
		and old.failure_reason in ('aborted_before_dispatch', 'submission_recipients_invalid')) then
		raise exception 'a reply draft is decided once and sent at most once'
			using errcode = 'check_violation', constraint = 'reply_draft_sent_once';
	end if;
	-- Only a failure before Send may be approved again; an unconfirmed try may only be found sent.
	-- A try keeps the recipients its owner approved.
	if new.status in ('sent', 'failed') and (new.to_address, new.cc_address) is distinct from (old.to_address, old.cc_address)
		or new.status = old.status and to_jsonb(new) - editable <> to_jsonb(old) - editable
		or new.status <> old.status and not (case old.status
			when 'pending' then new.status in ('approved', 'dismissed')
			when 'approved' then new.status in ('sent', 'failed')
			when 'failed' then new.status = 'approved' and old.failure_reason in ('aborted_before_dispatch', 'submission_recipients_invalid')
				or new.status = 'sent' and old.failure_reason ~ '^unconfirmed_after_[0-9]+$'
			else false end) then
		raise exception 'a reply draft is decided once and sent at most once'
			using errcode = 'check_violation', constraint = 'reply_draft_sent_once';
	end if;
	if new.status = old.status then
		return new;
	end if;
	if (case when new.status in ('sent', 'failed') then acting_job is null or acting_user is distinct from new.owner_user_id
		when new.status = 'dismissed' then acting_job is null and not by_owner
		else not by_owner end) then
		raise exception 'its owner decides a reply draft, and a job working for the owner records its delivery'
			using errcode = 'check_violation', constraint = 'reply_draft_owner_decides';
	end if;
	if new.status in ('approved', 'dismissed') then
		new.decided_at := now();
	end if;
	return new;
end $$;

create or replace function keep_reply_draft_schedule() returns trigger
language plpgsql as $$
declare
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	acting_job text := nullif(current_setting('engine.job', true), '');
begin
	if tg_op = 'INSERT' then
		if new.cancelled_at is not null or (new.scheduled_for is not null and (
			new.ready_at <> new.scheduled_for or new.scheduled_for <= clock_timestamp()
			or acting_user is distinct from new.mailbox_user_id or acting_job is not null)) then
			raise check_violation using constraint = 'reply_draft_release_schedule';
		end if;
		if exists (
			select from jsonb_array_elements(new.manifest -> 'attachments') as a(file)
			where not exists (select from document d where
				(d.id::text, d.name, d.content_type, d.sha256, to_jsonb(d.bytes))
					= (file->>'document_id', file->>'name', file->>'content_type', file->>'sha256', file->'bytes')
				and (
					d.deal_id is not null
					or exists (select from party_document pd where pd.document_id = d.id)
					or exists (select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = new.mailbox_user_id)
					or exists (select from reply_draft_document dd join reply_draft r on r.id = dd.reply_draft_id
						where dd.document_id = d.id and r.owner_user_id = new.mailbox_user_id)))
		) or exists (
			select from jsonb_array_elements(new.manifest -> 'attachments') as a(file)
			group by file->>'document_id' having count(*) > 1
		) or (new.previous_attempt_id is not null and not exists (
			select from reply_draft_release previous where previous.attempt_id = new.previous_attempt_id
				and previous.manifest -> 'attachments' = new.manifest -> 'attachments'
		)) then
			raise check_violation using constraint = 'reply_draft_release_attachments';
		end if;
		return new;
	end if;
	if (new.draft_id, new.approved_revision, new.mailbox_user_id, new.manifest, new.manifest_sha256, new.scheduled_for)
			is distinct from (old.draft_id, old.approved_revision, old.mailbox_user_id, old.manifest, old.manifest_sha256, old.scheduled_for)
		or (old.cancelled_at is not null and new is distinct from old)
		or (new.cancelled_at is distinct from old.cancelled_at and (
			acting_user is distinct from old.mailbox_user_id or acting_job is not null
			or old.scheduled_for is null or old.outcome <> 'pending' or old.dispatched_at is not null))
		or (old.scheduled_for is not null and new.ready_at is distinct from old.ready_at and (
			acting_user is distinct from old.mailbox_user_id or acting_job is not null
			or old.ready_at <= clock_timestamp() or new.ready_at > clock_timestamp()
			or old.dispatched_at is not null or old.review_required_at is not null or old.outcome <> 'pending'))
		or (old.scheduled_for is not null and old.ready_at > clock_timestamp() and (
			new.claim_token is not null or new.dispatched_at is not null)) then
		raise check_violation using constraint = 'reply_draft_release_schedule';
	end if;
	return new;
end $$;

create or replace trigger reply_draft_release_schedule before insert or update on reply_draft_release
	for each row execute function keep_reply_draft_schedule();

create or replace function reopen_cancelled_reply_draft() returns trigger
language plpgsql as $$
begin
	update reply_draft set status = 'pending', to_address = null, cc_address = null
	where id = new.draft_id and revision = new.approved_revision and status = 'approved';
	if not found then
		raise check_violation using constraint = 'reply_draft_release_schedule';
	end if;
	return null;
end $$;

create or replace trigger reply_draft_release_cancel after update of cancelled_at on reply_draft_release
	for each row when (old.cancelled_at is null and new.cancelled_at is not null)
	execute function reopen_cancelled_reply_draft();

revoke execute on function keep_reply_draft_schedule(), reopen_cancelled_reply_draft() from public;

commit;
