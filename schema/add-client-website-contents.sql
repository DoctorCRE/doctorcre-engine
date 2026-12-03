begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists deal_client_website_revision (
	slug text not null references deal_client_website,
	revision integer not null check (revision > 0),
	published_at timestamptz,
	primary key (slug, revision)
);

create table if not exists deal_client_website_property (
	slug text not null,
	revision integer not null,
	property_id uuid not null references property,
	position integer not null check (position > 0),
	name text check (name ~ '\S'),
	address text not null check (address ~ '\S'),
	size_sf integer check (size_sf > 0),
	rate text check (rate ~ '\S'),
	photo_url text,
	photo_approval_ref text,
	primary key (slug, revision, position),
	unique (slug, revision, property_id),
	foreign key (slug, revision) references deal_client_website_revision,
	constraint website_photo_approved check (
		(photo_url is null and photo_approval_ref is null) or
		(photo_url is not null and photo_approval_ref is not null
			and photo_url ~ '^/[a-zA-Z0-9_~%.-][a-zA-Z0-9_~%./-]*$'
			and photo_approval_ref ~ '\S')
	)
);

create or replace function guard_client_website_revision() returns trigger
language plpgsql set search_path = next, pg_temp as $$
begin
	if (tg_op = 'INSERT' and new.published_at is not null)
		or (tg_op <> 'INSERT' and old.published_at is not null) then
		raise check_violation using message = 'A published website revision is immutable';
	end if;
	if tg_op = 'DELETE' then return old; end if;
	return new;
end
$$;

create or replace trigger guard_client_website_revision
before insert or update or delete on deal_client_website_revision
for each row execute function guard_client_website_revision();

create or replace function guard_client_website_property() returns trigger
language plpgsql set search_path = next, pg_temp as $$
declare publication timestamptz;
begin
	if tg_op = 'UPDATE' and (old.slug, old.revision) <> (new.slug, new.revision) then
		raise check_violation using message = 'A website property belongs to one revision';
	end if;

	-- Serialize membership edits with publication of that revision.
	select published_at into publication
	from deal_client_website_revision
	where slug = coalesce(new.slug, old.slug) and revision = coalesce(new.revision, old.revision)
	for update;

	if not found then
		raise foreign_key_violation using message = 'The website revision must exist before its properties';
	end if;
	if publication is not null then
		raise check_violation using message = 'A published website revision is immutable';
	end if;
	if tg_op = 'DELETE' then return old; end if;
	return new;
end
$$;

create or replace trigger guard_client_website_property
before insert or update or delete on deal_client_website_property
for each row execute function guard_client_website_property();

create or replace view deal_client_website_published_contents as
select w.deal_id, w.slug, r.revision, r.published_at,
	coalesce((
		select jsonb_agg(jsonb_build_object(
			'property_id', p.property_id, 'name', p.name, 'address', p.address,
			'size_sf', p.size_sf, 'rate', p.rate, 'photo_url', p.photo_url, 'position', p.position
		) order by p.position)
		from deal_client_website_property p
		where p.slug = r.slug and p.revision = r.revision
	), '[]'::jsonb) as properties
from deal_client_website w
join deal_party c on (c.deal_id, c.party_id, c.role) = (w.deal_id, w.client_party_id, 'client')
left join lateral (
	select v.slug, v.revision, v.published_at
	from deal_client_website_revision v
	where v.slug = w.slug and v.published_at is not null
	order by v.revision desc
	limit 1
) r on true
where w.disabled_at is null;

revoke all on deal_client_website_revision, deal_client_website_property from public, engine_reader;
grant select on deal_client_website_published_contents to engine_reader;

commit;
