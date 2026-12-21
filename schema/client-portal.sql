begin;
set local search_path = next, pg_temp;

do $$
begin
	begin create role client_portal nologin;
	exception when duplicate_object or unique_violation then null; end;
	begin create role client_portal_preview nologin;
	exception when duplicate_object or unique_violation then null; end;
	begin create role portal_projection_owner nologin;
	exception when duplicate_object or unique_violation then null; end;
	begin
		create role engine_client_portal login noinherit;
		grant client_portal, client_portal_preview to engine_client_portal with inherit false;
	exception when duplicate_object or unique_violation then null; end;
end $$;

create function portal_check_roles() returns void
language plpgsql set search_path = next, pg_temp as $$
begin
	if exists (
		select from pg_roles
		where rolname in ('engine_client_portal', 'client_portal', 'client_portal_preview', 'portal_projection_owner')
			and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication
				or rolcanlogin <> (rolname = 'engine_client_portal')
				or (rolname = 'engine_client_portal' and rolinherit))
	) or exists (
		select from pg_auth_members
		where member in ('client_portal'::regrole, 'client_portal_preview'::regrole, 'portal_projection_owner'::regrole)
	) or (
		select array_agg(distinct roleid::regrole::text order by roleid::regrole::text)
		from pg_auth_members where member = 'engine_client_portal'::regrole
	) is distinct from array['client_portal', 'client_portal_preview'] or exists (
		select from pg_auth_members
		where member = 'engine_client_portal'::regrole and (admin_option or inherit_option or not set_option)
	) or exists (
		select from pg_shdepend
		where refclassid = 'pg_authid'::regclass and deptype = 'o'
			and refobjid in ('engine_client_portal'::regrole, 'client_portal'::regrole, 'client_portal_preview'::regrole)
	) then
		raise exception 'portal roles hold rights beyond their grants';
	end if;
end $$;
revoke execute on function portal_check_roles() from public;
select portal_check_roles();

grant usage on schema next to client_portal, client_portal_preview, portal_projection_owner;

-- DB-2
alter table party_email add unique (id, party_id);

create table portal_contact (
	party_id uuid primary key references party,
	email_id uuid not null unique,
	mailbox_digest bytea not null,
	revoked_at timestamptz,
	foreign key (email_id, party_id) references party_email (id, party_id) on delete cascade
);

create unique index portal_contact_live_mailbox on portal_contact (mailbox_digest) where revoked_at is null;

create function portal_contact_mailbox() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
begin
	select sha256(convert_to(lower(e.address), 'UTF8')) into new.mailbox_digest
	from party_email e join party p on p.id = e.party_id
	where (e.id, e.party_id) = (new.email_id, new.party_id) and p.kind = 'person'
	for share of e, p;
	if tg_op = 'UPDATE' and new.mailbox_digest is distinct from old.mailbox_digest then
		update portal_session set revoked_at = statement_timestamp()
		where party_id = old.party_id and kind = 'client' and revoked_at is null;
		update portal_sign_in_link set used_at = statement_timestamp()
		where party_id = old.party_id and used_at is null;
	end if;
	return new;
end $$;
revoke execute on function portal_contact_mailbox() from public;
create trigger portal_contact_mailbox before insert or update of email_id, party_id, mailbox_digest
on portal_contact for each row execute function portal_contact_mailbox();

create function portal_sync_mailbox() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
begin
	update portal_contact set email_id = new.id where email_id = new.id;
	return null;
end $$;
revoke execute on function portal_sync_mailbox() from public;
create trigger portal_sync_mailbox after update of address on party_email
for each row when (old.address is distinct from new.address) execute function portal_sync_mailbox();

create table portal_enrollment (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null,
	party_id uuid not null references portal_contact on delete cascade,
	deal_party_role text not null check (deal_party_role in ('client', 'client_contact')),
	enrolled_by uuid not null references app_user,
	enrolled_at timestamptz not null default statement_timestamp(),
	revoked_at timestamptz,
	foreign key (deal_id, party_id, deal_party_role) references deal_party on delete cascade
);

create unique index portal_enrollment_live on portal_enrollment (party_id, deal_id) where revoked_at is null;

create table portal_tour_revision (
	id uuid primary key default gen_random_uuid(),
	tour_plan_id uuid not null references tour_plan,
	plan_revision integer not null check (plan_revision > 0),
	itinerary jsonb not null check (jsonb_typeof(itinerary) = 'object'
		and jsonb_typeof(itinerary -> 'stops') is not distinct from 'array'),
	published_at timestamptz not null default statement_timestamp(),
	unique (tour_plan_id, plan_revision)
);

create table portal_release (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	kind text not null check (kind in ('deal_summary', 'critical_date', 'next_step', 'document_version',
		'tour_revision', 'client_copy', 'website_revision', 'property')),
	subject_id uuid,
	website_slug text,
	website_revision integer,
	released_by uuid not null references app_user,
	released_at timestamptz not null default statement_timestamp(),
	withdrawn_at timestamptz,
	base_rent_psf_year numeric check (base_rent_psf_year >= 0),
	estimated_opex_psf_year numeric check (estimated_opex_psf_year >= 0),
	rentable_sq_ft integer check (rentable_sq_ft > 0),
	cost_as_of_on date,
	build_out_contribution text,
	parking_summary text,
	space_notes text,
	suite_label text,
	photo_object_key text check (photo_object_key ~ '\S'),
	foreign key (website_slug, website_revision) references deal_client_website_revision,
	check (case when kind = 'website_revision' then subject_id is null and num_nonnulls(website_slug, website_revision) = 2
		else subject_id is not null and num_nonnulls(website_slug, website_revision) = 0 end),
	check (kind = 'property' or num_nonnulls(base_rent_psf_year, estimated_opex_psf_year, rentable_sq_ft,
		cost_as_of_on, build_out_contribution, parking_summary, space_notes, suite_label, photo_object_key) = 0)
);

create unique index portal_release_live_subject on portal_release (deal_id, kind, subject_id)
	where withdrawn_at is null and subject_id is not null;
create unique index portal_release_live_website on portal_release (deal_id)
	where withdrawn_at is null and kind = 'website_revision';

create unique index portal_release_deal_kind on portal_release (id, deal_id, kind);

create table portal_sign_in_challenge (
	challenge_digest text primary key check (challenge_digest ~ '^[0-9a-f]{64}$'),
	address_digest text not null check (address_digest ~ '^[0-9a-f]{64}$'),
	ip_digest text not null check (ip_digest ~ '^[0-9a-f]{64}$'),
	created_at timestamptz not null default statement_timestamp()
);
create index portal_sign_in_challenge_by_ip on portal_sign_in_challenge (ip_digest, created_at);
create index portal_sign_in_challenge_by_address on portal_sign_in_challenge (address_digest, created_at);

create table portal_sign_in_link (
	token_digest text primary key check (token_digest ~ '^[0-9a-f]{64}$'),
	challenge_digest text not null unique references portal_sign_in_challenge,
	party_id uuid not null references portal_contact on delete cascade,
	email_id uuid not null references party_email on delete cascade,
	destination uuid,
	expires_at timestamptz not null default statement_timestamp() + interval '15 minutes',
	used_at timestamptz
);
create index portal_sign_in_link_live_contact on portal_sign_in_link (party_id) where used_at is null;

create table portal_preview_grant (
	digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
	partner_user_id uuid not null references app_user,
	partner_session_ref text not null check (partner_session_ref <> ''),
	party_id uuid not null references portal_contact on delete cascade,
	deal_id uuid not null references deal,
	expires_at timestamptz not null default statement_timestamp() + interval '60 seconds'
);

create table portal_session (
	digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
	kind text not null check (kind in ('client', 'preview')),
	party_id uuid not null references portal_contact on delete cascade,
	email_id uuid references party_email on delete cascade,
	deal_id uuid references deal,
	partner_user_id uuid references app_user,
	partner_session_ref text,
	created_at timestamptz not null default statement_timestamp(),
	last_seen_at timestamptz not null default statement_timestamp(),
	expires_at timestamptz not null,
	revoked_at timestamptz,
	check (case when kind = 'client' then email_id is not null and num_nonnulls(deal_id, partner_user_id, partner_session_ref) = 0
		else email_id is null and num_nonnulls(deal_id, partner_user_id, partner_session_ref) = 3 end),
	check (expires_at > created_at and expires_at <= created_at +
		case when kind = 'client' then interval '168 hours' else interval '60 minutes' end),
	check (last_seen_at >= created_at)
);
create index portal_session_contact on portal_session (party_id) where revoked_at is null;
create index portal_session_partner on portal_session (partner_session_ref) where kind = 'preview' and revoked_at is null;

create table portal_document_request (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	party_id uuid not null references party,
	label text not null check (label ~ '\S'),
	due_on date,
	requested_by uuid not null references app_user,
	state text not null default 'requested' check (state in ('requested', 'in_review', 'accepted')),
	accepted_types text[] not null default array['application/pdf', 'image/jpeg', 'image/png']
		check (cardinality(accepted_types) > 0 and accepted_types <@ array['application/pdf', 'image/jpeg', 'image/png']),
	review_note text,
	unique (id, deal_id, party_id)
);
create index portal_document_request_contact on portal_document_request (party_id, deal_id);

create table portal_upload (
	id uuid primary key default gen_random_uuid(),
	request_id uuid not null,
	deal_id uuid not null,
	uploaded_by uuid not null,
	attempt uuid not null,
	quarantine_key text not null unique check (quarantine_key ~ '^portal-quarantine/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
	bytes integer not null check (bytes between 1 and 26214400),
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	mime text not null check (mime in ('application/pdf', 'image/jpeg', 'image/png')),
	state text not null check (state in ('checking', 'in_review', 'accepted', 'needs_reupload')),
	created_at timestamptz not null default statement_timestamp(),
	review_note text,
	document_id uuid unique,
	activity_id uuid unique references activity,
	foreign key (request_id, deal_id, uploaded_by) references portal_document_request (id, deal_id, party_id),
	foreign key (document_id, deal_id) references document (id, deal_id),
	unique (request_id, attempt),
	check ((state = 'accepted') = (document_id is not null))
);
create index portal_upload_contact on portal_upload (uploaded_by, deal_id);

create table portal_property_reaction (
	deal_id uuid not null,
	property_id uuid not null,
	party_id uuid references party,
	reaction text not null check (reaction in ('love', 'maybe', 'pass')),
	note text,
	tags text[] not null default '{}',
	updated_at timestamptz not null default statement_timestamp(),
	legacy_provenance text,
	legacy_website_slug text,
	legacy_website_revision integer,
	foreign key (legacy_website_slug, legacy_website_revision) references deal_client_website_revision,
	foreign key (deal_id, property_id) references deal_property,
	unique nulls not distinct (deal_id, property_id, party_id),
	check (party_id is not null or legacy_provenance is not null),
	check (num_nonnulls(legacy_provenance, legacy_website_slug, legacy_website_revision) in (0, 3))
);

create table portal_tour_response (
	tour_revision_id uuid not null references portal_tour_revision,
	party_id uuid not null references party,
	response text not null check (response in ('confirmed', 'needs_reschedule')),
	note text,
	stop_notes jsonb not null default '{}' check (jsonb_typeof(stop_notes) = 'object'),
	primary key (tour_revision_id, party_id)
);

create table portal_website_redirect (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null unique references deal,
	legacy_slug text unique references deal_client_website,
	parity_checked_at timestamptz,
	migrated_at timestamptz,
	disabled_at timestamptz,
	check (migrated_at is null or (legacy_slug is not null and parity_checked_at is not null))
);

create table portal_message (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	author_party_id uuid references party,
	author_user_id uuid references app_user,
	body text not null check (body ~ '\S'),
	sent_at timestamptz not null default statement_timestamp(),
	idempotency_key uuid,
	activity_id uuid not null unique references activity,
	check (num_nonnulls(author_party_id, author_user_id) = 1),
	check ((author_party_id is not null) = (idempotency_key is not null)),
	unique (deal_id, author_party_id, idempotency_key)
);
create index portal_message_thread on portal_message (deal_id, sent_at, id);

create table portal_message_seen (
	deal_id uuid not null references deal,
	party_id uuid not null references party,
	last_seen_at timestamptz not null default statement_timestamp(),
	primary key (deal_id, party_id)
);

create table portal_message_notice (
	message_id uuid not null references portal_message,
	party_id uuid not null references party,
	primary key (message_id, party_id)
);

-- DB-5 and DB-7. FORCE RLS covers the migration owner too.
do $$
declare relation regclass;
begin
	for relation in
		select oid::regclass from pg_class
		where relnamespace = 'next'::regnamespace and relkind = 'r' and starts_with(relname, 'portal_')
	loop
		execute format('alter table %s enable row level security', relation);
		execute format('alter table %s force row level security', relation);
		execute format('create policy portal_owner on %s to %I using (true) with check (true)', relation, current_user);
	end loop;
end $$;

do $$
declare relation regclass;
begin
	foreach relation in array array['portal_contact', 'portal_enrollment', 'portal_release', 'portal_preview_grant',
		'portal_session', 'portal_document_request', 'portal_upload', 'portal_property_reaction', 'portal_tour_revision',
		'portal_tour_response', 'portal_website_redirect', 'portal_message', 'portal_message_notice']::regclass[]
	loop
		execute format('create policy portal_partner on %s to engine using (true) with check (true)', relation);
	end loop;
end $$;

create table portal_mail_delivery (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid references deal,
	party_id uuid not null references party,
	email_address text not null check (btrim(email_address) <> ''),
	kind text not null check (kind in ('invite', 'sign_in', 'message', 'website', 'tour', 'file_request', 'file_reupload')),
	subject_ref uuid,
	sender_user_id uuid references app_user,
	retry_of uuid unique references portal_mail_delivery,
	status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
	error_code text,
	error_detail text check (char_length(error_detail) <= 200),
	attempted_at timestamptz not null default statement_timestamp(),
	sent_at timestamptz,
	created_at timestamptz not null default statement_timestamp(),
	check (case when kind = 'sign_in' then num_nonnulls(deal_id, subject_ref, sender_user_id) = 0
		else num_nonnulls(deal_id, subject_ref, sender_user_id) = 3 end),
	check (retry_of is null or kind not in ('invite', 'sign_in')),
	check ((status = 'sent') = (sent_at is not null)),
	check (case when status = 'failed' then error_code is not null
		else num_nonnulls(error_code, error_detail) = 0 end)
);
create unique index portal_mail_delivery_subject on portal_mail_delivery (deal_id, party_id, kind, subject_ref)
	where retry_of is null and subject_ref is not null;
create unique index portal_mail_delivery_invite_pending on portal_mail_delivery (deal_id, party_id)
	where kind = 'invite' and status = 'pending';
create index portal_mail_delivery_contact on portal_mail_delivery (party_id, deal_id, attempted_at desc, id desc);

alter table portal_mail_delivery enable row level security;
alter table portal_mail_delivery force row level security;
do $$
begin
	execute format('create policy portal_owner on portal_mail_delivery to %I
		using (current_user = pg_get_userbyid((select relowner from pg_class where oid = ''next.portal_mail_delivery''::regclass)))', current_user);
end $$;
create policy portal_partner on portal_mail_delivery to engine using (current_user = 'engine');

grant select, insert on portal_contact, portal_enrollment, portal_release, portal_preview_grant,
	portal_document_request, portal_property_reaction, portal_tour_revision, portal_website_redirect,
	portal_message, portal_message_notice, portal_mail_delivery to engine;
grant update (status, sent_at, error_code, error_detail) on portal_mail_delivery to engine;
grant select on portal_document_request, portal_upload, portal_tour_response to engine;
grant select (party_id, kind, partner_session_ref, revoked_at, created_at) on portal_session to engine;
grant update (email_id, revoked_at) on portal_contact to engine;
grant update (revoked_at) on portal_enrollment, portal_session to engine;
grant update (withdrawn_at, base_rent_psf_year, estimated_opex_psf_year, rentable_sq_ft, cost_as_of_on,
	build_out_contribution, parking_summary, space_notes, suite_label, photo_object_key) on portal_release to engine;
grant update (label, due_on, state, accepted_types, review_note) on portal_document_request to engine;
grant update (state, document_id, review_note) on portal_upload to engine;
grant update (reaction, note, tags, updated_at) on portal_property_reaction to engine;
grant update (legacy_slug, parity_checked_at, migrated_at, disabled_at) on portal_website_redirect to engine;
grant select, insert on deal_client_website_revision, deal_client_website_property, deal_client_website_photo_approval to engine;
grant update (published_at) on deal_client_website_revision to engine;
grant update (disabled_at, password_hash, changed_at) on deal_client_website to engine;
create policy portal_website_release_reader on portal_release
	for select to engine_reader using (kind = 'website_revision');
grant select (id, deal_id, kind, released_at, withdrawn_at) on portal_release to engine_reader;
create policy portal_website_redirect_reader on portal_website_redirect
	for select to engine_reader using (disabled_at is null);
grant select (id, deal_id, disabled_at) on portal_website_redirect to engine_reader;

create table portal_presentation_release (
	release_id uuid primary key,
	deal_id uuid not null,
	kind text not null check (kind in ('website_revision', 'tour_revision')),
	draft_revision integer not null,
	projection jsonb not null check (jsonb_typeof(projection) = 'object'),
	pdf_sha256 text check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
	pdf_object_key text check (pdf_object_key ~ '\S'),
	foreign key (release_id, deal_id, kind) references portal_release (id, deal_id, kind),
	foreign key (deal_id, draft_revision) references deal_presentation_revision (deal_id, revision),
	check (case kind when 'tour_revision' then
		num_nonnulls(pdf_sha256, pdf_object_key) = 2
		and projection ->> 'kind' is not distinct from 'tour'
		and projection ->> 'pdf' is not distinct from pdf_sha256
	else num_nonnulls(pdf_sha256, pdf_object_key) = 0
		and projection ->> 'kind' is not distinct from 'website'
	end)
);
alter table portal_presentation_release enable row level security;
alter table portal_presentation_release force row level security;
create policy portal_presentation_partner on portal_presentation_release to engine using (
	exists (select from portal_release r where r.id = portal_presentation_release.release_id)
);
revoke all on portal_presentation_release from public;
grant select, insert on portal_presentation_release to engine;
grant select (release_id, deal_id, kind, projection) on portal_presentation_release to portal_projection_owner;

-- DB-3 and DB-4
create function portal_deal_scope(wanted_deal uuid) returns text
language sql stable set search_path = next, pg_temp as $$
	select case
		when coalesce(latest.phase, imported.phase) = 'dead' then null
		when coalesce(latest.phase, imported.phase) in ('closed', 'invoiced')
			or imported.closed_on is not null and latest.phase is null then
			case when coalesce(closed.happened_at, imported.closed_on::timestamptz, latest.happened_at)
				> statement_timestamp() - interval '2160 hours' then 'closed' end
		else 'open'
	end
	from deal d left join imported_deal_board imported on imported.deal_id = d.id
	left join lateral (
		select phase, happened_at from deal_phase_change
		where deal_id = d.id order by happened_at desc limit 1
	) latest on true
	left join lateral (
		select happened_at from deal_phase_change
		where deal_id = d.id and phase = 'closed' order by happened_at desc limit 1
	) closed on true
	where d.id = wanted_deal
$$;

create function portal_partner_expiry(wanted_user uuid, session_ref text) returns timestamptz
language plpgsql stable set search_path = next, pg_temp as $$
begin
	if to_regclass('doctorcre_auth.session') is null then return null; end if;
	return (
		select s."expiresAt"
		from doctorcre_auth.session s join doctorcre_auth.partner p on p.auth_user_id = s."userId"
		where s.id = session_ref and p.app_user_id = wanted_user and s."expiresAt" > statement_timestamp()
	);
end $$;

create function portal_live_session(wanted_kind text, wanted_digest text) returns setof portal_session
language sql stable set search_path = next, pg_temp as $$
	select s.*
	from portal_session s join portal_contact c using (party_id)
	where s.digest = wanted_digest and s.kind = wanted_kind
		and s.revoked_at is null and c.revoked_at is null
		and s.expires_at > statement_timestamp()
		and s.last_seen_at > statement_timestamp() -
			case when s.kind = 'client' then interval '12 hours' else interval '15 minutes' end
		and case when s.kind = 'client' then s.email_id = c.email_id
			else portal_partner_expiry(s.partner_user_id, s.partner_session_ref) is not null end
		and exists (
			select from portal_enrollment e where e.party_id = s.party_id and e.revoked_at is null
				and (s.deal_id is null or e.deal_id = s.deal_id) and portal_deal_scope(e.deal_id) is not null
		)
$$;

create function portal_current_session() returns setof portal_session
language sql stable set search_path = next, pg_temp as $$
	select * from portal_live_session(
		case current_setting('role') when 'client_portal' then 'client'
			when 'client_portal_preview' then 'preview' end,
		nullif(current_setting('portal.session', true), '')
	)
$$;

create function portal_session_party() returns uuid
language sql stable security definer set search_path = next, pg_temp as $$
	select party_id from portal_current_session()
$$;

create function portal_session_kind() returns text
language sql stable security definer set search_path = next, pg_temp as $$
	select kind from portal_current_session()
$$;

create function portal_can_read(wanted_deal uuid) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select exists (
		select from portal_current_session() s join portal_enrollment e using (party_id)
		where e.deal_id = wanted_deal and e.revoked_at is null
			and (s.deal_id is null or s.deal_id = e.deal_id)
			and portal_deal_scope(e.deal_id) is not null
	)
$$;

create function portal_can_write(wanted_deal uuid) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select portal_session_kind() = 'client' and portal_can_read(wanted_deal) and portal_deal_scope(wanted_deal) = 'open'
$$;

create function portal_is_released(wanted_deal uuid, wanted_kind text, wanted_subject uuid,
	wanted_slug text default null, wanted_revision integer default null) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select portal_can_read(wanted_deal) and exists (
		select from portal_release r
		where (r.deal_id, r.kind) = (wanted_deal, wanted_kind) and r.withdrawn_at is null
			and case when wanted_kind = 'website_revision' then
				(r.website_slug, r.website_revision) = (wanted_slug, wanted_revision)
				and exists (
					select from deal_client_website w join deal_client_website_revision v using (slug)
					where (w.deal_id, v.slug, v.revision) = (wanted_deal, wanted_slug, wanted_revision)
						and v.published_at is not null
				)
			else r.subject_id = wanted_subject end
	)
$$;

create function portal_tour_allowed(wanted_revision uuid, writing boolean) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select exists (
		select from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id
		where r.id = wanted_revision and portal_is_released(p.deal_id, 'tour_revision', r.id)
			and (not writing or (portal_can_write(p.deal_id) and not exists (
				select from portal_tour_revision newer
				where newer.tour_plan_id = r.tour_plan_id and newer.plan_revision > r.plan_revision
					and portal_is_released(p.deal_id, 'tour_revision', newer.id)
			)))
	)
$$;

revoke execute on function portal_deal_scope(uuid), portal_partner_expiry(uuid, text),
	portal_live_session(text, text), portal_current_session(),
	portal_session_party(), portal_session_kind(), portal_can_read(uuid), portal_can_write(uuid),
	portal_is_released(uuid, text, uuid, text, integer), portal_tour_allowed(uuid, boolean) from public;
grant execute on function portal_session_party(), portal_session_kind(), portal_can_read(uuid), portal_can_write(uuid),
	portal_is_released(uuid, text, uuid, text, integer), portal_tour_allowed(uuid, boolean)
	to client_portal, client_portal_preview, portal_projection_owner;

create policy portal_enrollment_read on portal_enrollment for select to client_portal, client_portal_preview, portal_projection_owner
	using (revoked_at is null and party_id = portal_session_party() and portal_can_read(deal_id));
create policy portal_release_read on portal_release for select to client_portal, client_portal_preview, portal_projection_owner
	using (withdrawn_at is null and portal_can_read(deal_id));
create policy portal_presentation_release_read on portal_presentation_release for select to portal_projection_owner
	using (portal_can_read(deal_id));
create policy portal_request_read on portal_document_request for select to client_portal, client_portal_preview, portal_projection_owner
	using (party_id = portal_session_party() and portal_can_read(deal_id));
create policy portal_upload_read on portal_upload for select to client_portal, client_portal_preview, portal_projection_owner
	using (uploaded_by = portal_session_party() and portal_can_read(deal_id));
create policy portal_reaction_read on portal_property_reaction for select to client_portal, client_portal_preview, portal_projection_owner
	using (
		(legacy_provenance is null and portal_is_released(deal_id, 'property', property_id))
		or (legacy_provenance is not null
			and portal_is_released(deal_id, 'website_revision', null, legacy_website_slug, legacy_website_revision))
	);
create policy portal_tour_revision_read on portal_tour_revision for select to client_portal, client_portal_preview, portal_projection_owner
	using (portal_tour_allowed(id, false));
create policy portal_tour_response_read on portal_tour_response for select to client_portal, client_portal_preview, portal_projection_owner
	using (portal_tour_allowed(tour_revision_id, false));
create policy portal_message_read on portal_message for select to client_portal, client_portal_preview, portal_projection_owner
	using (portal_can_read(deal_id));
create policy portal_seen_read on portal_message_seen for select to client_portal, client_portal_preview, portal_projection_owner
	using (party_id = portal_session_party() and portal_can_read(deal_id));
create policy portal_seen_insert on portal_message_seen for insert to client_portal
	with check (party_id = portal_session_party() and portal_can_write(deal_id));
create policy portal_seen_update on portal_message_seen for update to client_portal
	using (party_id = portal_session_party() and portal_can_write(deal_id))
	with check (party_id = portal_session_party() and portal_can_write(deal_id));

grant select (deal_id, property_id, party_id, reaction, note, tags, updated_at)
	on portal_property_reaction to client_portal;
grant select on portal_tour_response, portal_message_seen to client_portal;
grant insert on portal_message_seen to client_portal;
grant update (last_seen_at) on portal_message_seen to client_portal;

grant select (deal_id, party_id, revoked_at) on portal_enrollment to portal_projection_owner;
grant select (id, deal_id, kind, subject_id, website_slug, website_revision, released_at, withdrawn_at,
	base_rent_psf_year, estimated_opex_psf_year, rentable_sq_ft, cost_as_of_on, build_out_contribution,
	parking_summary, space_notes, suite_label, photo_object_key) on portal_release to portal_projection_owner;
grant select (id, tour_plan_id, plan_revision, itinerary, published_at) on portal_tour_revision to portal_projection_owner;
grant select (deal_id, property_id, party_id, reaction, note, tags, updated_at) on portal_property_reaction to portal_projection_owner;
grant select (id, deal_id, label, due_on, requested_by, state, accepted_types, review_note)
	on portal_document_request to portal_projection_owner;
grant select (id, request_id, deal_id, state, bytes, mime, created_at, quarantine_key, document_id, review_note)
	on portal_upload to portal_projection_owner;
grant select on portal_tour_response to portal_projection_owner;
grant select (deal_id, last_seen_at) on portal_message_seen to portal_projection_owner;
grant select (id, deal_id, author_party_id, author_user_id, body, sent_at) on portal_message to portal_projection_owner;
grant select (id, name) on party, deal to portal_projection_owner;
grant select (deal_id, phase, happened_at) on deal_phase_change to portal_projection_owner;
grant select (slug, label) on phase to portal_projection_owner;
grant select (id, deal_id, what, due_on, owner_party_id, status) on next_step to portal_projection_owner;
grant select (id, deal_id, kind, due_on) on critical_date to portal_projection_owner;
grant select (id, deal_id, name, created_at, bytes, content_type, r2_key, r2_bucket) on document to portal_projection_owner;
grant select (deal_id, property_id) on deal_property to portal_projection_owner;
grant select (id, name, address) on property to portal_projection_owner;
grant select (id, deal_id) on tour_plan to portal_projection_owner;
grant select (slug, deal_id) on deal_client_website to portal_projection_owner;
grant select (slug, revision, published_at) on deal_client_website_revision to portal_projection_owner;
grant select on deal_client_website_property to portal_projection_owner;
grant select (slug, revision, property_id, photo_url) on deal_client_website_photo_approval to portal_projection_owner;
grant select (id, deal_id, content, released_at) on playbook_snapshot to portal_projection_owner;
create policy portal_client_copy_read on playbook_snapshot for select to portal_projection_owner
	using (released_at is not null and portal_is_released(deal_id, 'client_copy', id));

create view portal_deals with (security_barrier = true) as
select e.deal_id, d.name
from portal_enrollment e join deal d on d.id = e.deal_id
where e.revoked_at is null and e.party_id = portal_session_party();

create view portal_identity with (security_barrier = true) as
select p.id as party_id, p.name, portal_session_kind() as kind
from party p where p.id = portal_session_party();

create view portal_deal_summaries with (security_barrier = true) as
select r.id as release_id, r.deal_id, p.label as phase_label, r.released_at
from portal_release r
left join lateral (
	select phase from deal_phase_change where deal_id = r.deal_id order by happened_at desc limit 1
) latest on true
left join phase p on p.slug = latest.phase
where r.kind = 'deal_summary' and r.subject_id = r.deal_id and r.withdrawn_at is null;

create view portal_next_steps with (security_barrier = true) as
select r.id as release_id, r.deal_id, s.what, s.due_on, p.name as owner, r.released_at
from portal_release r
join next_step s on (s.id, s.deal_id) = (r.subject_id, r.deal_id)
left join party p on p.id = s.owner_party_id
where r.kind = 'next_step' and r.withdrawn_at is null and s.status = 'open';

create view portal_critical_dates with (security_barrier = true) as
select r.id as release_id, r.deal_id, d.kind as label, d.due_on, r.released_at
from portal_release r join critical_date d on (d.id, d.deal_id) = (r.subject_id, r.deal_id)
where r.kind = 'critical_date' and r.withdrawn_at is null;

create view portal_client_copies with (security_barrier = true) as
select r.id as release_id, r.deal_id, p.content, p.released_at
from portal_release r join playbook_snapshot p on (p.id, p.deal_id) = (r.subject_id, r.deal_id)
where r.kind = 'client_copy' and r.withdrawn_at is null and p.released_at is not null;

create view portal_documents with (security_barrier = true) as
select r.id as release_id, r.deal_id, d.name as label, d.created_at as version_at, d.bytes, d.content_type
from portal_release r join document d on (d.id, d.deal_id) = (r.subject_id, r.deal_id)
where r.kind = 'document_version' and r.withdrawn_at is null
union all
select release_id, deal_id, 'Client Copy', released_at, octet_length(content), 'text/plain; charset=utf-8'
from portal_client_copies;

create view portal_files with (security_barrier = true) as
select r.id, r.deal_id, d.name as label, d.r2_key, d.r2_bucket, d.bytes, d.content_type, null::text as snapshot_text
from portal_release r join document d on (d.id, d.deal_id) = (r.subject_id, r.deal_id)
where r.kind = 'document_version' and r.withdrawn_at is null
union all
select u.id, u.deal_id, r.label, coalesce(d.r2_key, u.quarantine_key),
	coalesce(d.r2_bucket, 'deal_documents'), u.bytes, u.mime, null
from portal_upload u join portal_document_request r on r.id = u.request_id
left join document d on (d.id, d.deal_id) = (u.document_id, u.deal_id)
where u.state in ('in_review', 'accepted', 'needs_reupload')
union all
select release_id, deal_id, 'Client Copy.txt', null, null, octet_length(content), 'text/plain; charset=utf-8', content
from portal_client_copies;

create view portal_requests with (security_barrier = true) as
select r.id, r.deal_id, r.label, r.due_on, p.name as requested_by, r.state, r.accepted_types, r.review_note
from portal_document_request r join party p on p.id = r.requested_by;

create view portal_uploads with (security_barrier = true) as
select id, request_id, deal_id, state, bytes, mime, created_at, review_note
from portal_upload;

create view portal_properties with (security_barrier = true) as
select r.id as release_id, r.deal_id, p.id as property_id, p.name, p.address,
	r.base_rent_psf_year, r.estimated_opex_psf_year, r.rentable_sq_ft, r.cost_as_of_on,
	r.build_out_contribution, r.parking_summary, r.space_notes, r.suite_label, r.photo_object_key
from portal_release r
join deal_property dp on (dp.deal_id, dp.property_id) = (r.deal_id, r.subject_id)
join property p on p.id = dp.property_id
where r.kind = 'property' and r.withdrawn_at is null;

create view portal_reactions with (security_barrier = true) as
select r.deal_id, r.property_id, p.name as author, r.party_id = portal_session_party() as mine,
	r.reaction, r.note, r.tags, r.updated_at, r.party_id
from portal_property_reaction r left join party p on p.id = r.party_id;

create view portal_tours with (security_barrier = true) as
select r.id, r.tour_plan_id, p.deal_id, r.plan_revision, jsonb_build_object(
	'date', r.itinerary ->> 'date', 'time_zone', r.itinerary ->> 'time_zone',
	'stops', coalesce((
		select jsonb_agg(jsonb_build_object(
			'property_id', stop ->> 'property_id', 'time', stop ->> 'time', 'address', stop ->> 'address',
			'suite', stop ->> 'suite', 'note', stop ->> 'note'
		) order by position)
		from jsonb_array_elements(r.itinerary -> 'stops') with ordinality as stops(stop, position)
	), '[]'::jsonb)
) as itinerary, r.published_at
from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id;

create view portal_tour_responses with (security_barrier = true) as
select r.tour_revision_id, p.name as author, r.party_id = portal_session_party() as mine,
	r.response, r.note, r.stop_notes, r.party_id
from portal_tour_response r join party p on p.id = r.party_id;

create view portal_websites with (security_barrier = true) as
select r.id as release_id, r.deal_id, v.published_at
from portal_release r
join deal_client_website w on (w.slug, w.deal_id) = (r.website_slug, r.deal_id)
join deal_client_website_revision v on (v.slug, v.revision) = (w.slug, r.website_revision)
where r.kind = 'website_revision' and r.withdrawn_at is null and v.published_at is not null;

create view portal_presentation_releases with (security_barrier = true) as
select p.release_id, p.deal_id, p.kind, p.projection
from portal_presentation_release p
join portal_release r on (r.id, r.deal_id, r.kind) = (p.release_id, p.deal_id, p.kind)
where r.withdrawn_at is null
	and portal_is_released(r.deal_id, r.kind, r.subject_id, r.website_slug, r.website_revision);

create view portal_website_properties with (security_barrier = true) as
select r.id as release_id, r.deal_id, p.property_id, p.position, p.name, p.address, p.size_sf, p.rate, photo.photo_url
from portal_release r
join portal_websites w on w.release_id = r.id
join deal_client_website_property p on (p.slug, p.revision) = (r.website_slug, r.website_revision)
left join deal_client_website_photo_approval photo using (slug, revision, property_id);

create view portal_messages with (security_barrier = true) as
select m.id, m.deal_id, p.name as author, case when m.author_user_id is null then 'client' else 'broker' end as author_kind,
	m.body, m.sent_at
from portal_message m join party p on p.id = coalesce(m.author_party_id, m.author_user_id);

create view portal_unread with (security_barrier = true) as
select m.deal_id, count(*) as unread
from portal_message m left join portal_message_seen s on s.deal_id = m.deal_id
where m.author_party_id is distinct from portal_session_party()
	and (s.last_seen_at is null or m.sent_at > s.last_seen_at)
group by m.deal_id;

create view portal_website_destinations with (security_barrier = true) as
select w.id, w.deal_id from portal_website_redirect w
where w.disabled_at is null and exists (select from portal_websites r where r.deal_id = w.deal_id);
create policy portal_website_destination_read on portal_website_redirect for select to portal_projection_owner
	using (portal_can_read(deal_id));
grant select (id, deal_id, disabled_at) on portal_website_redirect to portal_projection_owner;
-- The projection owner has only the source columns the views consume.
grant create on schema next to portal_projection_owner;
do $$
declare
	projection regclass;
	can_set_owner boolean := pg_has_role(current_user, 'portal_projection_owner', 'SET');
begin
	if not can_set_owner then
		execute format('grant portal_projection_owner to %I with set true, inherit false', current_user);
	end if;
	for projection in
		select oid::regclass from pg_class
		where relnamespace = 'next'::regnamespace and relkind = 'v' and starts_with(relname, 'portal_')
	loop
		execute format('grant select on %s to client_portal, client_portal_preview', projection);
		execute format('alter view %s owner to portal_projection_owner', projection);
	end loop;
	if not can_set_owner then
		execute format('revoke set option for portal_projection_owner from %I', current_user);
	end if;
end $$;
revoke create on schema next from portal_projection_owner;

-- DB-6
create function portal_safe_destination(contact uuid, wanted_destination uuid) returns uuid
language sql stable set search_path = next, pg_temp as $$
	select wanted_destination where exists (
		select from portal_enrollment e
		where e.party_id = contact and e.revoked_at is null and portal_deal_scope(e.deal_id) is not null
			and (
				e.deal_id = wanted_destination
				or exists (select from portal_release r
					where (r.id, r.deal_id) = (wanted_destination, e.deal_id) and r.withdrawn_at is null)
				or exists (select from portal_message m where (m.id, m.deal_id) = (wanted_destination, e.deal_id))
				or exists (
					select from portal_website_redirect w join portal_release r on r.deal_id = w.deal_id
					where (w.id, w.deal_id) = (wanted_destination, e.deal_id) and w.disabled_at is null
						and r.kind = 'website_revision' and r.withdrawn_at is null
				)
			)
	)
$$;
revoke execute on function portal_safe_destination(uuid, uuid) from public;

create function portal_issue_sign_in(normalized_email text, wanted_address_digest text, wanted_challenge_digest text,
	wanted_ip_digest text, wanted_token_digest text, wanted_destination uuid)
returns table (delivery_address text, party_id uuid)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	recipient portal_contact;
	cutoff timestamptz := statement_timestamp() - interval '15 minutes';
begin
	perform pg_advisory_xact_lock(hashtextextended('portal sign-in ip ' || wanted_ip_digest, 0));
	perform pg_advisory_xact_lock(hashtextextended('portal sign-in address ' || wanted_address_digest, 0));

	insert into portal_sign_in_challenge (challenge_digest, address_digest, ip_digest)
	values (wanted_challenge_digest, wanted_address_digest, wanted_ip_digest)
	on conflict do nothing;
	if not found
		or (select count(*) from portal_sign_in_challenge c where c.ip_digest = wanted_ip_digest and c.created_at > cutoff) > 20
		or (select count(*) from portal_sign_in_challenge c join portal_sign_in_link l using (challenge_digest)
			where c.address_digest = wanted_address_digest and c.created_at > cutoff) >= 3
	then return; end if;

	select c.* into recipient
	from portal_contact c join party_email e on e.id = c.email_id
	where c.mailbox_digest = sha256(convert_to(normalized_email, 'UTF8'))
		and e.address = normalized_email and c.revoked_at is null
	for update of c;
	if not found then return; end if;

	perform from portal_enrollment e where e.party_id = recipient.party_id and e.revoked_at is null
		and portal_deal_scope(e.deal_id) is not null for share;
	if not found then return; end if;

	insert into portal_sign_in_link (token_digest, challenge_digest, party_id, email_id, destination)
	values (wanted_token_digest, wanted_challenge_digest, recipient.party_id, recipient.email_id,
		portal_safe_destination(recipient.party_id, wanted_destination));
	return query select normalized_email, recipient.party_id;
end $$;

create function portal_redeem_sign_in(wanted_token_digest text, wanted_session_digest text)
returns table (party_id uuid, destination uuid, expires_at timestamptz)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	link portal_sign_in_link;
	session_expiry timestamptz := statement_timestamp() + interval '168 hours';
begin
	-- Lock the contact before sibling links so simultaneous sibling redemptions serialize.
	perform from portal_contact c join portal_sign_in_link l on l.party_id = c.party_id
	where l.token_digest = wanted_token_digest and c.email_id = l.email_id and c.revoked_at is null for update of c;
	if not found then return; end if;
	select l.* into link from portal_sign_in_link l
	where l.token_digest = wanted_token_digest and l.used_at is null and l.expires_at > statement_timestamp()
	for update;
	if not found then return; end if;

	perform from portal_enrollment e where e.party_id = link.party_id and e.revoked_at is null
		and portal_deal_scope(e.deal_id) is not null for share;
	if not found then return; end if;

	update portal_sign_in_link l set used_at = statement_timestamp()
	where l.party_id = link.party_id and l.used_at is null;
	insert into portal_session (digest, kind, party_id, email_id, expires_at)
	values (wanted_session_digest, 'client', link.party_id, link.email_id, session_expiry);
	return query select link.party_id, portal_safe_destination(link.party_id, link.destination), session_expiry;
end $$;

create function portal_redeem_preview(wanted_grant_digest text, wanted_session_digest text, prior_session_digest text)
returns table (party_id uuid, deal_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	preview portal_preview_grant;
	session_expiry timestamptz;
begin
	select g.* into preview from portal_preview_grant g
	where g.digest = wanted_grant_digest and g.expires_at > statement_timestamp() for update;
	if not found then return; end if;
	session_expiry := portal_partner_expiry(preview.partner_user_id, preview.partner_session_ref);
	if session_expiry is null then return; end if;

	perform from portal_contact c join portal_enrollment e using (party_id)
	where (c.party_id, e.deal_id) = (preview.party_id, preview.deal_id)
		and c.revoked_at is null and e.revoked_at is null and portal_deal_scope(e.deal_id) is not null for share of c, e;
	if not found then return; end if;

	session_expiry := least(session_expiry, statement_timestamp() + interval '60 minutes');
	delete from portal_preview_grant where digest = wanted_grant_digest;
	update portal_session s set revoked_at = statement_timestamp()
	where s.kind = 'preview' and s.digest = prior_session_digest and s.revoked_at is null;
	insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
	values (wanted_session_digest, 'preview', preview.party_id, preview.deal_id, preview.partner_user_id,
		preview.partner_session_ref, session_expiry);
	return query select preview.party_id, preview.deal_id, session_expiry;
end $$;

create function portal_touch_session(wanted_kind text, wanted_digest text) returns boolean
language sql security definer set search_path = next, pg_temp as $$
	with touched as (
		update portal_session s set last_seen_at = greatest(s.last_seen_at, statement_timestamp())
		from portal_live_session(wanted_kind, wanted_digest) live
		where s.digest = live.digest and s.revoked_at is null returning 1
	)
	select exists (select from touched)
$$;

create function portal_revoke_session(wanted_kind text, wanted_digest text) returns boolean
language sql security definer set search_path = next, pg_temp as $$
	with revoked as (
		update portal_session set revoked_at = statement_timestamp()
		where kind = wanted_kind and digest = wanted_digest and revoked_at is null returning 1
	)
	select exists (select from revoked)
$$;

create function portal_write_party(wanted_session text, wanted_deal uuid) returns uuid
language plpgsql set search_path = next, pg_temp as $$
declare contact uuid;
begin
	if wanted_session is distinct from nullif(current_setting('portal.session', true), '') then return null; end if;
	select s.party_id into contact from portal_current_session() s
	join portal_contact c using (party_id)
	join portal_enrollment e on (e.party_id, e.deal_id) = (c.party_id, wanted_deal)
	where s.kind = 'client' and c.revoked_at is null and c.email_id = s.email_id
		and e.revoked_at is null and portal_deal_scope(e.deal_id) = 'open'
	for share of c, e;
	return contact;
end $$;
revoke execute on function portal_write_party(text, uuid) from public;

insert into job (slug, label) values ('client_portal', 'Client portal');

alter table home_update drop constraint home_update_checklist_due_date,
	add constraint home_update_checklist_due_date check (
		((checklist_item_ref is null or checklist_item_ref like 'client-portal:%') = (due_on is null))
		and (kind = 'update' or checklist_item_ref is null)
	) not valid;
alter table home_update validate constraint home_update_checklist_due_date;

create function portal_clip_text(raw text, max_len integer) returns text
language sql immutable set search_path = next, pg_temp as $$
	select case
		when cleaned = '' then null
		when char_length(cleaned) <= max_len then cleaned
		else coalesce(nullif(rtrim(left(cleaned, max_len - 1), ' ,;:.·–—-'), ''), left(cleaned, max_len - 1)) || '…'
	end
	from (select regexp_replace(btrim(coalesce(raw, '')), '\s+', ' ', 'g') as cleaned) normalized
$$;
revoke execute on function portal_clip_text(text, integer) from public;

create function portal_log_activity(wanted_deal uuid, contact uuid, notice_kind text, subject_id uuid, detail text)
returns uuid language plpgsql set search_path = next, pg_temp as $$
declare
	entry_id uuid;
	summary text := case notice_kind
		when 'message' then 'New client portal message'
		when 'upload' then 'A client uploaded a requested file'
	end;
	client_name text := coalesce((
		select nullif(btrim(portal_clip_text(name, 80)), '') from party where id = contact
	), 'A client');
	preview text := portal_clip_text(detail, 160);
begin
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'client_portal', true);
	insert into activity (kind, happened_at, from_party_id, summary)
	values ('note', statement_timestamp(), contact, summary) returning id into entry_id;
	insert into activity_about (activity_id, deal_id) values (entry_id, wanted_deal);
	insert into home_update (user_id, deal_id, what, checklist_item_ref)
	select u.id, wanted_deal,
		case notice_kind
			when 'message' then concat(client_name, ' sent a portal message',
				case when preview is not null then format(': "%s"', preview) end)
			when 'upload' then format('%s uploaded %s', client_name, preview)
		end,
		'client-portal:' || notice_kind || ':' || subject_id
	from app_user u
	where u.is_account_partner
	order by u.id;
	return entry_id;
end $$;
revoke execute on function portal_log_activity(uuid, uuid, text, uuid, text) from public;

create function portal_record_upload(wanted_session text, wanted_request uuid, wanted_attempt uuid,
	wanted_quarantine_key text, wanted_bytes integer, wanted_sha256 text, wanted_mime text)
returns table (upload_id uuid, activity_id uuid, deal_id uuid, owner_user_id uuid, created boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	request portal_document_request;
	saved portal_upload;
	entry_id uuid;
	new_upload boolean := false;
begin
	select r.* into request from portal_document_request r where r.id = wanted_request;
	if not found or portal_write_party(wanted_session, request.deal_id) is distinct from request.party_id then return; end if;

	select r.* into request from portal_document_request r
	where (r.id, r.deal_id, r.party_id) = (wanted_request, request.deal_id, request.party_id) for update;
	if not found then return; end if;

	select u.* into saved from portal_upload u where (u.request_id, u.attempt) = (request.id, wanted_attempt);
	if found then
		if (saved.quarantine_key, saved.bytes, saved.sha256, saved.mime)
			is distinct from (wanted_quarantine_key, wanted_bytes, wanted_sha256, wanted_mime) then return; end if;
	else
		if request.state <> 'requested' or not coalesce(wanted_mime = any(request.accepted_types), false) then return; end if;
		saved.id := gen_random_uuid();
		entry_id := portal_log_activity(request.deal_id, request.party_id, 'upload', saved.id, request.label);
		insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state, activity_id)
		values (saved.id, request.id, request.deal_id, request.party_id, wanted_attempt, wanted_quarantine_key, wanted_bytes,
			wanted_sha256, wanted_mime, 'in_review', entry_id) returning * into saved;
		update portal_document_request set state = 'in_review', review_note = null where id = request.id;
		new_upload := true;
	end if;
	return query select saved.id, saved.activity_id, d.id, d.owner_user_id, new_upload
		from deal d where d.id = request.deal_id;
end $$;

create function portal_send_message(wanted_session text, wanted_deal uuid, message_body text, wanted_key uuid)
returns table (message_id uuid, activity_id uuid, deal_id uuid, owner_user_id uuid, sent_at timestamptz, created boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	contact uuid := portal_write_party(wanted_session, wanted_deal);
	saved portal_message;
	entry_id uuid;
	new_message boolean := false;
begin
	if contact is null then return; end if;
	perform pg_advisory_xact_lock(hashtextextended(concat('portal message ', wanted_deal, ' ', contact, ' ', wanted_key), 0));
	select m.* into saved from portal_message m
	where (m.deal_id, m.author_party_id, m.idempotency_key) = (wanted_deal, contact, wanted_key);
	if not found then
		saved.id := gen_random_uuid();
		entry_id := portal_log_activity(wanted_deal, contact, 'message', saved.id,
			btrim(split_part(ltrim(message_body, E' \t\r\n'), E'\n', 1), E' \t\r'));
		insert into portal_message (id, deal_id, author_party_id, body, idempotency_key, activity_id)
		values (saved.id, wanted_deal, contact, message_body, wanted_key, entry_id) returning * into saved;
		new_message := true;
	end if;
	return query select saved.id, saved.activity_id, d.id, d.owner_user_id, saved.sent_at, new_message
		from deal d where d.id = wanted_deal;
end $$;

create function portal_log_feedback(wanted_deal uuid, contact uuid, summary text, wanted_property uuid default null)
returns uuid language plpgsql set search_path = next, pg_temp as $$
declare entry_id uuid;
begin
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'client_portal', true);
	insert into activity (kind, happened_at, from_party_id, summary)
	values ('note', statement_timestamp(), contact, summary) returning id into entry_id;
	insert into activity_about (activity_id, deal_id) values (entry_id, wanted_deal);
	insert into home_update (user_id, deal_id, kind, what, property_id)
	select u.id, wanted_deal, 'tour_feedback', summary, wanted_property
	from app_user u
	where u.is_account_partner
	order by u.id;
	return entry_id;
end $$;
revoke execute on function portal_log_feedback(uuid, uuid, text, uuid) from public;

create function portal_record_reaction(wanted_session text, wanted_deal uuid, wanted_property uuid,
	wanted_reaction text, wanted_note text, has_note boolean, wanted_tags text[], has_tags boolean)
returns table (reaction text, activity_id uuid, changed boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	contact uuid := portal_write_party(wanted_session, wanted_deal);
	prop_name text;
	prop_address text;
	clean_note text := nullif(btrim(wanted_note), '');
	clean_tags text[];
	prior portal_property_reaction;
	next_note text;
	next_tags text[];
	property_label text;
	tags_summary text;
	note_summary text;
	feedback text;
	entry_id uuid;
begin
	if contact is null or wanted_reaction not in ('love', 'maybe', 'pass') then return; end if;
	select p.name, p.address into prop_name, prop_address
	from portal_release r
	join deal_property dp on (dp.deal_id, dp.property_id) = (r.deal_id, r.subject_id)
	join property p on p.id = dp.property_id
	where r.deal_id = wanted_deal and r.kind = 'property' and r.subject_id = wanted_property
		and r.withdrawn_at is null
	for share of r;
	if not found then return; end if;

	perform pg_advisory_xact_lock(hashtextextended(concat('portal reaction ', wanted_deal, ' ', wanted_property, ' ', contact), 0));

	select coalesce(array_agg(btrim(tag) order by ord), '{}'::text[]) into clean_tags
	from unnest(coalesce(wanted_tags, '{}'::text[])) with ordinality as t(tag, ord)
	where btrim(tag) <> '';

	select r.* into prior from portal_property_reaction r
	where (r.deal_id, r.property_id, r.party_id) = (wanted_deal, wanted_property, contact);
	next_note := case when has_note then clean_note when found then prior.note else null end;
	next_tags := case when has_tags then clean_tags when found then prior.tags else '{}'::text[] end;
	if found and prior.reaction = wanted_reaction
		and prior.note is not distinct from next_note
		and prior.tags is not distinct from next_tags then
		return query select prior.reaction, null::uuid, false;
		return;
	end if;

	insert into portal_property_reaction (deal_id, property_id, party_id, reaction, note, tags)
	values (wanted_deal, wanted_property, contact, wanted_reaction, next_note, next_tags)
	on conflict (deal_id, property_id, party_id) do update set
		reaction = excluded.reaction,
		note = excluded.note,
		tags = excluded.tags,
		updated_at = statement_timestamp();

	property_label := coalesce(
		portal_clip_text(prop_name, 80),
		portal_clip_text(prop_address, 80),
		'Property'
	);
	tags_summary := portal_clip_text(array_to_string(next_tags, ', '), 120);
	note_summary := portal_clip_text(next_note, 240);
	feedback := concat(
		case wanted_reaction
			when 'love' then 'Loved'
			when 'maybe' then 'Maybe'
			else 'Passed'
		end,
		' ',
		property_label
	);
	if tags_summary is not null then
		feedback := concat(feedback, ' (', tags_summary, ')');
	end if;
	if note_summary is not null then
		feedback := concat(feedback, ' — ', note_summary);
	end if;
	feedback := portal_clip_text(feedback, 400);

	entry_id := portal_log_feedback(wanted_deal, contact, feedback, wanted_property);
	return query select wanted_reaction, entry_id, true;
end $$;

create function portal_record_tour_response(wanted_session text, wanted_tour_revision uuid,
	wanted_response text, wanted_note text, wanted_stop_notes jsonb)
returns table (response text, activity_id uuid, changed boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	wanted_deal uuid;
	contact uuid;
	clean_note text := nullif(btrim(wanted_note), '');
	clean_stops jsonb;
	prior portal_tour_response;
	stop_summary text;
	note_summary text;
	feedback text;
	entry_id uuid;
begin
	if wanted_response not in ('confirmed', 'needs_reschedule')
		or (wanted_stop_notes is not null and jsonb_typeof(wanted_stop_notes) <> 'object') then
		return;
	end if;
	select p.deal_id into wanted_deal
	from portal_tour_revision r join tour_plan p on p.id = r.tour_plan_id
	where r.id = wanted_tour_revision;
	if not found then return; end if;

	contact := portal_write_party(wanted_session, wanted_deal);
	if contact is null or not portal_tour_allowed(wanted_tour_revision, true) then return; end if;

	perform pg_advisory_xact_lock(hashtextextended(concat('portal tour response ', wanted_tour_revision, ' ', contact), 0));

	select coalesce(jsonb_object_agg(key, btrim(value)), '{}'::jsonb) into clean_stops
	from jsonb_each_text(coalesce(wanted_stop_notes, '{}'::jsonb))
	where key ~ '^[1-9]\d*$' and btrim(value) <> '';

	select r.* into prior from portal_tour_response r
	where (r.tour_revision_id, r.party_id) = (wanted_tour_revision, contact);
	if found and prior.response = wanted_response
		and prior.note is not distinct from clean_note
		and prior.stop_notes = clean_stops then
		return query select prior.response, null::uuid, false;
		return;
	end if;

	insert into portal_tour_response (tour_revision_id, party_id, response, note, stop_notes)
	values (wanted_tour_revision, contact, wanted_response, clean_note, clean_stops)
	on conflict (tour_revision_id, party_id) do update set
		response = excluded.response,
		note = excluded.note,
		stop_notes = excluded.stop_notes;

	select string_agg(concat('Stop ', key, ': ', portal_clip_text(value, 80)), '; ' order by key::integer)
	into stop_summary
	from jsonb_each_text(clean_stops);

	note_summary := portal_clip_text(clean_note, 180);
	stop_summary := portal_clip_text(stop_summary, 180);
	feedback := case wanted_response
		when 'confirmed' then 'Confirmed the tour'
		else 'Needs to reschedule the tour'
	end;
	if note_summary is not null and stop_summary is not null then
		feedback := concat(feedback, ' — ', note_summary, ' (', stop_summary, ')');
	elsif note_summary is not null then
		feedback := concat(feedback, ' — ', note_summary);
	elsif stop_summary is not null then
		feedback := concat(feedback, ' — ', stop_summary);
	end if;
	feedback := portal_clip_text(feedback, 400);

	entry_id := portal_log_feedback(wanted_deal, contact, feedback, null);
	return query select wanted_response, entry_id, true;
end $$;

-- WS-5 is a public slug lookup. The opaque destination still requires a portal session.
create function portal_website_redirect(wanted_slug text)
returns table (route text, website_id uuid)
language sql stable security definer set search_path = next, pg_temp as $$
	select case when active.release_exists then 'redirect' else 'unavailable' end,
		case when active.release_exists then w.id end
	from portal_website_redirect w
	cross join lateral (
		select w.disabled_at is null and exists (
			select from portal_release r
			join deal_client_website source on (source.slug, source.deal_id) = (r.website_slug, r.deal_id)
			join deal_client_website_revision v on (v.slug, v.revision) = (source.slug, r.website_revision)
			where r.deal_id = w.deal_id and r.kind = 'website_revision' and r.withdrawn_at is null
				and v.published_at is not null
		) as release_exists
	) active
	where w.legacy_slug = wanted_slug and w.migrated_at is not null
$$;

revoke execute on function portal_issue_sign_in(text, text, text, text, text, uuid), portal_redeem_sign_in(text, text),
	portal_redeem_preview(text, text, text), portal_record_upload(text, uuid, uuid, text, integer, text, text),
	portal_send_message(text, uuid, text, uuid),
	portal_record_reaction(text, uuid, uuid, text, text, boolean, text[], boolean),
	portal_record_tour_response(text, uuid, text, text, jsonb),
	portal_touch_session(text, text), portal_revoke_session(text, text),
	portal_website_redirect(text) from public;
grant execute on function portal_issue_sign_in(text, text, text, text, text, uuid), portal_redeem_sign_in(text, text),
	portal_redeem_preview(text, text, text), portal_record_upload(text, uuid, uuid, text, integer, text, text),
	portal_send_message(text, uuid, text, uuid),
	portal_record_reaction(text, uuid, uuid, text, text, boolean, text[], boolean),
	portal_record_tour_response(text, uuid, text, text, jsonb),
	portal_touch_session(text, text), portal_revoke_session(text, text),
	portal_website_redirect(text) to client_portal;

commit;
