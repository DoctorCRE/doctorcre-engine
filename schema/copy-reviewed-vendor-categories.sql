-- Run after copy-vendors.sql in an owner transaction with search_path set to next.
-- Supply pg_temp.copy_reviewed_vendor_category (old_id uuid primary key, category text not null).

create temp table reviewed_vendor_category_target on commit drop as
select reviewed.old_id, vendor.party_id, category.slug as category
from pg_temp.copy_reviewed_vendor_category reviewed
join public.vendor old_vendor on old_vendor.id = reviewed.old_id
join outside_id mapped_vendor on mapped_vendor.source = 'old_system' and mapped_vendor.value = old_vendor.id::text
join outside_id mapped_party on mapped_party.source = 'old_system' and mapped_party.value = old_vendor.party_id::text
	and mapped_party.party_id = mapped_vendor.party_id
join party_role vendor on vendor.party_id = mapped_vendor.party_id and vendor.role = 'vendor'
join role category on category.slug = reviewed.category and category.category_of = 'vendor'
for share of old_vendor, mapped_vendor, mapped_party, vendor, category;

do $$
declare
	refusal record;
begin
	select reviewed.old_id, reviewed.category, case when category.slug is null then 'Unknown vendor category'
		else 'Missing copied vendor' end as reason
	into refusal
	from pg_temp.copy_reviewed_vendor_category reviewed
	left join role category on category.slug = reviewed.category and category.category_of = 'vendor'
	left join pg_temp.reviewed_vendor_category_target target on target.old_id = reviewed.old_id
	where target.old_id is null
	order by reviewed.old_id limit 1;
	if found then
		raise exception '% for old ID % (category %)', refusal.reason, refusal.old_id, refusal.category;
	end if;

	select party_id into refusal from pg_temp.reviewed_vendor_category_target
	group by party_id having count(*) > 1
	order by party_id limit 1;
	if found then
		raise exception 'More than one reviewed vendor resolves to party %', refusal.party_id;
	end if;
end $$;

select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);

with added as (
	insert into party_role (party_id, role)
	select party_id, category from pg_temp.reviewed_vendor_category_target
	order by party_id
	on conflict (party_id, role) do nothing
	returning 1
)
select count(*) as categories_added from added;
