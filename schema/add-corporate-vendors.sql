begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

insert into job (slug, label) values ('corporate_directory', 'Corporate directory import')
on conflict (slug) do nothing;

create or replace function trimmed_texts(items text[]) returns boolean
language sql immutable
return not exists (select from unnest(items) item where item is null or item <> btrim(item) or item !~ '\S');
revoke execute on function trimmed_texts(text[]) from public;

create table if not exists corporate_vendor (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	slug text not null unique check (slug = btrim(slug) and slug ~ '\S'),
	name text not null check (name = btrim(name) and name ~ '\S'),
	mvp boolean not null default false,
	tier text check (tier = btrim(tier) and tier ~ '\S'),
	source text check (source = btrim(source) and source ~ '\S'),
	raw_industries text[] not null default '{}' check (trimmed_texts(raw_industries)),
	verticals text[] not null default '{}' check (trimmed_texts(verticals)),
	geography text[] not null default '{}' check (trimmed_texts(geography)),
	relationship_manager text check (relationship_manager ~ '\S'),
	company_contacts text check (company_contacts ~ '\S'),
	website text check (website ~ '\S'),
	documents text check (documents ~ '\S'),
	profile text check (profile ~ '\S'),
	promoted_party_id uuid references party,
	promoted_role text generated always as (case when promoted_party_id is not null then 'vendor' end) stored,
	foreign key (promoted_party_id, promoted_role) references party_role deferrable initially deferred,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint corporate_vendor_changed_by_a_user_or_a_job check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
		and (changed_by_job is not null or changed_for_user_id is null))
);
create index if not exists corporate_vendor_promoted_party_id on corporate_vendor (promoted_party_id);

do $$ begin
	alter table role add constraint role_category unique (slug, category_of);
exception when duplicate_table or duplicate_object then null;
end $$;

create table if not exists corporate_vendor_category (
	corporate_vendor_id uuid not null references corporate_vendor,
	category text not null,
	category_of text not null generated always as ('vendor') stored,
	primary key (corporate_vendor_id, category),
	foreign key (category, category_of) references role (slug, category_of),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint corporate_vendor_category_changed_by_a_user_or_a_job check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
		and (changed_by_job is not null or changed_for_user_id is null))
);

create or replace function corporate_vendor_promotion() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' and old.promoted_party_id is not null then
		if new.promoted_party_id is distinct from old.promoted_party_id
			and not exists (select from merged_party where id = old.promoted_party_id and survivor_id = new.promoted_party_id
				and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
			raise exception 'only a merge moves a promoted corporate vendor to another vendor'
				using errcode = 'check_violation', constraint = 'corporate_vendor_promotion_stays';
		end if;
		return null;
	end if;
	if new.promoted_party_id is not null and (new.changed_by_job is not null
		or not exists (select from app_user where id = new.changed_by_user_id and is_account_partner)) then
		raise exception 'a partner promotes a corporate vendor'
			using errcode = 'check_violation', constraint = 'corporate_vendor_partner_promotes';
	end if;
	return null;
end $$;
revoke execute on function corporate_vendor_promotion() from public;

create or replace trigger corporate_vendor_promotion after insert or update of promoted_party_id on corporate_vendor
	for each row execute function corporate_vendor_promotion();
create or replace trigger stamp_change before insert or update on corporate_vendor
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on corporate_vendor
	for each row execute function record_change('id');
create or replace trigger stamp_change before insert or update on corporate_vendor_category
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on corporate_vendor_category
	for each row execute function record_change('corporate_vendor_id', 'category');

revoke all on corporate_vendor, corporate_vendor_category from public;
grant select on corporate_vendor, corporate_vendor_category to engine, engine_reader;
grant update (promoted_party_id) on corporate_vendor to engine;
grant execute on function trimmed_texts(text[]) to engine;

commit;
