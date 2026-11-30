-- Install before the managed reply runner reads or writes releases.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists reply_draft_review_basis (
	draft_id uuid primary key references reply_draft on delete cascade,
	review_activity_id uuid references email,
	review_happened_at timestamptz,
	check ((review_activity_id is null) = (review_happened_at is null))
);

create table if not exists reply_draft_release (
	draft_id uuid not null,
	approved_revision integer not null check (approved_revision > 1),
	mailbox_user_id uuid not null,
	manifest jsonb not null,
	manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
	ready_at timestamptz not null default clock_timestamp(),
	claim_token uuid,
	claim_expires_at timestamptz,
	review_required_at timestamptz,
	attempt_id uuid unique,
	previous_attempt_id uuid unique references reply_draft_release (attempt_id),
	dispatched_at timestamptz,
	binding_id text check (binding_id ~ '\S'),
	outcome text not null default 'pending',
	failure_reason text check (failure_reason ~ '\S'),
	failed_at timestamptz,
	sent_item_id text check (sent_item_id ~ '\S'),
	sent_at timestamptz,
	confirmed_at timestamptz,
	email_activity_id uuid,
	primary key (draft_id, approved_revision),
	foreign key (draft_id, mailbox_user_id) references reply_draft (id, owner_user_id),
	foreign key (email_activity_id, mailbox_user_id) references email_mailbox,
	unique (mailbox_user_id, binding_id),
	unique (mailbox_user_id, sent_item_id),
	constraint reply_draft_release_manifest check ((
		manifest ->> 'draft_id' = draft_id::text
		and manifest ->> 'approved_revision' = approved_revision::text
		and manifest ->> 'mailbox_user_id' = mailbox_user_id::text
		and jsonb_typeof(manifest -> 'attachments') = 'array') is true),
	constraint reply_draft_release_claim check (
		(claim_token is null) = (claim_expires_at is null)
		and (review_required_at is null or (
			dispatched_at is null and claim_token is null and outcome = 'pending'))),
	constraint reply_draft_release_dispatch check (
		(dispatched_at is null or (attempt_id is not null and claim_token is not null))
		and (binding_id is null or dispatched_at is not null)),
	constraint reply_draft_release_outcome check (
		(outcome = 'pending' and num_nonnulls(failure_reason, failed_at, sent_item_id, sent_at, confirmed_at, email_activity_id) = 0)
		or (outcome = 'failed' and attempt_id is not null and failure_reason is not null and failed_at is not null
			and num_nonnulls(sent_item_id, sent_at, confirmed_at, email_activity_id) = 0)
		or (outcome = 'confirmed_sent' and binding_id is not null and sent_item_id is not null and confirmed_at is not null
			and num_nonnulls(failure_reason, failed_at) = 0))
);

create table if not exists reply_draft_sent_capture (
	mailbox_user_id uuid not null references app_user,
	sent_item_id text not null check (sent_item_id ~ '\S'),
	binding_id text not null check (binding_id ~ '\S'),
	sent_at timestamptz,
	email_activity_id uuid,
	ambiguous boolean not null default false,
	primary key (mailbox_user_id, sent_item_id, binding_id),
	foreign key (email_activity_id, mailbox_user_id) references email_mailbox
);
create index if not exists reply_draft_sent_capture_binding
	on reply_draft_sent_capture (mailbox_user_id, binding_id);

create index if not exists email_reply_review_conversation
	on email (conversation_id) where conversation_id is not null;

create or replace function lock_reply_review_conversation(conversation text) returns void
language sql strict as $$
	select pg_advisory_xact_lock(hashtextextended('reply review conversation ' || conversation, 0))
$$;

create or replace function email_reply_review_lock() returns trigger
language plpgsql as $$
begin
	perform lock_reply_review_conversation(new.conversation_id);
	return new;
end $$;

create or replace trigger email_reply_review_lock before insert or update of conversation_id, sender on email
	for each row execute function email_reply_review_lock();

create or replace function reply_sent_capture_conflicts(mailbox uuid, item text, binding text) returns boolean
language sql stable as $$
	select exists (
		select from reply_draft_sent_capture c
		where c.mailbox_user_id = mailbox and (c.sent_item_id = item or c.binding_id = binding)
			and (c.ambiguous or (c.sent_item_id, c.binding_id) <> (item, binding))
	)
$$;

create or replace function keep_reply_draft_release_facts() returns trigger
language plpgsql as $$
declare
	sent_conflicted boolean := false;
begin
	if tg_op = 'INSERT' then
		if not exists (select from reply_draft d where d.id = new.draft_id and d.revision = new.approved_revision
				and d.owner_user_id = new.mailbox_user_id and d.status = 'approved'
				and (d.email_activity_id::text, d.subject, d.body, d.to_address::text, d.cc_address::text)
					= (new.manifest ->> 'source_activity_id', new.manifest ->> 'subject', new.manifest ->> 'body',
						new.manifest ->> 'to', new.manifest ->> 'cc'))
			or (new.previous_attempt_id is not null and (new.attempt_id is null or not exists (
				select from reply_draft_release previous where previous.draft_id = new.draft_id
					and previous.approved_revision = new.approved_revision - 1
					and previous.attempt_id = new.previous_attempt_id and previous.outcome = 'failed'
			))) then
			raise check_violation using message = 'a release belongs to the current approval or retries its failed predecessor',
				constraint = 'reply_draft_release_approval';
		end if;
		return new;
	end if;
	if old.outcome = 'confirmed_sent' and new.outcome = 'pending' and new.sent_item_id is null then
		sent_conflicted := reply_sent_capture_conflicts(old.mailbox_user_id, old.sent_item_id, old.binding_id);
	end if;
	if (old.attempt_id is not null and new.attempt_id is distinct from old.attempt_id)
		or (old.dispatched_at is not null and new.dispatched_at is distinct from old.dispatched_at)
		or (old.review_required_at is not null and new.review_required_at is distinct from old.review_required_at)
		or (old.binding_id is not null and new.binding_id is distinct from old.binding_id)
		or (not sent_conflicted and old.outcome <> 'pending'
			and (new.outcome, new.failure_reason, new.failed_at, new.sent_item_id, new.sent_at, new.confirmed_at)
				is distinct from (old.outcome, old.failure_reason, old.failed_at, old.sent_item_id, old.sent_at, old.confirmed_at))
		or (not sent_conflicted and old.email_activity_id is not null
			and new.email_activity_id is distinct from old.email_activity_id) then
		raise check_violation using message = 'a recorded reply dispatch or outcome cannot be replaced',
			constraint = 'reply_draft_release_facts_persist';
	end if;
	return new;
end $$;

create or replace trigger reply_draft_release_facts before insert or update on reply_draft_release
	for each row execute function keep_reply_draft_release_facts();

create or replace function lock_reply_sent_mailbox(mailbox uuid) returns void
language sql as $$
	select pg_advisory_xact_lock(hashtextextended('reply sent mailbox ' || mailbox::text, 0))
$$;

create or replace function reconcile_reply_sent_capture(mailbox uuid, binding text) returns void
language plpgsql security definer as $$
declare
	matched reply_draft_sent_capture;
begin
	if current_setting('engine.job', true) is distinct from 'mail_capture'
		or nullif(current_setting('engine.user_id', true), '')::uuid is distinct from mailbox then
		raise insufficient_privilege using message = 'only a mailbox capture job can reconcile its Sent items';
	end if;
	perform lock_reply_sent_mailbox(mailbox);
	select * into matched from reply_draft_sent_capture c
	where c.mailbox_user_id = mailbox and c.binding_id = binding
		and not reply_sent_capture_conflicts(mailbox, c.sent_item_id, binding);
	if not found then
		update reply_draft_release r
		set outcome = 'pending', sent_item_id = null, sent_at = null, confirmed_at = null, email_activity_id = null
		where r.mailbox_user_id = mailbox and r.outcome = 'confirmed_sent'
			and (r.binding_id = binding or r.sent_item_id in (
				select c.sent_item_id from reply_draft_sent_capture c
				where c.mailbox_user_id = mailbox and c.binding_id = binding
			))
			and reply_sent_capture_conflicts(mailbox, r.sent_item_id, r.binding_id);
		return;
	end if;

	update reply_draft_release r
	set outcome = 'confirmed_sent', sent_item_id = matched.sent_item_id,
		sent_at = matched.sent_at, confirmed_at = clock_timestamp(), email_activity_id = matched.email_activity_id
	where r.mailbox_user_id = mailbox and r.binding_id = binding and r.outcome = 'pending'
		and not exists (select from reply_draft_release other
			where other.mailbox_user_id = mailbox and other.sent_item_id = matched.sent_item_id);

	update reply_draft_release r set email_activity_id = matched.email_activity_id
	where r.mailbox_user_id = mailbox and r.binding_id = binding and r.sent_item_id = matched.sent_item_id
		and r.email_activity_id is null and matched.email_activity_id is not null;
end $$;

create or replace function record_reply_sent_capture(mailbox uuid, item text, binding text,
	outlook_sent_at timestamptz, filed_email uuid) returns void
language plpgsql security definer as $$
begin
	if current_setting('engine.job', true) is distinct from 'mail_capture'
		or nullif(current_setting('engine.user_id', true), '')::uuid is distinct from mailbox then
		raise insufficient_privilege using message = 'only a mailbox capture job can record its Sent items';
	end if;
	if binding is null then return; end if;
	perform lock_reply_sent_mailbox(mailbox);
	insert into reply_draft_sent_capture as c
		(mailbox_user_id, sent_item_id, binding_id, sent_at, email_activity_id)
	values (mailbox, item, binding, outlook_sent_at, filed_email)
	on conflict (mailbox_user_id, sent_item_id, binding_id) do update
	set sent_at = coalesce(c.sent_at, excluded.sent_at),
		email_activity_id = coalesce(c.email_activity_id, excluded.email_activity_id),
		ambiguous = c.ambiguous
			or (c.sent_at is not null and excluded.sent_at is not null and c.sent_at <> excluded.sent_at)
			or (c.email_activity_id is not null and excluded.email_activity_id is not null
				and c.email_activity_id <> excluded.email_activity_id);
	perform reconcile_reply_sent_capture(mailbox, binding);
end $$;

do $$ begin
	execute format('alter function email_reply_review_lock() set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function reply_sent_capture_conflicts(uuid,text,text) set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function reconcile_reply_sent_capture(uuid,text) set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function record_reply_sent_capture(uuid,text,text,timestamptz,uuid) set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function reply_sent_capture_conflicts(uuid,text,text),
	keep_reply_draft_release_facts(), lock_reply_sent_mailbox(uuid),
	lock_reply_review_conversation(text), email_reply_review_lock(),
	reconcile_reply_sent_capture(uuid,text), record_reply_sent_capture(uuid,text,text,timestamptz,uuid) from public;
grant execute on function lock_reply_sent_mailbox(uuid), reconcile_reply_sent_capture(uuid,text),
	lock_reply_review_conversation(text),
	record_reply_sent_capture(uuid,text,text,timestamptz,uuid) to engine;

alter table reply_draft_release enable row level security;
drop policy if exists reply_draft_release_engine on reply_draft_release;
create policy reply_draft_release_engine on reply_draft_release to engine using (true);
drop policy if exists reply_draft_release_reader on reply_draft_release;
create policy reply_draft_release_reader on reply_draft_release for select to engine_reader
	using (mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
grant select on reply_draft_release to engine, engine_reader;
grant select, insert on reply_draft_review_basis to engine;
grant insert (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256, attempt_id, previous_attempt_id)
	on reply_draft_release to engine;
grant update (claim_token, claim_expires_at, review_required_at, attempt_id, dispatched_at, binding_id, outcome, failure_reason, failed_at)
	on reply_draft_release to engine;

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
	if exists (select from reply_draft_release where draft_id = old.id) then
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

create or replace trigger reply_draft_delivery before insert or update on reply_draft
	for each row execute function reply_draft_delivery();

update reply_draft_release r
set outcome = 'pending', sent_item_id = null, sent_at = null, confirmed_at = null, email_activity_id = null
where r.outcome = 'confirmed_sent'
	and reply_sent_capture_conflicts(r.mailbox_user_id, r.sent_item_id, r.binding_id);

commit;
