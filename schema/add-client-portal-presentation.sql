create unique index concurrently if not exists portal_release_deal_kind on next.portal_release (id, deal_id, kind);

begin;
set local search_path = next, pg_temp;

create table if not exists presentation_approved_brand (
	id uuid primary key default gen_random_uuid(),
	profile jsonb not null check (jsonb_typeof(profile) = 'object'),
	approved_by uuid not null references app_user
);
revoke all on presentation_approved_brand from public, engine_reader;
grant select on presentation_approved_brand to engine;

create table if not exists deal_presentation_revision (
	deal_id uuid not null references deal,
	revision integer not null check (revision > 0),
	presentation jsonb not null check (jsonb_typeof(presentation) = 'object'),
	approved_brand_id uuid generated always as ((presentation #>> '{brand,brandId}')::uuid) stored
		references presentation_approved_brand,
	saved_by uuid not null references app_user,
	primary key (deal_id, revision)
);
revoke all on deal_presentation_revision from public, engine_reader;
grant select, insert on deal_presentation_revision to engine;

create table if not exists deal_presentation_crop (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	document_id uuid not null,
	metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
	sha256 text generated always as (metadata ->> 'sha256') stored not null
		check (sha256 ~ '^[0-9a-f]{64}$'),
	created_by uuid not null references app_user,
	foreign key (document_id, deal_id) references document (id, deal_id),
	check (document_id::text is not distinct from metadata ->> 'documentId'),
	unique (deal_id, document_id, metadata)
);
revoke all on deal_presentation_crop from public, engine_reader;
grant select, insert on deal_presentation_crop to engine;

alter table doc_skill_session drop constraint if exists doc_skill_session_record;
alter table doc_skill_session add constraint doc_skill_session_record check (
		num_nonnulls(deal_id, lead_id, vendor_id) = 1 and (
			(skill in ('client_website', 'requirement_email', 'compare_lois', 'catch_me_up', 'presentation') and deal_id is not null)
			or (skill = 'lead_outreach' and lead_id is not null)
			or (skill = 'vendor_outreach' and vendor_id is not null)
		)
	) not valid;

create table if not exists portal_presentation_release (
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
revoke all on portal_presentation_release from public;
grant select, insert on portal_presentation_release to engine;
grant select (release_id, deal_id, kind, projection) on portal_presentation_release to portal_projection_owner;

alter table portal_presentation_release enable row level security;
alter table portal_presentation_release force row level security;
drop policy if exists portal_presentation_partner on portal_presentation_release;
create policy portal_presentation_partner on portal_presentation_release to engine using (
	exists (select from portal_release r where r.id = portal_presentation_release.release_id)
);
drop policy if exists portal_presentation_release_read on portal_presentation_release;
create policy portal_presentation_release_read on portal_presentation_release for select to portal_projection_owner
	using (portal_can_read(deal_id));

do $$
declare
	can_set_owner boolean := pg_has_role(current_user, 'portal_projection_owner', 'SET');
begin
	if to_regclass('next.portal_presentation_releases') is not null then return; end if;
	grant create on schema next to portal_projection_owner;
	if not can_set_owner then
		execute format('grant portal_projection_owner to %I with set true, inherit false', current_user);
	end if;

	create view portal_presentation_releases with (security_barrier = true) as
	select p.release_id, p.deal_id, p.kind, p.projection
	from portal_presentation_release p
	join portal_release r on (r.id, r.deal_id, r.kind) = (p.release_id, p.deal_id, p.kind)
	where r.withdrawn_at is null
		and portal_is_released(r.deal_id, r.kind, r.subject_id, r.website_slug, r.website_revision);

	grant select on portal_presentation_releases to client_portal, client_portal_preview;
	alter view portal_presentation_releases owner to portal_projection_owner;
	if not can_set_owner then
		execute format('revoke set option for portal_projection_owner from %I', current_user);
	end if;
	revoke create on schema next from portal_projection_owner;
end $$;

commit;

alter table next.doc_skill_session validate constraint doc_skill_session_record;
