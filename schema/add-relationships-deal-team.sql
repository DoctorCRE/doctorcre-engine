\set ON_ERROR_STOP on
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- One saved answer to "how did this deal come to us?". Only a referral names a source, and only that source earns credit.
create table if not exists deal_origin (
	deal_id uuid primary key references deal,
	kind text not null check (kind in ('referred', 'returning', 'direct', 'unknown', 'disputed')),
	-- The answer holds only while this party is still the deal's client.
	client_party_id uuid not null references party,
	source_party_id uuid references party,
	introduction_id uuid references introduction on delete set null,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint deal_origin_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint deal_origin_referral_names_its_source check ((kind = 'referred') = (source_party_id is not null)),
	constraint deal_origin_source_is_not_the_client check (source_party_id <> client_party_id),
	constraint deal_origin_introduction_backs_a_referral check (introduction_id is null or kind = 'referred')
);
create index if not exists deal_origin_by_source on deal_origin (source_party_id) where source_party_id is not null;

-- The owner's rights see past the introduction policy, so this reads confirmed itself.
create or replace function check_deal_origin_introduction() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.introduction_id is null then
		return new;
	end if;
	-- Parties first, as in every introduction save and merge. The introduction then stays as read until this commits.
	perform from party where id in (new.client_party_id, new.source_party_id) order by id for key share;
	perform from introduction i
	where i.id = new.introduction_id
		and i.confirmed
		and i.deal_id = new.deal_id
		and i.introduced_party_id = new.client_party_id
		and i.vendor_id = new.source_party_id
		and i.made_by = 'vendor'
	for share;
	if not found then
		raise exception 'deal_origin introduction_id must cite a confirmed vendor introduction matching deal, client, and source'
			using errcode = 'check_violation', constraint = 'deal_origin_introduction_matches_referral';
	end if;
	return new;
end $$;
revoke execute on function check_deal_origin_introduction() from public;
-- A merge repoints the introduction and the origin in separate statements, so only a write that cites one is checked.
create or replace trigger check_deal_origin_introduction before insert or update of introduction_id on deal_origin
	for each row execute function check_deal_origin_introduction();
-- An introduction that no longer backs the referral loses its citation, as a deleted one does. A merge has moved both by commit.
create or replace function drop_moved_citation() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update deal_origin o set introduction_id = null
	where o.introduction_id = new.id and not exists (
		select from introduction i
		where i.id = o.introduction_id
			and i.confirmed
			and i.deal_id = o.deal_id
			and i.introduced_party_id = o.client_party_id
			and i.vendor_id = o.source_party_id
			and i.made_by = 'vendor'
	);
	return null;
end $$;
revoke execute on function drop_moved_citation() from public;
drop trigger if exists drop_moved_citation on introduction;
create constraint trigger drop_moved_citation
	after update of deal_id, introduced_party_id, vendor_id, made_by, confirmed on introduction
	deferrable initially deferred for each row execute function drop_moved_citation();
-- Clearing only the citation, when its introduction moves or goes, keeps who answered and when. History names who cleared it.
create or replace trigger stamp_change before insert or update of deal_id, kind, client_party_id, source_party_id,
	changed_by_user_id, changed_by_job, changed_for_user_id, changed_at
	on deal_origin for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on deal_origin
	for each row execute function record_change('deal_id');

-- What the client said about one service on one deal. No row, or another client, means nobody has asked.
create table if not exists deal_service_answer (
	deal_id uuid not null references deal,
	service text not null check (service in ('lender', 'attorney', 'contractor', 'title', 'inspector')),
	client_party_id uuid not null references party,
	answer text not null check (answer in ('has_own', 'wants_names', 'declined')),
	provider_party_id uuid,
	answered_on date not null,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint deal_service_answer_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	primary key (deal_id, service),
	constraint deal_service_answer_provider_is_on_the_deal foreign key (deal_id, provider_party_id, service)
		references deal_party (deal_id, party_id, role) on update cascade on delete set null (provider_party_id),
	constraint deal_service_answer_declined_has_no_provider check (answer <> 'declined' or provider_party_id is null),
	constraint deal_service_answer_provider_is_not_the_client check (provider_party_id <> client_party_id)
);
create index if not exists deal_service_answer_by_provider on deal_service_answer (provider_party_id) where provider_party_id is not null;
create or replace trigger stamp_change before insert or update on deal_service_answer
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on deal_service_answer
	for each row execute function record_change('deal_id', 'service');

-- Each batch of names given to the client stays. An offer is never an introduction.
create table if not exists deal_service_offer (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null,
	service text not null,
	client_party_id uuid not null references party,
	offered_by_user_id uuid not null references app_user,
	offered_on date not null,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint deal_service_offer_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint deal_service_offer_follows_an_answer foreign key (deal_id, service) references deal_service_answer
);
create index if not exists deal_service_offer_by_seat on deal_service_offer (deal_id, service, offered_on);
create or replace trigger stamp_change before insert or update on deal_service_offer
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on deal_service_offer
	for each row execute function record_change('id');

create table if not exists deal_service_offer_name (
	offer_id uuid not null references deal_service_offer on delete cascade,
	provider_party_id uuid not null references party,
	position smallint not null check (position between 1 and 3),
	-- The provider's firm on the day of the offer.
	firm_party_id uuid references party,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint deal_service_offer_name_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	primary key (offer_id, provider_party_id),
	unique (offer_id, position)
);
create index if not exists deal_service_offer_name_by_provider on deal_service_offer_name (provider_party_id);
create or replace trigger stamp_change before insert or update on deal_service_offer_name
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on deal_service_offer_name
	for each row execute function record_change('offer_id', 'provider_party_id');

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create or replace function merge_deal_team() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update deal_origin set kind = 'disputed', source_party_id = null, introduction_id = null
	where (source_party_id, client_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id));
	update deal_service_answer set provider_party_id = null
	where (provider_party_id, client_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id));
	update deal_service_answer a set provider_party_id = new.survivor_id
	where a.provider_party_id = new.id and exists (select from deal_party p
		where (p.deal_id, p.party_id, p.role) = (a.deal_id, new.survivor_id, a.service));
	delete from deal_service_offer_name d using deal_service_offer_name s
	where d.provider_party_id = new.id and s.provider_party_id = new.survivor_id and s.offer_id = d.offer_id;
	return null;
end $$;
revoke execute on function merge_deal_team() from public;
create or replace trigger merge_deal_team after insert on merged_party
	for each row execute function merge_deal_team();

create or replace view vendor_track_record as
with worked as (
	select dp.party_id, dp.deal_id, (
		select phase from deal_phase_change c where c.deal_id = dp.deal_id order by happened_at desc limit 1
	) as phase
	from deal_party dp join role r on r.slug = dp.role
	where 'vendor' in (r.slug, r.category_of)
)
select v.party_id,
	count(distinct w.deal_id) as deals_worked,
	count(distinct w.deal_id) filter (where w.phase = 'closed') as deals_closed,
	count(distinct w.deal_id) filter (where w.phase = 'dead') as deals_dead,
	(select count(*) from deal_origin o
		join deal_party c on (c.deal_id, c.party_id, c.role) = (o.deal_id, o.client_party_id, 'client')
		where o.source_party_id = v.party_id) as deals_it_introduced,
	(select count(distinct deal_id) from introduction where confirmed and vendor_id = v.party_id and made_by = 'team')
		as deals_we_introduced
from party_role v
left join worked w using (party_id)
where v.role = 'vendor'
group by v.party_id;

grant select on deal_origin, deal_service_answer, deal_service_offer, deal_service_offer_name to engine, engine_reader;
grant insert, update, delete on deal_origin, deal_service_answer to engine;
grant insert, delete on deal_service_offer, deal_service_offer_name to engine;

commit;
