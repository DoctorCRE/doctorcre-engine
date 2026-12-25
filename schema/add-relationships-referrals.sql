\set ON_ERROR_STOP on
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- We know this vendor outside the calls and mail DoctorCRE records, so no contact on record says nothing about them.
alter table party_role add column if not exists off_system boolean not null default false;
alter table party_role drop constraint if exists party_role_off_system_vendor,
	add constraint party_role_off_system_vendor check (not off_system or role = 'vendor') not valid;
alter table party_role validate constraint party_role_off_system_vendor;
grant update (off_system) on party_role to engine;

-- What a partner recorded after a call: thanks for one deal's milestone, or an answer about one person or firm.
create table if not exists referral_outcome (
	id uuid primary key default gen_random_uuid(),
	party_id uuid not null references party,
	kind text not null check (kind in ('thanked', 'interested', 'not_now')),
	deal_id uuid references deal,
	milestone text check (milestone in ('opened', 'closed')),
	about_party_id uuid references party,
	happened_on date not null,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint referral_outcome_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint referral_outcome_thanks_name_a_milestone check (
		(kind = 'thanked') = (deal_id is not null) and (deal_id is null) = (milestone is null)),
	constraint referral_outcome_replies_name_a_party check ((kind = 'thanked') = (about_party_id is null)),
	constraint referral_outcome_two_parties check (party_id <> about_party_id)
);
create unique index if not exists referral_outcome_one_thanks on referral_outcome (deal_id, milestone) where kind = 'thanked';
create unique index if not exists referral_outcome_one_reply on referral_outcome (party_id, about_party_id) where kind <> 'thanked';
create or replace trigger stamp_change before insert or update on referral_outcome
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on referral_outcome
	for each row execute function record_change('id');

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create or replace function merge_referral_outcome() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	delete from referral_outcome
	where (party_id, about_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id));
	delete from referral_outcome d using referral_outcome s
	where new.id in (d.party_id, d.about_party_id) and d.kind <> 'thanked' and s.kind <> 'thanked' and s.id <> d.id
		and s.party_id = case d.party_id when new.id then new.survivor_id else d.party_id end
		and s.about_party_id = case d.about_party_id when new.id then new.survivor_id else d.about_party_id end;
	update party_role set off_system = true where party_id = new.survivor_id and role = 'vendor' and not off_system
		and exists (select from party_role where party_id = new.id and role = 'vendor' and off_system);
	return null;
end $$;
revoke execute on function merge_referral_outcome() from public;
create or replace trigger merge_referral_outcome after insert on merged_party
	for each row execute function merge_referral_outcome();

grant select on referral_outcome to engine, engine_reader;
grant insert, update (kind, happened_on), delete on referral_outcome to engine;

commit;
