-- Load the private directory's JSON array into pg_temp.corporate_vendor_input (document jsonb not null) first.
-- A rerun updates entries by slug. It never links a local vendor, adds a vendor role or removes an entry.
begin;
set local search_path = next, pg_temp;
set local engine.job = 'corporate_directory';
set local engine.user_id = '';

do $$ begin
	if (select count(*) <> 1 or bool_or(jsonb_typeof(document) <> 'array') from pg_temp.corporate_vendor_input) then
		raise exception 'Load one JSON array of corporate vendors first';
	end if;
end $$;

-- Optional text is trimmed, and blank becomes unknown. Lists keep each distinct nonblank entry once.
create temporary table corporate_vendor_entry on commit drop as
select position, nullif(btrim(slug), '') as slug, nullif(btrim(name), '') as name, coalesce(mvp, false) as mvp,
	nullif(btrim(tier), '') as tier, nullif(btrim(source), '') as source,
	array(select distinct btrim(c) from unnest(categories) c where c ~ '\S' order by 1) as categories,
	array(select distinct btrim(i) from unnest(raw_industries) i where i ~ '\S' order by 1) as raw_industries,
	array(select distinct btrim(v) from unnest(verticals) v where v ~ '\S' order by 1) as verticals,
	array(select distinct btrim(g) from unnest(geography) g where g ~ '\S' order by 1) as geography,
	nullif(btrim(carr_relationship_manager), '') as relationship_manager,
	nullif(btrim(company_contacts), '') as company_contacts, nullif(btrim(website), '') as website,
	nullif(btrim(documents), '') as documents, nullif(btrim(profile), '') as profile
from pg_temp.corporate_vendor_input input
cross join lateral jsonb_array_elements(input.document) with ordinality as item(value, position)
cross join lateral jsonb_to_record(item.value) as entry(
	slug text, name text, mvp boolean, tier text, source text, categories text[], raw_industries text[],
	verticals text[], geography text[], carr_relationship_manager text, company_contacts text, website text,
	documents text, profile text
);

do $$
declare
	refusal record;
begin
	select position into refusal from pg_temp.corporate_vendor_entry
	where slug is null or name is null order by position limit 1;
	if found then
		raise exception 'Corporate vendor % has no slug or name', refusal.position;
	end if;
	select slug into refusal from pg_temp.corporate_vendor_entry group by slug having count(*) > 1 order by slug limit 1;
	if found then
		raise exception 'Corporate vendor slug % is listed twice', refusal.slug;
	end if;
	select e.slug, c.category into refusal
	from pg_temp.corporate_vendor_entry e cross join unnest(e.categories) c(category)
	where not exists (select from role r where r.slug = c.category and r.category_of = 'vendor')
	order by e.slug, c.category limit 1;
	if found then
		raise exception 'Corporate vendor % names unknown vendor category %', refusal.slug, refusal.category;
	end if;
end $$;

lock table corporate_vendor, corporate_vendor_category in share row exclusive mode;

create temporary table corporate_vendor_saved on commit drop as
with saved as (
	insert into corporate_vendor (slug, name, mvp, tier, source, raw_industries, verticals, geography,
		relationship_manager, company_contacts, website, documents, profile, changed_at)
	select slug, name, mvp, tier, source, raw_industries, verticals, geography,
		relationship_manager, company_contacts, website, documents, profile, now()
	from pg_temp.corporate_vendor_entry order by slug
	on conflict (slug) do update set name = excluded.name, mvp = excluded.mvp, tier = excluded.tier,
		source = excluded.source, raw_industries = excluded.raw_industries, verticals = excluded.verticals,
		geography = excluded.geography, relationship_manager = excluded.relationship_manager,
		company_contacts = excluded.company_contacts, website = excluded.website,
		documents = excluded.documents, profile = excluded.profile
	where (corporate_vendor.name, corporate_vendor.mvp, corporate_vendor.tier, corporate_vendor.source,
		corporate_vendor.raw_industries, corporate_vendor.verticals, corporate_vendor.geography,
		corporate_vendor.relationship_manager, corporate_vendor.company_contacts, corporate_vendor.website,
		corporate_vendor.documents, corporate_vendor.profile)
		is distinct from (excluded.name, excluded.mvp, excluded.tier, excluded.source, excluded.raw_industries,
		excluded.verticals, excluded.geography, excluded.relationship_manager, excluded.company_contacts,
		excluded.website, excluded.documents, excluded.profile)
	returning slug, xmax = 0 as added
)
select * from saved;

create temporary table corporate_vendor_category_wanted on commit drop as
select v.id as corporate_vendor_id, c.category
from pg_temp.corporate_vendor_entry e join corporate_vendor v on v.slug = e.slug
cross join unnest(e.categories) c(category);

with removed as (
	delete from corporate_vendor_category held
	using pg_temp.corporate_vendor_entry e join corporate_vendor v on v.slug = e.slug
	where held.corporate_vendor_id = v.id and not exists (
		select from pg_temp.corporate_vendor_category_wanted w
		where w.corporate_vendor_id = held.corporate_vendor_id and w.category = held.category)
	returning 1
), added as (
	insert into corporate_vendor_category (corporate_vendor_id, category, changed_at)
	select corporate_vendor_id, category, now() from pg_temp.corporate_vendor_category_wanted
	order by corporate_vendor_id, category
	on conflict do nothing
	returning 1
)
select (select count(*) from pg_temp.corporate_vendor_entry) as entries,
	(select count(*) from pg_temp.corporate_vendor_saved where added) as added,
	(select count(*) from pg_temp.corporate_vendor_saved where not added) as updated,
	(select count(*) from added) as categories_added,
	(select count(*) from removed) as categories_removed,
	(select count(*) from corporate_vendor v
		where not exists (select from pg_temp.corporate_vendor_entry e where e.slug = v.slug)) as not_in_file;

commit;
