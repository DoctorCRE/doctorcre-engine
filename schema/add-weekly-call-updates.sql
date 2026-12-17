-- Weekly pipeline call and per-reader updates (#3569). Run as the owner: psql -X -v ON_ERROR_STOP=1 -f schema/add-weekly-call-updates.sql
begin;
set local search_path = next, pg_temp;

alter table doc_event drop constraint if exists doc_event_kind_check,
	add constraint doc_event_kind_check check (kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list', 'weekly_call', 'weekly_update'
	)) not valid;
alter table doc_event validate constraint doc_event_kind_check;
alter table doc_preference_signal drop constraint if exists doc_preference_signal_job_kind_check,
	add constraint doc_preference_signal_job_kind_check check (job_kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list', 'weekly_call', 'weekly_update'
)) not valid;
alter table doc_preference_signal validate constraint doc_preference_signal_job_kind_check;

-- The weekly pipeline call: a shared session, each owner's private preparation and one update per reader.
create or replace function weekly_source_set(sources jsonb) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
return case when jsonb_typeof(sources) = 'array' then not exists (
	select from jsonb_array_elements(sources) source
	where jsonb_typeof(source) <> 'object'
		or (select array_agg(key order by key) from jsonb_object_keys(source) key) <> array['id', 'kind', 'revision']
		or jsonb_typeof(source -> 'revision') <> 'string' or source ->> 'revision' !~ '^\S{1,128}$'
		or source ->> 'kind' not in ('activity', 'email', 'document', 'tour_plan', 'offer', 'deal_phase_change',
			'next_step', 'weekly_call_excerpt')
		or source ->> 'id' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
) and jsonb_array_length(sources) = (
	select count(distinct (source ->> 'kind', source ->> 'id')) from jsonb_array_elements(sources) source
) else false end;

create table if not exists weekly_call (
	id uuid primary key default gen_random_uuid(),
	week_of date not null unique check (isfinite(week_of) and extract(isodow from week_of) = 1),
	opened_by_user_id uuid not null,
	opened_by_partner boolean not null generated always as (true) stored,
	started_at timestamptz not null default now() check (isfinite(started_at)),
	-- The wrap: the frozen cutoff that closes this call's evidence window.
	ended_at timestamptz check (isfinite(ended_at)),
	window_start timestamptz check (isfinite(window_start)),
	revision integer not null default 1 check (revision > 0),
	prepared_revision integer,
	foreign key (opened_by_user_id, opened_by_partner) references app_user (id, is_account_partner),
	constraint weekly_call_window check ((ended_at is null) = (window_start is null)
		and (ended_at is null or (window_start < ended_at
			and (ended_at at time zone 'America/Chicago')::date between week_of and week_of + 6))),
	constraint weekly_call_prepared check (prepared_revision is null
		or (ended_at is not null and prepared_revision between 1 and revision))
);

-- Joe's default: the window starts at the previous wrap, or seven Central days before the first one.
create or replace function keep_weekly_call() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.revision <> 1 or new.prepared_revision is not null then
			raise check_violation using constraint = 'weekly_call_revision', message = 'A weekly call starts at revision 1';
		end if;
	else
		if (new.week_of, new.opened_by_user_id, new.started_at) is distinct from (old.week_of, old.opened_by_user_id, old.started_at) then
			raise check_violation using constraint = 'weekly_call_identity', message = 'A weekly call keeps its week and opener';
		end if;
		if new.revision <> old.revision + 1 then
			raise check_violation using constraint = 'weekly_call_revision', message = 'A weekly call change needs its current revision';
		end if;
		if old.ended_at is not null and (new.ended_at, new.window_start) is distinct from (old.ended_at, old.window_start) then
			raise check_violation using constraint = 'weekly_call_cutoff', message = 'A wrapped call keeps its cutoff';
		end if;
	end if;
	if new.ended_at is not null and (tg_op = 'INSERT' or old.ended_at is null)
		and new.window_start is distinct from coalesce(
			(select max(c.ended_at) from weekly_call c where c.week_of < new.week_of and c.ended_at is not null),
			((new.ended_at at time zone 'America/Chicago') - interval '7 days') at time zone 'America/Chicago') then
		raise check_violation using constraint = 'weekly_call_window', message = 'The evidence window starts at the previous wrap';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_call before insert or update on weekly_call
	for each row execute function keep_weekly_call();

create table if not exists weekly_call_deal (
	call_id uuid not null references weekly_call,
	deal_id uuid not null references deal,
	evidence_revision integer not null default 1 check (evidence_revision > 0),
	sources jsonb not null default '[]' check (weekly_source_set(sources)),
	primary key (call_id, deal_id)
);

create table if not exists weekly_call_deal_owner (
	call_id uuid not null,
	deal_id uuid not null,
	owner_user_id uuid not null,
	owner_is_partner boolean not null generated always as (true) stored,
	evidence_revision integer not null default 1 check (evidence_revision > 0),
	sources jsonb not null default '[]' check (weekly_source_set(sources)),
	fingerprint text not null generated always as (md5(sources::text)) stored,
	primary key (call_id, deal_id, owner_user_id),
	foreign key (call_id, deal_id) references weekly_call_deal (call_id, deal_id),
	foreign key (owner_user_id, owner_is_partner) references app_user (id, is_account_partner)
);

create or replace function keep_weekly_evidence() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.evidence_revision <> 1 then
			raise check_violation using constraint = 'weekly_evidence_revision', message = 'Evidence starts at revision 1';
		end if;
		if tg_table_name = 'weekly_call_deal_owner' then
			if not exists (select from deal where id = new.deal_id and owner_user_id = new.owner_user_id) then
				raise check_violation using constraint = 'weekly_evidence_owner', message = 'Only the deal owner prepares private evidence';
			end if;
		end if;
	elsif new.evidence_revision <> old.evidence_revision + 1 then
		raise check_violation using constraint = 'weekly_evidence_revision', message = 'An evidence change needs its current revision';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_evidence before insert or update on weekly_call_deal
	for each row execute function keep_weekly_evidence();
create or replace trigger keep_weekly_evidence before insert or update on weekly_call_deal_owner
	for each row execute function keep_weekly_evidence();

create table if not exists weekly_call_input (
	id uuid primary key default gen_random_uuid(),
	call_id uuid not null references weekly_call,
	attempt_id uuid not null unique,
	source_kind text not null check (source_kind in ('recording', 'media', 'text')),
	consented_by_user_id uuid not null,
	consenting_partner boolean not null generated always as (true) stored,
	consented_at timestamptz not null default now() check (isfinite(consented_at)),
	expires_at timestamptz not null check (isfinite(expires_at)),
	status text not null default 'open' check (status in ('open', 'incomplete', 'sealed', 'excluded', 'discarded')),
	recorder_until timestamptz check (isfinite(recorder_until)),
	object_key text not null unique check (object_key ~ '^weekly-calls/[0-9a-f]{32}$'),
	upload_id text check (upload_id ~ '\S'),
	content_sha256 text check (content_sha256 ~ '^[0-9a-f]{64}$'),
	byte_count bigint check (byte_count > 0),
	extraction_work_id uuid unique references doc_work,
	unique (id, call_id),
	foreign key (consented_by_user_id, consenting_partner) references app_user (id, is_account_partner),
	constraint weekly_call_input_expiry check (expires_at > consented_at),
	constraint weekly_call_input_recorder check (
		recorder_until is null or (source_kind = 'recording' and status = 'open')),
	constraint weekly_call_input_sealed check (
		(status <> 'sealed' or num_nonnulls(content_sha256, byte_count, extraction_work_id) = 3)
		and (extraction_work_id is null or status in ('sealed', 'excluded'))
		and (content_sha256 is null) = (byte_count is null)
		and (byte_count is null or byte_count <= case source_kind when 'text' then 2097152 else 2147483648 end))
);
create unique index if not exists weekly_call_input_one_recorder on weekly_call_input (call_id)
	where recorder_until is not null;
create unique index if not exists weekly_call_input_content on weekly_call_input (call_id, content_sha256)
	where status = 'sealed';

create table if not exists weekly_call_part (
	input_id uuid not null references weekly_call_input,
	number integer not null check (number between 1 and 10000),
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	byte_count integer not null check (byte_count between 1 and 8388608),
	etag text check (etag ~ '\S'),
	primary key (input_id, number)
);

create or replace function keep_weekly_call_input() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.status <> 'open' or num_nonnulls(new.content_sha256, new.extraction_work_id) > 0 then
			raise check_violation using constraint = 'weekly_call_input_transition', message = 'An input starts open and empty';
		end if;
		return new;
	end if;
	if (new.call_id, new.attempt_id, new.source_kind, new.consented_by_user_id, new.consented_at, new.expires_at, new.object_key)
		is distinct from (old.call_id, old.attempt_id, old.source_kind, old.consented_by_user_id, old.consented_at, old.expires_at, old.object_key)
		or old.status in ('excluded', 'discarded')
		or (old.status = 'sealed' and (new.status <> 'excluded'
			or (new.content_sha256, new.byte_count, new.extraction_work_id) is distinct from (old.content_sha256, old.byte_count, old.extraction_work_id))) then
		raise check_violation using constraint = 'weekly_call_input_transition', message = 'A finished input cannot change';
	end if;
	if new.status = 'sealed' and old.status <> 'sealed' then
		if clock_timestamp() >= new.expires_at then
			raise check_violation using constraint = 'weekly_call_input_expired', message = 'An expired input cannot publish results';
		end if;
		if new.source_kind <> 'text' and (
			select count(*) is distinct from max(number) or sum(byte_count) is distinct from new.byte_count or count(etag) <> count(*)
			from weekly_call_part where input_id = new.id
		) then
			raise check_violation using constraint = 'weekly_call_input_bytes', message = 'Seal only contiguous verified parts';
		end if;
		if not exists (
			select from doc_work w join doc_event e on e.id = w.event_id
			where w.id = new.extraction_work_id and e.job_id = w.id and e.kind = 'weekly_call'
				and e.record_kind = 'weekly_call_input' and e.record_id = new.id
				and e.occurrence_key = 'weekly_call:' || new.id
				and e.owner_user_id = new.consented_by_user_id and w.owner_user_id = new.consented_by_user_id
		) then
			raise check_violation using constraint = 'weekly_call_input_work', message = 'A sealed input queues its own extraction';
		end if;
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_call_input before insert or update on weekly_call_input
	for each row execute function keep_weekly_call_input();

create or replace function keep_weekly_call_part() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if not exists (
		select from weekly_call_input i
		where i.id = new.input_id and i.status in ('open', 'incomplete') and i.source_kind <> 'text'
			and clock_timestamp() < i.expires_at
	) or (tg_op = 'UPDATE' and ((new.input_id, new.number, new.sha256, new.byte_count) is distinct from
		(old.input_id, old.number, old.sha256, old.byte_count) or old.etag is not null)) then
		raise check_violation using constraint = 'weekly_call_part_immutable', message = 'A reserved part keeps its bytes';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_call_part before insert or update on weekly_call_part
	for each row execute function keep_weekly_call_part();

create table if not exists weekly_call_excerpt (
	id uuid primary key default gen_random_uuid(),
	input_id uuid not null,
	call_id uuid not null,
	start_offset integer not null check (start_offset >= 0),
	end_offset integer not null,
	start_ms integer,
	end_ms integer,
	status text not null default 'proposed' check (status in ('proposed', 'unassigned', 'filed', 'excluded')),
	proposed_deal_id uuid references deal,
	deal_id uuid,
	decided_by_user_id uuid,
	decided_by_partner boolean not null generated always as (true) stored,
	note_activity_id uuid unique,
	note_kind text not null generated always as ('note') stored,
	revision integer not null default 1 check (revision > 0),
	foreign key (input_id, call_id) references weekly_call_input (id, call_id),
	foreign key (call_id, deal_id) references weekly_call_deal (call_id, deal_id),
	foreign key (note_activity_id, note_kind) references activity (id, kind),
	foreign key (decided_by_user_id, decided_by_partner) references app_user (id, is_account_partner),
	unique (input_id, start_offset, end_offset),
	constraint weekly_call_excerpt_range check (end_offset > start_offset
		and (start_ms is null) = (end_ms is null) and (start_ms is null or (start_ms >= 0 and start_ms < end_ms))),
	constraint weekly_call_excerpt_decision check (
		case status
			when 'filed' then num_nonnulls(deal_id, decided_by_user_id, note_activity_id) = 3
			when 'excluded' then num_nonnulls(deal_id, note_activity_id) = 0
			else num_nonnulls(deal_id, decided_by_user_id, note_activity_id) = 0
		end and (status <> 'proposed' or proposed_deal_id is not null)),
	constraint weekly_call_excerpt_overlap exclude using gist (
		input_id with =, int4range(start_offset, end_offset) with &&) where (status <> 'excluded')
);

create or replace function keep_weekly_call_excerpt() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.revision <> 1 or new.status not in ('proposed', 'unassigned') or not exists (
			select from weekly_call_input
			where id = new.input_id and status = 'sealed' and clock_timestamp() < expires_at
		) then
			raise check_violation using constraint = 'weekly_call_excerpt_transition', message = 'Only a sealed, unexpired input proposes excerpts';
		end if;
		return new;
	end if;
	if new.revision <> old.revision + 1 then
		raise check_violation using constraint = 'weekly_call_excerpt_revision', message = 'An excerpt decision needs its current revision';
	end if;
	if (new.input_id, new.call_id) is distinct from (old.input_id, old.call_id)
		or old.status = 'excluded'
		or (old.status = 'filed' and (new.status <> 'unassigned'
			or (new.start_offset, new.end_offset) is distinct from (old.start_offset, old.end_offset)))
		or (new.status = 'filed' and not exists (
			select from weekly_call_input where id = new.input_id and clock_timestamp() < expires_at)) then
		raise check_violation using constraint = 'weekly_call_excerpt_transition', message = 'This excerpt decision is not allowed';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_call_excerpt before insert or update on weekly_call_excerpt
	for each row execute function keep_weekly_call_excerpt();

create or replace function check_weekly_excerpt_note() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if (select count(*) filter (where deal_id = new.deal_id) = 1 and count(*) = 1
			from activity_about where activity_id = new.note_activity_id) is not true then
		raise check_violation using constraint = 'weekly_call_excerpt_note', message = 'A filed excerpt is one note on its one deal';
	end if;
	return null;
end $$;
drop trigger if exists weekly_call_excerpt_note on weekly_call_excerpt;
create constraint trigger weekly_call_excerpt_note after insert or update on weekly_call_excerpt
	deferrable initially deferred for each row when (new.status = 'filed') execute function check_weekly_excerpt_note();

create table if not exists weekly_update (
	id uuid primary key default gen_random_uuid(),
	call_id uuid not null,
	deal_id uuid not null,
	owner_user_id uuid not null,
	audience text not null check (audience in ('client', 'vendor')),
	-- Relationship and contact are reread under lock at each use, so a party can leave the deal.
	party_id uuid not null,
	role text not null,
	contact_id uuid not null,
	address email_address not null,
	evidence jsonb not null check (weekly_source_set(evidence)),
	basis_digest text not null check (basis_digest ~ '^[0-9a-f]{64}$'),
	revision integer not null default 1 check (revision > 0),
	event_id uuid unique references doc_event,
	turn_id uuid unique,
	retired_at timestamptz check (isfinite(retired_at)),
	foreign key (call_id, deal_id, owner_user_id) references weekly_call_deal_owner (call_id, deal_id, owner_user_id),
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id),
	unique (call_id, deal_id, contact_id, revision),
	constraint weekly_update_audience check (case audience
		when 'client' then role in ('client', 'client_contact')
		else role in ('attorney', 'lender', 'title', 'cpa', 'contractor', 'architect', 'equipment_it') end)
);
create unique index if not exists weekly_update_current on weekly_update (call_id, deal_id, contact_id)
	where retired_at is null;

-- Revisions count every owner's copies for the same reader.
create or replace function keep_weekly_update() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.retired_at is not null or new.revision <> 1 + coalesce((
			select max(revision) from weekly_update
			where (call_id, deal_id, contact_id) = (new.call_id, new.deal_id, new.contact_id)), 0) then
			raise check_violation using constraint = 'weekly_update_revision', message = 'A new copy follows the retired one';
		end if;
	elsif (new.call_id, new.deal_id, new.owner_user_id, new.audience, new.party_id, new.role, new.contact_id,
			new.address, new.evidence, new.basis_digest, new.revision)
		is distinct from (old.call_id, old.deal_id, old.owner_user_id, old.audience, old.party_id, old.role, old.contact_id,
			old.address, old.evidence, old.basis_digest, old.revision)
		or (old.event_id is not null and new.event_id is distinct from old.event_id)
		or (old.turn_id is not null and new.turn_id is distinct from old.turn_id)
		or (old.retired_at is not null and new.retired_at is distinct from old.retired_at) then
		raise check_violation using constraint = 'weekly_update_destination', message = 'A weekly copy keeps its reader, basis and draft';
	elsif new.retired_at is not null and old.retired_at is null and exists (
		select from reply_draft_release r
		where r.doc_email_draft_id = new.turn_id and r.mailbox_user_id = new.owner_user_id
			and (r.outcome = 'confirmed_sent' or (r.outcome = 'pending' and (r.dispatched_at is not null or r.review_required_at is null)))
	) then
		raise check_violation using constraint = 'weekly_update_released', message = 'A sent or unresolved copy cannot be replaced';
	end if;
	if new.event_id is not null and not exists (
		select from doc_event e
		where e.id = new.event_id and e.kind = 'weekly_update' and e.owner_user_id = new.owner_user_id
			and e.record_kind = 'deal' and e.record_id = new.deal_id and e.occurrence_key = 'weekly_update:' || new.id
			and (e.job_id is null or exists (
				select from doc_work w where w.id = e.job_id and w.event_id = e.id and w.owner_user_id = new.owner_user_id))
	) then
		raise check_violation using constraint = 'weekly_update_event', message = 'A weekly copy has its own Doc work';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_update before insert or update on weekly_update
	for each row execute function keep_weekly_update();

-- Readiness and approval run as Doc work, which cannot read the private copy itself.
create or replace function check_weekly_update_work() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (select from doc_event where id = new.event_id and kind = 'weekly_update') and not exists (
		select from weekly_update u join doc_email_draft d on d.id = u.turn_id and d.owner_user_id = u.owner_user_id
		where u.event_id = new.event_id and u.owner_user_id = new.owner_user_id and u.retired_at is null
			and d.target_kind = 'deal' and d.target_id = u.deal_id
			and d.recipients = array[u.address] and cardinality(d.document_ids) = 0
			and (new.state <> 'approved' or d.approval_id is not null)
	) then
		raise check_violation using constraint = 'weekly_update_ready', message = 'Ready weekly work needs its own saved draft for one reader';
	end if;
	return null;
end $$;
drop trigger if exists weekly_update_ready on doc_work;
create constraint trigger weekly_update_ready after insert or update of state on doc_work
	deferrable initially deferred for each row when (new.state in ('ready', 'approved')) execute function check_weekly_update_work();

create or replace function keep_weekly_draft() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (select from weekly_update u where u.turn_id = new.id
		and (new.target_kind, new.target_id, new.recipients) is distinct from ('deal', u.deal_id, array[u.address]::email_address[])) then
		raise check_violation using constraint = 'weekly_update_draft', message = 'A weekly draft keeps its deal and one reader';
	end if;
	return new;
end $$;
create or replace trigger keep_weekly_draft before insert or update on doc_email_draft
	for each row execute function keep_weekly_draft();

alter table weekly_call enable row level security;
alter table weekly_call_deal enable row level security;
alter table weekly_call_deal_owner enable row level security;
alter table weekly_call_input enable row level security;
alter table weekly_call_part enable row level security;
alter table weekly_call_excerpt enable row level security;
alter table weekly_update enable row level security;

drop policy if exists weekly_call_partner on weekly_call;
create policy weekly_call_partner on weekly_call to engine
	using (knowledge_partner() is not null) with check (knowledge_partner() is not null);
drop policy if exists weekly_call_deal_partner on weekly_call_deal;
create policy weekly_call_deal_partner on weekly_call_deal to engine
	using (knowledge_partner() is not null) with check (knowledge_partner() is not null);
drop policy if exists weekly_call_deal_owner_own on weekly_call_deal_owner;
create policy weekly_call_deal_owner_own on weekly_call_deal_owner to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());
drop policy if exists weekly_call_input_partner on weekly_call_input;
create policy weekly_call_input_partner on weekly_call_input for select to engine
	using (knowledge_partner() is not null);
drop policy if exists weekly_call_input_add on weekly_call_input;
create policy weekly_call_input_add on weekly_call_input for insert to engine
	with check (consented_by_user_id = knowledge_partner());
drop policy if exists weekly_call_input_change on weekly_call_input;
create policy weekly_call_input_change on weekly_call_input for update to engine
	using (consented_by_user_id = knowledge_partner()) with check (consented_by_user_id = knowledge_partner());
drop policy if exists weekly_call_input_claim on weekly_call_input;
create policy weekly_call_input_claim on weekly_call_input for select to engine
	using (current_setting('engine.job', true) = 'doc_work' and status = 'sealed'
		and exists (select from doc_work w where w.id = extraction_work_id and w.state = 'working'));
drop policy if exists weekly_call_part_importer on weekly_call_part;
create policy weekly_call_part_importer on weekly_call_part to engine
	using (exists (select from weekly_call_input i where i.id = input_id and i.consented_by_user_id = knowledge_partner()))
	with check (exists (select from weekly_call_input i where i.id = input_id and i.consented_by_user_id = knowledge_partner()));
drop policy if exists weekly_call_excerpt_partner on weekly_call_excerpt;
create policy weekly_call_excerpt_partner on weekly_call_excerpt to engine
	using (knowledge_partner() is not null) with check (knowledge_partner() is not null);
drop policy if exists weekly_call_excerpt_claim on weekly_call_excerpt;
create policy weekly_call_excerpt_claim on weekly_call_excerpt for all to engine
	using (current_setting('engine.job', true) = 'doc_work' and exists (
		select from weekly_call_input i join doc_work w on w.id = i.extraction_work_id
		where i.id = input_id and w.state = 'working'))
	with check (current_setting('engine.job', true) = 'doc_work' and status in ('proposed', 'unassigned') and exists (
		select from weekly_call_input i join doc_work w on w.id = i.extraction_work_id
		where i.id = input_id and w.state = 'working'));
drop policy if exists weekly_update_own on weekly_update;
create policy weekly_update_own on weekly_update to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());

revoke all on weekly_call, weekly_call_deal, weekly_call_deal_owner, weekly_call_input, weekly_call_part,
	weekly_call_excerpt, weekly_update from public, engine_reader;
grant select, insert on weekly_call, weekly_call_deal, weekly_call_deal_owner, weekly_call_input, weekly_call_part,
	weekly_call_excerpt, weekly_update to engine;
grant update (ended_at, window_start, revision, prepared_revision) on weekly_call to engine;
grant update (evidence_revision, sources) on weekly_call_deal, weekly_call_deal_owner to engine;
grant update (status, recorder_until, upload_id, content_sha256, byte_count, extraction_work_id) on weekly_call_input to engine;
grant update (etag) on weekly_call_part to engine;
grant update (start_offset, end_offset, start_ms, end_ms, status, proposed_deal_id, deal_id, decided_by_user_id,
	note_activity_id, revision) on weekly_call_excerpt to engine;
grant update (event_id, turn_id, retired_at) on weekly_update to engine;
revoke all on function weekly_source_set(jsonb), keep_weekly_call(), keep_weekly_evidence(), keep_weekly_call_input(),
	keep_weekly_call_part(), keep_weekly_call_excerpt(), check_weekly_excerpt_note(), keep_weekly_update(),
	check_weekly_update_work(), keep_weekly_draft() from public;
grant execute on function weekly_source_set(jsonb) to engine;

commit;
