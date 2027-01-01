-- The new database's core, designed in docs/new-database.md. Nothing applies it to a live database.
-- It names no schema, so a loader chooses the namespace with search_path.

-- The NPI check digit is Luhn's, taken over the 80840 prefix and the first nine digits.
-- ascii(), not a cast, because PostgreSQL may run this before the shape test refuses a non-digit.
create function npi_check_digit_holds(npi text) returns boolean
language sql immutable
return (
	select sum(case when place % 2 = 0 then digit * 2 / 10 + digit * 2 % 10 else digit end) % 10 = 0
	from (select ascii(substr(reverse('80840' || npi), place, 1)) - ascii('0'), place from generate_series(1, 15) place)
		as digits (digit, place)
);

create domain npi as text
	constraint npi_shape check (value ~ '^[0-9]{10}$' and npi_check_digit_holds(value));

create domain county_fips as text constraint county_fips_shape check (value ~ '^[0-9]{5}$');

create table census_county (
	county_fips county_fips primary key,
	name text not null,
	state text not null check (state ~ '^[A-Z]{2}$')
);

create table party (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	kind text not null check (kind in ('person', 'company')),
	name text not null,
	city text check (city ~ '^\S' and city ~ '\S$'),
	-- A person's is their individual NPI and a company's its organization NPI. A number is issued once, to one of them.
	npi npi unique,
	unique (id, kind)
);

-- What a merged-away duplicate leaves behind, so an old link still finds its record. Nothing lists or shows it.
create table merged_party (
	id uuid primary key,
	created_at timestamptz not null default now(),
	survivor_id uuid not null references party
);

create function party_never_merged() returns trigger
language plpgsql as $$
begin
	if exists (select from merged_party where id = new.id) then
		raise exception 'a merged-away record never comes back'
			using errcode = 'check_violation', constraint = 'party_never_merged';
	end if;
	return null;
end $$;

-- A repeated import of an old id would otherwise bring a duplicate back. After, so an insert that waited on a merge sees it.
create trigger party_never_merged after insert on party
	for each row execute function party_never_merged();

-- Some copied names are blank, so the owner's load may store one. A name the engine saves never is.
create function party_name_saved_nonblank() returns trigger
language plpgsql as $$
begin
	if not pg_has_role((select relowner from pg_catalog.pg_class where oid = tg_relid), 'USAGE') then
		raise exception 'a saved name is not blank'
			using errcode = 'check_violation', constraint = 'party_name_saved_nonblank';
	end if;
	return new;
end $$;

create trigger party_name_saved_nonblank before insert or update of name on party
	for each row when (new.name !~ '\S') execute function party_name_saved_nonblank();

-- A person who uses the system, and the home for their own preferences. "user" is reserved in PostgreSQL.
create table app_user (
	id uuid primary key,
	kind text not null generated always as ('person') stored,
	created_at timestamptz not null default now(),
	-- The name the user signs in under, which today's answers show wherever they name a user.
	slug text not null unique check (slug ~ '\S'),
	is_account_partner boolean not null default false,
	unique (id, is_account_partner),
	foreign key (id, kind) references party (id, kind)
);

-- The automatic jobs that change rows. A change names a user or a job, so a person's change is told from a job's.
create table job (
	slug text primary key,
	label text not null
);

insert into job values
	('intake', 'Post intake'), ('mail_capture', 'Mail filing'), ('publisher', 'Publisher'), ('readings', 'Post readings'),
	('review_close', 'Review close'), ('lead_stage', 'Lead stages'), ('candidate_sweep', 'Candidate sweeps'), ('agent', 'Agent'), ('old_system', 'Old system');

insert into job values ('nightly_checklist', 'Nightly checklist reminders');
insert into job values ('attention_alerts', 'Deal attention alerts');
insert into job values ('workflow_suggestions', 'Workflow suggestions');
insert into job values ('outlook-outbox', 'Outlook reply delivery'), ('deal_watch', 'Deal watch updates');

-- The engine names who acts once per transaction: set_config('engine.user_id', <id>, true) for a user, and
-- set_config('engine.job', <slug>, true) for a job, with engine.user_id then the user it works for, if any.
create function stamp_change() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	generated text[];
begin
	-- Kept, so a no-op update cannot restamp a final post. NEW holds no generated column's value yet.
	if tg_op = 'UPDATE' then
		generated := array(select attname from pg_attribute where attrelid = tg_relid and attgenerated = 's');
		if to_jsonb(new) - generated = to_jsonb(old) - generated then
			return new;
		end if;
	end if;
	if acting_job is null and acting_user is null then
		raise exception 'a change names the user or the job that made it'
			using errcode = 'not_null_violation', constraint = 'change_names_who_made_it';
	end if;
	-- A conversion changes the mark's target. History stamps the move itself.
	if tg_table_name = 'weekly_review' and tg_op = 'UPDATE' then
		new.changed_by_user_id := old.changed_by_user_id;
		new.changed_by_job := old.changed_by_job;
		new.changed_for_user_id := old.changed_for_user_id;
		new.changed_at := old.changed_at;
		return new;
	end if;
	new.changed_by_user_id := case when acting_job is null then acting_user end;
	new.changed_by_job := acting_job;
	new.changed_for_user_id := case when acting_job is not null then acting_user end;
	new.changed_at := now();
	return new;
end $$;

create table role (
	slug text primary key,
	label text not null,
	-- A vendor's category, such as lender, is a role of its own whose category_of is vendor.
	category_of text check (category_of = 'vendor')
);

-- A role's stages, such as a vendor's. Like roles, a label can be renamed.
create table stage (
	role text not null references role,
	slug text not null,
	label text not null,
	primary key (role, slug)
);

-- How well the team knows a vendor. Only a schema change adds or renames a level.
create table relationship_level (
	level smallint primary key,
	label text not null,
	meaning text not null
);

insert into relationship_level values
	(0, 'Prospective', 'Worth knowing. No two-way contact yet.'),
	(1, 'Building', 'Two-way contact: they replied, or we met. Reaching out alone does not count.'),
	(2, 'Established', 'Value has moved in either direction: an introduction, a referral or a deal.'),
	(3, 'Core', 'Value has moved both ways, more than once.');

create table party_role (
	party_id uuid not null references party,
	role text not null references role,
	created_at timestamptz not null default now(),
	stage text,
	-- None is not yet judged, which is not 0.
	relationship_level smallint references relationship_level,
	-- The team's ruling on a vendor. None is active.
	disposition text check (disposition in ('parked', 'avoid')),
	disposition_reason text check (disposition_reason ~ '\S'),
	-- We want to meet this one.
	is_target boolean not null default false,
	offers text check (offers ~ '\S'),
	seeking text check (seeking ~ '\S'),
	relationship_origin text,
	rivalry_note text,
	refers_business boolean,
	primary key (party_id, role),
	foreign key (role, stage) references stage,
	constraint party_role_level_on_vendor check (relationship_level is null or role = 'vendor'),
	constraint party_role_disposition_on_vendor check (disposition is null or role = 'vendor'),
	constraint party_role_ruling_has_a_reason check ((disposition is null) = (disposition_reason is null)),
	constraint party_role_target_on_vendor check (not is_target or role = 'vendor'),
	constraint party_role_avoid_not_target check (not is_target or disposition is distinct from 'avoid'),
	constraint party_role_relationship_notes_on_vendor check (role = 'vendor' or num_nonnulls(relationship_origin, rivalry_note, refers_business) = 0),
	constraint party_role_capabilities_on_vendor check (role = 'vendor' or num_nonnulls(offers, seeking) = 0)
);

create table practice_type (
	slug text primary key,
	label text not null unique check (label = regexp_replace(label, '^\s+|\s+$', '', 'g') and label ~ '\S'),
	healthcare boolean not null
);

create unique index practice_type_label_casefold on practice_type (lower(label));

insert into practice_type (slug, label, healthcare) values
	('behavioral_health', 'Behavioral health', true),
	('cardiology', 'Cardiology', true),
	('chiropractic', 'Chiropractic', true),
	('dental', 'Dental', true),
	('dermatology', 'Dermatology', true),
	('healthcare', 'Healthcare', true),
	('nephrology', 'Nephrology', true),
	('occupational_therapy', 'Occupational therapy', true),
	('optometry', 'Optometry', true),
	('oral_surgery', 'Oral surgery', true),
	('orthodontics', 'Orthodontics', true),
	('other', 'Other', false),
	('physical_therapy', 'Physical therapy', true),
	('primary_care', 'Primary care', true),
	('urgent_care', 'Urgent care', true),
	('veterinary', 'Veterinary', true),
	('wound_care', 'Wound care', true);

create function copied_practice_type(raw text) returns text
language sql stable strict
begin atomic
	with normalized as (
		select lower(regexp_replace(regexp_replace(raw, '^\s+|\s+$', '', 'g'), '\s+', ' ', 'g')) as name
	), mapped as (
		select case
			when name in ('dentistry', 'dental (subtype tbd)', 'dental — endodontics',
				'general dentist', 'general dentistry', 'pediatric dentistry') then 'dental'
			when name = 'chiro' then 'chiropractic'
			when name = 'cosmetic dermatology' then 'dermatology'
			when name in ('direct primary care (family medicine)', 'family medicine') then 'primary care'
			when name = 'interventional cardiology' then 'cardiology'
			when name = 'mental health / counseling' then 'behavioral health'
			when name = 'mobile wound care' then 'wound care'
			when name = 'ortho' then 'orthodontics'
			when name = 'phys therapy' then 'physical therapy'
			when name = 'vet' then 'veterinary'
			when name = 'medical' then 'healthcare'
			when name in ('banking', 'fitness', 'special needs daycare', 'music education',
				'industrial / wholesale distribution') then 'other'
			-- Hash the exact normalized aliases that include private notes.
			else case sha256(convert_to(name, 'UTF8'))
				when '\x31337aefaf84c276aff0621de72174afa31ffa89493f3d5a85d9b2697af36b2f'::bytea then 'dental'
				when '\x5ecc7438d0768f31094f2167cf386929fb59b5fc7ca871434c606e1083f516f6'::bytea then 'healthcare'
				else nullif(name, 'other')
			end
		end as name
		from normalized
	)
	select p.label from mapped join practice_type p on lower(p.label) = mapped.name;
end;

revoke execute on function copied_practice_type(text) from public;

create table client_vertical (
	party_id uuid primary key,
	role text not null default 'client' check (role = 'client'),
	vertical text not null check (vertical = regexp_replace(vertical, '^\s+|\s+$', '', 'g') and vertical ~ '\S'),
	constraint client_vertical_listed_type foreign key (vertical) references practice_type (label),
	subtype text check (subtype = regexp_replace(subtype, '^\s+|\s+$', '', 'g') and subtype ~ '\S'),
	created_at timestamptz not null default now(),
	foreign key (party_id, role) references party_role on update cascade
);

create table client_research (
	id uuid primary key default gen_random_uuid(),
	party_id uuid not null,
	role text not null default 'client' check (role = 'client'),
	kind text not null check (kind ~ '\S'),
	source text not null check (source ~ '\S'),
	found boolean not null,
	observed_at timestamptz not null check (isfinite(observed_at)),
	expires_on date check (isfinite(expires_on)),
	foreign key (party_id, role) references party_role on update cascade
);
create index client_research_party on client_research (party_id);

create table client_research_fact (
	research_id uuid references client_research,
	field text check (field ~ '\S' and field <> 'found'),
	value jsonb not null,
	primary key (research_id, field)
);

-- The copy and merge run as owner. A new ruling through the engine needs a real reason.
create function vendor_reason_not_recorded_only_imported() returns trigger
language plpgsql as $$
begin
	if not pg_has_role((select relowner from pg_catalog.pg_class where oid = tg_relid), 'USAGE') then
		raise exception 'a new vendor ruling needs a recorded reason'
			using errcode = 'check_violation', constraint = 'vendor_reason_not_recorded_only_imported';
	end if;
	return new;
end $$;

create trigger vendor_reason_not_recorded_only_imported before insert or update of disposition, disposition_reason on party_role
	for each row when (lower(regexp_replace(new.disposition_reason, '^\s+|\s+$', '', 'g')) = 'not recorded, set before the new system')
	execute function vendor_reason_not_recorded_only_imported();

create table vendor_vertical (
	party_id uuid not null,
	role text not null default 'vendor' check (role = 'vendor'),
	vertical text not null check (vertical = regexp_replace(vertical, '^\s+|\s+$', '', 'g') and vertical ~ '\S'),
	created_at timestamptz not null default now(),
	primary key (party_id, vertical),
	foreign key (party_id, role) references party_role on update cascade
);

create table vendor_loan_program (
	party_id uuid not null,
	role text not null default 'vendor' check (role = 'vendor'),
	loan_program text not null check (loan_program = regexp_replace(loan_program, '^\s+|\s+$', '', 'g') and loan_program ~ '\S'),
	created_at timestamptz not null default now(),
	primary key (party_id, loan_program),
	foreign key (party_id, role) references party_role on update cascade
);

create function party_role_category_of_a_vendor() returns trigger
language plpgsql as $$
declare
	wanted uuid := case tg_op when 'DELETE' then old.party_id else new.party_id end;
begin
	if exists (select from party_role p join role r on r.slug = p.role where p.party_id = wanted and r.category_of = 'vendor')
		and not exists (select from party_role where party_id = wanted and role = 'vendor') then
		raise exception 'only a vendor holds a vendor category'
			using errcode = 'check_violation', constraint = 'party_role_category_of_a_vendor';
	end if;
	return null;
end $$;

-- Deferred, so a vendor and its category can be saved, or removed, in either order.
create constraint trigger party_role_category_of_a_vendor after insert or update or delete on party_role
	initially deferred for each row execute function party_role_category_of_a_vendor();

-- A person's place at a company, dated, so their history survives a move.
create table party_company (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	person_id uuid not null,
	person_kind text not null generated always as ('person') stored,
	company_id uuid not null,
	company_kind text not null generated always as ('company') stored,
	title text,
	started_on date,
	ended_on date check (ended_on >= started_on),
	unique nulls not distinct (person_id, company_id, started_on),
	foreign key (person_id, person_kind) references party (id, kind),
	foreign key (company_id, company_kind) references party (id, kind)
);

-- One stored form, so a repeat is caught: lower case, one address, no display name, ASCII only.
create domain email_address as text
	constraint email_address_shape check (
		value = lower(value) and value ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$'
	);

-- E.164: a plus, the country code and the number, digits only. A North American number is +1 and ten digits.
create domain phone_number as text
	constraint phone_number_shape check (value ~ '^\+(1[2-9][0-9]{2}[2-9][0-9]{6}|[2-9][0-9]{6,14})$');

create table party_email (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	party_id uuid not null references party,
	address email_address not null,
	label text not null check (label in ('work', 'personal')),
	is_primary boolean not null default false,
	-- Address first, so an email's sender finds its people.
	unique (address, party_id)
);

create unique index party_email_one_primary on party_email (party_id) where is_primary;

create table party_phone (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	party_id uuid not null references party,
	number phone_number not null,
	extension text check (extension ~ '^[0-9]{1,6}$'),
	label text not null check (label in ('work', 'mobile', 'home')),
	is_primary boolean not null default false,
	unique nulls not distinct (number, extension, party_id)
);

create unique index party_phone_one_primary on party_phone (party_id) where is_primary;

-- About the person or company in every role, so any outreach reads it from the party alone.
create table do_not_contact (
	party_id uuid primary key references party,
	created_at timestamptz not null default now(),
	reason text not null check (reason ~ '\S'),
	until_date date
);

create view active_do_not_contact as
select * from do_not_contact where until_date is null or until_date >= current_date;

create table specialty (
	slug text primary key,
	label text not null
);

create table party_specialty (
	person_id uuid not null,
	person_kind text not null generated always as ('person') stored,
	specialty text not null references specialty,
	created_at timestamptz not null default now(),
	primary key (person_id, specialty),
	foreign key (person_id, person_kind) references party (id, kind)
);

-- Census FIPS codes. A county's five digits begin with its state's two.
create domain state_fips as text constraint state_fips_shape check (value ~ '^[0-9]{2}$');
create domain latitude as numeric(8, 6) constraint latitude_range check (value between -90 and 90);
create domain longitude as numeric(9, 6) constraint longitude_range check (value between -180 and 180);

create table property (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	address text not null,
	-- Geocoded from the address. A property without them falls in no territory.
	county_fips county_fips,
	latitude latitude,
	longitude longitude,
	name text check (name ~ '\S'),
	-- Free text, as the old system kept them.
	building_class text check (building_class ~ '\S'),
	building_type text check (building_type ~ '\S'),
	year_built integer check (year_built between 1800 and 2100),
	stories integer check (stories between 1 and 60),
	constraint property_point_whole check (num_nonnulls(latitude, longitude) <> 1)
);

-- A named market covers whole counties, the units metro areas are drawn from.
create table market (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	name text not null unique check (name ~ '\S')
);

create table market_county (
	market_id uuid not null references market,
	county_fips county_fips not null,
	created_at timestamptz not null default now(),
	primary key (market_id, county_fips)
);

-- A market named for an area, not one city, also holds the towns inside it, so a lead's city can place it there.
create table market_city (
	market_id uuid not null references market,
	city text not null check (city ~ '\S' and city = btrim(city)),
	created_at timestamptz not null default now(),
	primary key (market_id, city)
);
create unique index market_city_once on market_city (market_id, lower(city));

-- The area someone serves. A vendor's market and a user's or a lead's territory are one idea.
create table territory (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	name text not null check (name ~ '\S')
);

-- A territory is the sum of its pieces: whole states, named markets and distances from a base.
create table territory_piece (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	territory_id uuid not null references territory,
	state_fips state_fips,
	market_id uuid references market,
	base_latitude latitude,
	base_longitude longitude,
	miles numeric(6, 1) check (miles > 0),
	constraint territory_piece_one_kind check (num_nonnulls(state_fips, market_id, miles) = 1),
	constraint territory_piece_distance_from_a_base check (num_nonnulls(base_latitude, base_longitude, miles) in (0, 3)),
	constraint territory_piece_once
		unique nulls not distinct (territory_id, state_fips, market_id, base_latitude, base_longitude, miles)
);

-- Who serves a territory, dated, so a vendor that leaves a market keeps its history. A user serves as their person.
create table party_territory (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	party_id uuid not null references party,
	territory_id uuid not null references territory,
	started_on date,
	ended_on date check (ended_on >= started_on),
	unique nulls not distinct (party_id, territory_id, started_on)
);

-- What a reviewer found behind someone serving a territory, and who reviewed it when, which is never the membership's start.
create table party_territory_review (
	party_territory_id uuid primary key references party_territory,
	created_at timestamptz not null default now(),
	has_office boolean not null,
	-- The coverage they declare, in their words. It is never drawn into pieces.
	coverage text check (coverage ~ '\S'),
	source text not null check (source ~ '\S'),
	reviewed_by_user_id uuid references app_user,
	reviewed_by_job text references job,
	reviewed_for_user_id uuid references app_user,
	reviewed_at timestamptz not null,
	constraint party_territory_review_says_something check (has_office or coverage is not null),
	constraint party_territory_review_by_a_user_or_a_job check (num_nonnulls(reviewed_by_user_id, reviewed_by_job) = 1
		and (reviewed_by_job is not null or reviewed_for_user_id is null))
);

-- Every save is a review, even one confirming the same evidence, so it names who acts as stamp_change does.
create function stamp_review() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
begin
	-- Only a merge moves a review, and the merger reviewed nothing.
	if tg_op = 'UPDATE' and new.party_territory_id <> old.party_territory_id then
		return new;
	end if;
	new.reviewed_by_user_id := case when acting_job is null then acting_user end;
	new.reviewed_by_job := acting_job;
	new.reviewed_for_user_id := case when acting_job is not null then acting_user end;
	new.reviewed_at := now();
	return new;
end $$;

-- Named to run before stamp_change, which then sees the changed reviewer or time and restamps.
create trigger review_stamp before insert or update on party_territory_review
	for each row execute function stamp_review();

-- Along the earth's surface, by the haversine formula on a 3,958.8-mile radius.
create function miles_between(lat1 float8, lng1 float8, lat2 float8, lng2 float8) returns float8
language sql immutable strict
return 2 * 3958.8 * asin(sqrt(sin(radians(lat2 - lat1) / 2) ^ 2
	+ cos(radians(lat1)) * cos(radians(lat2)) * sin(radians(lng2 - lng1) / 2) ^ 2));

-- Each territory a property falls in, by each kind of piece.
create view property_territory as
select p.id as property_id, piece.territory_id
from property p join territory_piece piece on piece.state_fips = left(p.county_fips, 2)
union
select p.id, piece.territory_id
from property p
join market_county m on m.county_fips = p.county_fips
join territory_piece piece on piece.market_id = m.market_id
union
select p.id, piece.territory_id
from property p
join territory_piece piece on miles_between(p.latitude, p.longitude, piece.base_latitude, piece.base_longitude) <= piece.miles;

-- What kind of transaction a deal is, such as a lease or a purchase. Like roles, a label can be renamed.
create table deal_kind (
	slug text primary key,
	label text not null
);

-- Typical number of days a workflow to-do takes for one deal kind, adjustable by partners.
create table typical_length (
	deal_kind text not null references deal_kind,
	todo text not null check (todo ~ '^[a-z][a-z0-9_]*$'),
	days integer not null check (days > 0),
	primary key (deal_kind, todo)
);

-- Why the client is taking space, such as a start-up or a relocation. Like roles, a label can be renamed.
create table deal_reason (
	slug text primary key,
	label text not null
);

-- National is never stored: a deal is national exactly when its client is a location of a national account (#275).
create table deal (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	name text not null,
	kind text references deal_kind,
	reason text references deal_reason,
	-- One deal owner, so a new one is an update, and change history keeps who held it before.
	owner_user_id uuid not null references app_user,
	-- Can be named before any property is chosen.
	market_id uuid references market,
	-- Such as the total lease value or the purchase price. Empty until known, never zero.
	closed_value numeric(14, 2) check (closed_value > 0),
	-- None is active. Parking never touches the phase, so a revived deal is back in the phase it was in.
	parking_reason text check (parking_reason in ('client_paused', 'prospect_never_active', 'other')),
	parking_note text check (parking_note ~ '\S'),
	-- A flag a user sets, never worked out from anything else.
	needs_attention boolean not null default false,
	-- Who last parked the deal and when, apart from its last change.
	parked_at timestamptz,
	parked_by_user_id uuid references app_user,
	parked_automatically boolean not null default false,
	constraint deal_parking_note_when_parked check (parking_note is null or parking_reason is not null),
	constraint deal_parked_stamps_when_parked check ((parking_reason is null) = (parked_at is null)
		and (parked_by_user_id is null or parked_at is not null)),
	constraint deal_automatic_parking_has_no_user check (not parked_automatically
		or (parked_at is not null and parked_by_user_id is null))
);

-- A job alone never parks, revives or flags a deal; one working for a user, such as the agent, does.
-- As today, any change to a parked deal's reason or note stamps it again.
create function deal_parked_or_flagged_by_a_user() returns trigger
language plpgsql as $$
declare
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
begin
	if acting_user is null
		and (case tg_op
			when 'INSERT' then new.parking_reason is not null or new.needs_attention
			else (new.parking_reason, new.parking_note, new.needs_attention)
				is distinct from (old.parking_reason, old.parking_note, old.needs_attention)
		end) then
		raise exception 'a user parks, revives and flags a deal'
			using errcode = 'check_violation', constraint = 'deal_parked_or_flagged_by_a_user';
	end if;
	if tg_op = 'INSERT' or (new.parking_reason, new.parking_note) is distinct from (old.parking_reason, old.parking_note) then
		new.parked_at := case when new.parking_reason is not null then now() end;
		new.parked_by_user_id := case when new.parking_reason is not null then acting_user end;
		new.parked_automatically := false;
	end if;
	return new;
end $$;

create trigger deal_parked_or_flagged_by_a_user before insert or update of parking_reason, parking_note, needs_attention
	on deal for each row execute function deal_parked_or_flagged_by_a_user();

-- Import history only: another system's id for a record, such as Salesforce's or a roster's.
create table outside_id (
	source text not null check (source ~ '^[a-z][a-z0-9_]*$'),
	value text not null check (value ~ '^\S(.*\S)?$'),
	party_id uuid references party,
	deal_id uuid references deal,
	-- Today's system files one email as a row per record and mailbox; each row's id finds the email it became.
	email_activity_id uuid,
	constraint outside_id_one_record check (num_nonnulls(party_id, deal_id, email_activity_id) = 1),
	primary key (source, value)
);
-- A partner can choose an end day for a to-do on one deal.
create table deal_plan_date (
	deal_id uuid not null references deal,
	todo text not null,
	target_on date check (target_on between date '0001-01-01' and date '9998-12-31'),
	primary key (deal_id, todo)
);

-- The checklist's shared and workflow-specific to-dos (engine/deals/checklist.ts).
create function check_deal_plan_todo() returns trigger
language plpgsql as $$
declare
	deal_kind text;
	deal_reason text;
	workflow text;
	todos text[];
begin
	if tg_table_name = 'deal' then
		deal_kind := new.kind;
		deal_reason := new.reason;
		select array_agg(todo) into todos from deal_plan_date where deal_id = new.id and target_on is not null;
	else
		if tg_op = 'UPDATE' and new.target_on is null and (new.deal_id, new.todo) = (old.deal_id, old.todo) then
			return null;
		end if;
		-- A row lock alone lets a workflow edit use an older snapshot of its dates.
		-- This no-op write creates a new row version without restamping the deal.
		update deal d set kind = d.kind where d.id = new.deal_id
			returning d.kind, d.reason into deal_kind, deal_reason;
		todos := array[new.todo];
	end if;
	workflow := case when deal_reason = 'renewal' then 'renewal'
		when deal_kind in ('lease', 'renewal', 'purchase', 'land') then deal_kind
		when deal_kind is null and deal_reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
		else 'fallback' end;
	if exists (
		select from unnest(todos) as date_todo(todo)
		where not exists (
			select from (values
				(array['lease', 'renewal', 'purchase', 'land'], array[
					'representation', 'requirements', 'market_survey', 'loi_submission', 'loi_grid', 'business_terms',
					'contract_draft', 'attorney_comments', 'executed_comp', 'invoice_recorded', 'commission_received']),
				(array['lease', 'renewal', 'purchase', 'land', 'fallback'], array['testimonial_request', 'referral_thank_you']),
				(array['lease', 'purchase', 'land'], array['tour_notes']),
				(array['lease', 'renewal'], array['legal_review', 'ti_scope', 'executed_lease', 'commencement_letter', 'expiration_recorded']),
				(array['lease'], array['move_in', 'check_in_90_day']),
				(array['renewal'], array['current_lease_abstraction', 'renewal_analysis']),
				(array['purchase', 'land'], array[
					'purchase_lease_analysis', 'financing_prework', 'earnest_money', 'title_commitment', 'inspections',
					'survey', 'environmental', 'insurance_restrictions', 'appraisal', 'financing_commitment',
					'critical_dates_document', 'commission_agreement', 'purchase_close', 'entity_structure']),
				(array['land'], array['feasibility', 'entitlements'])
			) as checklist(kinds, slugs)
			where workflow = any(kinds) and date_todo.todo = any(slugs)
		)
	) then
		raise exception 'a plan date belongs to a to-do in the deal''s workflow'
			using errcode = 'check_violation', constraint = 'deal_plan_date_workflow_todo';
	end if;
	return null;
end $$;

-- Plan-date writes take the same deal lock as workflow edits before touching dates.
create function write_deal_plan_date(for_deal uuid, plan_todo text, end_on date) returns void
language plpgsql security definer as $$
begin
	perform from deal where id = for_deal for update;
	if plan_todo is null then
		update deal_plan_date set target_on = null where deal_id = for_deal and target_on is not null;
	else
		insert into deal_plan_date (deal_id, todo, target_on) values (for_deal, plan_todo, end_on)
		on conflict (deal_id, todo) do update set target_on = excluded.target_on
		where deal_plan_date.target_on is distinct from excluded.target_on;
	end if;
end $$;
revoke execute on function write_deal_plan_date(uuid, text, date) from public;

do $$ begin
	execute format('alter function check_deal_plan_todo() set search_path = %I, pg_temp', current_schema());
	execute format('alter function write_deal_plan_date(uuid, text, date) set search_path = %I, pg_temp', current_schema());
end $$;

create constraint trigger deal_plan_date_workflow_todo after insert or update on deal_plan_date
	for each row execute function check_deal_plan_todo();
create constraint trigger deal_plan_date_workflow_todo after update of kind, reason on deal
	for each row when (old.kind is distinct from new.kind or old.reason is distinct from new.reason)
	execute function check_deal_plan_todo();

-- Reads find a party's old ids by party.
create index outside_id_by_party on outside_id (party_id);
create index if not exists outside_id_by_deal on outside_id (deal_id, source, value) where deal_id is not null;

create table phase (
	slug text primary key,
	label text not null
);

create table deal_phase_change (
	deal_id uuid not null references deal,
	happened_at timestamptz not null,
	phase text not null references phase,
	reason text,
	call_activity_id uuid,
	call_move_id uuid unique,
	call_kind text generated always as ('call') stored,
	primary key (deal_id, happened_at),
	constraint deal_phase_change_dead_has_reason check (phase <> 'dead' or reason is not null)
);

create table deal_client_website (
	slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
	deal_id uuid not null references deal,
	client_party_id uuid not null references party,
	password_hash text not null check (password_hash ~ '^[$]2[aby][$]12[$][./A-Za-z0-9]{53}$'),
	disabled_at timestamptz,
	created_at timestamptz not null default now()
);
create unique index deal_client_website_one_active on deal_client_website (deal_id) where disabled_at is null;

create table deal_client_website_attempt (
	slug text primary key references deal_client_website,
	failed_attempts integer not null check (failed_attempts between 1 and 5),
	window_started_at timestamptz not null
);

create table deal_client_website_grant (
	digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
	slug text not null references deal_client_website,
	user_id uuid not null references app_user,
	expires_at timestamptz not null
);

create table imported_automatic_phase_move (
	source_event_id uuid primary key,
	deal_id uuid not null,
	happened_at timestamptz not null,
	prior_phase text not null references phase,
	reason text not null,
	unique (deal_id, happened_at),
	foreign key (deal_id, happened_at) references deal_phase_change
);

create table deal_property (
	deal_id uuid not null references deal,
	property_id uuid not null references property,
	created_at timestamptz not null default now(),
	primary key (deal_id, property_id)
);

create table deal_party (
	deal_id uuid not null references deal,
	party_id uuid not null references party,
	role text not null references role,
	created_at timestamptz not null default now(),
	primary key (deal_id, party_id, role)
);

create index deal_party_by_party on deal_party (party_id);

create table weekly_review (
	id uuid primary key default gen_random_uuid(),
	week_of date not null check (isfinite(week_of) and extract(isodow from week_of) = 1),
	deal_id uuid references deal,
	party_id uuid,
	lead_role text generated always as (case when party_id is not null then 'lead' end) stored,
	foreign key (party_id, lead_role) references party_role,
	constraint weekly_review_one_item check (num_nonnulls(deal_id, party_id) = 1),
	unique nulls not distinct (week_of, deal_id, party_id)
);

create function weekly_review_undo_by_partner() returns trigger
language plpgsql as $$
begin
	if nullif(current_setting('engine.job', true), '') is not null or not exists (
		select from app_user where is_account_partner
			and id = nullif(current_setting('engine.user_id', true), '')::uuid
	) then
		raise exception 'a partner undoes a weekly review mark'
			using errcode = 'check_violation', constraint = 'weekly_review_undo_by_partner';
	end if;
	return old;
end $$;

create trigger weekly_review_undo_by_partner before delete on weekly_review
for each row execute function weekly_review_undo_by_partner();

create function lock_weekly_review(week_of date, deal_id uuid, party_id uuid) returns void
language sql
begin atomic
	select pg_advisory_xact_lock(hashtextextended(concat('weekly-review:', week_of, ':', deal_id, ':', party_id), 0));
end;

create function carry_weekly_review(prospect_id uuid, new_deal_id uuid) returns void
language plpgsql security definer as $$
declare
	monday date := date_trunc('week', now() at time zone 'America/Chicago')::date;
begin
	if nullif(current_setting('engine.job', true), '') is not null
		or nullif(current_setting('engine.user_id', true), '') is null
		or not exists (
			select from deal d join deal_party link on link.deal_id = d.id
			where d.id = new_deal_id and d.created_at = now() and link.created_at = now()
				and link.party_id = prospect_id and link.role in ('client', 'client_contact')
		) then
		raise exception 'a weekly review mark carries only with a prospect conversion'
			using errcode = 'check_violation', constraint = 'weekly_review_carries_with_conversion';
	end if;

	perform lock_weekly_review(monday, null, prospect_id);
	update weekly_review set deal_id = new_deal_id, party_id = null
	where week_of = monday and party_id = prospect_id;
end $$;
revoke execute on function carry_weekly_review(uuid, uuid) from public;

do $$ begin
	execute format('alter function carry_weekly_review set search_path = %I, pg_temp', current_schema());
end $$;

-- Leads and clients. A lead is the lead role on a person or company, and becoming a client adds the client role.

-- How a lead or client was found, such as referral or public records. Like roles, a label can be renamed.
create table how_found (
	slug text primary key,
	label text not null
);

-- A fact about the person or company, so it holds in every role and a lead that becomes a client copies nothing.
alter table party add how_found text references how_found;

alter table party_role add owner_user_id uuid references app_user,
	add constraint party_role_lead_has_a_stage check (role <> 'lead' or stage is not null),
	add constraint party_role_owner_on_lead_or_vendor check (owner_user_id is null or role in ('lead', 'vendor'));

alter table party_role add needs_attention boolean not null default false,
	add constraint party_role_attention_only_on_lead check (not needs_attention or role = 'lead');

create function lead_flagged_by_a_user() returns trigger
language plpgsql as $$
begin
	if nullif(current_setting('engine.user_id', true), '') is null
		and new.needs_attention is distinct from
			(case when tg_op = 'INSERT' then false else old.needs_attention end) then
		raise exception 'a user sets or clears lead attention'
			using errcode = 'check_violation', constraint = 'lead_flagged_by_a_user';
	end if;
	return new;
end $$;

create trigger lead_flagged_by_a_user before insert or update of needs_attention on party_role
	for each row execute function lead_flagged_by_a_user();

create table lead_lane (
	slug text primary key,
	label text not null
);

alter table party add how_found_detail text check (how_found_detail ~ '\S'),
	add constraint party_how_found_detail_has_source check (how_found_detail is null or how_found is not null);
alter table party_role add lane text references lead_lane,
	add estimated_lease_on date,
	add lease_estimate_source text check (lease_estimate_source ~ '\S'),
	add lease_estimate_confidence text check (lease_estimate_confidence in ('high', 'medium', 'low')),
	add segment text check (segment ~ '\S'),
	add constraint party_role_lease_estimate_has_source check ((estimated_lease_on is null) = (lease_estimate_source is null)),
	add constraint party_role_lease_confidence_has_estimate check (lease_estimate_confidence is null or estimated_lease_on is not null),
	add constraint party_role_working_details_on_lead check (role = 'lead'
		or num_nonnulls(lane, estimated_lease_on, lease_estimate_source, lease_estimate_confidence, segment) = 0);

create function lead_or_client_how_found() returns trigger
language plpgsql as $$
declare
	-- The trigger names the column that holds the party.
	wanted uuid := to_jsonb(new) ->> tg_argv[0];
begin
	if exists (select from party p
		where p.id = wanted and p.how_found is null
			and exists (select from party_role where party_id = p.id and role in ('lead', 'client'))) then
		raise exception 'a lead or client says how they were found'
			using errcode = 'check_violation', constraint = 'lead_or_client_how_found';
	end if;
	return null;
end $$;

-- Deferred, so a person and their role can be saved in either order. A merge moves a role only with how it was found.
create constraint trigger lead_or_client_how_found after insert on party_role
	initially deferred for each row when (new.role in ('lead', 'client'))
	execute function lead_or_client_how_found('party_id');
-- Only clearing it can break the rule.
create constraint trigger lead_or_client_how_found after update of how_found on party
	for each row when (old.how_found is not null and new.how_found is null)
	execute function lead_or_client_how_found('id');

-- Not recorded is only for records the old-system copy brought in; anyone added here says how they were found (owner, #604).
create function how_found_not_recorded_only_imported() returns trigger
language plpgsql as $$
begin
	-- Judged at commit on the saved row, so a later correction or merge in the same transaction counts.
	if exists (select from party where id = new.id and how_found = 'not_recorded')
		and not exists (select from outside_id where party_id = new.id and source = 'old_system') then
		raise exception 'only a record copied from the old system may say how it was found was not recorded'
			using errcode = 'check_violation', constraint = 'how_found_not_recorded_only_imported';
	end if;
	return null;
end $$;

-- Deferred, so a person and their old-system id can be saved in either order.
create constraint trigger how_found_not_recorded_only_imported after insert or update of how_found on party
	initially deferred for each row when (new.how_found = 'not_recorded')
	execute function how_found_not_recorded_only_imported();

-- Someone is a client once a deal is opened for them, signed or not. The client role's row keeps when that was.
-- Deferred, so the role and the deal can be saved in either order, and a merge can move both.
alter table deal_party add client_role text generated always as (case when role = 'client' then role end) stored,
	add constraint deal_party_client_is_a_client foreign key (party_id, client_role) references party_role
		deferrable initially deferred;
-- A deal is for one client, the business; its people are that client's contacts (owner, #594).
alter table deal_party add constraint deal_party_one_client unique (deal_id, client_role);

-- Earlier people and deal owners, as the old system recorded them. A native removal or handoff is change history instead.
-- An unknown start reaches back without limit, so two of them for one person, role and deal overlap and are refused.
create extension if not exists btree_gist;
create table imported_deal_party (
	id uuid primary key,
	deal_id uuid not null references deal,
	party_id uuid not null references party,
	role text not null references role,
	started_at timestamptz,
	ended_at timestamptz not null,
	constraint imported_deal_party_ends_after_it_starts check (ended_at > started_at),
	constraint imported_deal_party_once_at_a_time
		exclude using gist (deal_id with =, party_id with =, role with =, tstzrange(started_at, ended_at) with &&)
);

-- Who moved the deal and why stay in its imported owner changes; this keeps only who held it, from when to when.
create table imported_deal_owner (
	id uuid primary key,
	deal_id uuid not null references deal,
	user_id uuid not null references app_user,
	started_at timestamptz,
	ended_at timestamptz not null,
	constraint imported_deal_owner_ends_after_it_starts check (ended_at > started_at),
	constraint imported_deal_owner_one_at_a_time exclude using gist (deal_id with =, tstzrange(started_at, ended_at) with &&)
);

-- Today's system dates an invoiced deal on the deal itself, often with no commission row to move the date onto.
create table imported_deal_invoiced (
	deal_id uuid primary key references deal,
	invoiced_on date not null
);

create table imported_deal_board (
	deal_id uuid primary key references deal,
	city text,
	phase text references phase,
	outcome text check (outcome in ('won', 'lost')),
	closed_on date,
	phase_at timestamptz,
	renewal_lease_unrecorded boolean not null default false,
	foreign key (deal_id, phase_at) references deal_phase_change (deal_id, happened_at)
);

-- Held per person, role and deal until the transaction ends, so a copied period and a rejoin cannot each pass alone and together break it.
create function deal_party_rejoins_after_leaving() returns trigger
language plpgsql as $$
begin
	perform pg_advisory_xact_lock(hashtextextended(format('deal_party %s %s %s', new.deal_id, new.party_id, new.role), 0));
	if exists (select from deal_party p join imported_deal_party e using (deal_id, party_id, role)
		where (p.deal_id, p.party_id, p.role) = (new.deal_id, new.party_id, new.role) and e.ended_at > p.created_at) then
		raise exception 'someone is back on a deal only after they left it'
			using errcode = 'check_violation', constraint = 'deal_party_rejoins_after_leaving';
	end if;
	return null;
end $$;

create constraint trigger deal_party_rejoins_after_leaving after insert or update on deal_party
	for each row execute function deal_party_rejoins_after_leaving();
create constraint trigger deal_party_rejoins_after_leaving after insert or update on imported_deal_party
	for each row execute function deal_party_rejoins_after_leaving();

-- Drafts record preparation and approval only. Sending stays in the user's mailbox.
create table lead_contact_draft (
	id uuid primary key default gen_random_uuid(),
	party_id uuid not null unique references party,
	role text not null generated always as ('lead') stored,
	created_at timestamptz not null default now(),
	owner_user_id uuid references app_user,
	subject text not null check (subject ~ '\S'),
	body text not null check (body ~ '\S'),
	scheduled_for timestamptz not null,
	time_zone text not null check (time_zone ~ '\S'),
	revision integer not null default 1 check (revision >= 1),
	approved boolean not null default false,
	requires_human_send boolean not null default true check (requires_human_send),
	dispatchable boolean not null default false check (not dispatchable),
	foreign key (party_id, role) references party_role deferrable initially deferred
);

create function lead_contact_draft_review() returns trigger
language plpgsql as $$
begin
	if (new.subject, new.body, new.owner_user_id, new.scheduled_for, new.time_zone, new.approved)
		is not distinct from (old.subject, old.body, old.owner_user_id, old.scheduled_for, old.time_zone, old.approved) then
		return new;
	end if;
	if nullif(current_setting('engine.user_id', true), '') is null then
		raise exception 'a user edits or approves an outreach draft'
			using errcode = 'check_violation', constraint = 'lead_contact_draft_user_approves';
	end if;
	perform from party p join party_role lead on lead.party_id = p.id
	where p.id = new.party_id and lead.role = 'lead' and lead.stage = 'qualified' for update of p, lead;
	if not found then
		raise exception 'only a qualified lead has its outreach draft edited or approved'
			using errcode = 'check_violation', constraint = 'lead_contact_draft_contactable';
	end if;
	-- Hold existing restrictions as well as the party against a new restriction while approving.
	perform from do_not_contact where party_id = new.party_id for share;
	if exists (select from active_do_not_contact where party_id = new.party_id) then
		raise exception 'do not contact prevents editing or approving outreach'
			using errcode = 'check_violation', constraint = 'lead_contact_draft_contactable';
	end if;
	if (new.subject, new.body, new.owner_user_id, new.scheduled_for, new.time_zone)
		is distinct from (old.subject, old.body, old.owner_user_id, old.scheduled_for, old.time_zone) then
		new.revision := old.revision + 1;
		new.approved := false;
	end if;
	return new;
end $$;

create trigger lead_contact_draft_review before update on lead_contact_draft
	for each row execute function lead_contact_draft_review();

create function candidate_field(source jsonb, keys text[]) returns text
language sql immutable
return (
	select trimmed.value
	from (values (1, source), (2, source->'pool'), (3, source->'row')) as records(priority, facts)
	cross join unnest(keys) with ordinality as aliases(key, priority)
	-- String.trim() includes Unicode whitespace and the BOM.
	cross join lateral (values (btrim(records.facts->>aliases.key,
		U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff'))) as trimmed(value)
	where jsonb_typeof(records.facts->aliases.key) = 'string' and trimmed.value <> ''
	order by records.priority, aliases.priority
	limit 1
);

create function candidate_county(source jsonb) returns text
language sql immutable
return regexp_replace(candidate_field(source, array['county']) collate "C", ' county$', '', 'i');

create function candidate_state(source jsonb) returns text
language sql immutable
return case upper(candidate_field(source, array['state', 'practice_state']) collate pg_unicode_fast)
	when 'FLORIDA' then 'FL' when 'ALABAMA' then 'AL'
	else upper(candidate_field(source, array['state', 'practice_state']) collate pg_unicode_fast)
end;

create function candidate_city(source jsonb) returns text
language sql immutable
return candidate_field(source, array['city']);

create function candidate_play(source jsonb, estimated date) returns text
language sql immutable
return (
	select case
		when state <> case origin when 'FLORIDA' then 'FL' when 'ALABAMA' then 'AL' else origin end then 'relocating'
		when explicit_play in ('lease_renewal', 'associate', 'startup', 'expansion', 'relocating', 'transition', 'unclassified')
			then explicit_play
		when words ~ '\m(relocat[a-z0-9]*|out of state|inbound move[a-z0-9]*)\M' then 'relocating'
		when words ~ '\m(lease renew[a-z0-9]*|lease expir[a-z0-9]*|lease event[a-z0-9]*|t[123])\M' then 'lease_renewal'
		when words ~ '\massociate[a-z0-9]*\M' then 'associate'
		when words ~ '\m(transition[a-z0-9]*|exit[a-z0-9]*|post sale|retir[a-z0-9]*|winding down|practice sale)\M' then 'transition'
		when words ~ '\m(start ?ups?|new entit[a-z0-9]*|new formation[a-z0-9]*|pre entity|new practice)\M' then 'startup'
		when words ~ '\m(expansion|practice owners?|owner occup[a-z0-9]*|institutional|national accounts?|second location|2nd location|additional location)\M'
			then 'expansion'
		when estimated is not null then 'lease_renewal'
		else 'unclassified'
	end
	from (select candidate_state(source) as state,
		upper(candidate_field(source, array['previous_state', 'from_state', 'origin_state']) collate pg_unicode_fast) as origin,
		candidate_field(source, array['play_category', 'play']) as explicit_play) as facts
	cross join lateral (values (regexp_replace(lower(concat_ws(' ',
		candidate_field(source, array['segment']), candidate_field(source, array['segment_play']),
		candidate_field(source, array['occupancy']), facts.explicit_play) collate pg_unicode_fast) collate "C",
		'[^a-z0-9]+', ' ', 'g'))) as segment(words)
);

create function candidate_vertical(source jsonb) returns text
language sql immutable
return (
	select case
		when value in ('dental', 'medical', 'aprn', 'optometry', 'chiropractic', 'therapy', 'behavioral', 'podiatry', 'veterinary', 'other')
			then value
		when words ~ '\m(dent[a-z0-9]*|orthodont[a-z0-9]*|dds|dmd)\M' then 'dental'
		when words ~ '\m(aprn|arnp|np|fnp|nurse practitioner|advanced practice registered nurse)\M' then 'aprn'
		when words ~ '\m(behavioral|mental health|psycholog[a-z0-9]*|social work[a-z0-9]*|lcsw|csw|lpc|lmhc|lmft|counsel[a-z0-9]*)\M' then 'behavioral'
		when words ~ '\m(pt|ot|dpt|physical therap[a-z0-9]*|occupational therap[a-z0-9]*|speech therap[a-z0-9]*|rehab[a-z0-9]*)\M' then 'therapy'
		when words ~ '\m(optometr[a-z0-9]*|opto|od)\M' then 'optometry'
		when words ~ '\m(chiro[a-z0-9]*|dc)\M' then 'chiropractic'
		when words ~ '\m(podiatr[a-z0-9]*|dpm)\M' then 'podiatry'
		when words ~ '\m(vet[a-z0-9]*|dvm)\M' then 'veterinary'
		when words ~ '\m(medical|physician|osteopath[a-z0-9]*|md|do|medicine)\M' then 'medical'
		else 'other'
	end
	from (values (candidate_field(source, array['vertical', 'specialty', 'taxonomy_label']))) as field(value)
	cross join lateral (values (regexp_replace(lower(field.value collate pg_unicode_fast) collate "C",
		'[^a-z0-9]+', ' ', 'g'))) as normalized(words)
);

create function candidate_action_channel(source jsonb, estimated date) returns text
language sql immutable
return case
	-- The admission rule is the Batch 1 z.email() pattern on a lowercased string.
	when lower(candidate_field(source, array['email', 'email_address', 'address']) collate pg_unicode_fast) collate "C"
		~ $email$^(?:[a-z0-9_'+-]+\.)*[a-z0-9_'+-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$$email$ then 'email'
	when candidate_play(source, estimated) = 'lease_renewal'
		or regexp_replace(lower(concat_ws(' ', candidate_field(source, array['segment']),
			candidate_field(source, array['segment_play']), candidate_field(source, array['occupancy']),
			candidate_field(source, array['play_category', 'play'])) collate pg_unicode_fast) collate "C",
			'[^a-z0-9]+', ' ', 'g') ~ '\m(owner occup[a-z0-9]*|institutional)\M' then 'walk_in'
	else 'research'
end;

-- Candidates have no party until a user or their job promotes them.
create table candidate (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	source text not null check (source = btrim(source) and source ~ '\S'),
	source_key text not null check (source_key = btrim(source_key) and source_key ~ '\S'),
	source_row jsonb not null check (jsonb_typeof(source_row) = 'object'),
	name text not null check (name ~ '\S'),
	qualification text not null check (qualification ~ '\S'),
	estimated_lease_on date,
	lease_estimate_source text check (lease_estimate_source ~ '\S'),
	status text not null default 'unreviewed' check (status in ('unreviewed', 'promoted', 'declined', 'suppressed')),
	reason text check (reason ~ '\S'),
	promoted_party_id uuid references party,
	lead_role text generated always as (case when status = 'promoted' then 'lead' end) stored,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	play_category text generated always as (candidate_play(source_row, estimated_lease_on)) stored
		check (play_category in ('lease_renewal', 'associate', 'startup', 'expansion', 'relocating', 'transition', 'unclassified')),
	vertical text generated always as (candidate_vertical(source_row)) stored
		check (vertical in ('dental', 'medical', 'aprn', 'optometry', 'chiropractic', 'therapy', 'behavioral', 'podiatry', 'veterinary', 'other')),
	action_channel text generated always as (candidate_action_channel(source_row, estimated_lease_on)) stored
		check (action_channel in ('email', 'walk_in', 'research')),
	county text generated always as (candidate_county(source_row)) stored,
	state text generated always as (candidate_state(source_row)) stored,
	city text generated always as (candidate_city(source_row)) stored,
	unique (source, source_key),
	constraint candidate_estimate_has_source check ((estimated_lease_on is null) = (lease_estimate_source is null)),
	constraint candidate_promoted_has_lead check ((status = 'promoted') = (promoted_party_id is not null)),
	constraint candidate_rejection_has_reason check ((status in ('declined', 'suppressed')) = (reason is not null)),
	foreign key (promoted_party_id, lead_role) references party_role deferrable initially deferred
);

create function candidate_review() returns trigger
language plpgsql as $$
declare
	needs_user boolean := new.status in ('promoted', 'declined');
begin
	if tg_op = 'UPDATE' then
		if old.status in ('promoted', 'declined') and new.status is distinct from old.status
			or old.status = 'declined' and new.reason is distinct from old.reason then
			raise exception 'a promoted or declined candidate stays decided'
				using errcode = 'check_violation', constraint = 'candidate_decision_final';
		end if;
		if old.status = 'promoted' and new.promoted_party_id is distinct from old.promoted_party_id
			and not exists (select from merged_party where id = old.promoted_party_id and survivor_id = new.promoted_party_id
				and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
			raise exception 'only a merge moves a promoted candidate to another lead'
				using errcode = 'check_violation', constraint = 'candidate_promotion_stays';
		end if;
		if old.status <> 'unreviewed' and (new.source_row, new.name, new.qualification, new.estimated_lease_on, new.lease_estimate_source)
			is distinct from (old.source_row, old.name, old.qualification, old.estimated_lease_on, old.lease_estimate_source) then
			raise exception 'only an unreviewed candidate receives refreshed source facts'
				using errcode = 'check_violation', constraint = 'candidate_refresh_unreviewed';
		end if;
		if old.status = new.status then return null; end if;
		if new.status = 'promoted' and old.status <> 'unreviewed' then
			raise exception 'only an unreviewed candidate is promoted'
				using errcode = 'check_violation', constraint = 'candidate_unreviewed_promotes';
		end if;
		needs_user := needs_user or old.status = 'suppressed';
	end if;
	if needs_user and coalesce(new.changed_by_user_id, new.changed_for_user_id) is null then
		raise exception 'a user promotes, declines or reopens a candidate'
			using errcode = 'check_violation', constraint = 'candidate_user_decides';
	end if;
	return null;
end $$;

create trigger candidate_review after insert or update on candidate
	for each row execute function candidate_review();

-- An introduction between a vendor and the team, or a client bringing a vendor to their deal.
create table introduction (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	vendor_id uuid not null,
	vendor_role text not null default 'vendor' check (vendor_role = 'vendor'),
	made_by text not null check (made_by in ('vendor', 'team', 'client')),
	introduced_by_user_id uuid references app_user,
	-- The introduced party, or the client who brought the vendor.
	introduced_party_id uuid not null references party,
	introduced_on date,
	deal_id uuid references deal,
	note text check (note ~ '\S'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	confirmed boolean not null default true,
	source_job_id uuid,
	source text generated always as (case when source_job_id is not null then 'found in email' end) stored,
	maker_client_role text,
	constraint introduction_email_evidence check (
		(confirmed or source_job_id is not null) and (source_job_id is null or introduced_on is not null)
	),
	constraint introduction_client_maker_names_deal check (
		(made_by = 'client') = (maker_client_role is not null)
		and (maker_client_role is null or (maker_client_role = 'client' and deal_id is not null))
	),
	constraint introduction_maker_is_deal_client
		foreign key (deal_id, introduced_party_id, maker_client_role) references deal_party on update cascade,
	constraint introduction_of_someone_else check (introduced_party_id <> vendor_id),
	constraint introduction_team_names_its_user check ((made_by = 'team') = (introduced_by_user_id is not null)),
	-- Only a merge changes a party_role key, and its introductions move with it.
	foreign key (vendor_id, vendor_role) references party_role on update cascade
);

-- Who knows whom, and who can introduce the team to whom: any two people or companies, dated.
-- An introduction is one that happened with a vendor; a can_introduce link is one that might.
create table party_link (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	kind text not null check (kind in ('knows', 'can_introduce')),
	-- Who knows the other, or who can introduce the team to the other.
	party_id uuid not null references party,
	other_party_id uuid not null references party,
	started_on date,
	ended_on date,
	note text check (note ~ '\S'),
	constraint party_link_two_parties check (party_id <> other_party_id),
	constraint party_link_ends_after_it_starts check (ended_on >= started_on)
);

-- A pair has one current link of each kind; ended links stay as history, so the pair can link again.
-- Knowing goes both ways, so a current knows link is one whichever party it names first.
create unique index party_link_knows_once on party_link
	(least(party_id, other_party_id), greatest(party_id, other_party_id)) where kind = 'knows' and ended_on is null;
create unique index party_link_can_introduce_once on party_link
	(party_id, other_party_id) where kind = 'can_introduce' and ended_on is null;

-- From deal history only: the deals a vendor worked in a vendor role, and the deals its introductions led to.
-- Clients and national accounts (walkthrough 4, topic B).
create table client_type (
	slug text primary key,
	label text not null
);

create table client (
	party_id uuid primary key,
	role text not null default 'client' check (role = 'client'),
	created_at timestamptz not null default now(),
	status text not null default 'roster' check (status in ('roster', 'cold', 'engaged', 'paused')),
	client_type text references client_type,
	owner_user_id uuid references app_user,
	foreign key (party_id, role) references party_role on update cascade
);

alter table party_role
	add column changed_by_user_id uuid references app_user,
	add column changed_by_job text references job,
	add column changed_for_user_id uuid references app_user,
	add column changed_at timestamptz not null,
	add column lead_client_id uuid,
	add constraint lead_client_link_client foreign key (lead_client_id) references client (party_id) on update cascade,
	add constraint lead_client_link_distinct check (
		lead_client_id is null or (role = 'lead' and lead_client_id <> party_id));

create table national_account (
	party_id uuid primary key,
	kind text generated always as ('company') stored,
	role text not null default 'national_account' check (role = 'national_account'),
	created_at timestamptz not null default now(),
	foreign key (party_id, kind) references party (id, kind),
	foreign key (party_id, role) references party_role on update cascade
);

create table client_brand (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	location_id uuid not null references client (party_id) on update cascade,
	brand_id uuid not null,
	brand_kind text generated always as ('company') stored,
	started_on date not null,
	ended_on date check (ended_on > started_on),
	constraint client_brand_different_parties check (location_id <> brand_id),
	foreign key (brand_id, brand_kind) references party (id, kind),
	exclude using gist (location_id with =, daterange(started_on, ended_on) with &&)
);

create table national_account_owner (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	account_id uuid not null references national_account (party_id) on update cascade,
	owner_id uuid not null,
	owner_is_partner boolean generated always as (true) stored,
	started_on date not null,
	ended_on date check (ended_on > started_on),
	foreign key (owner_id, owner_is_partner) references app_user (id, is_account_partner),
	exclude using gist (account_id with =, daterange(started_on, ended_on) with &&)
);

create table activity (
	id uuid primary key default gen_random_uuid(),
	kind text not null check (kind in ('email', 'call', 'meeting', 'note', 'mail')),
	happened_at timestamptz not null,
	from_party_id uuid references party,
	reached boolean,
	summary text,
	calendar_review_key text check (calendar_review_key ~ '^[a-f0-9]{16}$'),
	calendar_review_user_id uuid references app_user,
	constraint activity_calendar_review check ((calendar_review_key is null) = (calendar_review_user_id is null)
		and (calendar_review_key is null or kind = 'meeting')),
	unique (calendar_review_user_id, calendar_review_key),
	unique (id, kind)
);

create table tour_plan (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references deal,
	planned_on date not null,
	notes text,
	completed_activity_id uuid unique,
	completed_activity_kind text generated always as ('meeting') stored,
	cancelled_at timestamptz,
	revision integer not null default 1 check (revision >= 1),
	constraint tour_plan_one_outcome check (num_nonnulls(completed_activity_id, cancelled_at) <= 1),
	foreign key (completed_activity_id, completed_activity_kind) references activity (id, kind)
);

create index tour_plan_deal on tour_plan (deal_id);

create table tour_stop (
	tour_plan_id uuid not null references tour_plan,
	property_id uuid not null references property,
	position integer not null check (position > 0),
	created_at timestamptz not null default now(),
	primary key (tour_plan_id, position)
);

create function revise_tour_plan() returns trigger
language plpgsql as $$
begin
	if tg_op = 'INSERT' then
		new.revision := 1;
		return new;
	end if;
	if new.deal_id is distinct from old.deal_id then
		raise exception 'a tour plan stays with its deal'
			using errcode = 'check_violation', constraint = 'tour_plan_same_deal';
	end if;
	if num_nonnulls(old.completed_activity_id, old.cancelled_at) <> 0 then
		raise exception 'only a planned tour can change'
			using errcode = 'check_violation', constraint = 'tour_plan_open';
	end if;
	new.revision := old.revision + 1;
	return new;
end $$;

create function tour_stop_on_open_plan() returns trigger
language plpgsql as $$
begin
	-- Restamp the plan on stop edits and serialize them with finalization.
	update tour_plan set planned_on = planned_on where id in (old.tour_plan_id, new.tour_plan_id);
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function tour_plan_requires_stop() returns trigger
language plpgsql as $$
declare
	plan_id uuid;
begin
	if tg_table_name = 'tour_plan' then
		plan_id := new.id;
	else
		plan_id := old.tour_plan_id;
	end if;
	if exists (select from tour_plan where id = plan_id)
		and not exists (select from tour_stop where tour_plan_id = plan_id) then
		raise exception 'a tour plan needs at least one stop'
			using errcode = 'check_violation', constraint = 'tour_plan_requires_stop';
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function tour_stop_on_open_plan set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function tour_plan_requires_stop set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function revise_tour_plan(), tour_stop_on_open_plan(), tour_plan_requires_stop() from public;

create trigger revise_tour_plan before insert or update on tour_plan
	for each row execute function revise_tour_plan();
create trigger tour_stop_on_open_plan before insert or update or delete on tour_stop
	for each row execute function tour_stop_on_open_plan();

create constraint trigger tour_plan_requires_stop after insert or update of id on tour_plan
	deferrable initially deferred for each row execute function tour_plan_requires_stop();
create constraint trigger tour_plan_requires_stop after delete or update of tour_plan_id on tour_stop
	deferrable initially deferred for each row execute function tour_plan_requires_stop();

create table calendar_agenda (
	user_id uuid primary key references app_user,
	observed_at timestamptz not null,
	snapshot json not null,
	constraint calendar_agenda_size check (length(snapshot::text) +
		length(regexp_replace(snapshot::text, '[^\U00010000-\U0010FFFF]', '', 'g')) <= 262144)
);

create table calendar_occurrence (
	user_id uuid not null references app_user,
	key text not null check (key ~ '^[a-f0-9]{16}$'),
	revision integer not null check (revision >= 1),
	status text not null check (status in ('scheduled', 'moved', 'cancelled')),
	starts_at timestamptz not null,
	ends_at timestamptz not null,
	observed_at timestamptz not null,
	primary key (user_id, key),
	check (ends_at >= starts_at)
);

create table calendar_review_dismissal (
	user_id uuid not null references app_user,
	key text not null check (key ~ '^[a-f0-9]{16}$'),
	dismissed_at timestamptz not null default now(),
	primary key (user_id, key)
);

create function calendar_agenda_monotonic() returns trigger
language plpgsql as $$
begin
	if new.observed_at < old.observed_at then
		raise exception 'agenda is older than the stored observation'
			using errcode = 'check_violation', constraint = 'calendar_agenda_monotonic';
	end if;
	return new;
end $$;
create trigger calendar_agenda_monotonic before update on calendar_agenda
	for each row execute function calendar_agenda_monotonic();

create table activity_about (
	activity_id uuid not null references activity,
	deal_id uuid references deal,
	party_id uuid references party,
	property_id uuid references property,
	created_at timestamptz not null default now(),
	constraint activity_about_one_record check (num_nonnulls(deal_id, party_id, property_id) = 1),
	unique nulls not distinct (activity_id, deal_id, party_id, property_id)
);

create index activity_about_by_party on activity_about (party_id, activity_id) where party_id is not null;
create index activity_about_by_deal on activity_about (deal_id, activity_id) where deal_id is not null;

-- The date is the activity's, and the mailbox stays the full record.
create table email (
	activity_id uuid primary key,
	activity_kind text not null generated always as ('email') stored,
	message_id text unique check (message_id = btrim(message_id)),
	conversation_id text,
	-- Matched to a person through party_email.
	sender email_address not null,
	sender_name text,
	subject text not null,
	body text not null,
	-- Set only by the owner's copy of today's mail, the one source that may lack the Message-ID.
	imported boolean not null default false,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	authored text,
	history text,
	constraint email_message_id_not_blank check (message_id ~ '\S'),
	constraint email_conversation_id_not_blank check (conversation_id ~ '\S'),
	constraint email_message_id_unless_imported check (message_id is not null or imported),
	constraint email_authored_history_pair check ((authored is null) = (history is null)),
	foreign key (activity_id, activity_kind) references activity (id, kind)
);

create table email_summary (
	activity_id uuid not null references email,
	source_activity_id uuid not null,
	source_hash text not null check (source_hash ~ '^sha256:[a-f0-9]{64}$'),
	generator_version text not null check (generator_version ~ '\S'),
	status text not null,
	text text,
	provenance jsonb not null check (jsonb_typeof(provenance) = 'object'),
	recorded_at timestamptz not null,
	primary key (source_activity_id, source_hash, generator_version),
	check ((status = 'available' and text is not null and length(text) between 1 and 300)
		or (status = 'unavailable' and text is null))
);
create index email_summary_email on email_summary (activity_id);

create view email_current_summary as
select distinct on (activity_id) activity_id, source_activity_id, source_hash, generator_version, text, provenance, recorded_at
from email_summary where status = 'available'
order by activity_id, recorded_at desc, source_activity_id, source_hash, generator_version;

create table email_recipient (
	activity_id uuid not null references email,
	position integer not null check (position >= 0),
	address email_address not null,
	kind text not null check (kind in ('to', 'cc')),
	primary key (activity_id, position)
);

create table email_mailbox (
	activity_id uuid not null references email,
	user_id uuid not null references app_user,
	primary key (activity_id, user_id)
);

create function record_email_summary(email_id uuid, captured_hash text, writer_version text,
	result_status text, summary_text text, result_provenance jsonb, result_time timestamptz)
returns email_summary
language plpgsql security definer as $$
declare
	saved next.email_summary;
begin
	if current_setting('engine.job', true) is distinct from 'mail_capture' then
		raise insufficient_privilege using message = 'only mail capture can record an email summary';
	end if;
	if not exists (
		select from email_mailbox m join app_user u on u.id = m.user_id
		where m.activity_id = email_id and u.is_account_partner
			and u.id = nullif(current_setting('engine.user_id', true), '')::uuid
	) then
		return null;
	end if;

	insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
	values (email_id, email_id, captured_hash, writer_version, result_status, summary_text, result_provenance, result_time)
	on conflict (source_activity_id, source_hash, generator_version) do nothing;
	if found and result_time > clock_timestamp() + interval '5 minutes' then
		raise check_violation using message = 'recorded time is more than five minutes ahead of the database clock',
			constraint = 'email_summary_recorded_at_in_future';
	end if;

	select * into strict saved from email_summary
	where source_activity_id = email_id and source_hash = captured_hash and generator_version = writer_version;
	if (saved.activity_id, saved.status, saved.text, saved.provenance)
		is distinct from (email_id, result_status, summary_text, result_provenance) then
		raise unique_violation using message = 'this source and writer already have a different summary result',
			constraint = 'email_summary_result_conflict';
	end if;
	return saved;
end $$;

do $$ begin
	execute format('alter function record_email_summary set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function record_email_summary from public;

alter table outside_id add foreign key (email_activity_id) references email;

-- Without its Message-ID, an email is its sender, sent time and subject, so it is stored once.
create function email_without_message_id_once() returns trigger
language plpgsql as $$
begin
	if exists (select from email e join activity a on a.id = e.activity_id join activity n on n.id = new.activity_id
		where e.message_id is null and e.activity_id <> new.activity_id and e.sender = new.sender
			and a.happened_at = n.happened_at and lower(e.subject) = lower(new.subject)) then
		raise exception 'an email without its Message-ID is stored once'
			using errcode = 'unique_violation', constraint = 'email_without_message_id_once';
	end if;
	return null;
end $$;

create trigger email_without_message_id_once after insert on email
	for each row when (new.message_id is null) execute function email_without_message_id_once();

create function email_about_a_record() returns trigger
language plpgsql as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted) then
		raise exception 'an email is stored only when it is about a record'
			using errcode = 'check_violation', constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

-- Deferred, because an email is saved before the rows that say what it is about.
create constraint trigger email_about_a_record after insert on email
	initially deferred for each row execute function email_about_a_record();
create constraint trigger email_about_a_record after delete on activity_about
	initially deferred for each row execute function email_about_a_record();

alter table activity_about add constraint activity_about_activity_party_key unique (activity_id, party_id);
alter table activity_about add constraint activity_about_activity_deal_key unique (activity_id, deal_id);

alter table tour_plan add constraint tour_plan_completed_on_deal foreign key (completed_activity_id, deal_id)
	references activity_about (activity_id, deal_id) deferrable initially deferred;

create table lead_email_evidence (
	message_id text not null check (message_id = btrim(message_id) and message_id ~ '\S'),
	mailbox_user_id uuid not null references app_user,
	source jsonb not null check (jsonb_typeof(source) = 'object'),
	reason text not null check (reason ~ '\S'),
	created_at timestamptz not null default now(),
	primary key (message_id, mailbox_user_id)
);

create table lead_source_sender (
	id uuid primary key default gen_random_uuid(),
	address email_address,
	domain text,
	name text not null check (name ~ '\S'),
	fields jsonb,
	created_at timestamptz not null default now(),
	check ((address is null) <> (domain is null)),
	check (length(domain) <= 253 and domain collate "C" ~
		'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'),
	constraint lead_source_sender_fields check (
		case
			when fields is null then true
			when jsonb_typeof(fields) = 'object' then
				fields ? 'name'
				and fields - array['name', 'email', 'phone', 'street_address', 'city', 'request'] = '{}'::jsonb
				and not jsonb_path_exists(fields, 'strict $.* ? (@.type() != "string"
					|| !(@ like_regex "[^[:space:]]") || @ like_regex ":[[:space:]]*$")')
			else false
		end
	),
	unique (domain)
);
create unique index lead_source_sender_address_unique on lead_source_sender (lower(address));

create table lead_email_source (
	activity_id uuid primary key,
	party_id uuid not null references party,
	lead_role text generated always as ('lead') stored,
	mailbox_user_id uuid not null,
	prospect jsonb not null,
	evidence text not null check (evidence ~ '\S'),
	foreign key (party_id, lead_role) references party_role deferrable initially deferred,
	foreign key (activity_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (activity_id, mailbox_user_id) references email_mailbox,
	unique (activity_id, party_id),
	constraint lead_email_source_prospect_identity check ((
		jsonb_typeof(prospect) = 'object'
		and jsonb_typeof(prospect->'name') = 'string' and prospect->>'name' ~ '\S'
		and (
			(jsonb_typeof(prospect->'email') = 'string'
				and pg_input_is_valid(prospect->>'email', pg_typeof(null::email_address)::text))
			or (jsonb_typeof(prospect->'phone') = 'string'
				and pg_input_is_valid(prospect->>'phone', pg_typeof(null::phone_number)::text))
			or (jsonb_typeof(prospect->'street_address') = 'string' and prospect->>'street_address' ~ '\S'
				and jsonb_typeof(prospect->'city') = 'string' and prospect->>'city' ~ '\S')
			or (prospect->>'kind' = 'person' and evidence like '%Lead Report%Contact:%'
				and jsonb_typeof(prospect->'practice') = 'string' and prospect->>'practice' ~ '\S'
				and jsonb_typeof(prospect->'reported_specialty') = 'string' and prospect->>'reported_specialty' ~ '\S')
		)
	) is true)
);

create table lead_email_attention (
	party_id uuid primary key references party,
	activity_id uuid not null,
	created_at timestamptz not null default now(),
	acknowledged_by_user_id uuid,
	acknowledged_at timestamptz,
	acknowledger_is_partner boolean generated always as (true) stored,
	foreign key (activity_id, party_id) references lead_email_source (activity_id, party_id) deferrable initially deferred,
	foreign key (acknowledged_by_user_id, acknowledger_is_partner) references app_user (id, is_account_partner),
	check ((acknowledged_by_user_id is null) = (acknowledged_at is null))
);

create function lead_email_attention_change() returns trigger
language plpgsql as $$
begin
	if tg_op = 'INSERT' then
		if current_setting('engine.job', true) is distinct from 'mail_capture'
			or new.acknowledged_by_user_id is not null or new.acknowledged_at is not null
			or not exists (
				select from party_role r join party p on p.id = r.party_id
				join lead_email_source s on s.party_id = r.party_id
				where r.party_id = new.party_id and r.role = 'lead' and r.created_at = now()
					and r.stage = 'new' and r.owner_user_id is null and p.how_found = 'inbound'
					and s.activity_id = new.activity_id
					and s.mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			) then
			raise exception 'only a new unclaimed inbound lead starts with email attention'
				using errcode = 'check_violation', constraint = 'lead_email_attention_starts_at_intake';
		end if;
	elsif (new.acknowledged_by_user_id, new.acknowledged_at)
		is distinct from (old.acknowledged_by_user_id, old.acknowledged_at) then
		if old.acknowledged_by_user_id is not null or new.acknowledged_by_user_id is null
			or nullif(current_setting('engine.job', true), '') is not null
			or new.acknowledged_by_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid then
			raise exception 'a partner acknowledges email attention once'
				using errcode = 'check_violation', constraint = 'lead_email_attention_acknowledged_once';
		end if;
	end if;
	return new;
end $$;

create trigger lead_email_attention_change before insert or update on lead_email_attention
	for each row execute function lead_email_attention_change();

alter table deal_phase_change
	add constraint deal_phase_change_source_is_call
		foreign key (call_activity_id, call_kind) references activity (id, kind),
	add constraint deal_phase_change_call_on_deal
		foreign key (call_activity_id, deal_id) references activity_about (activity_id, deal_id);

-- Evidence is separate from ordinary stage edits, whose author and time are already in change history.
create table lead_stage_move (
	id uuid primary key default gen_random_uuid(),
	party_id uuid not null references party,
	role text not null generated always as ('lead') stored,
	from_stage text not null,
	to_stage text not null,
	activity_id uuid references activity,
	evidence_ref text check (evidence_ref ~ '\S'),
	strength text not null check (strength in ('strong', 'weak')),
	reason text check (reason ~ '\S'),
	unique (party_id, from_stage, to_stage, activity_id),
	constraint lead_stage_move_has_evidence check (to_stage = 'archived' or (activity_id is not null and evidence_ref is not null)),
	foreign key (activity_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	constraint lead_stage_move_changes_stage check (from_stage <> to_stage),
	constraint lead_stage_move_archive_reason check (to_stage <> 'archived' or reason is not null),
	foreign key (role, from_stage) references stage,
	foreign key (role, to_stage) references stage,
	foreign key (party_id, role) references party_role deferrable initially deferred
);

create or replace function apply_lead_stage_move() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.changed_by_job is not null and (new.strength = 'weak' or (new.to_stage = 'archived' and not exists (
		select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = new.party_id and dp.role = 'client'
			and ((ds.cohort = 'open' and not ds.parked) or ds.cohort = 'closed_won')
			and new.evidence_ref = 'deal:' || dp.deal_id
	))) then
		raise exception 'weak evidence and archiving without a client deal wait for a direct user'
			using errcode = 'check_violation', constraint = 'lead_stage_move_needs_user';
	end if;
	if new.changed_by_job is not null and new.changed_for_user_id is null and new.to_stage <> 'archived' and not (
		new.from_stage = 'new' and new.to_stage = 'qualified'
		or new.from_stage = 'qualified' and new.to_stage = 'outreach_active'
		or new.from_stage = 'outreach_active' and new.to_stage = 'engaged'
		or new.from_stage = 'engaged' and new.to_stage in ('nurture', 'opportunity')) then
		raise exception 'a job follows the lead funnel'
			using errcode = 'check_violation', constraint = 'lead_stage_move_job_funnel';
	end if;
	-- The conditional update holds the lead, so a stale proposal cannot overwrite another move.
	update party_role set stage = new.to_stage
	where party_id = new.party_id and role = 'lead' and stage = new.from_stage;
	if not found then
		raise exception 'the lead has moved since this evidence was proposed'
			using errcode = 'check_violation', constraint = 'lead_stage_move_current_stage';
	end if;
	return null;
end $$;

create trigger apply_lead_stage_move after insert on lead_stage_move
	for each row execute function apply_lead_stage_move();

create function lead_stage_needs_evidence() returns trigger
language plpgsql as $$
begin
	if tg_op = 'UPDATE' and new.stage is not distinct from old.stage then return null; end if;
	-- The matching stamp identifies evidence applied by this actor in this transaction.
	if (tg_op = 'UPDATE' and new.changed_by_job is not null and new.changed_for_user_id is null or new.stage = 'archived')
		and not exists (select from lead_stage_move m
			where m.party_id = new.party_id and m.from_stage = old.stage and m.to_stage = new.stage
				and m.changed_at = now()
				and m.changed_by_user_id is not distinct from new.changed_by_user_id
				and m.changed_by_job is not distinct from new.changed_by_job) then
		raise exception 'a job stage move or an archive needs its applied evidence'
			using errcode = 'check_violation', constraint = 'lead_stage_needs_evidence';
	end if;
	return null;
end $$;

create trigger lead_stage_needs_evidence after insert or update of stage on party_role
	for each row when (new.role = 'lead')
	execute function lead_stage_needs_evidence();

create table next_step (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	what text not null,
	item_title text,
	item_bullets jsonb not null default '[]',
	source_ref text,
	owner_party_id uuid references party,
	due_on date,
	hold_until date,
	done_at timestamptz,
	resolution text check (resolution in ('done', 'cancelled', 'expired')),
	resolved_at timestamptz,
	resolution_reason text check (resolution_reason is null or btrim(resolution_reason) <> ''),
	resolution_event_id uuid,
	status text generated always as (coalesce(resolution, 'open')) stored,
	deal_id uuid references deal,
	party_id uuid references party,
	property_id uuid references property,
	call_activity_id uuid,
	call_kind text generated always as ('call') stored,
	call_evidence_quote text check (call_evidence_quote ~ '\S'),
	call_contact_party_id uuid references party,
	home_step_id uuid generated always as (case when call_activity_id is null then id end) stored unique,
	home_call_follow_up_id uuid generated always as (case when call_activity_id is not null then id end) stored unique,
	unique (id, deal_id),
	foreign key (call_activity_id, call_kind) references activity (id, kind),
	foreign key (call_activity_id, deal_id) references activity_about (activity_id, deal_id),
	constraint next_step_call_source check (
		(call_activity_id is null and call_evidence_quote is null and call_contact_party_id is null)
		or (call_activity_id is not null and deal_id is not null and call_evidence_quote is not null)),
	constraint next_step_item_shape check (item_title is null or (deal_id is not null
		and cardinality(regexp_split_to_array(btrim(item_title), '\s+')) between 2 and 4
		and source_ref is not null and btrim(source_ref) <> '' and jsonb_typeof(item_bullets) = 'array')),
	constraint next_step_one_record check (num_nonnulls(deal_id, party_id, property_id) = 1),
	constraint next_step_done_time check (done_at is null or status = 'done'),
	constraint next_step_resolution_time check (resolved_at is null or status in ('cancelled', 'expired')),
	constraint next_step_cancellation_reason check ((status = 'cancelled') = (resolution_reason is not null)),
	constraint next_step_resolution_event check (resolution_event_id is null or status <> 'open')
);

create unique index next_step_one_open_per_owner on next_step (deal_id, party_id, owner_party_id, (call_activity_id is not null))
	nulls not distinct where status = 'open' and item_title is null and owner_party_id is not null and property_id is null;
create index next_step_by_deal on next_step (deal_id) where deal_id is not null;
create index next_step_by_owner_status on next_step (owner_party_id, status);

create function next_step_default_owner() returns trigger
language plpgsql as $$
begin
	new.owner_party_id := nullif(current_setting('engine.user_id', true), '')::uuid;
	return new;
end $$;

create trigger next_step_default_owner before insert on next_step
	for each row when (new.owner_party_id is null) execute function next_step_default_owner();

-- A reopened step forgets the old event that closed it; its history keeps it.
create function next_step_reopened() returns trigger
language plpgsql as $$
begin
	new.resolution_event_id := null;
	return new;
end $$;

create trigger next_step_reopened before update of resolution on next_step
	for each row when (new.resolution is null) execute function next_step_reopened();

-- A hold ends on the partners' day in Central time, as today's system ends it.
create view home_next_step with (security_invoker = true) as
	select * from next_step where status = 'open'
		and (hold_until is null or hold_until <= (now() at time zone 'America/Chicago')::date);

-- Each user's own preferences. A user without a row has chosen nothing yet.
create function is_time_zone(zone text) returns boolean
language sql stable
return exists (select from pg_timezone_names where name = zone);

create domain time_zone as text constraint time_zone_known check (is_time_zone(value));

create table user_preference (
	user_id uuid primary key references app_user,
	created_at timestamptz not null default now(),
	time_zone time_zone not null,
	-- Notifications wait through quiet hours, in the user's time zone, which may run past midnight.
	quiet_from time,
	quiet_until time,
	push_to_device boolean not null default false,
	constraint user_preference_quiet_hours check ((quiet_from is null) = (quiet_until is null) and quiet_from <> quiet_until)
);

create table home_update (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null references app_user,
	deal_id uuid not null references deal,
	kind text not null default 'update' check (kind in ('update', 'tour_feedback')),
	what text not null check (what ~ '\S'),
	checklist_item_ref text check (checklist_item_ref ~ '\S'),
	due_on date,
	property_id uuid references property,
	created_at timestamptz not null default now(),
	read_at timestamptz check (read_at >= created_at),
	constraint home_update_checklist_due_date check ((checklist_item_ref is null) = (due_on is null)
		and (kind = 'update' or checklist_item_ref is null)),
	constraint home_update_property_kind check (property_id is null or kind = 'tour_feedback'),
	unique (user_id, deal_id, checklist_item_ref, due_on),
	unique (id, user_id)
);
create index home_update_user_feed on home_update (user_id, created_at desc, id);

-- Current alerted attention reason per open deal; cleared when attention clears so a returning reason alerts again.
create table deal_attention_alert (
	deal_id uuid primary key references deal on delete cascade,
	reason text not null check (reason ~ '\S'),
	owner_user_id uuid not null references app_user,
	alerted_at timestamptz not null default now()
);

-- A step is marked through just one key, even when a call produced it.
create table home_mark (
	user_id uuid not null references app_user,
	next_step_id uuid references next_step (home_step_id),
	call_follow_up_id uuid references next_step (home_call_follow_up_id),
	home_update_id uuid,
	proposal_id uuid,
	reply_draft_id uuid,
	item_id uuid generated always as (coalesce(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id)) stored,
	item_kind text generated always as (
		case when next_step_id is not null then 'next_step'
			when call_follow_up_id is not null then 'call_follow_up'
			when home_update_id is not null then 'home_update'
			when proposal_id is not null then 'proposal'
			when reply_draft_id is not null then 'reply_draft' end) stored,
	created_at timestamptz not null default now(),
	disposition text check (disposition in ('snoozed', 'dropped')),
	snoozed_until timestamptz,
	drop_reason text check (drop_reason ~ E'[^\u0009-\u000D \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'),
	waiting_on_party_id uuid references party,
	waiting_reason text check (waiting_reason ~ '\S'),
	primary key (user_id, item_kind, item_id),
	foreign key (home_update_id, user_id) references home_update (id, user_id),
	constraint home_mark_one_item check (num_nonnulls(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id) = 1),
	constraint home_mark_snoozed_until check ((disposition is not distinct from 'snoozed') = (snoozed_until is not null)),
	constraint home_mark_drop_reason check ((disposition is not distinct from 'dropped') = (drop_reason is not null)
		and (disposition is distinct from 'dropped' or waiting_on_party_id is null)),
	constraint home_mark_drop_kind check (disposition is distinct from 'dropped' or item_kind in ('call_follow_up', 'home_update', 'reply_draft')),
	constraint home_mark_waiting_has_a_reason check ((waiting_on_party_id is null) = (waiting_reason is null)),
	constraint home_mark_marks_something check (disposition is not null or waiting_on_party_id is not null)
);

create function home_mark_dropped_final() returns trigger
language plpgsql as $$
begin
	raise exception 'a dropped Home item stays dropped'
		using errcode = 'check_violation', constraint = 'home_mark_dropped_final';
end $$;

create trigger home_mark_dropped_final before update or delete on home_mark
	for each row when (old.disposition = 'dropped') execute function home_mark_dropped_final();

-- Suggestions from mail, calls and meetings share one decision queue, including weak lead moves.
create table proposal (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	kind text not null check (kind in ('next_step', 'next_step_done', 'phase_move', 'new_lead', 'lead_stage_move', 'file_to_deal', 'possible_new_deal', 'email_lead', 'log_call', 'workflow_step')),
	activity_id uuid,
	activity_kind text constraint proposal_activity_kind_check
		check (activity_kind in ('email', 'call', 'meeting') or (activity_kind = 'note' and kind in ('next_step_done', 'next_step', 'phase_move'))),
	candidate_id uuid unique references candidate,
	evidence text not null check (evidence ~ '\S'),
	proposed_by_job text not null references job,
	status text not null default 'pending' check (status in ('pending', 'accepted', 'dismissed', 'superseded')),
	decided_by_user_id uuid references app_user,
	decided_at timestamptz,
	deal_id uuid references deal,
	next_step_id uuid,
	held_deal_id uuid generated always as (case when kind = 'next_step_done' then deal_id end) stored,
	call_deal_id uuid generated always as (case when kind in ('next_step', 'log_call') and activity_kind = 'call' then deal_id end) stored,
	step_seen_at timestamptz,
	keeps_deal_date boolean not null default false,
	party_id uuid references party,
	property_id uuid references property,
	what text check (what ~ '\S'),
	owner_party_id uuid references party,
	due_on date,
	constraint proposal_merged_step_decided check (merged_step_id is null or
		(kind = 'next_step' and status = 'accepted')),
	from_phase text references phase,
	to_phase text references phase,
	phase_stated boolean not null default false,
	phase_on date,
	lead_role text generated always as ('lead') stored,
	from_stage text,
	to_stage text,
	how_found text references how_found,
	strength text check (strength in ('strong', 'weak')),
	reason text check (reason ~ '\S'),
	foreign key (activity_id, activity_kind) references activity (id, kind),
	foreign key (activity_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (next_step_id, deal_id) references next_step (id, deal_id),
	foreign key (activity_id, held_deal_id) references activity_about (activity_id, deal_id) deferrable initially deferred,
	foreign key (activity_id, call_deal_id) references activity_about (activity_id, deal_id) deferrable initially deferred,
	foreign key (lead_role, from_stage) references stage (role, slug),
	foreign key (lead_role, to_stage) references stage (role, slug),
	constraint proposal_source check (case
		when kind = 'email_lead' then candidate_id is not null and activity_id is null and activity_kind is null
		when kind = 'workflow_step' then candidate_id is null and activity_id is null and activity_kind is null
		else candidate_id is null and activity_id is not null and activity_kind is not null end),
	constraint proposal_one_record check (num_nonnulls(deal_id, party_id, property_id, candidate_id) = case when kind = 'possible_new_deal' then 0 else 1 end),
	filed_deal_id uuid references deal,
	filing_reason text check (filing_reason ~ '\S'),
	dismiss_reason text check (dismiss_reason ~ E'[^\u0009-\u000D \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	superseded_reason text,
	filing_scope text constraint proposal_filing_scope check (filing_scope is null or (
		kind = 'possible_new_deal' and proposed_by_job = 'mail_capture' and filing_scope in ('deal', 'vendor', 'both')
		and (filing_scope <> 'vendor' or filed_deal_id is null))),
	filed_vendor_id uuid references party constraint proposal_filed_vendor check (filed_vendor_id is null or (
		status = 'accepted' and filed_deal_id is null and (filing_scope in ('vendor', 'both')) is true)),
	due_source text constraint proposal_due_source check (due_source is null or
		(kind = 'next_step' and due_on is not null and due_source in ('stated', 'defaulted'))),
	merged_step_id uuid constraint proposal_merged_step references next_step,
	constraint proposal_filing_decision check ((filed_deal_id is null and filing_reason is null) or (status = 'accepted' and kind in ('file_to_deal', 'possible_new_deal'))),
	constraint proposal_dismiss_reason check (dismiss_reason is null or status = 'dismissed'),
	constraint proposal_decision_whole check (
		(status = 'pending' and decided_by_user_id is null and decided_at is null)
		or (status in ('accepted', 'dismissed') and decided_by_user_id is not null and decided_at is not null)
		or (status = 'superseded' and decided_at is not null and kind in ('file_to_deal', 'possible_new_deal'))),
	constraint proposal_superseded_reason check ((case when status = 'superseded' then
		superseded_reason = 'Filed to deal'
		or superseded_reason = case when decided_by_user_id is null then 'Moved to Leads' else 'Filing decided' end
		else superseded_reason is null end) is true),
	constraint proposal_stated_phase check (case when phase_stated then
		kind = 'phase_move' and activity_kind in ('call', 'meeting', 'note') else phase_on is null end),
	constraint proposal_held_step check (case when kind = 'next_step_done' then
		next_step_id is not null and step_seen_at is not null else next_step_id is null and step_seen_at is null end),
	constraint proposal_kept_date check (not keeps_deal_date or
		(kind = 'next_step_done' and status = 'accepted' and activity_kind in ('call', 'meeting'))),
	constraint proposal_payload check ((
		(kind = 'email_lead'
			and num_nonnulls(what, owner_party_id, due_on, from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind in ('file_to_deal', 'possible_new_deal') and activity_kind = 'email'
			and (kind <> 'file_to_deal' or deal_id is not null)
			and num_nonnulls(what, owner_party_id, due_on, from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind = 'next_step' and what is not null and num_nonnulls(from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind = 'workflow_step' and deal_id is not null and what is not null
			and num_nonnulls(from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind = 'log_call' and activity_kind = 'call' and property_id is null and what is not null
			and num_nonnulls(owner_party_id, due_on, from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind = 'next_step_done' and deal_id is not null and activity_kind in ('note', 'call', 'meeting')
			and num_nonnulls(what, owner_party_id, due_on, from_phase, to_phase, from_stage, to_stage, how_found, reason, strength) = 0)
		or (kind = 'phase_move' and deal_id is not null and to_phase is not null
			and from_phase is distinct from to_phase and (to_phase <> 'dead' or reason is not null)
			and num_nonnulls(what, owner_party_id, due_on, from_stage, to_stage, how_found, strength) = 0)
		or (kind = 'new_lead' and party_id is not null and to_stage = 'new' and how_found is not null
			and num_nonnulls(what, owner_party_id, due_on, from_phase, to_phase, from_stage, reason, strength) = 0)
		or (kind = 'lead_stage_move' and strength is not null and party_id is not null and from_stage is not null and to_stage is not null
			and from_stage <> to_stage and (to_stage <> 'archived' or reason is not null)
			and num_nonnulls(what, owner_party_id, due_on, from_phase, to_phase, how_found) = 0)) is true)
);

create unique index proposal_source_payload_once on proposal
	(activity_id, kind, deal_id, party_id, property_id, from_phase, to_phase, from_stage, to_stage, what, owner_party_id, due_on, how_found, phase_stated, phase_on, next_step_id)
	nulls not distinct where activity_id is not null;

create unique index proposal_one_pending_workflow_step on proposal (deal_id)
	where kind = 'workflow_step' and status = 'pending';
create index proposal_by_deal_status on proposal (deal_id, status) where deal_id is not null;
create index proposal_by_next_step on proposal (next_step_id) where next_step_id is not null;

create function deal_filing_reason(email_id uuid, selected_deal_id uuid) returns text
language sql as $$
	select case
		when exists (select from activity_about where activity_id = email_id and deal_id <> selected_deal_id)
			then 'another_deal'
		when not exists (
			select from deal_party d join activity_about a on a.party_id = d.party_id
			where d.deal_id = selected_deal_id and d.role = 'client' and a.activity_id = email_id
		) then 'different_client'
	end;
$$;

create function decide_proposal() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	current_phase text;
	phase_started_at timestamptz;
	move_at timestamptz;
	today date;
	sender_name text;
	sender_address email_address;
	lead_party_id uuid;
	held_step next_step%rowtype;
begin
	if tg_op = 'INSERT' then
		if new.status <> 'pending' or new.decided_by_user_id is not null or new.decided_at is not null
			or acting_job is distinct from new.proposed_by_job then
			raise exception 'a job creates a pending proposal' using errcode = 'check_violation', constraint = 'proposal_starts_pending';
		end if;
		if new.kind = 'email_lead' and (acting_job <> 'mail_capture' or acting_user is null or not exists (
			select from candidate where id = new.candidate_id and source = 'outlook-intake' and status = 'unreviewed'
			and changed_for_user_id = acting_user and source_row->>'address' is not null
		)) then
			raise exception 'mail capture proposes an unreviewed candidate for its mailbox owner'
				using errcode = 'check_violation', constraint = 'email_lead_proposal_source';
		end if;
		if new.kind = 'workflow_step' and acting_job <> 'workflow_suggestions' then
			raise exception 'the workflow suggestions job proposes the next checklist step'
				using errcode = 'check_violation', constraint = 'workflow_step_proposal_source';
		end if;
		if new.kind = 'next_step_done' then
			perform from deal where id = new.deal_id for no key update;
			select * into held_step from next_step where id = new.next_step_id and deal_id = new.deal_id for no key update;
			new.step_seen_at := held_step.changed_at;
			if not exists (select from proposal where kind = new.kind and activity_id = new.activity_id
					and deal_id = new.deal_id and next_step_id = new.next_step_id)
				and (acting_user is null or held_step.owner_party_id is distinct from acting_user
					or held_step.status <> 'open' or held_step.item_title is not null
					or held_step.due_on is null or held_step.due_on >= (select
						(happened_at at time zone 'America/Chicago')::date from activity where id = new.activity_id)) then
				raise exception 'a hold names the sponsoring partner''s overdue open step'
					using errcode = 'check_violation', constraint = 'proposal_step_overdue';
			end if;
		end if;
		return new;
	end if;
	if old.status <> 'pending' or new.status not in ('accepted', 'dismissed') then
		raise exception 'a pending proposal is decided once' using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if acting_job is not null or acting_user is null then
		raise exception 'only a direct user decides a proposal' using errcode = 'check_violation', constraint = 'proposal_user_decides';
	end if;
	new.decided_by_user_id := acting_user;
	new.decided_at := clock_timestamp();
	if new.kind = 'next_step_done' then
		perform from deal where id = new.deal_id for no key update;
		perform from next_step where deal_id = new.deal_id and (status = 'open' or id = new.next_step_id)
			order by id for no key update;
		select * into held_step from next_step where id = new.next_step_id;
		if held_step.owner_party_id is distinct from acting_user then
			raise exception 'the step owner decides the hold'
				using errcode = 'check_violation', constraint = 'proposal_step_owner_decides';
		end if;
		if new.status = 'dismissed' then return new; end if;
		if held_step.status <> 'open' or held_step.changed_at is distinct from new.step_seen_at then
			raise exception 'the held step has changed'
				using errcode = 'check_violation', constraint = 'proposal_step_changed';
		end if;
		new.keeps_deal_date := new.activity_kind in ('call', 'meeting') and new.next_step_id = (
			select id from next_step where deal_id = new.deal_id and status = 'open' and item_title is null
				and (call_activity_id is not null) = (held_step.call_activity_id is not null)
			order by created_at desc, id desc limit 1);
		perform complete_next_step(new.next_step_id, new.decided_at, null);
		return new;
	end if;
	if new.kind = 'email_lead' then
		if acting_user is distinct from old.changed_for_user_id then
			raise exception 'the mailbox owner decides the email lead'
				using errcode = 'check_violation', constraint = 'email_lead_owner_decides';
		end if;
		select name, source_row->>'address' into sender_name, sender_address from candidate
			where id = new.candidate_id and status = 'unreviewed' for update;
		if not found then
			raise exception 'the email lead candidate is already reviewed'
				using errcode = 'check_violation', constraint = 'email_lead_candidate_pending';
		end if;
		if new.status = 'dismissed' then
			update candidate set status = 'declined', reason = coalesce(new.dismiss_reason, 'Dismissed by mailbox owner')
			where id = new.candidate_id;
		else
			perform pg_advisory_xact_lock(hashtextextended(sender_address, 0));
			if exists (select from party_email where address = sender_address) then
				raise exception 'a contact already has the sender address'
					using errcode = 'check_violation', constraint = 'email_lead_sender_known';
			end if;
			insert into party (kind, name, how_found) values ('person', sender_name, 'inbound') returning id into lead_party_id;
			insert into party_email (party_id, address, label, is_primary) values (lead_party_id, sender_address, 'work', true);
			insert into party_role (party_id, role, stage, owner_user_id) values (lead_party_id, 'lead', 'new', acting_user);
			update candidate set status = 'promoted', promoted_party_id = lead_party_id where id = new.candidate_id;
		end if;
		return new;
	end if;
	if new.status = 'dismissed' then return new; end if;
	case new.kind
	when 'log_call' then
		if exists (select from activity where id = new.activity_id and changed_by_job = 'old_system'
			and changed_by_user_id is null and changed_for_user_id is null) then
			insert into activity (id, kind, happened_at, summary)
			select new.id, 'note', happened_at, new.what from activity where id = new.activity_id;
			insert into activity_about (activity_id, deal_id, party_id)
			values (new.id, new.deal_id, new.party_id);
		else
			update activity set summary = case when summary is null or summary = '' then new.what
				else summary || E'\n\n' || new.what end
			where id = new.activity_id;
		end if;
	when 'next_step', 'workflow_step' then
		new.merged_step_id := nullif(current_setting('engine.proposal_merged_step', true), '')::uuid;
		if new.merged_step_id is not null then return new; end if;
		perform from deal where id = new.deal_id for no key update;
		-- The decision can override the step owner without changing the suggestion.
		insert into next_step (id, what, owner_party_id, due_on, deal_id, party_id, property_id,
			call_activity_id, call_evidence_quote)
		values (new.id, new.what, coalesce(nullif(current_setting('engine.proposal_step_owner', true), '')::uuid, new.owner_party_id),
			new.due_on, new.deal_id, new.party_id, new.property_id,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.activity_id end,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.evidence end);
	when 'phase_move' then
		-- Two acceptances cannot both pass the stale-phase check.
		perform from deal where id = new.deal_id for update;
		select phase, happened_at into current_phase, phase_started_at
			from deal_phase_change where deal_id = new.deal_id order by happened_at desc limit 1;
		if current_phase is distinct from new.from_phase then
			raise exception 'the deal has moved' using errcode = 'check_violation', constraint = 'proposal_current_phase';
		end if;
		move_at := new.decided_at;
		if new.phase_on is not null then
			today := (move_at at time zone 'America/Chicago')::date;
			if new.phase_on > today or new.phase_on < (phase_started_at at time zone 'America/Chicago')::date then
				raise exception 'phase date falls outside the current phase'
					using errcode = 'check_violation', constraint = 'proposal_phase_date';
			end if;
			move_at := greatest(phase_started_at + interval '1 microsecond',
				case when new.phase_on = today then move_at
					else new.phase_on::timestamp at time zone 'America/Chicago' end);
		end if;
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values (new.deal_id, move_at, new.to_phase, new.reason);
	when 'file_to_deal', 'possible_new_deal' then
		new.filed_deal_id := coalesce(new.filed_deal_id, new.deal_id);
		perform from deal where id = new.filed_deal_id for update;
		select phase into current_phase from deal_phase_change where deal_id = new.filed_deal_id order by happened_at desc limit 1;
		if new.filed_deal_id is null or current_phase in ('closed', 'dead') then
			raise exception 'filing needs an open deal' using errcode = 'check_violation', constraint = 'proposal_filing_open_deal';
		end if;
		if new.filing_reason is null and deal_filing_reason(new.activity_id, new.filed_deal_id) is not null then
			raise exception 'a corrected filing needs a reason' using errcode = 'check_violation', constraint = 'proposal_filing_reason';
		end if;
		delete from activity_about where activity_id = new.activity_id and deal_id <> new.filed_deal_id;
		insert into activity_about (activity_id, deal_id) values (new.activity_id, new.filed_deal_id) on conflict do nothing;
	when 'new_lead' then
		update party set how_found = new.how_found, how_found_detail = null where id = new.party_id
			and (how_found is null or (how_found = 'not_recorded' and new.how_found <> 'not_recorded'));
		insert into party_role (party_id, role, stage) values (new.party_id, 'lead', new.to_stage);
	when 'lead_stage_move' then
		insert into lead_stage_move (id, party_id, from_stage, to_stage, activity_id, evidence_ref, strength, reason)
		values (new.id, new.party_id, new.from_stage, new.to_stage, new.activity_id, new.evidence, new.strength, new.reason);
	end case;
	return new;
end $$;

create trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on proposal
	for each row when (new.status <> 'superseded' and new.filed_vendor_id is null) execute function decide_proposal();

create function decide_vendor_filing() returns trigger
language plpgsql as $$
declare
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
begin
	if tg_op = 'UPDATE' and old.status = 'accepted'
		and (new.status, new.filing_reason, new.dismiss_reason, new.filed_deal_id)
			is not distinct from (old.status, old.filing_reason, old.dismiss_reason, old.filed_deal_id)
		and exists (select from merged_party where id = old.filed_vendor_id and survivor_id = new.filed_vendor_id
			and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
		return new;
	end if;
	if tg_op <> 'UPDATE' or old.status <> 'pending' or new.status <> 'accepted' then
		raise exception 'a pending proposal is decided once' using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if nullif(current_setting('engine.job', true), '') is not null or acting_user is null then
		raise exception 'only a direct user decides a proposal' using errcode = 'check_violation', constraint = 'proposal_user_decides';
	end if;
	perform from party_role where party_id = new.filed_vendor_id and role = 'vendor' for share;
	if not found then
		raise exception 'filing needs a vendor' using errcode = 'check_violation', constraint = 'proposal_filing_vendor';
	end if;
	new.decided_by_user_id := acting_user;
	new.decided_at := clock_timestamp();
	insert into activity_about (activity_id, party_id) values (new.activity_id, new.filed_vendor_id) on conflict do nothing;
	return new;
end $$;

create trigger decide_vendor_filing before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on proposal
	for each row when (new.filed_vendor_id is not null) execute function decide_vendor_filing();

create function supersede_filing() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	answered boolean := new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at >= new.created_at);
begin
	if new.kind not in ('file_to_deal', 'possible_new_deal')
		or (tg_op = 'UPDATE' and old.status <> 'pending') or (tg_op = 'INSERT' and not answered) then
		raise exception 'only a pending filing can be superseded'
			using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if tg_op = 'UPDATE' and acting_job is null and acting_user is not null and exists (
		select from proposal p where p.activity_id = new.activity_id
			and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed')
			and p.decided_by_user_id = acting_user
	) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filing decided';
	elsif tg_op = 'UPDATE' and acting_job = 'mail_capture'
		and exists (select from lead_email_source where activity_id = new.activity_id) then
		new.superseded_reason := 'Moved to Leads';
	elsif answered then
		new.decided_by_user_id := case when acting_job is null then acting_user end;
		new.superseded_reason := 'Filed to deal';
	else
		raise exception 'the email needs a filing decision or a lead link'
			using errcode = 'check_violation', constraint = 'proposal_filing_supersede';
	end if;
	new.decided_at := clock_timestamp();
	return new;
end $$;

create trigger supersede_filing before insert or update of status, filed_deal_id, filing_reason, dismiss_reason on proposal
	for each row when (new.status = 'superseded') execute function supersede_filing();

-- A request the email's deal filing already answers is saved settled. A question asked after the filing is a correction.
create function settle_answered_request() returns trigger
language plpgsql as $$
begin
	if new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at > new.created_at) then
		new.status := 'superseded';
	end if;
	return new;
end $$;

-- Named to run after decide_proposal checks the new request and before supersede_filing settles it.
create trigger settle_answered_request before insert on proposal
	for each row when (new.status = 'pending' and new.kind in ('file_to_deal', 'possible_new_deal'))
	execute function settle_answered_request();

-- The Engine's writers take the email lock before anything else. A link another trigger writes, such as Doc's
-- Sent copy, takes it here, before its deal reference is checked, so it queues behind a decision on that deal.
create function lock_filed_email() returns trigger
language plpgsql as $$
begin
	if pg_trigger_depth() > 1 then
		perform pg_advisory_xact_lock(hashtextextended('email ' || coalesce(e.message_id, e.activity_id::text), 0))
		from email e where e.activity_id = new.activity_id;
	end if;
	return new;
end $$;

create trigger lock_filed_email before insert on activity_about
	for each row when (new.deal_id is not null) execute function lock_filed_email();

-- A partner's filing decision writes its link from its own trigger and settles the other requests once it is saved.
create function settle_filed_requests() returns trigger
language plpgsql as $$
begin
	if pg_trigger_depth() > 1 and nullif(current_setting('engine.job', true), '') is null then return null; end if;
	update proposal p set status = 'superseded'
	where p.activity_id = new.activity_id and p.status = 'pending'
		and (p.kind = 'file_to_deal' and p.deal_id = new.deal_id
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal'
				and p.created_at <= new.created_at);
	return null;
end $$;

create trigger settle_filed_requests after insert on activity_about
	for each row when (new.deal_id is not null) execute function settle_filed_requests();

create function settle_filing_proposals() returns trigger
language plpgsql as $$
begin
	update proposal set status = 'superseded'
	where activity_id = new.activity_id and status = 'pending' and kind in ('file_to_deal', 'possible_new_deal');
	return null;
end $$;

create trigger settle_filing_proposals after update of status on proposal
	for each row when (old.status = 'pending' and new.status in ('accepted', 'dismissed')
		and new.kind in ('file_to_deal', 'possible_new_deal'))
	execute function settle_filing_proposals();

-- A call's resolution can keep the current date until a new ordinary step takes its place.
create view deal_next_date with (security_invoker = true) as
	select distinct on (s.deal_id) s.deal_id, s.due_on from next_step s
	where s.deal_id is not null and s.item_title is null and (s.status = 'open' or (
		(s.id, s.done_at) in (select p.next_step_id, p.decided_at from proposal p where p.keeps_deal_date)
		and not exists (select from next_step newer where newer.deal_id = s.deal_id
			and newer.item_title is null and newer.created_at > s.done_at
			and (newer.call_activity_id is not null) = (s.call_activity_id is not null))))
	order by s.deal_id, (s.call_activity_id is not null), s.created_at desc, s.id desc;

-- A reply to one email, which its owner's mailbox sends. An outreach draft is sent by hand.
create table reply_draft (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	email_activity_id uuid not null references email,
	owner_user_id uuid not null references app_user,
	proposed_by_job text not null references job,
	evidence text not null check (evidence ~ '\S'),
	subject text not null check (subject ~ '\S' and length(subject) <= 998),
	body text not null check (body ~ '\S'),
	-- The outbox keys each send on it, so every change its owner makes advances it and a recorded try never does.
	revision integer not null default 1 check (revision >= 1),
	status text not null default 'pending' check (status in ('pending', 'dismissed', 'approved', 'sent', 'failed')),
	decided_at timestamptz,
	dismiss_reason text check (dismiss_reason ~ E'[^\u0009-\u000D \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'),
	to_address email_address,
	cc_address email_address,
	sent_at timestamptz,
	-- The sending mailbox's id for the message, so one sent message settles one draft.
	sent_item_id text unique check (sent_item_id ~ '\S'),
	failure_reason text check (failure_reason ~ '\S'),
	unique (email_activity_id, owner_user_id),
	unique (id, owner_user_id),
	constraint reply_draft_delivery_facts check ((
		status = 'pending' and num_nonnulls(decided_at, dismiss_reason, to_address, cc_address, sent_at, sent_item_id, failure_reason) = 0
		or status = 'dismissed' and num_nonnulls(decided_at, dismiss_reason) = 2
			and num_nonnulls(to_address, cc_address, sent_at, sent_item_id, failure_reason) = 0
		or status in ('approved', 'sent', 'failed') and num_nonnulls(decided_at, to_address, cc_address) = 3 and dismiss_reason is null
			and (status = 'sent') = (sent_at is not null) and (status = 'sent') = (sent_item_id is not null)
			and (status = 'failed') = (failure_reason is not null)) is true)
);

alter table home_mark add foreign key (proposal_id) references proposal on delete cascade;
alter table home_mark add foreign key (reply_draft_id, user_id) references reply_draft (id, owner_user_id);

-- Rule 99 keeps any other failure failed, so the drop stays true of the draft.
create function home_mark_drops_failed_reply() returns trigger
language plpgsql as $$
begin
	if not exists (select from reply_draft where id = new.reply_draft_id and status = 'failed'
		and failure_reason not in ('aborted_before_dispatch', 'submission_recipients_invalid')
		and failure_reason !~ '^unconfirmed_after_[0-9]+$') then
		raise exception 'only a reply that failed for good is dropped from Home'
			using errcode = 'check_violation', constraint = 'home_mark_drops_failed_reply';
	end if;
	return new;
end $$;

create trigger home_mark_drops_failed_reply before insert or update on home_mark
	for each row when (new.disposition = 'dropped' and new.reply_draft_id is not null)
	execute function home_mark_drops_failed_reply();

create table document (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	name text not null,
	r2_key text not null check (r2_key ~ '\S'),
	r2_bucket text not null default 'post_media' check (r2_bucket in ('post_media', 'deal_documents')),
	-- Read from the file's own bytes when it is stored.
	content_type text,
	-- A partner's note on a prepared file.
	note text check (note ~ '\S'),
	unique (id, content_type)
);

create unique index document_r2_bucket_r2_key_key on document (r2_bucket, r2_key)
	where r2_bucket <> 'deal_documents' or r2_key not like 'sha256/%';

create table document_kind (slug text primary key, label text not null);

-- Deal files share documents with email attachments and post media; a replacement keeps the earlier bytes.
alter table document
	add deal_id uuid references deal,
	add kind text references document_kind,
	add version integer not null default 1 check (version >= 1),
	add supersedes_id uuid unique,
	add previous_version integer generated always as (nullif(version - 1, 0)) stored,
	add sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
	add bytes bigint check (bytes > 0),
	add unique (id, deal_id),
	add unique (id, deal_id, kind, version),
	add constraint document_deal_file_whole check (
		(deal_id is null and kind is null and version = 1 and supersedes_id is null)
		or (deal_id is not null and kind is not null and content_type ~ '\S'
			and content_type is not null and sha256 is not null and bytes is not null)),
	add constraint document_version_has_predecessor check ((version = 1) = (supersedes_id is null)),
	add constraint document_previous_version foreign key (supersedes_id, deal_id, kind, previous_version)
		references document (id, deal_id, kind, version);

create unique index document_deal_hash on document (deal_id, sha256)
	where r2_bucket = 'deal_documents' and r2_key like 'sha256/%';

create index document_step_evidence_by_deal on document (deal_id)
	where kind in ('loi', 'counter', 'lease', 'amendment');

create table email_document (
	email_activity_id uuid not null references email,
	document_id uuid not null references document,
	created_at timestamptz not null default now(),
	primary key (email_activity_id, document_id)
);

create function document_filed_once() returns trigger
language plpgsql as $$
begin
	-- Generated columns have no NEW value yet; the stamp runs after this trigger.
	if old.deal_id is not null and old.kind = 'other' and new.kind <> 'other'
		and nullif(current_setting('engine.job', true), '') is null
		and nullif(current_setting('engine.user_id', true), '') is not null
		and to_jsonb(new) - array['kind', 'previous_version'] = to_jsonb(old) - array['kind', 'previous_version'] then
		return new;
	end if;
	if old.deal_id is not null or new.deal_id is null
		or old.content_type is not null and new.content_type is distinct from old.content_type
		or old.sha256 is not null and new.sha256 is distinct from old.sha256
		or old.bytes is not null and new.bytes is distinct from old.bytes then
		raise exception 'an attachment is filed to a deal once; stored file metadata never changes'
			using errcode = 'check_violation', constraint = 'document_filed_once';
	end if;
	return new;
end $$;

create trigger document_filed_once before update on document
	for each row when ((old.deal_id, old.kind, old.content_type, old.sha256, old.bytes)
		is distinct from (new.deal_id, new.kind, new.content_type, new.sha256, new.bytes))
	execute function document_filed_once();

-- A party's own files, such as a client's before any deal. One stored file may belong to several parties and a deal.
create table party_document (
	party_id uuid not null references party,
	document_id uuid not null references document,
	created_at timestamptz not null default now(),
	primary key (party_id, document_id)
);

-- Stored metadata never changes once known, so checking it on insert holds for good.
create function party_document_stored() returns trigger
language plpgsql as $$
begin
	if not exists (select from document
		where id = new.document_id and content_type ~ '\S' and sha256 is not null and bytes is not null) then
		raise exception 'a party file is a stored file with its type, hash and size'
			using errcode = 'check_violation', constraint = 'party_document_stored';
	end if;
	return new;
end $$;

create trigger party_document_stored before insert on party_document
	for each row execute function party_document_stored();

-- A reply draft's attachments are part of what its owner approves, so they change only while its text may.
create table reply_draft_document (
	reply_draft_id uuid not null references reply_draft,
	document_id uuid not null references document,
	created_at timestamptz not null default now(),
	primary key (reply_draft_id, document_id)
);

create function reply_draft_document_owner_edits() returns trigger
language plpgsql as $$
declare
	draft reply_draft;
begin
	select * into draft from reply_draft where id = coalesce(new.reply_draft_id, old.reply_draft_id);
	if not (nullif(current_setting('engine.job', true), '') is null
		and nullif(current_setting('engine.user_id', true), '')::uuid is not distinct from draft.owner_user_id
		and (draft.status = 'pending' or draft.status = 'failed' and draft.failure_reason in ('aborted_before_dispatch', 'submission_recipients_invalid'))) then
		raise exception 'only its owner attaches files to a reply draft, before it goes out'
			using errcode = 'check_violation', constraint = 'reply_draft_owner_edits';
	end if;
	return coalesce(new, old);
end $$;

create trigger reply_draft_document_owner_edits before insert or delete on reply_draft_document
	for each row execute function reply_draft_document_owner_edits();

-- One completed attempt, including no text or failure, belongs to the exact stored file version.
create table document_extraction (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	document_id uuid not null,
	deal_id uuid not null,
	extracted_at timestamptz not null,
	method text not null check (method ~ '\S'),
	extractor_version text not null check (extractor_version ~ '\S'),
	model text check (model ~ '\S'),
	text_format_version text not null check (text_format_version ~ '\S'),
	status text not null check (status in ('produced', 'no_text', 'unavailable', 'receipt_only')),
	pages text[] not null,
	receipt jsonb check (jsonb_typeof(receipt) = 'object'),
	foreign key (document_id, deal_id) references document (id, deal_id),
	unique nulls not distinct (document_id, method, extractor_version, model, text_format_version),
	constraint document_extraction_pages check (
		case when coalesce(array_ndims(pages), 1) = 1 then array_position(pages, null) is null else false end
		and cardinality(pages) <= 1000 and length(array_to_string(pages, '')) <= 500000),
	constraint document_extraction_status_matches_text check (
		(status = 'produced') = (translate(array_to_string(pages, ''), U&'\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000', '') <> '')
		and (status not in ('unavailable', 'receipt_only') or cardinality(pages) = 0)
		and (status <> 'receipt_only' or receipt is not null))
);

create table offer (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null,
	property_id uuid not null,
	round smallint not null check (round >= 1),
	answers_round smallint,
	from_party_id uuid not null,
	from_role text not null,
	offered_at timestamptz not null,
	expires_on date,
	status text not null default 'open'
		check (status in ('unknown', 'open', 'countered', 'accepted', 'rejected', 'withdrawn', 'superseded')),
	import_source text check (import_source ~ '^[a-z][a-z0-9_]*$'),
	import_id text check (import_id ~ '^\S(.*\S)?$'),
	import_record jsonb,
	constraint offer_import_whole check (num_nonnulls(import_source, import_id, import_record) in (0, 3)),
	constraint offer_unknown_only_imported check (status <> 'unknown' or import_source is not null),
	unique (import_source, import_id),
	rent_per_sf_yr numeric(10, 2) check (rent_per_sf_yr >= 0),
	nnn_per_sf_yr numeric(10, 2) check (nnn_per_sf_yr >= 0),
	term_months integer check (term_months >= 0),
	ti_per_sf numeric(10, 2) check (ti_per_sf >= 0),
	free_rent_months numeric(4, 1) check (free_rent_months >= 0),
	escalation_pct numeric(5, 2) check (escalation_pct >= 0),
	commencement_on date,
	commencement_days_after_delivery integer check (commencement_days_after_delivery >= 0),
	other_terms text,
	-- How the submarket stood when this round was sent. Null is not recorded, never balanced.
	submarket_condition text check (submarket_condition in ('soft', 'balanced', 'tight')),
	constraint offer_answers_earlier_round check (answers_round < round),
	constraint offer_commencement_date_or_days
		check (commencement_on is null or commencement_days_after_delivery is null),
	unique (deal_id, round),
	unique (id, deal_id),
	foreign key (deal_id, property_id) references deal_property,
	-- Only a merge changes a deal_party key, and its rounds move with it.
	foreign key (deal_id, from_party_id, from_role) references deal_party on update cascade,
	foreign key (deal_id, answers_round) references offer (deal_id, round)
);

-- An earlier accepted round is superseded before a revived deal accepts a new one.
create unique index offer_one_accepted_per_deal on offer (deal_id) where status = 'accepted';

create function offer_status_moves() returns trigger
language plpgsql as $$
begin
	if not (old.status = 'unknown'
		or old.status = 'open' and new.status not in ('unknown', 'superseded')
		or old.status = 'accepted' and new.status = 'superseded') then
		raise exception 'a round''s status moves out of unknown or open, or from accepted to superseded'
			using errcode = 'check_violation', constraint = 'offer_status_moves';
	end if;
	return new;
end $$;

create trigger offer_status_moves before update of status on offer
	for each row when (new.status is distinct from old.status) execute function offer_status_moves();

create function offer_superseded_by_later_acceptance() returns trigger
language plpgsql as $$
begin
	if not exists (
		select from offer
		where deal_id = new.deal_id and round > new.round and status = 'accepted'
	) then
		raise exception 'a round is superseded only when a later round of its deal is accepted'
			using errcode = 'check_violation', constraint = 'offer_superseded_by_later_acceptance';
	end if;
	return null;
end $$;

-- Deferred, because the earlier round is superseded before the later one can be accepted.
create constraint trigger offer_superseded_by_later_acceptance after insert or update of status on offer
	initially deferred for each row when (new.status = 'superseded')
	execute function offer_superseded_by_later_acceptance();

create table offer_document (
	offer_id uuid not null references offer,
	document_id uuid not null references document,
	created_at timestamptz not null default now(),
	primary key (offer_id, document_id)
);

-- What a side can claim about its own position, such as best and final. Like roles, a label can be renamed.
create table claim_type (
	-- A deadline is the round's expires_on, never a claim.
	slug text primary key check (slug <> 'deadline'),
	label text not null
);

-- What the side that sent a round claimed in it. History, like its documents; a claim heard later is added later.
create table offer_claim (
	offer_id uuid not null references offer,
	claim_type text not null references claim_type,
	created_at timestamptz not null default now(),
	-- The rent a side says it will not go past, when it differs from the round's own.
	floor_rent_per_sf_yr numeric(10, 2) check (floor_rent_per_sf_yr > 0),
	-- Their words, as near verbatim as heard.
	quote text check (quote ~ '\S'),
	note text check (note ~ '\S'),
	primary key (offer_id, claim_type)
);

create table space_need (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references deal,
	name text not null check (name ~ '\S'),
	min_sf numeric(10, 1) check (min_sf > 0 and min_sf <> 'NaN'::numeric),
	max_sf numeric(10, 1) check (max_sf > 0 and max_sf <> 'NaN'::numeric),
	space_type text check (space_type ~ '\S'),
	market_id uuid references market,
	max_rate_sf_yr numeric(10, 2) check (max_rate_sf_yr >= 0 and max_rate_sf_yr <> 'NaN'::numeric),
	vendor_id uuid,
	vendor_role text not null default 'vendor' check (vendor_role = 'vendor'),
	source_ref text check (source_ref ~ '\S'),
	source_revision text check (source_revision ~ '\S'),
	applicability text check (applicability ~ '\S'),
	constraint space_need_vendor_source_whole check (num_nonnulls(vendor_id, source_ref, source_revision, applicability) in (0, 4)),
	must_haves text check (must_haves ~ '\S'),
	constraint space_need_size_in_order check (max_sf >= min_sf),
	foreign key (vendor_id, vendor_role) references party_role on update cascade
);

create table suite (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	property_id uuid not null references property,
	label text check (label = btrim(label) and label ~ '\S'),
	floor integer,
	area_sf numeric(10, 1) check (area_sf > 0 and area_sf <> 'NaN'::numeric),
	area_basis text check (area_basis in ('rentable', 'usable', 'county_heated', 'listed_unverified')),
	condition text check (condition ~ '\S'),
	unique (property_id, label),
	-- Carries the building into the signed lease link.
	unique (id, property_id)
);

create table building_ownership (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	property_id uuid not null references property,
	party_id uuid not null references party,
	kind text not null check (kind in ('owner', 'landlord_rep', 'property_manager', 'listing_agent')),
	started_on date,
	ended_on date check (ended_on >= started_on),
	source text not null check (source ~ '\S'),
	unique nulls not distinct (property_id, party_id, kind, started_on)
);

create table lease (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	party_id uuid not null references party,
	property_id uuid not null references property,
	deal_id uuid unique references deal,
	client_role text not null default 'client' check (client_role = 'client'),
	unique (id, property_id),
	foreign key (deal_id, party_id, client_role) references deal_party on update cascade,
	foreign key (deal_id, property_id) references deal_property
);

alter table deal add renews_lease_id uuid references lease;
alter table deal add constraint deal_renewal_names_lease
	check ((reason is not distinct from 'renewal') = (renews_lease_id is not null));

create function deal_renews_another_lease() returns trigger
language plpgsql as $$
begin
	if exists (select from lease where id = new.renews_lease_id and deal_id = new.id) then
		raise exception 'a renewal is separate from the deal that negotiated its lease'
			using errcode = 'check_violation', constraint = 'deal_renews_another_lease';
	end if;
	return new;
end $$;

create trigger deal_renews_another_lease before insert or update on deal
	for each row when (new.renews_lease_id is not null) execute function deal_renews_another_lease();

-- Signed terms are their own history; an amendment is the next version, never an overwrite.
create table lease_version (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	lease_id uuid not null references lease,
	version integer not null check (version >= 1),
	previous_version integer generated always as (nullif(version - 1, 0)) stored,
	offer_id uuid,
	document_id uuid not null references document,
	executed_on date,
	commencement_on date,
	expiration_on date not null,
	rent_per_sf_yr numeric(10, 2) check (rent_per_sf_yr >= 0),
	nnn_per_sf_yr numeric(10, 2) check (nnn_per_sf_yr >= 0),
	term_months integer check (term_months > 0),
	ti_per_sf numeric(10, 2) check (ti_per_sf >= 0),
	free_rent_months numeric(4, 1) check (free_rent_months >= 0),
	escalation_pct numeric(5, 2) check (escalation_pct >= 0),
	rent_starts_on date,
	rent_days_after_delivery integer check (rent_days_after_delivery >= 0),
	expense_structure text check (expense_structure ~ '\S'),
	other_terms text,
	constraint lease_dates_in_order check (expiration_on > commencement_on and expiration_on >= executed_on),
	constraint lease_rent_date_or_days check (num_nonnulls(rent_starts_on, rent_days_after_delivery) <= 1),
	unique (lease_id, version),
	unique (id, lease_id),
	foreign key (lease_id, previous_version) references lease_version (lease_id, version),
	foreign key (offer_id) references offer
);

create table lease_suite (
	lease_version_id uuid not null,
	lease_id uuid not null,
	property_id uuid not null,
	suite_id uuid not null,
	created_at timestamptz not null default now(),
	primary key (lease_version_id, suite_id),
	foreign key (lease_version_id, lease_id) references lease_version (id, lease_id),
	foreign key (lease_id, property_id) references lease (id, property_id),
	foreign key (suite_id, property_id) references suite (id, property_id)
);

create function lease_from_accepted_offer() returns trigger
language plpgsql as $$
begin
	perform from offer o join lease l on l.id = new.lease_id
	where o.id = new.offer_id and o.status = 'accepted' and o.deal_id = l.deal_id and o.property_id = l.property_id
	for share of o;
	if not found then
		raise exception 'a lease names a round accepted when the lease is recorded'
			using errcode = 'check_violation', constraint = 'lease_from_accepted_offer';
	end if;
	return new;
end $$;

create trigger lease_from_accepted_offer before insert on lease_version
	for each row when (new.offer_id is not null) execute function lease_from_accepted_offer();

create table lease_option (
	lease_version_id uuid not null references lease_version,
	number smallint not null check (number > 0),
	created_at timestamptz not null default now(),
	kind text not null check (kind in ('renewal', 'expansion', 'early_termination')),
	notice_on date not null,
	terms text not null check (terms ~ '\S'),
	primary key (lease_version_id, number)
);

create function lease_option_before_expiration() returns trigger
language plpgsql as $$
begin
	if exists (select from lease_version where id = new.lease_version_id and new.notice_on > expiration_on) then
		raise exception 'an option notice is due no later than its lease expires'
			using errcode = 'check_violation', constraint = 'lease_option_before_expiration';
	end if;
	return new;
end $$;

create trigger lease_option_before_expiration before insert on lease_option
	for each row execute function lease_option_before_expiration();

create view current_lease as
select v.*, l.deal_id, l.party_id, l.property_id from lease_version v join lease l on l.id = v.lease_id
where not exists (select from lease_version newer where newer.lease_id = v.lease_id and newer.version > v.version);

create view lease_ending as
select c.* from current_lease c where not exists (
	select from deal d join lease l on l.deal_id = d.id join lease_version v on v.lease_id = l.id
	where d.renews_lease_id = c.lease_id
);

create table critical_date (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references deal,
	kind text not null check (kind in ('loi_expiry', 'option_notice', 'lease_commencement', 'rent_start', 'lease_end', 'due_diligence', 'phase_effective_date', 'other')),
	due_on date not null,
	source text not null check (source ~ '\S'),
	offer_id uuid,
	lease_version_id uuid,
	option_number smallint,
	document_id uuid references document,
	note text,
	status text not null default 'proposed' check (status in ('proposed', 'open', 'done', 'dropped', 'passed')),
	confirmed_by_user_id uuid references app_user,
	confirmed_at timestamptz,
	resolved_by_user_id uuid references app_user,
	resolved_at timestamptz,
	resolution_reason text check (resolution_reason ~ '\S'),
	constraint critical_date_document_on_deal foreign key (document_id, deal_id) references document (id, deal_id),
	constraint critical_date_one_source check (num_nonnulls(offer_id, lease_version_id, document_id) <= 1),
	constraint critical_date_option_on_lease check (option_number is null or lease_version_id is not null),
	constraint critical_date_confirmation_whole check (num_nonnulls(confirmed_by_user_id, confirmed_at) in (0, 2)),
	constraint critical_date_confirmed_when_real check (status not in ('open', 'done', 'passed') or confirmed_at is not null),
	constraint critical_date_resolution_whole check (
		num_nonnulls(resolved_by_user_id, resolved_at, resolution_reason) = case when status in ('done', 'dropped', 'passed') then 3 else 0 end),
	foreign key (offer_id, deal_id) references offer (id, deal_id),
	foreign key (lease_version_id) references lease_version,
	foreign key (lease_version_id, option_number) references lease_option (lease_version_id, number)
);

-- Generated proposals repeat by their immutable source; hand-added dates may share a day.
create unique index critical_date_generated_once on critical_date (deal_id, kind, offer_id, lease_version_id, option_number)
	nulls not distinct where offer_id is not null or lease_version_id is not null;
create unique index critical_date_document_once on critical_date (document_id, kind, due_on)
	where document_id is not null;
create index critical_date_by_deal on critical_date (deal_id);

create function critical_date_transition() returns trigger
language plpgsql as $$
declare
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
begin
	if tg_op = 'INSERT' then
		if new.lease_version_id is not null and not exists (
			select from lease_version v join lease l on l.id = v.lease_id join deal d on d.id = new.deal_id
			where v.id = new.lease_version_id and (l.deal_id = d.id or d.renews_lease_id = l.id)
		) then
			raise exception 'a critical date names a lease its deal negotiated or renews'
				using errcode = 'check_violation', constraint = 'critical_date_lease_on_deal';
		end if;
		if new.status <> 'proposed' or num_nonnulls(new.confirmed_by_user_id, new.confirmed_at,
			new.resolved_by_user_id, new.resolved_at, new.resolution_reason) <> 0 then
			raise exception 'a critical date starts as a proposal'
				using errcode = 'check_violation', constraint = 'critical_date_starts_proposed';
		end if;
		return new;
	end if;
	if new.status = old.status and new.resolution_reason is not distinct from old.resolution_reason then
		return new;
	end if;
	if acting_user is null or nullif(current_setting('engine.job', true), '') is not null then
		raise exception 'only a user confirms or resolves a critical date'
			using errcode = 'check_violation', constraint = 'critical_date_user_decides';
	end if;
	if not (old.status = 'proposed' and new.status in ('open', 'dropped')
		or old.status = 'open' and new.status in ('done', 'dropped', 'passed')) then
		raise exception 'a proposal is confirmed or dropped, and an open date is resolved once'
			using errcode = 'check_violation', constraint = 'critical_date_status_moves';
	end if;
	if new.status = 'open' then
		new.confirmed_by_user_id := acting_user;
		new.confirmed_at := now();
	else
		new.resolved_by_user_id := acting_user;
		new.resolved_at := now();
	end if;
	return new;
end $$;

create trigger critical_date_transition before insert or update on critical_date
	for each row execute function critical_date_transition();

create function propose_critical_dates(wanted uuid) returns void
language sql
begin atomic
	insert into critical_date (deal_id, kind, due_on, source, lease_version_id, option_number)
	select wanted, dates.kind, dates.due_on, 'Signed lease', l.id, null
	from current_lease l cross join lateral (values
		('lease_end', l.expiration_on), ('rent_start', l.rent_starts_on),
		('lease_commencement', l.commencement_on)
	) dates(kind, due_on)
	where dates.due_on is not null and (
		l.deal_id = wanted or (dates.kind = 'lease_end'
			and l.lease_id = (select renews_lease_id from deal where id = wanted))
	)
	on conflict do nothing;
	insert into critical_date (deal_id, kind, due_on, source, lease_version_id, option_number)
	select wanted, 'option_notice', o.notice_on, 'Signed lease option', l.id, o.number
	from current_lease l join lease_option o on o.lease_version_id = l.id where l.deal_id = wanted or l.lease_id = (select renews_lease_id from deal where id = wanted)
	on conflict do nothing;
	insert into critical_date (deal_id, kind, due_on, source, offer_id)
	select deal_id, 'loi_expiry', expires_on, 'Offer round', id from offer
	where deal_id = wanted and expires_on is not null and status = 'open'
	on conflict do nothing;
end;

revoke all on function propose_critical_dates(uuid) from public;

create function activity_entry(a activity) returns jsonb
language sql stable
begin atomic
	select to_jsonb(a) - 'calendar_review_key' - 'calendar_review_user_id' - 'call_owner_user_id' || jsonb_build_object('email', (
		select to_jsonb(e) - array['activity_id', 'activity_kind', 'imported', 'conversation_id', 'authored', 'history'] || jsonb_build_object('documents', (
			select coalesce(jsonb_agg(to_jsonb(doc) order by doc.name, doc.id), '[]')
			from email_document ed join document doc on doc.id = ed.document_id
			where ed.email_activity_id = e.activity_id
		)) from email e where e.activity_id = a.id
	));
end;

-- "Account" alone means a national account (docs/glossary.md).
create table social_account (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	platform text not null check (platform in ('x', 'linkedin', 'facebook', 'instagram')),
	owner_party_id uuid not null references party,
	handle text not null check (handle ~ '\S'),
	platform_account_id text check (platform_account_id ~ '\S'),
	-- One publisher per account per minute: the engine publishes posts scheduled from this time, and none means never.
	engine_publishes_from timestamptz,
	unique (id, platform),
	unique (id, platform_account_id),
	unique (platform, platform_account_id)
);

-- Platforms ignore case in handles.
create unique index social_account_one_per_handle on social_account (platform, lower(handle));

-- The token lives in Workers KV, never in the database.
create table social_sign_in (
	social_account_id uuid not null,
	platform_account_id text not null,
	signed_in_by_user_id uuid not null references app_user,
	signed_in_at timestamptz not null default now(),
	-- None for a sign-in that does not expire, such as a Facebook Page's.
	expires_at timestamptz check (expires_at > signed_in_at),
	scopes text[] not null,
	primary key (social_account_id, signed_in_at),
	foreign key (social_account_id, platform_account_id) references social_account (id, platform_account_id)
);

-- The seed is a guess until checked against each platform's API.
create table platform_metric (
	platform text not null check (platform in ('x', 'linkedin', 'facebook', 'instagram')),
	metric text not null
		check (metric in ('views', 'reactions', 'comments', 'shares', 'saves', 'clicks', 'follows')),
	-- Day 7 asks this metric only of posts published since, so adding one keeps older posts compared.
	reported_since timestamptz not null default now(),
	primary key (platform, metric)
);

insert into platform_metric
select platform, unnest(metrics), '-infinity' from (values
	('x', array['views', 'reactions', 'comments', 'shares', 'clicks', 'follows']),
	('linkedin', array['views', 'reactions', 'comments', 'shares', 'clicks', 'follows']),
	('facebook', array['views', 'reactions', 'comments', 'shares', 'clicks']),
	('instagram', array['views', 'reactions', 'comments', 'shares', 'saves', 'follows'])
) as reported (platform, metrics);

create table idea (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	angle text not null,
	hook text not null,
	pillar text not null,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	builds_on_idea_id uuid references idea,
	what_changed text,
	is_exploration boolean not null default false,
	constraint idea_lineage check (is_exploration or
		(builds_on_idea_id is not null and builds_on_idea_id <> id and coalesce(what_changed ~ '\S', false)))
);

create table idea_scope (
	idea_id uuid not null references idea,
	practice_type text references practice_type,
	practice_stage text,
	market_id uuid references market,
	check (num_nonnulls(practice_type, practice_stage, market_id) = 1),
	unique nulls not distinct (idea_id, practice_type, practice_stage, market_id)
);

create table idea_source (
	idea_id uuid not null references idea,
	item_id uuid,
	spike_key text check (spike_key ~ '\S'),
	check (num_nonnulls(item_id, spike_key) = 1),
	unique nulls not distinct (idea_id, item_id, spike_key)
);

create table design_template (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	name text not null unique,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	format text not null check (format in ('text', 'photo', 'photo_set', 'document', 'video')),
	document_id uuid references document,
	introduced_on date not null default ((now() at time zone 'America/Chicago')::date),
	retired_on date,
	is_approved boolean not null default false,
	constraint design_template_retired_after_introduced check (retired_on >= introduced_on)
);

-- A photo set is several photos or a carousel, a document is a PDF carousel, and an Instagram video is a Reel.
create table platform_format (
	platform text not null check (platform in ('x', 'linkedin', 'facebook', 'instagram')),
	format text not null check (format in ('text', 'photo', 'photo_set', 'document', 'video')),
	primary key (platform, format)
);

insert into platform_format
select platform, unnest(formats) from (values
	('x', array['text', 'photo', 'photo_set']),
	('linkedin', array['text', 'photo', 'photo_set', 'document', 'video']),
	('facebook', array['text', 'photo', 'photo_set', 'video']),
	('instagram', array['photo', 'photo_set', 'video'])
) as offered (platform, formats);

create table post (
	id uuid primary key default gen_random_uuid(),
	social_account_id uuid not null,
	platform text not null,
	format text not null,
	idea_id uuid references idea,
	design_template_id uuid references design_template,
	scheduled_at timestamptz not null,
	status text not null default 'scheduled'
		check (status in ('drafted', 'scheduled', 'publishing', 'published', 'failed', 'cancelled')),
	reason text check (reason ~ '\S'),
	platform_post_id text,
	published_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	approval_reasons text[] not null default '{}',
	approval_mode text generated always as (
		case when cardinality(approval_reasons) = 0 then 'auto_window' else 'explicit_required' end
	) stored,
	rotation_override_note text,
	external_publisher text check (external_publisher = 'blotato'),
	constraint post_approval_reason_values check (
		coalesce(array_ndims(approval_reasons), 0) <= 1
		and array_position(approval_reasons, null) is null
		and approval_reasons <@ array['new_template', 'video', 'rotation_override', 'quality_warning', 'ai_detector_warning']
	),
	constraint post_rotation_override_note check (
		case when 'rotation_override' = any(approval_reasons)
			then coalesce(rotation_override_note ~ '\S', false)
			else rotation_override_note is null end
	),
	constraint post_published_has_id_and_time
		check (num_nonnulls(platform_post_id, published_at) = case status when 'published' then 2 else 0 end),
	constraint post_failed_or_cancelled_says_why check ((status in ('failed', 'cancelled')) = (reason is not null)),
	unique (social_account_id, platform_post_id),
	unique (id, platform),
	unique (id, format),
	foreign key (social_account_id, platform) references social_account (id, platform),
	foreign key (platform, format) references platform_format
);

create function post_final() returns trigger
language plpgsql as $$
begin
	if to_jsonb(new) - 'approval_mode' = to_jsonb(old) - 'approval_mode' then
		return new;
	end if;
	raise exception 'a published, failed or cancelled post never changes'
		using errcode = 'check_violation', constraint = 'post_final';
end $$;

-- A retry is a new post, so a failure stays on record, and a published post keeps the time its readings count from.
create trigger post_final before update on post
	for each row when (old.status in ('published', 'failed', 'cancelled'))
	execute function post_final();

create function post_status_moves() returns trigger
language plpgsql as $$
begin
	if not (case tg_op
		when 'INSERT' then new.status not in ('publishing', 'cancelled')
		else old.status = new.status
			or old.status = 'drafted' and new.status in ('scheduled', 'cancelled')
			or old.status = 'scheduled' and (new.status in ('publishing', 'cancelled')
				or new.status = 'drafted' and (cardinality(new.approval_reasons) > 0 or new.paused_at is not null
					or exists (select from post_visual_revision where post_id = new.id and status = 'open')))
			or old.status = 'publishing' and new.status in ('published', 'failed')
	end) then
		raise exception 'post status cannot move from its previous state'
			using errcode = 'check_violation', constraint = 'post_status_moves';
	end if;
	return new;
end $$;

-- Only the publisher's claim reaches publishing, so a post is sent at most once.
create trigger post_status_moves before insert or update of status on post
	for each row execute function post_status_moves();

create function post_engine_publishes_from() returns trigger
language plpgsql as $$
begin
	-- Shared, so the account's engine_publishes_from cannot move until this save ends.
	perform from social_account
	where id = new.social_account_id and engine_publishes_from <= new.scheduled_at
	for share;
	if not found then
		raise exception 'the engine holds only posts scheduled from its account''s engine_publishes_from'
			using errcode = 'check_violation', constraint = 'post_engine_publishes_from';
	end if;
	return new;
end $$;

-- The external bridge has its own publisher.
create trigger post_engine_publishes_from before insert or update of status, external_publisher, scheduled_at on post
	for each row when (new.external_publisher is null and new.status in ('scheduled', 'publishing')) execute function post_engine_publishes_from();

create function post_blotato_before_engine_publishes_from() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	cut_over timestamptz;
begin
	-- Lock the account even before it cuts over, so its time cannot move until this save ends.
	select engine_publishes_from into cut_over from social_account where id = new.social_account_id for share;
	if new.scheduled_at >= cut_over then
		raise exception 'Blotato holds only posts scheduled before the account cuts over'
			using errcode = 'check_violation', constraint = 'post_blotato_before_engine_publishes_from';
	end if;
	return new;
end $$;

create trigger post_blotato_before_engine_publishes_from
	before insert or update of status, external_publisher, scheduled_at, social_account_id on post
	for each row when (new.external_publisher = 'blotato' and new.status in ('drafted', 'scheduled', 'publishing'))
	execute function post_blotato_before_engine_publishes_from();

create function social_account_one_publisher() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (
		select from post
		where social_account_id = new.id and status in ('drafted', 'scheduled', 'publishing')
		and case when external_publisher = 'blotato' then scheduled_at >= new.engine_publishes_from
			else new.engine_publishes_from is null or scheduled_at < new.engine_publishes_from end
	) then
		raise exception 'live posts would be assigned to the wrong publisher at the new cut-over'
			using errcode = 'check_violation', constraint = 'social_account_one_publisher';
	end if;
	return new;
end $$;

create trigger social_account_one_publisher before update of engine_publishes_from on social_account
	for each row execute function social_account_one_publisher();

-- An edit is a new version, never an overwrite; the latest version is the one posted.
create table post_text (
	post_id uuid not null references post,
	version smallint not null check (version >= 1),
	body text not null check (body ~ '\S'),
	previous_version smallint generated always as (nullif(version - 1, 0)) stored,
	primary key (post_id, version),
	foreign key (post_id, previous_version) references post_text
);

create function post_text_before_review_closes() returns trigger
language plpgsql as $$
begin
	perform from post
	where id = new.post_id and status in ('drafted', 'scheduled') and now() < scheduled_at - interval '1 hour'
	for update;
	if not found then
		raise exception 'a post''s text is edited only while it is drafted or scheduled, until review closes an hour before its time'
			using errcode = 'check_violation', constraint = 'post_text_before_review_closes';
	end if;
	return new;
end $$;

create trigger post_text_before_review_closes before insert on post_text
	for each row when (new.version > 1) execute function post_text_before_review_closes();

-- Each file is a document in R2. Only a photo set has more than one.
create table post_media (
	post_id uuid not null,
	format text not null,
	position smallint not null check (position between 1 and 20),
	document_id uuid not null,
	content_type text not null,
	created_at timestamptz not null default now(),
	constraint post_media_fits_format check (format <> 'text' and (position = 1 or format = 'photo_set')),
	constraint post_media_type_fits_format check (case format
		when 'video' then content_type = 'video/mp4'
		when 'document' then content_type = 'application/pdf'
		else content_type in ('image/jpeg', 'image/png') end),
	primary key (post_id, position),
	foreign key (post_id, format) references post (id, format),
	foreign key (document_id, content_type) references document (id, content_type)
);

create function post_media_instagram_jpeg() returns trigger
language plpgsql as $$
begin
	if new.format in ('photo', 'photo_set') and new.content_type <> 'image/jpeg'
		and exists (select from post where id = new.post_id and platform = 'instagram') then
		raise exception 'Instagram photos must be JPEG'
			using errcode = 'check_violation', constraint = 'post_media_instagram_jpeg';
	end if;
	return new;
end $$;

create trigger post_media_instagram_jpeg before insert or update on post_media
	for each row execute function post_media_instagram_jpeg();

-- At review's close a scheduled post nobody edited or cancelled gets no_response.
create table post_review (
	post_id uuid not null references post,
	outcome text not null constraint post_review_outcome_check check (
		outcome in ('edited', 'cancelled', 'no_response') or outcome = 'approved' and text_version is not null),
	text_version smallint constraint post_review_text_version_check
		check (text_version >= 1 and (outcome <> 'edited' or text_version > 1)),
	constraint post_review_edit_names_its_text check (outcome = 'approved' or (outcome = 'edited') = (text_version is not null)),
	unique (post_id, outcome, text_version),
	foreign key (post_id, text_version) references post_text
);

create unique index post_review_once on post_review (post_id, outcome) where outcome in ('cancelled', 'no_response');

create function post_review_in_window() returns trigger
language plpgsql as $$
declare
	reviewed post;
begin
	-- Held, so an edit and the job writing no_response take turns on one post.
	select * into reviewed from post where id = new.post_id for update;
	if (new.outcome = 'no_response') <> (now() >= reviewed.scheduled_at - interval '1 hour')
		or new.outcome <> 'approved' and exists (select from post_review
			where post_id = new.post_id and outcome <> 'approved' and (outcome = 'no_response') <> (new.outcome = 'no_response')) then
		raise exception 'edits and cancels come before review closes, an hour before the post, and no_response at its close, alone'
			using errcode = 'check_violation', constraint = 'post_review_in_window';
	end if;
	if new.outcome = 'cancelled' and reviewed.status <> 'cancelled'
		or new.outcome = 'no_response' and reviewed.status <> 'scheduled' then
		raise exception 'a cancel is of a cancelled post, and no_response of a scheduled one'
			using errcode = 'check_violation', constraint = 'post_review_matches_the_post';
	end if;
	return new;
end $$;

create trigger post_review_in_window before insert on post_review
	for each row execute function post_review_in_window();

create function idea_source_approved() returns trigger
language plpgsql security definer as $$
declare
	wanted uuid;
	owner_id uuid;
begin
	if tg_table_name = 'post' then
		select owner_party_id into owner_id from social_account where id = new.social_account_id;
	end if;
	wanted := new.idea_id;
	if exists (
		select from idea_source s join knowledge_item k on k.id = s.item_id
		where s.idea_id = wanted and (
			not exists (select from knowledge_revision r where r.item_id = k.id and r.status = 'approved')
			or tg_table_name = 'post' and k.private_to_user_id is not null
				and k.private_to_user_id is distinct from owner_id
				and k.private_to_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		)
	) then
		raise exception 'the idea source must be approved and visible to the post owner'
			using errcode = 'check_violation', constraint = 'idea_source_approved';
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function idea_source_approved() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function idea_source_approved() from public;

create constraint trigger idea_source_approved after insert on idea_source
	deferrable initially deferred for each row execute function idea_source_approved();
create constraint trigger idea_source_approved after insert on post
	deferrable initially deferred for each row when (new.idea_id is not null and new.status in ('drafted', 'scheduled'))
	execute function idea_source_approved();

create function post_review_approved_by_partner() returns trigger
language plpgsql as $$
begin
	if new.text_version is not null and not exists (
		select from app_user u
		join post p on p.id = new.post_id
		join social_account a on a.id = p.social_account_id
		join party owner on owner.id = a.owner_party_id
		where u.id = nullif(current_setting('engine.user_id', true), '')::uuid
			and u.is_account_partner and nullif(current_setting('engine.job', true), '') is null
			and (owner.id = u.id or owner.kind = 'company')
	) then
		raise exception 'only an account partner can approve a post'
			using errcode = 'check_violation', constraint = 'post_review_approved_by_partner';
	end if;
	return new;
end $$;

create trigger post_review_approved_by_partner before insert on post_review
	for each row when (new.outcome = 'approved') execute function post_review_approved_by_partner();

create table post_quality_check (
	post_id uuid not null,
	text_version smallint not null,
	check_kind text not null check (check_kind in (
		'writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'ai_image_detector', 'visual_critic')),
	provider text not null check (provider ~ '\S'),
	attempt smallint not null check (attempt between 1 and 3),
	result text not null check (result in ('passed', 'flagged', 'not_scored_short')),
	score numeric check (score between 0 and 1),
	threshold numeric check (threshold between 0 and 1),
	word_count integer check (word_count >= 0),
	findings jsonb not null default '[]',
	primary key (post_id, text_version, check_kind, attempt),
	foreign key (post_id, text_version) references post_text,
	constraint post_quality_check_findings_array check (jsonb_typeof(findings) = 'array'),
	constraint post_quality_check_result check (
		(result <> 'not_scored_short' or check_kind = 'ai_writing_detector' and score is null)
		and (score is null or threshold is not null and (result = 'flagged') = (score > threshold))
		and (check_kind <> 'ai_writing_detector' or (
			word_count is not null and (word_count < 40) = (result = 'not_scored_short')
			and (score is null) = (result = 'not_scored_short')
		))
	)
);

create table rotation_rule (
	id smallint primary key,
	description text not null
);

insert into rotation_rule (id, description) values
	(1, 'Allow at least 21 days between uses of a template on the same account'),
	(2, 'Use a format at most twice per account per Central calendar week'),
	(3, 'Use an image on only one channel per Central calendar week'),
	(4, 'Run an idea on at most two channels per Central calendar week'),
	(5, 'Use different hooks on consecutive posts on the same account'),
	(6, 'Use a source at most three times, spanning at least two Central calendar weeks on the third use'),
	(7, 'Use at least one template introduced in the last 60 days each week'),
	(8, 'Plan at least 20 percent exploration posts each week');

create function post_rotation_conflicts(post_id uuid) returns table (rule_id smallint)
language sql stable
as $$
	with active as (
		select p.*, i.hook, date_trunc('week', p.scheduled_at at time zone 'America/Chicago') as week
		from post p left join idea i on i.id = p.idea_id where p.status not in ('cancelled', 'failed')
	), candidate as (
		select * from active where id = $1
	), week_posts as (
		select a.* from active a cross join candidate c where a.week = c.week
	), neighbors as (
		(select a.hook from active a cross join candidate c
			where a.social_account_id = c.social_account_id and (a.scheduled_at, a.id) < (c.scheduled_at, c.id)
			order by a.scheduled_at desc, a.id desc limit 1)
		union all
		(select a.hook from active a cross join candidate c
			where a.social_account_id = c.social_account_id and (a.scheduled_at, a.id) > (c.scheduled_at, c.id)
			order by a.scheduled_at, a.id limit 1)
	)
	select r.id from rotation_rule r cross join candidate c
	where case r.id
		when 1 then exists (
			select from active a where a.id <> c.id and a.social_account_id = c.social_account_id
				and a.design_template_id = c.design_template_id
				and a.scheduled_at > c.scheduled_at - interval '504 hours'
				and a.scheduled_at < c.scheduled_at + interval '504 hours')
		when 2 then (select count(*) from week_posts a where a.social_account_id = c.social_account_id and a.format = c.format) > 2
		when 3 then exists (
			select from post_media m join post_media other using (document_id)
			join week_posts a on a.id = other.post_id and a.platform <> c.platform
			where m.post_id = c.id and m.content_type in ('image/jpeg', 'image/png'))
		when 4 then (select count(distinct a.platform) from week_posts a where a.idea_id = c.idea_id) > 2
		when 5 then exists (select from neighbors n where n.hook = c.hook)
		when 6 then exists (
			select from idea_source wanted
			join idea_source used on (used.item_id is not null and used.item_id = wanted.item_id)
				or (used.spike_key is not null and used.spike_key = wanted.spike_key)
			join active a on a.idea_id = used.idea_id
			where wanted.idea_id = c.idea_id
			group by wanted.item_id, wanted.spike_key
			having count(*) > 3 or count(*) = 3 and count(distinct a.week) = 1)
		else false end
	order by r.id
$$;

create function post_rotation() returns trigger
language plpgsql as $$
declare
	saved post;
	rules smallint[];
	lock_key bigint;
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	if saved.status in ('cancelled', 'failed') or (tg_table_name = 'post_media' and saved.status = 'published') then
		return null;
	end if;

	-- Shared documents and sources can collide across different accounts and ideas.
	for lock_key in
		select distinct hashtextextended(key, 0) from (
			select 'marketing account ' || saved.social_account_id as key
			union all select 'marketing idea ' || saved.idea_id where saved.idea_id is not null
			union all select 'marketing image ' || document_id from post_media
				where post_id = saved.id and content_type in ('image/jpeg', 'image/png')
			union all select 'marketing source ' || coalesce(item_id::text, 'spike ' || spike_key)
				from idea_source where idea_id = saved.idea_id
		) keys order by 1
	loop
		perform pg_advisory_xact_lock(lock_key);
	end loop;

	if not ('rotation_override' = any(saved.approval_reasons)) then
		select array_agg(rule_id order by rule_id) into rules from post_rotation_conflicts(saved.id);
		if rules is not null then
			raise exception 'post exceeds a rotation limit'
				using errcode = 'check_violation', constraint = 'post_rotation', detail = array_to_json(rules)::text;
		end if;
	end if;
	return null;
end $$;

create constraint trigger post_rotation after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_rotation();
create constraint trigger post_rotation after insert or update of document_id on post_media
	deferrable initially deferred for each row execute function post_rotation();

create function post_latest_quality_checks(wanted uuid) returns setof post_quality_check
language sql stable
begin atomic
	select distinct on (check_kind) q.* from post_quality_check q
	where post_id = wanted and text_version = 1 order by check_kind, attempt desc;
end;

create function post_approval_reasons() returns trigger
language plpgsql as $$
declare
	saved post;
	template design_template;
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	select * into template from design_template where id = saved.design_template_id;
	if template.retired_on <= (now() at time zone 'America/Chicago')::date then
		raise exception 'the design template is retired'
			using errcode = 'check_violation', constraint = 'post_template_retired';
	end if;
	if (saved.format = 'video' and not ('video' = any(saved.approval_reasons)))
		or (not template.is_approved and not ('new_template' = any(saved.approval_reasons)))
		or exists (
			select from post_latest_quality_checks(saved.id)
			where result = 'flagged' and not (
				case when check_kind = 'ai_writing_detector' then 'ai_detector_warning' else 'quality_warning' end
				= any(saved.approval_reasons))
		) then
		raise exception 'the post is missing a required approval reason'
			using errcode = 'check_violation', constraint = 'post_approval_reasons';
	end if;
	return null;
end $$;

create constraint trigger post_approval_reasons after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_approval_reasons();
create constraint trigger post_approval_reasons after insert on post_quality_check
	deferrable initially deferred for each row when (new.text_version = 1)
	execute function post_approval_reasons();

create function post_checked_before_auto() returns trigger
language plpgsql as $$
declare
	saved post;
	required text[] := array['writing_lint', 'compliance_firewall', 'ai_writing_detector'];
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	if saved.approval_mode = 'auto_window' and saved.status not in ('failed', 'cancelled')
		and (tg_table_name = 'post' or saved.status <> 'published') then
		if exists (select from post_media where post_id = saved.id) then
			required := required || array['visual_layout', 'visual_critic'];
		end if;
		if exists (
			select unnest(required) except
			select check_kind from post_latest_quality_checks(saved.id) where result in ('passed', 'not_scored_short')
		) then
			raise exception 'the automatic approval window requires passing quality checks'
				using errcode = 'check_violation', constraint = 'post_checked_before_auto';
		end if;
	end if;
	return null;
end $$;

create constraint trigger post_checked_before_auto after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_checked_before_auto();
create constraint trigger post_checked_before_auto after insert on post_media
	deferrable initially deferred for each row execute function post_checked_before_auto();

create function post_flagged_never_scheduled() returns trigger
language plpgsql as $$
begin
	if new.status in ('scheduled', 'publishing', 'published')
		and new.approval_reasons && array['quality_warning', 'ai_detector_warning'] then
		raise exception 'a post flagged for quality or AI writing never schedules or publishes'
			using errcode = 'check_violation', constraint = 'post_flagged_never_scheduled';
	end if;
	return new;
end $$;

create trigger post_flagged_never_scheduled before insert or update of status, approval_reasons on post
	for each row when (new.status in ('scheduled', 'publishing', 'published'))
	execute function post_flagged_never_scheduled();

create table measurement (
	post_id uuid not null,
	platform text not null,
	metric text not null,
	taken_at timestamptz not null,
	source text not null check (source ~ '\S'),
	value bigint check (value >= 0),
	not_measured_reason text check (not_measured_reason ~ '\S'),
	constraint measurement_value_or_reason check (num_nonnulls(value, not_measured_reason) = 1),
	primary key (post_id, metric, taken_at, source),
	foreign key (post_id, platform) references post (id, platform),
	foreign key (platform, metric) references platform_metric
);

-- Checked on insert only: a reading is never rewritten, and a published post never changes.
create function measurement_after_publishing() returns trigger
language plpgsql as $$
begin
	if not exists (select from post where id = new.post_id and published_at <= new.taken_at) then
		raise exception 'a reading is of a published post, taken no earlier than it was published'
			using errcode = 'check_violation', constraint = 'measurement_after_publishing';
	end if;
	return new;
end $$;

create trigger measurement_after_publishing before insert on measurement
	for each row execute function measurement_after_publishing();

create table metric_sync (
	source text not null check (source in ('meta_insights', 'linkedin_chrome')),
	run_on date not null,
	started_at timestamptz not null,
	finished_at timestamptz not null check (finished_at >= started_at),
	outcome text not null check (outcome in ('ok', 'partial', 'failed', 'needs_sign_in')),
	posts_read integer not null check (posts_read >= 0),
	error text check (error ~ '\S'),
	id uuid primary key default gen_random_uuid(),
	constraint metric_sync_failed_has_error check (outcome <> 'failed' or error is not null),
	owner_party_id uuid references party,
	unique nulls not distinct (source, run_on, owner_party_id)
);

create table tracked_link (
	code text primary key check (code ~ '^[a-z0-9]{7}$'),
	post_id uuid not null references post,
	destination text not null check (destination ~ '^https://[^[:space:]]+$'),
	unique (code, post_id)
);

create table link_click (
	code text not null references tracked_link,
	clicked_at timestamptz not null default now(),
	is_bot boolean not null
);

create index link_click_code_time on link_click (code, clicked_at);

create table marketing_attribution (
	party_id uuid primary key references party,
	post_id uuid not null references post,
	how text not null check (how in ('tracked_link', 'lead_said', 'partner_judgment')),
	link_code text,
	check ((how = 'tracked_link') = (link_code is not null)),
	constraint marketing_attribution_link_not_for_post foreign key (link_code, post_id)
		references tracked_link (code, post_id)
);

create function marketing_attribution_party_found_by_post() returns trigger
language plpgsql as $$
begin
	if not exists (select from party where id = new.party_id and how_found = 'marketing_post' for share) then
		raise exception 'a marketing attribution names a party found by a marketing post'
			using errcode = 'check_violation', constraint = 'marketing_attribution_party_found_by_post';
	end if;
	return new;
end $$;

create constraint trigger marketing_attribution_party_found_by_post after insert or update on marketing_attribution
	deferrable initially deferred for each row execute function marketing_attribution_party_found_by_post();

create table post_handoff (
	post_id uuid not null,
	action text not null check (action in ('submit', 'cancel', 'prepare')),
	text_version smallint not null,
	external_id text not null check (external_id ~ '\S'),
	primary key (post_id, action, text_version),
	foreign key (post_id, text_version) references post_text
);

create table brand_term (
	term text primary key check (term ~ '^\S(.*\S)?$' and char_length(term) <= 80)
);

-- Commissions (walkthrough 4, topic E). Real shares and thresholds are the partners' rows, never in this repo.
-- A deal's commission, once: what it is expected to bring while open, and the gross the brokerage collects.
create table commission (
	deal_id uuid primary key references deal,
	created_at timestamptz not null default now(),
	expected numeric(14, 2) check (expected > 0),
	gross numeric(14, 2) check (gross > 0),
	-- The partner gets the complement of this deal override, or follows the ladder.
	closing_share numeric(6, 5) check (closing_share between 0 and 1)
);

-- One part of the gross as it is invoiced and paid, such as half at signing and half at move-in.
create table commission_payment (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references commission,
	amount numeric(14, 2) not null check (amount > 0),
	invoiced_on date,
	due_on date,
	received_on date,
	constraint commission_payment_received_after_invoice check (received_on is null or invoiced_on is not null),
	constraint commission_payment_dates_in_order check (due_on >= invoiced_on and received_on >= invoiced_on)
);

-- Outside shares of the gross come out of the closer's part.
create table commission_share (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references commission,
	party_id uuid not null references party,
	kind text not null check (kind in ('referral', 'brokerage', 'other')),
	share numeric(6, 5) not null check (share > 0 and share <= 1)
);

-- The partner gets the complement of closing_share on the whole gross.
create table commission_tier (
	user_id uuid not null references app_user,
	from_deal integer not null check (from_deal >= 1),
	partner_user_id uuid not null references app_user,
	-- Steps down toward an even split, never past it.
	closing_share numeric(6, 5) not null check (closing_share between 0.5 and 1),
	primary key (user_id, from_deal),
	constraint commission_tier_another_user check (partner_user_id <> user_id),
	constraint commission_tier_one_partner exclude using gist (user_id with =, partner_user_id with <>)
);

-- Deferred, so a lowered gross and a removed payment, or two changed shares, save in either order.
-- Held per deal until the transaction ends, so two saves cannot each pass alone and together break it.
create function commission_adds_up() returns trigger
language plpgsql as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('commission ' || new.deal_id, 0));
	if (select sum(p.amount) > min(m.gross)
			from commission m join commission_payment p using (deal_id) where m.deal_id = new.deal_id) then
		raise exception 'payments never add up to more than the gross'
			using errcode = 'check_violation', constraint = 'commission_payments_within_gross';
	end if;
	if (select sum(share) > 1 from commission_share where deal_id = new.deal_id) then
		raise exception 'the others never take more than the whole commission'
			using errcode = 'check_violation', constraint = 'commission_shares_within_whole';
	end if;
	return null;
end $$;

create constraint trigger commission_adds_up after update of gross on commission
	initially deferred for each row execute function commission_adds_up();
create constraint trigger commission_adds_up after insert or update on commission_payment
	initially deferred for each row execute function commission_adds_up();
create constraint trigger commission_adds_up after insert or update on commission_share
	initially deferred for each row execute function commission_adds_up();

-- Deferred, so a ladder's tiers can be replaced in any order. Held per user, like commission_adds_up.
create function commission_ladder_holds() returns trigger
language plpgsql as $$
declare
	ladder uuid;
begin
	if tg_table_name = 'commission_tier' then
		ladder := coalesce(new.user_id, old.user_id);
	elsif tg_table_name = 'deal' then
		ladder := new.owner_user_id;
	else
		ladder := (select owner_user_id from deal where id = new.deal_id);
	end if;
	perform pg_advisory_xact_lock(hashtextextended('commission_tier ' || ladder, 0));
	if (select min(from_deal) <> 1 from commission_tier where user_id = ladder)
		or exists (select from (
			select closing_share > lag(closing_share) over (order by from_deal) as steps_up
			from commission_tier where user_id = ladder
		) tiers where steps_up) then
		raise exception 'a ladder starts at the first closed deal and never steps up'
			using errcode = 'check_violation', constraint = 'commission_ladder_steps_down';
	end if;
	if not exists (select from commission_tier where user_id = ladder)
		and exists (select from commission m join deal d on d.id = m.deal_id
			where d.owner_user_id = ladder and m.gross is not null) then
		raise exception 'a gross needs its closing user''s ladder, so its split names both users'
			using errcode = 'check_violation', constraint = 'commission_split_names_both_users';
	end if;
	return null;
end $$;

create constraint trigger commission_ladder_holds after insert or update or delete on commission_tier
	initially deferred for each row execute function commission_ladder_holds();
create constraint trigger commission_ladder_holds after insert or update of gross on commission
	initially deferred for each row execute function commission_ladder_holds();
create constraint trigger commission_ladder_holds after update of owner_user_id on deal
	initially deferred for each row execute function commission_ladder_holds();

create table brokerage_split_tier (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	user_id uuid not null references app_user,
	brokerage_party_id uuid not null references party,
	from_volume numeric(14, 2) check (from_volume >= 0),
	agent_share numeric(6, 5) not null check (agent_share > 0 and agent_share <= 1),
	unique (user_id, from_volume)
);
create unique index brokerage_split_tier_one_unset on brokerage_split_tier (user_id) where from_volume is null;

create function brokerage_split_holds() returns trigger
language plpgsql as $$
declare
	owner_id uuid := coalesce(new.user_id, old.user_id);
begin
	perform pg_advisory_xact_lock(hashtextextended('brokerage_split_tier ' || owner_id, 0));
	if exists (
		select from (
			select from_volume, brokerage_party_id, agent_share,
				lag(agent_share) over (order by from_volume nulls last) as prior_share
			from brokerage_split_tier where user_id = owner_id
		) tiers
		having count(*) > 0 and (min(from_volume) is distinct from 0
			or count(distinct brokerage_party_id) <> 1 or bool_or(agent_share < prior_share))
	) then
		raise exception 'brokerage tiers start at zero, never decrease and name one company'
			using errcode = 'check_violation', constraint = 'brokerage_split_steps_up';
	end if;
	return null;
end $$;

create constraint trigger brokerage_split_holds after insert or update or delete on brokerage_split_tier
	initially deferred for each row execute function brokerage_split_holds();

-- Invoice emails. Captured facts do not claim that a commission has been received.
create table invoice_mailbox (
	address email_address primary key
);

alter table commission_payment add unique (id, deal_id);

create table invoice_email (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	evidence_ref text not null unique check (evidence_ref ~ '\S'),
	sender email_address not null,
	deal_name text not null check (deal_name ~ '\S'),
	client_name text check (client_name ~ '\S'),
	property_address text check (property_address ~ '\S'),
	occurred_at timestamptz not null,
	-- Preserve the sender's calendar date, including its offset, rather than the session's zone.
	email_date date not null,
	status text not null default 'captured' check (status in ('captured', 'applied', 'undone', 'attached')),
	deal_id uuid references deal,
	payment_id uuid,
	prior_phase_at timestamptz,
	applied_phase_at timestamptz,
	prior_invoiced_on date,
	payment_change_id bigint,
	application_id uuid,
	application_root_id uuid generated always as (case when status in ('applied', 'undone') then id end) stored,
	unique (application_root_id, deal_id, payment_id, email_date),
	foreign key (application_id, deal_id, payment_id, email_date)
		references invoice_email (application_root_id, deal_id, payment_id, email_date),
	constraint invoice_email_attachment_whole check ((status = 'attached') = (application_id is not null)
		and (status <> 'attached' or (deal_id is not null
			and num_nonnulls(prior_phase_at, applied_phase_at, prior_invoiced_on, payment_change_id) = 0))),
	foreign key (payment_id, deal_id) references commission_payment (id, deal_id),
	foreign key (deal_id, prior_phase_at) references deal_phase_change,
	foreign key (deal_id, applied_phase_at) references deal_phase_change,
	constraint invoice_email_date_matches_time check (isfinite(occurred_at) and isfinite(email_date)
		and abs(email_date - (occurred_at at time zone 'UTC')::date) <= 1),
	-- Removing an installment detaches its undone invoices, which keep their deal.
	constraint invoice_email_target_whole check ((deal_id is null) = (payment_id is null)
		or (status in ('undone', 'attached') and deal_id is not null)),
	constraint invoice_email_applied_whole check (status in ('captured', 'attached') or
		(deal_id is not null and prior_phase_at is not null and applied_phase_at is not null and payment_change_id is not null))
);

create unique index invoice_email_one_application on invoice_email (deal_id, payment_id, email_date)
	where status in ('applied', 'undone');

-- Payment receipt evidence comes from mail; only an applied receipt dates a payment.
create table payment_receipt_mailbox (
	address email_address primary key
);

create table payment_receipt_email (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	evidence_ref text not null unique check (evidence_ref ~ '\S'),
	sender email_address not null,
	deal_or_client_name text not null check (deal_or_client_name ~ '\S'),
	amount numeric(14,2) not null check (amount > 0),
	occurred_at timestamptz not null,
	-- The sender's calendar date can differ from the date in UTC.
	email_date date not null,
	status text not null default 'captured' check (status in ('captured', 'applied', 'attached', 'undone')),
	deal_id uuid references deal,
	payment_id uuid,
	application_id uuid references payment_receipt_email,
	foreign key (payment_id, deal_id) references commission_payment (id, deal_id),
	constraint payment_receipt_email_date_matches_time check (isfinite(occurred_at) and isfinite(email_date)
		and abs(email_date - (occurred_at at time zone 'UTC')::date) <= 1),
	constraint payment_receipt_email_target_whole check ((deal_id is null) = (payment_id is null)),
	constraint payment_receipt_email_status_whole check (
		(status = 'captured' and deal_id is null and application_id is null)
		or (status = 'applied' and deal_id is not null and payment_id is not null and application_id is null)
		or (status = 'attached' and deal_id is not null and payment_id is not null)
		or status = 'undone')
);

create index payment_receipt_email_queue on payment_receipt_email (status, occurred_at, id)
	where status = 'captured';
create unique index payment_receipt_email_one_application on payment_receipt_email (payment_id)
	where status = 'applied';

create table deal_invoice (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	invoiced_on date not null,
	source_kind text not null check (source_kind in ('imported', 'installment')),
	source_ref text not null check (source_ref ~ '\S'),
	payment_id uuid,
	recorded_at timestamptz not null default now(),
	unique (source_kind, source_ref),
	unique (payment_id),
	foreign key (payment_id, deal_id) references commission_payment (id, deal_id)
);

create index deal_invoice_deal_day on deal_invoice (deal_id, invoiced_on);

create function check_deal_invoice_payment_day() returns trigger
language plpgsql as $$
begin
	if exists (
		select from deal_invoice i join commission_payment p on (p.id, p.deal_id) = (i.payment_id, i.deal_id)
		where i.id = new.id and i.invoiced_on is distinct from p.invoiced_on
	) then
		raise exception 'an invoice occurrence keeps its installment invoice day'
			using errcode = 'check_violation', constraint = 'deal_invoice_payment_day';
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function check_deal_invoice_payment_day set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function check_deal_invoice_payment_day from public;

create constraint trigger deal_invoice_payment_day after insert or update on deal_invoice
	initially deferred for each row execute function check_deal_invoice_payment_day();

create view deal_invoiced as
select deal_id, min(invoiced_on) as invoiced_on
from deal_invoice
group by deal_id;

-- Keep the reservation in step with isOpenBoardDeal in engine/deals/next-board.ts.
create table deal_open_name (
	deal_id uuid primary key references deal on delete cascade,
	name_key text,
	constraint deal_open_name_unique unique (name_key) deferrable initially deferred
);

create function sync_deal_open_name() returns trigger
language plpgsql security definer as $$
declare
	target uuid := (to_jsonb(case when tg_op = 'DELETE' then old else new end) ->> tg_argv[0])::uuid;
	deal_name text;
begin
	if tg_table_name = 'deal' and tg_op = 'INSERT' then
		insert into deal_open_name (deal_id) values (target);
	end if;
	-- Lock the name row without locking the deal or its invoice payments.
	perform from deal_open_name where deal_id = target for update;
	if not (exists (select from deal_invoiced where deal_id = target) or exists (
		select from (select phase, happened_at from deal_phase_change
			where deal_id = target order by happened_at desc limit 1) latest
		where latest.phase in ('closed', 'invoiced', 'dead')
	) or exists (
		select from imported_deal_board b where b.deal_id = target and b.phase is not null
			and b.phase_at is not distinct from (select max(happened_at) from deal_phase_change where deal_id = target)
			and (b.outcome is not null or b.closed_on is not null or b.phase in ('closed', 'invoiced', 'dead'))
	)) then
		select lower(regexp_replace(name, '^\s+|\s+$', '', 'g')) into deal_name from deal where id = target;
	end if;
	update deal_open_name set name_key = deal_name where deal_id = target and name_key is distinct from deal_name;
	return null;
end $$;

do $$ begin
	execute format('alter function sync_deal_open_name set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function sync_deal_open_name from public;

create trigger sync_deal_open_name after insert or update of name on deal
	for each row execute function sync_deal_open_name('id');
create trigger sync_deal_open_name after insert or delete on deal_phase_change
	for each row execute function sync_deal_open_name('deal_id');
create trigger sync_deal_open_name after insert on imported_deal_board
	for each row execute function sync_deal_open_name('deal_id');
create trigger sync_deal_open_name after insert on imported_deal_invoiced
	for each row execute function sync_deal_open_name('deal_id');
create trigger sync_deal_open_name_on_invoice after insert on commission_payment
	for each row when (new.invoiced_on is not null) execute function sync_deal_open_name('deal_id');
create trigger sync_deal_open_name_on_invoice_removal after delete on commission_payment
	for each row when (old.invoiced_on is not null) execute function sync_deal_open_name('deal_id');
create trigger sync_deal_open_name_on_invoice_change after update of invoiced_on on commission_payment
	for each row when (old.invoiced_on is distinct from new.invoiced_on) execute function sync_deal_open_name('deal_id');

create function sync_deal_invoice() returns trigger
language plpgsql security definer as $$
declare
	target_deal uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
	imported_id uuid;
begin
	-- Source rows can arrive in either order. The deal's existing name row serializes their pairing.
	perform from deal_open_name where deal_id = target_deal for update;
	if tg_table_name = 'imported_deal_invoiced' then
		update deal_invoice set source_kind = 'imported', source_ref = 'imported:' || target_deal
		where id = (
			select id from deal_invoice where deal_id = target_deal
				and invoiced_on = new.invoiced_on and source_kind = 'installment'
			order by recorded_at, source_ref limit 1
		);
		if not found then
			insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref)
			values (target_deal, new.invoiced_on, 'imported', 'imported:' || target_deal);
		end if;
		return null;
	end if;

	if tg_op = 'DELETE' or new.invoiced_on is null then
		update deal_invoice set payment_id = null where payment_id = old.id and source_kind = 'imported';
		delete from deal_invoice where payment_id = old.id and source_kind = 'installment';
		return old;
	end if;

	update deal_invoice set payment_id = null
	where payment_id = new.id and source_kind = 'imported' and invoiced_on <> new.invoiced_on;
	select id into imported_id from deal_invoice where deal_id = target_deal
		and source_kind = 'imported' and payment_id is null and invoiced_on = new.invoiced_on;
	if imported_id is not null then
		delete from deal_invoice where payment_id = new.id and source_kind = 'installment';
		update deal_invoice set payment_id = new.id where id = imported_id;
	else
		insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref, payment_id)
		values (target_deal, new.invoiced_on, 'installment', new.id::text, new.id)
		on conflict (payment_id) do update set invoiced_on = excluded.invoiced_on;
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function sync_deal_invoice set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function sync_deal_invoice from public;

create trigger sync_deal_invoice after insert on imported_deal_invoiced
	for each row execute function sync_deal_invoice();
create trigger sync_deal_invoice_on_insert after insert on commission_payment
	for each row when (new.invoiced_on is not null) execute function sync_deal_invoice();
create trigger sync_deal_invoice_on_change after update of invoiced_on on commission_payment
	for each row when (old.invoiced_on is distinct from new.invoiced_on) execute function sync_deal_invoice();
create trigger sync_deal_invoice_on_delete before delete on commission_payment
	for each row when (old.invoiced_on is not null) execute function sync_deal_invoice();

create function invoice_name(value text) returns text
language sql immutable
return lower(translate(regexp_replace(btrim(value), '\s+', ' ', 'g'), U&'\2010\2011\2012\2013\2014\2015\2212', '-------'));

create function invoice_email_target(evidence invoice_email)
returns table (deal_id uuid, payment_id uuid)
language sql stable as $$
	with matched_deal as (
		select (array_agg(d.id))[1] as id from deal d
		where invoice_name(d.name) = invoice_name(evidence.deal_name)
			and (evidence.client_name is not null or evidence.property_address is not null)
			and (evidence.client_name is null or exists (
				select from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'client' and invoice_name(p.name) = invoice_name(evidence.client_name)))
			and (evidence.property_address is null or exists (
				select from deal_property dp join property p on p.id = dp.property_id
				where dp.deal_id = d.id and invoice_name(p.address) = invoice_name(evidence.property_address)))
		having count(*) = 1
	)
	select d.id, (array_agg(p.id))[1] from matched_deal d
	join commission_payment p on p.deal_id = d.id
	where (p.invoiced_on is null or p.invoiced_on = evidence.email_date)
		and exists (select from invoice_mailbox where address = evidence.sender)
		and evidence.occurred_at <= clock_timestamp() and evidence.email_date <= current_date
		and exists (select from deal_phase_change ph where ph.deal_id = d.id)
	group by d.id having count(*) = 1
$$;

create or replace function payment_receipt_email_target(evidence payment_receipt_email)
returns table (deal_id uuid, payment_id uuid)
language sql stable as $$
	with eligible_receipt as (
		select invoice_name(evidence.deal_or_client_name) as name
		where exists (select from payment_receipt_mailbox where address = evidence.sender)
			and evidence.occurred_at <= clock_timestamp() and evidence.email_date <= current_date
	),
	deal_candidates as (
		select d.id, rank() over (order by (invoice_name(d.name) = e.name) desc) as priority
		from eligible_receipt e cross join deal d
		where invoice_name(d.name) = e.name
			or right(invoice_name(d.name), length(e.name) + 3) = ' - ' || e.name
			or exists (
				select from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'client' and invoice_name(p.name) = e.name)
	),
	matched_deal as (
		select (array_agg(id))[1] as id from deal_candidates where priority = 1 having count(*) = 1
	)
	select d.id, (array_agg(p.id))[1] from matched_deal d
	join commission_payment p on p.deal_id = d.id
	where p.invoiced_on is not null and p.invoiced_on <= evidence.email_date
		and p.amount = evidence.amount
		and (p.received_on is null or p.received_on = evidence.email_date)
	group by d.id having count(*) = 1
	union all
	select d.id, null::uuid from matched_deal d
	where not exists (select from commission_payment p where p.deal_id = d.id)
		and exists (select from deal_invoiced di where di.deal_id = d.id and di.invoiced_on <= evidence.email_date)
$$;

create function invoice_email_transition() returns trigger
language plpgsql as $$
declare
	latest deal_phase_change;
	payment commission_payment;
	acting_job text := nullif(current_setting('engine.job', true), '');
	direct_user boolean := nullif(current_setting('engine.user_id', true), '') is not null
		and acting_job is null;
begin
	if old.status in ('undone', 'attached') and new.status = old.status and new.deal_id = old.deal_id
		and new.payment_id is null and old.payment_id is not null and (old.status = 'undone'
			or exists (select from invoice_email where id = old.application_id and status = 'undone')) then
		return new;
	end if;
	if old.status <> 'captured' and (new.deal_id, new.payment_id) is distinct from (old.deal_id, old.payment_id) then
		raise exception 'an applied invoice keeps its target' using errcode = 'check_violation', constraint = 'invoice_email_keeps_target';
	end if;
	if old.status = 'captured' and new.status = 'captured' then return new; end if;
	if not (old.status = 'captured' and new.status = 'applied' or old.status = 'applied' and new.status = 'undone' and direct_user) then
		raise exception 'an invoice applies once and only a user undoes it' using errcode = 'check_violation', constraint = 'invoice_email_status_moves';
	end if;
	if new.status = 'applied' and not direct_user and acting_job is distinct from 'lead_stage' then
		raise exception 'only the lead stages job applies invoices automatically'
			using errcode = 'check_violation', constraint = 'invoice_email_apply_job';
	end if;
	-- FOR UPDATE conflicts with the phase foreign key's KEY SHARE, so every phase writer takes turns with undo.
	perform from deal where id = new.deal_id for update;
	select * into latest from deal_phase_change where deal_id = new.deal_id order by happened_at desc limit 1;
	select * into payment from commission_payment where id = new.payment_id for update;
	if new.status = 'applied' then
		if new.deal_id is null then
			raise exception 'an invoice needs its payment' using errcode = 'check_violation', constraint = 'invoice_email_needs_payment';
		end if;
		if latest.happened_at is null then
			raise exception 'an invoice needs the previous phase for undo' using errcode = 'check_violation', constraint = 'invoice_email_needs_prior_phase';
		end if;
		if not direct_user and not exists (
			select from invoice_email_target(new) target
			where target.deal_id = new.deal_id and target.payment_id = new.payment_id
		) then
			raise exception 'a doubtful invoice waits for a user' using errcode = 'check_violation', constraint = 'invoice_email_needs_user';
		end if;
		select id into new.application_id from invoice_email
		where deal_id = new.deal_id and payment_id = new.payment_id and email_date = new.email_date
			and status in ('applied', 'undone');
		if found then
			new.status := 'attached';
			return new;
		end if;
		new.prior_phase_at := latest.happened_at;
		new.prior_invoiced_on := payment.invoiced_on;
		new.applied_phase_at := greatest(clock_timestamp(), latest.happened_at + interval '1 microsecond');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values (new.deal_id, new.applied_phase_at, 'closed', 'Invoice received');
		update commission_payment set invoiced_on = new.email_date where id = new.payment_id;
		select max(id) into new.payment_change_id from change where table_name = 'commission_payment'
			and record = jsonb_build_object('id', new.payment_id) and (new_value ? 'invoiced_on');
	else
		if payment.received_on is not null then
			raise exception 'a received payment prevents undo' using errcode = 'check_violation', constraint = 'invoice_email_undo_unpaid';
		end if;
		if latest.happened_at is distinct from old.applied_phase_at
			or old.payment_change_id is distinct from (select max(id) from change where table_name = 'commission_payment'
				and record = jsonb_build_object('id', new.payment_id) and new_value ? 'invoiced_on') then
			raise exception 'newer work prevents undo' using errcode = 'check_violation', constraint = 'invoice_email_undo_current';
		end if;
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		-- A copied Invoiced snapshot can supersede the last recorded phase at that instant.
		select prior.deal_id, greatest(clock_timestamp(), latest.happened_at + interval '1 microsecond'),
			coalesce(imported.phase, prior.phase), 'Invoice close undone'
		from deal_phase_change prior
		left join imported_deal_board imported on imported.deal_id = prior.deal_id and imported.phase_at = prior.happened_at
			and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		where prior.deal_id = old.deal_id and prior.happened_at = old.prior_phase_at;
		update commission_payment set invoiced_on = old.prior_invoiced_on where id = old.payment_id;
	end if;
	return new;
end $$;

create trigger invoice_email_transition before update on invoice_email
	for each row execute function invoice_email_transition();

create function confirm_lead_client_link() returns trigger
language plpgsql as $$
declare
	survivor uuid;
begin
	if tg_op = 'DELETE' and old.lead_client_id is null then return old; end if;
	if tg_op <> 'DELETE' and new.lead_client_id is null and old.lead_client_id is null then return new; end if;
	select survivor_id into survivor from merged_party
	where id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now();
	if tg_op = 'DELETE' then
		update party_role set lead_client_id = old.lead_client_id
		where party_id = survivor and role = 'lead' and lead_client_id is null
			and old.role = 'lead' and old.lead_client_id <> survivor;
		return old;
	end if;
	if survivor is not null then
		if new.lead_client_id = new.party_id then new.lead_client_id := null; end if;
		return new;
	end if;
	if new.lead_client_id is not distinct from old.lead_client_id then return new; end if;
	if tg_op <> 'UPDATE' or old.lead_client_id is not null
		or new.changed_by_job is not null or not exists (
			select from app_user where id = new.changed_by_user_id and is_account_partner) then
		raise exception 'a partner can confirm an unlinked lead once'
			using errcode = 'check_violation', constraint = 'lead_client_link_confirmation';
	end if;
	if not exists (
		select from party lead join party target on target.id = new.lead_client_id
		where lead.id = new.party_id and lower(btrim(lead.name)) = lower(btrim(target.name))
	) then
		raise exception 'a lead can link only to a same-name client'
			using errcode = 'check_violation', constraint = 'lead_client_link_suggested';
	end if;
	return new;
end $$;

-- This runs after stamp_change, so it can check the database-written actor.
create trigger validate_lead_client_link before insert or update of lead_client_id, party_id or delete on party_role
	for each row execute function confirm_lead_client_link();

-- Everything that points at the duplicate moves to the survivor, and the duplicate is removed (decision 39).
-- It runs with the owner's rights, because it also moves history the engine never rewrites, such as rounds and outside ids.
create function merge_party(duplicate uuid, survivor uuid) returns void
language plpgsql security definer as $$
declare
	pointer record;
	duplicate_npi text;
	duplicate_how_found text;
	duplicate_how_found_detail text;
	duplicate_referred_by_party_id uuid;
	duplicate_source_wins boolean;
	review_conflict_constraint text;
begin
	-- Held, so until this merge ends nothing new points at either record and another merge of either waits.
	perform from party where id in (duplicate, survivor) for update;
	if (select count(*) <> 2 or count(distinct kind) <> 1 from party where id in (duplicate, survivor)) then
		raise exception 'a merge joins two different records of one kind, neither merged away'
			using errcode = 'check_violation', constraint = 'merge_party_two_of_a_kind';
	end if;
	if exists (select from app_user where id = duplicate) then
		raise exception 'a user is never merged away, because their changes name them'
			using errcode = 'check_violation', constraint = 'merge_party_keeps_users';
	end if;
	if (select count(npi) = 2 from party where id in (duplicate, survivor)) then
		raise exception 'two NPIs are two people or organizations, so they are not merged'
			using errcode = 'check_violation', constraint = 'merge_party_one_npi';
	end if;
	-- First, so change history tells every move below as this merge's.
	perform set_config('engine.merge', duplicate::text, true);
	insert into merged_party (id, survivor_id) values (duplicate, survivor);

	-- Conflicting client or account profiles need a user to settle their dated history first.
	if exists (select from client d join client s on s.party_id = survivor where d.party_id = duplicate)
		or exists (select from national_account d join national_account s on s.party_id = survivor where d.party_id = duplicate) then
		raise exception 'settle both client or national account profiles before merging'
			using errcode = 'check_violation', constraint = 'merge_party_client_profiles';
	end if;
	if exists (select from client_vertical d join client_vertical s on s.party_id = survivor
		where d.party_id = duplicate and (d.vertical <> s.vertical or d.subtype <> s.subtype)) then
		raise exception 'settle the different client practice types or subtypes before merging'
			using errcode = 'check_violation', constraint = 'merge_party_client_verticals';
	end if;

	update client set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'client');
	update national_account set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'national_account');

	delete from proposal d using proposal s
	where d.party_id = duplicate and s.party_id = survivor
		and (s.activity_id, s.kind, s.deal_id, s.property_id, s.from_phase, s.to_phase, s.from_stage, s.to_stage,
			s.what, s.owner_party_id, s.due_on, s.how_found) is not distinct from
			(d.activity_id, d.kind, d.deal_id, d.property_id, d.from_phase, d.to_phase, d.from_stage, d.to_stage,
			d.what, d.owner_party_id, d.due_on, d.how_found);
	delete from lead_stage_move d using lead_stage_move s
	where d.party_id = duplicate and s.party_id = survivor and s.from_stage = d.from_stage
		and s.to_stage = d.to_stage and s.activity_id = d.activity_id;
	-- A link between the two says nothing once they are one. Of two current links that become one, the survivor's
	-- stays; ended links are history and both stay.
	delete from party_link where duplicate in (party_id, other_party_id) and survivor in (party_id, other_party_id);
	delete from party_link d using party_link s
	where duplicate in (d.party_id, d.other_party_id) and survivor in (s.party_id, s.other_party_id)
		and s.kind = d.kind
		and s.ended_on is null and d.ended_on is null
		and case d.party_id when duplicate then d.other_party_id else d.party_id end
			= case s.party_id when survivor then s.other_party_id else s.party_id end
		and (d.kind = 'knows' or (d.party_id = duplicate) = (s.party_id = survivor));

	delete from lead_contact_draft where party_id = duplicate
		and exists (select from lead_contact_draft where party_id = survivor);

	-- Moved first, because the duplicate's vendor role is removed next when the survivor holds one.
	update introduction set vendor_id = survivor
	where vendor_id = duplicate and exists (select from party_role where party_id = survivor and role = vendor_role);
	update space_need set vendor_id = survivor
	where vendor_id = duplicate and exists (select from party_role where party_id = survivor and role = vendor_role);
	-- Where both hold the same link, the survivor's row stays, and so does its primary email and phone.
	-- Its stage, level and owner stay too, and the duplicate's fill any it lacks. A target on either holds.
	-- The stricter ruling stays with its reason, so a merge never puts an avoided vendor back in play.
	update party_role s set stage = coalesce(s.stage, d.stage),
		relationship_level = coalesce(s.relationship_level, d.relationship_level),
		offers = coalesce(s.offers, d.offers), seeking = coalesce(s.seeking, d.seeking),
		relationship_origin = coalesce(s.relationship_origin, d.relationship_origin),
		rivalry_note = coalesce(s.rivalry_note, d.rivalry_note),
		refers_business = coalesce(s.refers_business, d.refers_business),
		(disposition, disposition_reason) = (
			select ruling, reason
			from (values (s.disposition, s.disposition_reason, 1), (d.disposition, d.disposition_reason, 2)) r (ruling, reason, side)
			order by array_position(array['parked', 'avoid'], ruling) desc nulls last, side limit 1),
		is_target = (s.is_target or d.is_target) and coalesce(s.disposition, '') <> 'avoid'
			and coalesce(d.disposition, '') <> 'avoid',
		owner_user_id = coalesce(s.owner_user_id, d.owner_user_id),
		needs_attention = s.needs_attention or d.needs_attention,
		lane = coalesce(s.lane, d.lane), segment = coalesce(s.segment, d.segment),
		lease_estimate_source = case when s.estimated_lease_on is null then d.lease_estimate_source else s.lease_estimate_source end,
		lease_estimate_confidence = case when s.estimated_lease_on is null then d.lease_estimate_confidence else s.lease_estimate_confidence end,
		estimated_lease_on = coalesce(s.estimated_lease_on, d.estimated_lease_on)
	from party_role d where s.party_id = survivor and d.party_id = duplicate and d.role = s.role;
	update client_vertical s set subtype = d.subtype from client_vertical d
	where s.party_id = survivor and d.party_id = duplicate and s.subtype is null and d.subtype is not null;
	delete from client_vertical d using client_vertical s
	where d.party_id = duplicate and s.party_id = survivor;
	update client_vertical set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'client');
	update client_research set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'client');
	delete from vendor_vertical d using vendor_vertical s
	where d.party_id = duplicate and s.party_id = survivor and d.vertical = s.vertical;
	update vendor_vertical set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'vendor');
	delete from vendor_loan_program d using vendor_loan_program s
	where d.party_id = duplicate and s.party_id = survivor and d.loan_program = s.loan_program;
	update vendor_loan_program set party_id = survivor where party_id = duplicate
		and exists (select from party_role where party_id = survivor and role = 'vendor');
	-- Move private Doc work before removing duplicate roles. The exact-chat key refuses conflicts.
	set constraints doc_skill_session_lead, doc_skill_session_vendor,
		home_update_lead, home_update_vendor, home_update_doc_child deferred;
	update doc_skill_session set lead_id = survivor where lead_id = duplicate;
	update doc_skill_session set vendor_id = survivor where vendor_id = duplicate;
	update home_update set lead_id = survivor where lead_id = duplicate;
	update home_update set vendor_id = survivor where vendor_id = duplicate;
	delete from party_role d using party_role s
	where d.party_id = duplicate and s.party_id = survivor and s.role = d.role;
	-- A primary on a shared address or number stays primary when the survivor has none.
	update party_email s set is_primary = true from party_email d
	where s.party_id = survivor and d.party_id = duplicate and d.address = s.address and d.is_primary
		and not exists (select from party_email where party_id = survivor and is_primary);
	delete from party_email d using party_email s
	where d.party_id = duplicate and s.party_id = survivor and s.address = d.address;
	update party_email set is_primary = false
	where party_id = duplicate and exists (select from party_email where party_id = survivor and is_primary);
	update party_phone s set is_primary = true from party_phone d
	where s.party_id = survivor and d.party_id = duplicate and d.number = s.number
		and d.extension is not distinct from s.extension and d.is_primary
		and not exists (select from party_phone where party_id = survivor and is_primary);
	delete from party_phone d using party_phone s
	where d.party_id = duplicate and s.party_id = survivor and s.number = d.number
		and s.extension is not distinct from d.extension;
	update party_phone set is_primary = false
	where party_id = duplicate and exists (select from party_phone where party_id = survivor and is_primary);
	update do_not_contact s set until_date = d.until_date, reason = d.reason
	from do_not_contact d where s.party_id = survivor and d.party_id = duplicate
		and s.until_date is not null and (d.until_date is null or d.until_date > s.until_date);
	delete from do_not_contact
	where party_id = duplicate and exists (select from do_not_contact where party_id = survivor);
	delete from party_specialty d using party_specialty s
	where d.person_id = duplicate and s.person_id = survivor and s.specialty = d.specialty;
	delete from party_company d using party_company s
	where s.started_on is not distinct from d.started_on and (
		d.person_id = duplicate and s.person_id = survivor and s.company_id = d.company_id
		or d.company_id = duplicate and s.company_id = survivor and s.person_id = d.person_id);
	update offer o set from_party_id = survivor from deal_party s
	where o.from_party_id = duplicate and s.deal_id = o.deal_id and s.party_id = survivor and s.role = o.from_role;
	delete from deal_party d using deal_party s
	where d.party_id = duplicate and s.party_id = survivor and s.deal_id = d.deal_id and s.role = d.role;
	update deal_party set party_id = survivor where party_id = duplicate;
	delete from activity_about d using activity_about s
	where d.party_id = duplicate and s.party_id = survivor and s.activity_id = d.activity_id;
	delete from lead_email_attention where party_id = duplicate
		and exists (select from lead_email_attention where party_id = survivor);
	-- Overlapping memberships share one review: refuse differing evidence, drop duplicate matches, and move duplicate-only reviews.
	-- Lock both parties' memberships for no key update so dates stay fixed while review inserts can still take key-share locks without deadlocking.
	perform from party_territory
	where party_id in (duplicate, survivor)
	order by id
	for no key update;

	for review_attempt in 1..10 loop
		begin
			perform r.party_territory_id
			from party_territory_review r
			join party_territory t on t.id = r.party_territory_id
			where t.party_id in (duplicate, survivor)
			order by r.party_territory_id
			for update of r;

			if exists (
				select from party_territory d
				join party_territory s on s.territory_id = d.territory_id
					and s.started_on is not distinct from d.started_on
				join party_territory_review dr on dr.party_territory_id = d.id
				join party_territory_review sr on sr.party_territory_id = s.id
				where d.party_id = duplicate and s.party_id = survivor
					and (dr.has_office, dr.coverage, dr.source)
						is distinct from (sr.has_office, sr.coverage, sr.source)
			) then
				raise exception 'the territory reviews disagree'
					using errcode = 'check_violation', constraint = 'merge_party_territory_reviews';
			end if;

			delete from party_territory_review dr
			using party_territory d, party_territory s, party_territory_review sr
			where dr.party_territory_id = d.id and sr.party_territory_id = s.id
				and d.party_id = duplicate and s.party_id = survivor
				and s.territory_id = d.territory_id
				and s.started_on is not distinct from d.started_on
				and (dr.has_office, dr.coverage, dr.source)
					is not distinct from (sr.has_office, sr.coverage, sr.source);

			update party_territory_review r set party_territory_id = s.id from party_territory d, party_territory s
			where r.party_territory_id = d.id and d.party_id = duplicate and s.party_id = survivor and s.territory_id = d.territory_id
				and s.started_on is not distinct from d.started_on;

			delete from party_territory d using party_territory s
			where d.party_id = duplicate and s.party_id = survivor and s.territory_id = d.territory_id
				and s.started_on is not distinct from d.started_on;

			exit;
		exception
			when unique_violation or foreign_key_violation then
				get stacked diagnostics review_conflict_constraint = constraint_name;
				if review_attempt = 10 or review_conflict_constraint not in (
					'party_territory_review_pkey',
					'party_territory_review_party_territory_id_fkey'
				) then
					raise;
				end if;
		end;
	end loop;
	delete from building_ownership d using building_ownership s
	where d.party_id = duplicate and s.party_id = survivor and s.property_id = d.property_id
		and s.kind = d.kind and s.started_on is not distinct from d.started_on;
	delete from party_document d using party_document s
	where d.party_id = duplicate and s.party_id = survivor and s.document_id = d.document_id;

	-- Profiles cascade with their roles before their direct party keys move.
	update party_role set party_id = survivor where party_id = duplicate;

	-- Repointing this link would make the survivor refer itself.
	update party set referred_by_party_id = null where id = survivor and referred_by_party_id = duplicate;

	-- Read from the catalog, so a table added later moves too. A unique key the merge would repeat refuses it here.
	for pointer in
		select c.conrelid::regclass as tbl, a.attname as col
		from pg_constraint c
		join pg_attribute target on target.attrelid = c.confrelid and target.attname = 'id'
		join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[array_position(c.confkey, target.attnum)]
		where c.contype = 'f' and c.confrelid = 'party'::regclass
	loop
		execute format('update %s set %I = $1 where %I = $2', pointer.tbl, pointer.col, pointer.col)
		using survivor, duplicate;
	end loop;

	set constraints doc_skill_session_lead, doc_skill_session_vendor,
		home_update_lead, home_update_vendor, home_update_doc_child immediate;

	delete from party where id = duplicate returning npi, how_found, how_found_detail, referred_by_party_id
		into duplicate_npi, duplicate_how_found, duplicate_how_found_detail, duplicate_referred_by_party_id;
	-- A recorded source beats not recorded, as in the copy.
	select how_found is null or how_found = 'not_recorded' and coalesce(duplicate_how_found, 'not_recorded') <> 'not_recorded'
		into duplicate_source_wins from party where id = survivor;
	update party set npi = coalesce(npi, duplicate_npi),
		how_found_detail = case when duplicate_source_wins then duplicate_how_found_detail
			else coalesce(how_found_detail, case when how_found = duplicate_how_found then duplicate_how_found_detail end) end,
		how_found = case when duplicate_source_wins then duplicate_how_found else how_found end,
		referred_by_party_id = case
			when (case when duplicate_source_wins then duplicate_how_found else how_found end) = 'referral'
			then coalesce(referred_by_party_id, nullif(duplicate_referred_by_party_id, survivor))
		end
	where id = survivor;
	perform set_config('engine.merge', '', true);
end $$;
revoke execute on function merge_party(uuid, uuid) from public;

-- Pinned, with pg_temp last, so a caller's own tables cannot stand in for these.
do $$ begin
	execute format('alter function merge_party set search_path = %I, pg_temp', current_schema());
end $$;

-- Change history: one row per insert, update or delete of a stamped row, stamped with who made it and when.
create table change (
	id bigint generated always as identity primary key,
	table_name text not null,
	-- The row's primary key, or the whole row where its table has none.
	record jsonb not null,
	action text not null check (action in ('insert', 'update', 'delete', 'erase')),
	-- An insert has the whole new row and a delete the whole old one. An update has only the fields it changed.
	old_value jsonb,
	new_value jsonb,
	-- The duplicate whose merge made this change.
	merge_of uuid references merged_party
);

create index change_record on change (table_name, record);

alter table invoice_email add foreign key (payment_change_id) references change;
create index change_payment_invoice_date on change (record, id desc)
	where table_name = 'commission_payment' and new_value ? 'invoiced_on';

-- The owner's rights, so the engine's login writes history only by changing a row.
create function record_change() returns trigger
language plpgsql security definer as $$
declare
	stamp constant text[] := array['changed_by_user_id', 'changed_by_job', 'changed_for_user_id', 'changed_at'];
	hidden text[] := case when tg_table_name = 'deal_client_website' then stamp || array['password_hash'] else stamp end;
	was jsonb := to_jsonb(old) - hidden;
	became jsonb := to_jsonb(new) - hidden;
	whole jsonb := coalesce(was, became);
	row_key jsonb := coalesce((select jsonb_object_agg(k, whole -> k) from unnest(tg_argv) k), whole);
begin
	if tg_op = 'UPDATE' then
		select jsonb_object_agg(field, value), jsonb_object_agg(field, became -> field) into was, became
		from jsonb_each(was) as fields (field, value) where value is distinct from became -> field;
		-- A statement that changes nothing leaves no history.
		if was is null then
			return null;
		end if;
		if tg_table_name = 'weekly_review' then
			was := was || jsonb_build_object('week_of', whole -> 'week_of');
			became := became || jsonb_build_object('week_of', whole -> 'week_of');
		end if;
	end if;
	insert into change (table_name, record, action, old_value, new_value, merge_of)
	values (tg_table_name, row_key, lower(tg_op), was, became, (
		-- Only a merge saved in this transaction, so a setting alone cannot pass a change off as a merge's.
		select id from merged_party where id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()
	));
	return null;
end $$;
-- Only the owner can attach this trigger to a table.
revoke execute on function record_change() from public;

-- Each of these rows says which user or job last changed it and when, set by the database, never by the statement.
-- The check holds the owner's load of old rows too, which turns the trigger off.
do $$
declare
	stamped text;
begin
	foreach stamped in array array['role', 'stage', 'phase', 'deal_kind', 'typical_length', 'deal_reason', 'how_found', 'lead_lane', 'candidate', 'lead_contact_draft', 'party', 'party_email', 'party_phone', 'party_role', 'vendor_vertical', 'vendor_loan_program', 'party_company',
		'do_not_contact', 'specialty', 'party_specialty', 'outside_id', 'property', 'market', 'market_county', 'market_city', 'territory',
		'territory_piece', 'party_territory', 'party_territory_review', 'deal', 'deal_plan_date', 'introduction', 'party_link', 'deal_phase_change', 'deal_property', 'deal_party', 'deal_client_website', 'imported_deal_party', 'imported_deal_owner', 'imported_deal_invoiced', 'imported_deal_board', 'activity', 'tour_plan', 'tour_stop',
		'calendar_agenda', 'calendar_review_dismissal', 'activity_about', 'proposal', 'reply_draft', 'reply_draft_document', 'lead_stage_move', 'next_step', 'user_preference', 'home_mark', 'home_update', 'document_kind', 'document', 'document_extraction', 'email', 'email_recipient', 'email_mailbox', 'offer', 'offer_document', 'claim_type', 'offer_claim', 'lease', 'lease_version', 'lease_option', 'critical_date', 'social_account', 'idea',
		'design_template', 'post', 'post_text', 'post_media', 'post_review', 'measurement', 'weekly_review',
		'party_document', 'email_document', 'client_vertical', 'client_research', 'client_research_fact',
		'lease_suite', 'suite', 'space_need', 'building_ownership', 'merged_party', 'change', 'client_type', 'client', 'national_account', 'client_brand', 'national_account_owner',
		'invoice_email', 'invoice_mailbox', 'payment_receipt_email', 'payment_receipt_mailbox',
		'commission', 'commission_payment', 'commission_share', 'commission_tier', 'brokerage_split_tier'] loop
		-- A table declares these columns itself where production's later columns follow them.
		execute format('alter table %1$I add column if not exists changed_by_user_id uuid references app_user %2$s,
				add column if not exists changed_by_job text references job,
				add column if not exists changed_for_user_id uuid references app_user,
				add column if not exists changed_at timestamptz not null,
				add constraint %3$I check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
					and (changed_by_job is not null or changed_for_user_id is null));
			create trigger stamp_change before %4$s on %1$I
				for each row execute function stamp_change()',
			-- A new user's own person row, and its history, name them before their user row exists.
			stamped, case when stamped in ('party', 'change') then 'deferrable initially deferred' end,
			stamped || '_changed_by_a_user_or_a_job',
			case when stamped = 'change' then 'insert' else 'insert or update' end);
	end loop;
end $$;

-- Added after the stamps, so a fresh build keeps production's column order.
alter table tour_plan add column planned_start_time text check (planned_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
alter table tour_stop add column planned_start_time text check (planned_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
-- Undoing the receipt that created an installment removes the installment.
alter table payment_receipt_email add column created_payment boolean not null default false
	constraint payment_receipt_email_created_payment_applied check (not created_payment or status in ('applied', 'undone'));

alter table commission add agent_share numeric(6, 5) check (agent_share > 0 and agent_share <= 1);
alter table commission add column if not exists fee_rate numeric(6, 5) check (fee_rate > 0 and fee_rate <= 1);
alter table commission add column if not exists closed_closing_share numeric(6, 5) check (closed_closing_share between 0.5 and 1);
alter table commission add column if not exists closed_agent_share numeric(6, 5) check (closed_agent_share > 0 and closed_agent_share <= 1);

-- Settings and projected splits must count the same closures, including invoiced imports.
create view commission_closed_deal as
	select d.id as deal_id, d.owner_user_id, coalesce(m.gross, 0) as gross,
	row_number() over (partition by d.owner_user_id
		order by coalesce(imported.closed_on::timestamp at time zone 'America/Chicago', closure.happened_at), d.id) as number
	from deal d
	left join commission m on m.deal_id = d.id
	left join imported_deal_board imported on imported.deal_id = d.id
		and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		and not exists (
			select from deal_phase_change where deal_id = d.id and phase not in ('closed', 'invoiced')
				and happened_at > coalesce(imported.phase_at, '-infinity')
		)
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase <> 'closed'
		order by happened_at desc limit 1
	) last_nonclosed on true
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase = 'closed'
			and (last_nonclosed.happened_at is null or happened_at > last_nonclosed.happened_at)
		order by happened_at limit 1
	) closure on true
	where imported.closed_on is not null or closure.happened_at is not null;

create view commission_split as
with closed as (
	select *, coalesce(sum(gross) over (partition by owner_user_id order by number
		rows between unbounded preceding and 1 preceding), 0) as prior_volume
	from commission_closed_deal
),
volume as (
	select owner_user_id, count(*) as closed_count, sum(gross) as total
	from closed group by owner_user_id
),
rates as (
	select m.deal_id, d.owner_user_id, ladder.partner_user_id, b.brokerage_party_id,
		coalesce(
			m.closing_share,
			case when closed.deal_id is not null then m.closed_closing_share else ladder.closing_share end
		) as closing_share,
		case when b.brokerage_party_id is null then 1
			else coalesce(
				m.agent_share,
				case when closed.deal_id is not null then m.closed_agent_share else b.agent_share end
			)
		end as agent_share,
		coalesce((select sum(share) from commission_share where deal_id = m.deal_id), 0) as outside
	from commission m
	join deal d on d.id = m.deal_id
	left join closed on closed.deal_id = m.deal_id
	left join volume v on v.owner_user_id = d.owner_user_id
	join lateral (
		select partner_user_id, closing_share from commission_tier
		where user_id = d.owner_user_id and from_deal <= coalesce(closed.number, v.closed_count + 1, 1)
		order by from_deal desc limit 1
	) ladder on true
	left join lateral (
		select brokerage_party_id, agent_share from brokerage_split_tier
		where user_id = d.owner_user_id and from_volume <= coalesce(closed.prior_volume, v.total, 0)
		order by from_volume desc limit 1
	) b on true
),
users as (
	select *, case when outside <= closing_share then closing_share - outside end as remainder,
		case when outside <= closing_share then 1 - closing_share end as partner_share
	from rates
),
parts as (
	select s.deal_id, s.party_id, s.kind, s.share, 0 as part, s.id
	from commission_share s join users u on u.deal_id = s.deal_id
	union all
	select deal_id, owner_user_id, 'closing_user', remainder * agent_share, 1, null from users
	union all
	select deal_id, partner_user_id, 'partner', partner_share, 2, null from users
	union all
	select deal_id, brokerage_party_id, 'closing_brokerage', remainder * (1 - agent_share), 3, null
	from users where brokerage_party_id is not null
),
running as (
	select p.*, coalesce(m.gross, m.expected) as basis,
		sum(p.share) over (partition by p.deal_id order by p.part, p.id) as cumulative
	from parts p join commission m using (deal_id)
)
-- Each part gets the cents it adds to the running total.
select deal_id, party_id, kind, share,
	round(basis * cumulative, 2) - round(basis * (cumulative - share), 2) as amount
from running;

-- Serialize frozen-rate writes before locking any commission row so concurrent closes and
-- gross corrections cannot deadlock or freeze against a stale prior-volume snapshot.
create function lock_commission_closed_shares() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
	return null;
end $$;
revoke execute on function lock_commission_closed_shares() from public;

-- Freeze ladder rates when a deal closes (or when its commission row is created while closed),
-- clear them when it reopens, and recompute later closed deals' brokerage share when an earlier
-- closed deal's recorded gross is entered, corrected or removed.
create function sync_commission_closed_shares() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
	closed_owner uuid;
	closed_number bigint;
	current_closing numeric(6, 5);
	current_agent numeric(6, 5);
	prior_vol numeric;
begin
	if tg_table_name = 'commission' then
		select owner_user_id, number into closed_owner, closed_number
		from commission_closed_deal where deal_id = target;
		if closed_owner is null then
			return null;
		end if;
		if tg_op = 'INSERT' then
			select coalesce(sum(gross), 0) into prior_vol
			from commission_closed_deal
			where owner_user_id = closed_owner and number < closed_number;
			update commission m
			set closed_closing_share = coalesce(m.closed_closing_share, frozen.closing_share),
				closed_agent_share = coalesce(m.closed_agent_share, frozen.agent_share)
			from (
				select
					(select closing_share from commission_tier
					 where user_id = closed_owner and from_deal <= closed_number
					 order by from_deal desc limit 1) as closing_share,
					(select agent_share from brokerage_split_tier
					 where user_id = closed_owner and from_volume <= prior_vol
					 order by from_volume desc limit 1) as agent_share
			) frozen
			where m.deal_id = target
				and (m.closed_closing_share is distinct from coalesce(m.closed_closing_share, frozen.closing_share)
					or m.closed_agent_share is distinct from coalesce(m.closed_agent_share, frozen.agent_share));
		end if;
		if (tg_op = 'INSERT' and new.gross is not null)
			or (tg_op = 'UPDATE' and old.gross is distinct from new.gross)
			or (tg_op = 'DELETE' and old.gross is not null) then
			with closed as (
				select deal_id, owner_user_id, number,
					coalesce(sum(gross) over (partition by owner_user_id order by number
						rows between unbounded preceding and 1 preceding), 0) as prior_volume
				from commission_closed_deal
				where owner_user_id = closed_owner
			),
			recomputed as (
				select c.deal_id, b.agent_share
				from closed c
				left join lateral (
					select agent_share from brokerage_split_tier
					where user_id = c.owner_user_id and from_volume <= c.prior_volume
					order by from_volume desc limit 1
				) b on true
				where c.number > closed_number
			)
			update commission m
			set closed_agent_share = r.agent_share
			from recomputed r
			where m.deal_id = r.deal_id
				and m.closed_agent_share is distinct from r.agent_share;
		end if;
		return null;
	end if;

	select closed_closing_share, closed_agent_share into current_closing, current_agent
	from commission where deal_id = target;
	if not found then
		return null;
	end if;
	select owner_user_id, number into closed_owner, closed_number
	from commission_closed_deal where deal_id = target;
	if closed_owner is null then
		if current_closing is null and current_agent is null then
			return null;
		end if;
		perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
		update commission
		set closed_closing_share = null, closed_agent_share = null
		where deal_id = target
			and (closed_closing_share is not null or closed_agent_share is not null);
		return null;
	end if;
	if current_closing is not null then
		return null;
	end if;
	perform pg_advisory_xact_lock(hashtextextended('commission_closed_shares', 0));
	-- Re-read closed position after taking the lock so a concurrent gross update is visible.
	select owner_user_id, number into closed_owner, closed_number
	from commission_closed_deal where deal_id = target;
	if closed_owner is null then
		return null;
	end if;
	select coalesce(sum(gross), 0) into prior_vol
	from commission_closed_deal
	where owner_user_id = closed_owner and number < closed_number;
	update commission m
	set closed_closing_share = coalesce(m.closed_closing_share, frozen.closing_share),
		closed_agent_share = coalesce(m.closed_agent_share, frozen.agent_share)
	from (
		select
			(select closing_share from commission_tier
			 where user_id = closed_owner and from_deal <= closed_number
			 order by from_deal desc limit 1) as closing_share,
			(select agent_share from brokerage_split_tier
			 where user_id = closed_owner and from_volume <= prior_vol
			 order by from_volume desc limit 1) as agent_share
	) frozen
	where m.deal_id = target
		and (m.closed_closing_share is distinct from coalesce(m.closed_closing_share, frozen.closing_share)
			or m.closed_agent_share is distinct from coalesce(m.closed_agent_share, frozen.agent_share));
	return null;
end $$;
revoke execute on function sync_commission_closed_shares() from public;

create function commission_closed_shares_when_closed() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
begin
	if exists (
		select from commission m
		where m.deal_id = target
			and (m.closed_closing_share is not null or m.closed_agent_share is not null)
			and not exists (select from commission_closed_deal c where c.deal_id = m.deal_id)
	) then
		raise exception 'frozen commission shares belong only to a closed deal'
			using errcode = 'check_violation', constraint = 'commission_closed_shares_when_closed';
	end if;
	return null;
end $$;
revoke execute on function commission_closed_shares_when_closed() from public;

create trigger commission_closed_shares_lock before insert or update or delete on commission
	for each statement execute function lock_commission_closed_shares();
create trigger commission_closed_shares_sync after insert or update of gross or delete on commission
	for each row execute function sync_commission_closed_shares();
create trigger commission_closed_shares_sync after insert or update or delete on deal_phase_change
	for each row execute function sync_commission_closed_shares();
create trigger commission_closed_shares_sync after insert or update or delete on imported_deal_board
	for each row execute function sync_commission_closed_shares();
create constraint trigger commission_closed_shares_when_closed after insert or update of closed_closing_share, closed_agent_share on commission
	for each row execute function commission_closed_shares_when_closed();
create constraint trigger commission_closed_shares_when_closed after insert or update or delete on deal_phase_change
	for each row execute function commission_closed_shares_when_closed();
create constraint trigger commission_closed_shares_when_closed after insert or update or delete on imported_deal_board
	for each row execute function commission_closed_shares_when_closed();

alter table social_account
	add column x_owned_by_partner boolean generated always as (case when platform = 'x' then true end) stored,
	add constraint social_account_x_personal foreign key (owner_party_id, x_owned_by_partner)
		references app_user (id, is_account_partner);

alter table post
	add column x_reply_to text constraint post_x_reply_to_check check (x_reply_to ~ '^[0-9]{1,19}$'),
	add constraint post_reply_only_on_x check (x_reply_to is null or platform = 'x');

do $$
declare
	acting_job text := coalesce(current_setting('engine.job', true), '');
	acting_user text := coalesce(current_setting('engine.user_id', true), '');
begin
	perform set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
	insert into how_found (slug, label) values ('marketing_post', 'Marketing post') on conflict do nothing;
	perform set_config('engine.job', acting_job, true), set_config('engine.user_id', acting_user, true);
end $$;

alter table deal_phase_change add column source_event_id uuid;
create unique index deal_phase_change_source_event on deal_phase_change (deal_id, source_event_id)
	where source_event_id is not null;

alter table deal_phase_change add constraint deal_phase_change_call_source check (
	num_nonnulls(call_activity_id, call_move_id) = case when changed_by_job = 'call_capture' then 2 else 0 end);

-- Both partners see every call (docs/decisions.md). The partner who recorded a call still gets its follow-up.
-- Added after the stamps, so a fresh build keeps the column order of a database that had the call read policies.
alter table activity add column call_owner_user_id uuid references app_user;

-- Added after the stamps, so a fresh build keeps the column order of databases upgraded by add-checklist-reminder-door.sql.
alter table home_update add column held_until timestamptz;

-- Named to run after stamp_change, so a new call's recorder comes from its stamp.
create function keep_call_recorder() returns trigger
language plpgsql set search_path = next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		new.call_owner_user_id := case when new.kind = 'call' then coalesce(new.changed_by_user_id, new.changed_for_user_id) end;
		return new;
	end if;
	if old.kind = 'call' and current_user = 'engine' and new.from_party_id is distinct from old.from_party_id
		and not exists (select from app_user where id = nullif(current_setting('engine.user_id', true), '')::uuid
			and is_account_partner) then
		raise exception 'only a partner can correct a call''s caller' using errcode = 'insufficient_privilege';
	end if;
	new.call_owner_user_id := old.call_owner_user_id;
	return new;
end $$;
create trigger zz_keep_call_recorder before insert or update on activity
	for each row execute function keep_call_recorder();
revoke execute on function keep_call_recorder() from public;

alter table weekly_review
	add reviewer_is_partner boolean generated always as (true) stored,
	add constraint weekly_review_by_a_user check (changed_by_user_id is not null),
	add foreign key (changed_by_user_id, reviewer_is_partner) references app_user (id, is_account_partner);

-- A text edit, an edit's review and a cancel name a user, as its author or the one a job worked for.
alter table post_text add constraint post_text_edit_by_a_user
	check (version = 1 or coalesce(changed_by_user_id, changed_for_user_id) is not null);
alter table post_review add constraint post_review_by_a_user
	check ((outcome = 'no_response') = (coalesce(changed_by_user_id, changed_for_user_id) is null));

-- Every stamped row but history's own records its changes. Pinned like merge_party, because it runs with the owner's rights.
do $$
declare
	recorded regclass;
begin
	execute format('alter function record_change set search_path = %I, pg_temp', current_schema());
	for recorded in
		select t.tgrelid from pg_trigger t join pg_class c on c.oid = t.tgrelid
		where t.tgname = 'stamp_change' and c.relnamespace = current_schema()::regnamespace and c.relname <> 'change'
	loop
		execute format('create trigger record_change after insert or update or delete on %s
				for each row execute function record_change(%s)',
			recorded, (select string_agg(quote_literal(a.attname), ', ')
				from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
				where i.indrelid = recorded and i.indisprimary));
	end loop;
end $$;

-- An erase keeps the original stamps and keys. Its own change names who requested it.
create function erase_change(removed_change_id bigint, fields text[]) returns void
language plpgsql as $$
declare
	removed change;
	source_table regclass;
	still_present boolean;
	erased boolean;
begin
	select * into strict removed from change where id = removed_change_id and action = 'delete';
	select c.oid into strict source_table from pg_class c
	where c.relnamespace = current_schema()::regnamespace and c.relname = removed.table_name and c.relkind = 'r';
	execute format('lock table %s in share row exclusive mode', source_table);
	execute format('select exists (select from %s r where to_jsonb(r) @> $1)', source_table)
		into still_present using removed.record;
	if still_present then
		raise exception 'only a removed record can be erased'
			using errcode = 'check_violation', constraint = 'erase_only_removed';
	end if;
	if coalesce(cardinality(fields), 0) = 0 or exists (
		select from unnest(fields) f where f is null or removed.record ? f or not exists (
			select from pg_attribute a join pg_type t on t.oid = a.atttypid
			where a.attrelid = source_table and a.attname = f and not a.attisdropped
				and t.typcategory = 'S' and f not like 'changed_%'
		)
	) then
		raise exception 'erase names non-key text fields'
			using errcode = 'check_violation', constraint = 'erase_only_text_fields';
	end if;
	update change set old_value = old_value - fields, new_value = new_value - fields
	where table_name = removed.table_name and record = removed.record and action <> 'erase'
		and (old_value ?| fields or new_value ?| fields);
	erased := found;
	update imported_change set source_event = source_event - array['human_quote', 'agent_rationale']
		- case when field = any(fields) then array['old_value', 'new_value'] else '{}'::text[] end,
		erased_fields = array(select distinct f from unnest(erased_fields || fields) f order by f)
	where table_name = removed.table_name and record = removed.record and not erased_fields @> fields;
	if found or erased then
		insert into change (table_name, record, action, new_value)
		values (removed.table_name, removed.record, 'erase', jsonb_build_object('fields', fields));
	end if;
end $$;

do $$ begin
	execute format('alter function erase_change set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function erase_change from public;

-- Select a reading separately for each reported metric, including explicit reasons and missing readings.
create function post_day_7(as_of timestamptz)
returns table (id uuid, social_account_id uuid, idea_id uuid, design_template_id uuid, platform text,
	published_at timestamptz, metric text, value bigint, taken_at timestamptz, not_measured_reason text, source text)
language sql stable
begin atomic
	select p.id, p.social_account_id, p.idea_id, p.design_template_id, p.platform, p.published_at, r.metric,
		m.value, m.taken_at, m.not_measured_reason, m.source
	from post p
	join platform_metric r on r.platform = p.platform and r.reported_since <= p.published_at
	left join lateral (
		select m.value, m.taken_at, m.not_measured_reason, m.source
		from measurement m
		where m.post_id = p.id and m.metric = r.metric
			and m.taken_at <= p.published_at + interval '168 hours'
		order by m.taken_at desc, (m.source = 'entered_by_hand') desc, m.value is null, m.source
		limit 1
	) m on true
	where p.published_at + interval '168 hours' <= as_of;
end;

create function posts_at_day_7(as_of timestamptz) returns jsonb
language sql stable
begin atomic
	with compared as (
		select id, social_account_id, idea_id, design_template_id, published_at,
			sum(value) filter (where metric <> 'views') / max(value) filter (where metric = 'views')
				as engagement_per_view,
			-- The oldest reading used: under 168 shows the post was judged before day 7.
			round(extract(epoch from min(taken_at) - published_at) / 3600, 1) as reading_age_hours
		from post_day_7(as_of)
		where metric in ('views', 'reactions', 'comments', 'shares', 'saves')
		group by id, social_account_id, idea_id, design_template_id, published_at
		-- A reported metric missing or not measured at day 7 leaves the post out; it never counts as zero.
		having count(value) = count(*) and max(value) filter (where metric = 'views') > 0
	),
	ranked as (
		select social_account_id, count(*) as posts,
			jsonb_agg(c order by engagement_per_view desc, id) -> 0 as best,
			jsonb_agg(c order by engagement_per_view, id) -> 0 as worst
		from (
			select id, social_account_id, published_at, idea_id, design_template_id,
				round(engagement_per_view, 4) as engagement_per_view, reading_age_hours
			from compared
		) c
		group by social_account_id
	)
	select jsonb_build_object(
		'accounts', (
			select coalesce(jsonb_agg(to_jsonb(a) - 'x_owned_by_partner' || jsonb_build_object(
				'posts', r.posts, 'best', r.best - 'social_account_id', 'worst', r.worst - 'social_account_id'
			) order by a.platform, a.handle), '[]')
			from social_account a join ranked r on r.social_account_id = a.id
		)
	);
end;

create function marketing_day_7_averages(as_of timestamptz) returns jsonb
language sql stable
begin atomic
	with compared as (
		select id, idea_id, design_template_id, platform,
			sum(value) filter (where metric in ('reactions', 'comments', 'shares', 'saves'))
				/ max(value) filter (where metric = 'views') as engagement_per_view
		from post_day_7(as_of)
		group by id, idea_id, design_template_id, platform
		having count(value) = count(*) and max(value) filter (where metric = 'views') > 0
	), by_platform as (
		select dimension.kind, dimension.id, p.platform, count(*) as posts, sum(engagement_per_view) as engagement
		from compared p
		cross join lateral (values ('ideas', p.idea_id), ('templates', p.design_template_id)) dimension(kind, id)
		where dimension.id is not null
		group by dimension.kind, dimension.id, p.platform
	), averages as (
		select kind, id, sum(posts) as posts, round(sum(engagement) / sum(posts), 4) as engagement_per_view,
			jsonb_object_agg(platform, posts) as platform_post_counts
		from by_platform group by kind, id
	)
	select jsonb_build_object(
		'ideas', coalesce(jsonb_agg(to_jsonb(a) - 'kind' - 'id' || jsonb_build_object('idea_id', id) order by id)
			filter (where kind = 'ideas'), '[]'),
		'templates', coalesce(jsonb_agg(to_jsonb(a) - 'kind' - 'id' || jsonb_build_object('design_template_id', id) order by id)
			filter (where kind = 'templates'), '[]')
	) from averages a;
end;

-- Imported field events retain their source shape instead of claiming complete native snapshots.
create table imported_change (
 id uuid primary key,
 table_name text not null check (table_name in ('party', 'deal', 'party_role', 'client', 'activity', 'proposal')),
 record jsonb not null check (jsonb_typeof(record) = 'object' and record <> '{}'::jsonb),
 erased_fields text[] not null default '{}',
 old_value_absent boolean not null,
 new_value_absent boolean not null,
 field text not null check (field ~ '\S'),
 source_event jsonb not null check (jsonb_typeof(source_event) = 'object'
  and source_event ?& array['id', 'verb', 'cause', 'actor_id']
  and source_event ->> 'id' is not null and (source_event ->> 'id')::uuid = id and source_event ->> 'verb' is not null
  and source_event ->> 'cause' is not null and source_event ->> 'actor_id' is not null),
 changed_by_user_id uuid references app_user,
 changed_by_job text references job,
 changed_for_user_id uuid references app_user,
 changed_at timestamptz not null,
 check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
  and (changed_by_job is not null or changed_for_user_id is null))
);
create index imported_change_record on imported_change (table_name, record);
create index imported_change_changed_at on imported_change (changed_at desc, id desc);
create trigger stamp_imported_change before insert on imported_change
 for each row execute function stamp_change();

create type imported_deal_attachments as (pdf uuid, working uuid);

create type imported_deal_values as (
 account_client_id uuid, activity uuid, activity_id uuid, agent_name text, assignee text,
 attachments imported_deal_attachments, basis text, building uuid, building_created boolean,
 client text, client_name text, client_portal_url text, client_ref text,
 closed_on date, deal_type text, decision_event_id uuid, decision_id uuid, description text,
 document_id uuid, dropped_post_call_action_ids uuid[], due date, due_on date, expires_on date,
 filled integer, found boolean, invoiced_on date, kind text, lane text, lead text, market text,
 market_agent text, matched_on text, name text, next_action text, next_action_id uuid, next_date date,
 next_step text, notes_path text, outcome text, owed integer, owner text, owner_id uuid,
 ownership integer, party_ref text, phase text, premises uuid, proposal_id uuid,
 proposes_correction text, rate numeric, reason text, round integer,
 salesforce_id text, set_by text, side text, source text, spaces integer, status text,
 summary text, template text, version integer
);

create table imported_deal_history (
 id uuid primary key,
 deal_id uuid not null references deal,
 occurred_at timestamptz not null,
 recorded_at timestamptz not null,
 source_actor_id uuid not null,
 source_deal_id uuid not null,
 changed_by_user_id uuid references app_user,
 changed_by_job text references job,
 verb text not null check (verb ~ '\S'),
 field text,
 old_value imported_deal_values,
 new_value imported_deal_values,
 old_keys text[],
 new_keys text[],
 cause text not null,
 human_quote text,
 agent_rationale text,
 idempotency_key text,
 via text,
 client_id text,
 sponsoring_human_slug text,
 personal_scope text,
 authorization_class text,
 organization_tenant_id text,
 correlation_id uuid,
 mutation_order bigint not null,
 check (num_nonnulls(changed_by_user_id, changed_by_job) = 1),
 check ((old_keys is not null) = (old_value is distinct from null)),
 check ((new_keys is not null) = (new_value is distinct from null))
);
create index imported_deal_history_order on imported_deal_history (deal_id, recorded_at, id);

create view deal_imported_history with (security_invoker = true) as
 select h.deal_id, jsonb_agg(jsonb_build_object(
  'id', h.id, 'occurred_at', h.occurred_at, 'recorded_at', h.recorded_at,
  'actor', coalesce(u.slug, h.changed_by_job), 'verb', h.verb, 'field', h.field, 'imported', true,
  'old_value', display.old_value, 'new_value', display.new_value
 ) order by h.recorded_at, h.id) as events
 from imported_deal_history h left join app_user u on u.id = h.changed_by_user_id
 cross join lateral (
  select jsonb_object_agg(label.key, f.value) filter (where s.is_before) as old_value,
   jsonb_object_agg(label.key, f.value) filter (where not s.is_before) as new_value
  from (values (true, to_jsonb(h.old_value), h.old_keys), (false, to_jsonb(h.new_value), h.new_keys))
   s(is_before, payload, keys)
  cross join lateral jsonb_each(s.payload) f
  cross join lateral (select case
   when h.verb = 'new-deal' and f.key = 'deal_type'
    and f.value #>> '{}' in ('relocation', 'startup', 'additional_office', 'expansion', 'renewal')
   then 'reason' else f.key end as key) label
  where f.key = any(s.keys)
   and f.key not in ('client_portal_url', 'notes_path')
   and (h.verb, f.key) <> ('set-next-action', 'summary')
   and not (f.key = 'source' and f.value #>> '{}' ~* '^\s*https?://\S+\s*$')
   and (f.value not in ('null', '"None"', '""', '{"pdf":null,"working":null}')
    or (not s.is_before and f.value = 'null' and f.key = any(h.old_keys)
     and to_jsonb(h.old_value) -> f.key not in ('null', '"None"', '""', '{"pdf":null,"working":null}')))
 ) display
 where not exists (
  select from unnest(array[((h.new_value).attachments).pdf, ((h.new_value).attachments).working]) attachment(id)
  left join document doc on doc.id = attachment.id and doc.deal_id = h.deal_id
  where h.verb = 'backfill-document-attachments' and attachment.id is not null
  having count(*) > 0 and count(*) = count(doc.id)
 )
 group by h.deal_id;

-- A save's answer under its key, so a retry gets the same answer instead of saving twice.
-- The hash covers who saved and what, so a key reused for another save is refused.
create table save_receipt (
	idempotency_key uuid primary key,
	created_at timestamptz not null default now(),
	verb text not null,
	request_hash text not null,
	answer jsonb not null check (jsonb_typeof(answer) = 'object')
);

-- The stored UUID lets the deal history lookup use the index with row security active.
alter table change add column deal_party_deal_id uuid generated always as
	(case when table_name = 'deal_party' then (record ->> 'deal_id')::uuid end) stored;
create index change_deal_party on change (deal_party_deal_id) where table_name = 'deal_party';
create index change_changed_at on change (changed_at desc, id desc);
create index change_record_deal on change (table_name, (record ->> 'deal_id')) where (record ->> 'deal_id') is not null;

create function everything_about_deal(wanted uuid) returns jsonb
language sql stable
begin atomic
	select jsonb_build_object(
		'deal', to_jsonb(d),
		'phases', (
			select coalesce(jsonb_agg(to_jsonb(c) - array['deal_id', 'call_activity_id', 'call_kind', 'call_move_id', 'source_event_id']
				order by c.happened_at), '[]')
			from deal_phase_change c
			where c.deal_id = d.id
		),
		'properties', (
			select coalesce(jsonb_agg(to_jsonb(p) order by p.address), '[]')
			from deal_property dp join property p on p.id = dp.property_id
			where dp.deal_id = d.id
		),
		'parties', (
			select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('role', dp.role) order by dp.role, p.name), '[]')
			from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id = d.id
		),
		'offers', (
			select coalesce(jsonb_agg(to_jsonb(o) - array['deal_id', 'import_source', 'import_id', 'import_record'] || jsonb_build_object('documents', (
				select coalesce(jsonb_agg(to_jsonb(doc) order by doc.name, doc.id), '[]')
				from offer_document od join document doc on doc.id = od.document_id
				where od.offer_id = o.id
			), 'claims', (
				select coalesce(jsonb_agg(to_jsonb(c) - 'offer_id' order by c.claim_type), '[]')
				from offer_claim c
				where c.offer_id = o.id
			)) order by o.round), '[]')
			from offer o
			where o.deal_id = d.id
		),
		'activity', (
			select coalesce(jsonb_agg(activity_entry(a) order by a.happened_at, a.id), '[]')
			from activity_about aa join activity a on a.id = aa.activity_id
			where aa.deal_id = d.id
		),
		'next_steps', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id', 'call_activity_id',
				'call_kind', 'call_evidence_quote', 'call_contact_party_id', 'home_step_id', 'home_call_follow_up_id']
				order by s.due_on nulls last, s.id), '[]')
			from next_step s
			where s.deal_id = d.id
		),
		'critical_dates', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'open'
		),
		'critical_date_proposals', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_id' order by c.due_on, c.id), '[]')
			from critical_date c
			where c.deal_id = d.id and c.status = 'proposed'
		),
		'earlier_parties', (
			select coalesce(jsonb_agg(to_jsonb(e) - 'deal_id' || jsonb_build_object('party', to_jsonb(p))
				order by e.ended_at, e.id), '[]')
			from imported_deal_party e join party p on p.id = e.party_id
			where e.deal_id = d.id
		),
		'earlier_owners', (
			select coalesce(jsonb_agg(to_jsonb(o) - 'deal_id' order by o.ended_at, o.id), '[]')
			from imported_deal_owner o
			where o.deal_id = d.id
		),
		'history', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_party_deal_id' order by c.changed_at, c.id), '[]')
			from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
				or c.table_name = 'deal_party' and c.deal_party_deal_id = d.id
		),
		'imported_deal_history', coalesce((select events from deal_imported_history h where h.deal_id = d.id), '[]'),
		'imported_history', (
			select coalesce(jsonb_agg(to_jsonb(c) order by c.changed_at, c.id), '[]')
			from imported_change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
		)
	)
	from deal d
	where d.id = wanted;
end;

create view deal_state as
with history as (
	select pc as event, pc.deal_id, pc.phase, pc.happened_at,
		pc.source_event_id is not null or pc.changed_by_job is not distinct from 'old_system' as imported,
		lead(pc.phase) over (partition by pc.deal_id order by pc.happened_at desc) as prior_phase
	from deal_phase_change pc
), phases as (
	select deal_id, array_agg(event order by happened_at desc) as events,
		max(happened_at) filter (where phase = 'closed' and phase is distinct from prior_phase) as last_closed_at,
		max(happened_at) filter (where phase not in ('closed', 'invoiced')) as last_open_or_lost_at,
		max(happened_at) filter (where phase is distinct from prior_phase) as entered_at,
		max(happened_at) filter (where phase is distinct from prior_phase and imported) as imported_entry_at,
		count(*) = 1 as only_event
	from history group by deal_id
)
select d.id as deal_id, state.phase, state.outcome, state.closed_on, invoice.invoiced_on,
	case when state.outcome = 'lost' then 'lost'
		when state.outcome is null and state.closed_on is null and invoice.invoiced_on is null
			and (state.phase is null or state.phase not in ('closed', 'invoiced', 'dead')) then 'open'
		else 'closed_won' end as cohort,
	d.parking_reason is not null as parked,
	case when basis.overlay or latest.source_event_id is not null or latest.changed_by_job = 'old_system'
		then 'imported' else 'native' end as phase_source,
	case when not basis.seeded then (case when basis.overlay then imported.phase_at else p.entered_at end
		at time zone 'America/Chicago')::date end as phase_entered_on,
	case when basis.seeded then 'seeded_unknown'
		when basis.overlay or p.entered_at = p.imported_entry_at then 'imported_history'
		else 'recorded_move' end as phase_entry_basis,
	p.events as phase_events
from deal d
left join phases p on p.deal_id = d.id
left join deal_invoiced invoice on invoice.deal_id = d.id
left join imported_deal_board imported on imported.deal_id = d.id
cross join lateral (
	select (p.events[1]).phase as phase, (p.events[1]).happened_at as happened_at,
		(p.events[1]).changed_at as changed_at, (p.events[1]).changed_by_job as changed_by_job,
		(p.events[1]).source_event_id as source_event_id
) latest
cross join lateral (
	select imported.phase is not null and imported.phase_at is not distinct from latest.happened_at as overlay,
		latest.happened_at is null or (p.only_event and latest.changed_by_job is not distinct from 'old_system'
			and latest.happened_at = latest.changed_at and latest.source_event_id is null) as seeded
) basis
cross join lateral (
	select case when basis.overlay then imported.phase else latest.phase end as phase,
		case when basis.overlay then imported.outcome when latest.phase = 'dead' then 'lost'
			when latest.phase in ('closed', 'invoiced') and p.last_closed_at is not null then 'won' end as outcome,
		case when basis.overlay then imported.closed_on
			when latest.phase = 'closed' and imported.phase = 'closed'
				and imported.phase_at >= p.last_closed_at and imported.outcome is distinct from 'lost'
				then imported.closed_on
			when latest.phase in ('closed', 'invoiced') and imported.phase = 'invoiced'
				and imported.closed_on is not null and imported.outcome is distinct from 'lost'
				and coalesce(p.last_open_or_lost_at, '-infinity') <= imported.phase_at
				then imported.closed_on
			when latest.phase = 'dead' then (latest.happened_at at time zone 'America/Chicago')::date
			when latest.phase in ('closed', 'invoiced') then (p.last_closed_at at time zone 'America/Chicago')::date
		end as closed_on
) state;

create or replace function active_lead_on_deal(wanted uuid) returns uuid
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select dp.party_id
	from deal_party dp join party_role r using (party_id)
	where dp.deal_id = wanted and dp.role = 'client' and r.role = 'lead' and r.stage is distinct from 'archived'
$$;
revoke execute on function active_lead_on_deal(uuid) from public;

create or replace function graduate_client_lead() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	client_id uuid;
begin
	if tg_table_name = 'deal_phase_change' then
		client_id := active_lead_on_deal(new.deal_id);
	elsif tg_table_name = 'deal' then
		client_id := active_lead_on_deal(new.id);
	else
		client_id := new.party_id;
	end if;

	insert into lead_stage_move (party_id, from_stage, to_stage, strength, evidence_ref, reason)
	select r.party_id, r.stage, 'archived', 'strong', 'deal:' || dp.deal_id, 'Client on an open or won deal'
	from party_role r join deal_party dp using (party_id) join deal_state ds using (deal_id)
	where r.party_id = client_id and r.role = 'lead' and r.stage is distinct from 'archived'
		and dp.role = 'client' and ((ds.cohort = 'open' and not ds.parked) or ds.cohort = 'closed_won')
	order by dp.deal_id limit 1 for no key update of r;
	return null;
end $$;
revoke execute on function graduate_client_lead() from public;

-- The client can be linked before a lost phase or an imported outcome in the same transaction.
create constraint trigger graduate_client_lead after insert or update on deal_party
	initially deferred for each row when (new.role = 'client') execute function graduate_client_lead();
create constraint trigger graduate_client_lead after insert or update on deal_phase_change
	initially deferred for each row when (active_lead_on_deal(new.deal_id) is not null)
	execute function graduate_client_lead();
create constraint trigger graduate_client_lead after update of parking_reason on deal
	initially deferred for each row when (old.parking_reason is not null and new.parking_reason is null)
	execute function graduate_client_lead();
create constraint trigger graduate_client_lead after insert or update of stage, party_id, role on party_role
	initially deferred for each row when (new.role = 'lead' and new.stage is distinct from 'archived')
	execute function graduate_client_lead();

create view client_status as
select c.party_id, case
	when exists (select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = c.party_id and dp.role = 'client' and ds.cohort = 'open' and not ds.parked) then 'active_deal'
	when exists (select from deal_party dp join deal_state ds using (deal_id)
		where dp.party_id = c.party_id and dp.role = 'client' and ds.cohort = 'closed_won') then 'past_client'
	else c.status end as status
from client c;

create function everything_about_party(wanted uuid) returns jsonb
language sql stable
begin atomic
	with subject as (
		select * from party where id = coalesce((select survivor_id from merged_party where id = wanted), wanted)
	), records as (
		select jsonb_build_object('id', id) as record from subject
		union all
		select jsonb_build_object('id', m.id) from merged_party m
		where m.survivor_id = (select id from subject)
	)
	select jsonb_build_object(
		'party', to_jsonb(p),
		'history', (
			select coalesce(jsonb_agg(to_jsonb(c) - 'deal_party_deal_id' order by c.changed_at, c.id), '[]')
			from change c join records r on r.record = c.record where c.table_name = 'party'
		),
		'imported_history', (
			select coalesce(jsonb_agg(to_jsonb(c) order by c.changed_at, c.id), '[]')
			from imported_change c join records r on r.record = c.record where c.table_name = 'party'
		),
		'do_not_contact', (
			select to_jsonb(r) - 'party_id' || jsonb_build_object('active', a.party_id is not null)
			from do_not_contact r left join active_do_not_contact a using (party_id) where r.party_id = p.id
		),
		'outreach_draft', (
			select to_jsonb(d) - array['party_id', 'role', 'requires_human_send', 'dispatchable']
			from lead_contact_draft d where d.party_id = p.id
		),
		'brands', (
			select coalesce(jsonb_agg(to_jsonb(b) - 'brand_kind'
				|| jsonb_build_object('party', to_jsonb(other)) order by b.started_on, b.id), '[]')
			from client_brand b join party other on other.id = case when b.location_id = p.id then b.brand_id else b.location_id end
			where p.id in (b.location_id, b.brand_id)
		),
		'national_account_owners', (
			select coalesce(jsonb_agg(to_jsonb(o) - 'owner_is_partner'
				|| jsonb_build_object('party', to_jsonb(other)) order by o.started_on, o.id), '[]')
			from national_account_owner o join party other on other.id = case when o.account_id = p.id then o.owner_id else o.account_id end
			where p.id in (o.account_id, o.owner_id)
		),
		'leases', (
			select coalesce(jsonb_agg(to_jsonb(l) - array['party_id', 'client_role'] || jsonb_build_object(
				'property', to_jsonb(pr), 'versions', (
					select coalesce(jsonb_agg(to_jsonb(v) - array['lease_id', 'previous_version'] || jsonb_build_object(
						'document', (select to_jsonb(doc) from document doc where doc.id = v.document_id),
						'suites', (
							select coalesce(jsonb_agg(to_jsonb(s) order by s.label nulls last, s.id), '[]')
							from lease_suite ls join suite s on s.id = ls.suite_id where ls.lease_version_id = v.id
						), 'options', (
							select coalesce(jsonb_agg(to_jsonb(o) - 'lease_version_id' order by o.number), '[]')
							from lease_option o where o.lease_version_id = v.id
						)) order by v.version), '[]')
					from lease_version v where v.lease_id = l.id
				)) order by pr.address, l.id), '[]')
			from lease l join property pr on pr.id = l.property_id where l.party_id = p.id
		),
		'emails', (
			select coalesce(jsonb_agg(to_jsonb(e) - 'party_id' order by e.is_primary desc, e.address, e.id), '[]')
			from party_email e where e.party_id = p.id
		),
		'phones', (
			select coalesce(jsonb_agg(to_jsonb(n) - 'party_id'
				order by n.is_primary desc, n.number, n.extension nulls last, n.id), '[]')
			from party_phone n where n.party_id = p.id
		),
		'companies', (
			select coalesce(jsonb_agg(to_jsonb(c) - array['person_kind', 'company_kind'] || jsonb_build_object(
				'party', to_jsonb(other))
				order by c.started_on nulls last, c.id), '[]')
			from party_company c join party other on other.id = case when c.person_id = p.id then c.company_id else c.person_id end
			where p.id in (c.person_id, c.company_id)
		),
		'roles', (
			select coalesce(jsonb_agg(to_jsonb(r) - 'party_id' || jsonb_build_object('client', (
				select to_jsonb(c) - array['party_id', 'role'] || jsonb_build_object('current_status', cs.status)
				from client c join client_status cs using (party_id) where c.party_id = p.id and r.role = 'client'
			)) order by r.role), '[]')
			from party_role r where r.party_id = p.id
		),
		'specialties', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['person_id', 'person_kind'] order by s.specialty), '[]')
			from party_specialty s where s.person_id = p.id
		),
		'territories', (
			select coalesce(jsonb_agg(to_jsonb(pt) - 'party_id' || jsonb_build_object('territory', to_jsonb(t) || jsonb_build_object(
				'pieces', (
					select coalesce(jsonb_agg(to_jsonb(piece) - 'territory_id' || jsonb_build_object('market', to_jsonb(m))
						order by piece.state_fips nulls last, m.name nulls last, piece.miles nulls last, piece.id), '[]')
					from territory_piece piece left join market m on m.id = piece.market_id where piece.territory_id = t.id
				))) order by pt.started_on nulls last, pt.id), '[]')
			from party_territory pt join territory t on t.id = pt.territory_id where pt.party_id = p.id
		),
		'vendor_verticals', (
			select coalesce(jsonb_agg(to_jsonb(v) - array['party_id', 'role'] order by v.vertical), '[]')
			from vendor_vertical v where v.party_id = p.id
		),
		'vendor_loan_programs', (
			select coalesce(jsonb_agg(to_jsonb(l) - array['party_id', 'role'] order by l.loan_program), '[]')
			from vendor_loan_program l where l.party_id = p.id
		),
		'deals', (
			select coalesce(jsonb_agg(to_jsonb(d) || jsonb_build_object('role', dp.role)
				order by d.name, d.id, dp.role), '[]')
			from deal_party dp join deal d on d.id = dp.deal_id where dp.party_id = p.id
		),
		'links', (
			select coalesce(jsonb_agg(to_jsonb(l) || jsonb_build_object('party', to_jsonb(other)) order by l.kind, l.started_on nulls last, l.id), '[]')
			from party_link l join party other on other.id = case when l.party_id = p.id then l.other_party_id else l.party_id end
			where p.id in (l.party_id, l.other_party_id)
		),
		'introductions', (
			select coalesce(jsonb_agg(to_jsonb(i) - 'vendor_role' || jsonb_build_object('party', to_jsonb(other))
				order by i.introduced_on nulls last, i.id), '[]')
			from introduction i join party other on other.id = case when i.vendor_id = p.id then i.introduced_party_id else i.vendor_id end
			where p.id in (i.vendor_id, i.introduced_party_id)
		),
		'activity', (
			select coalesce(jsonb_agg(activity_entry(a) order by a.happened_at, a.id), '[]')
			from activity_about aa join activity a on a.id = aa.activity_id where aa.party_id = p.id
		),
		'next_steps', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id', 'call_activity_id',
				'call_kind', 'call_evidence_quote', 'call_contact_party_id', 'home_step_id', 'home_call_follow_up_id']
				order by s.due_on nulls last, s.id), '[]')
			from next_step s where s.party_id = p.id
		),
		'proposals', (
			select coalesce(jsonb_agg(to_jsonb(s) - array['deal_id', 'party_id', 'property_id']
				order by s.created_at, s.id), '[]')
			from proposal s where s.party_id = p.id and s.status = 'pending'
		)
	)
	from subject p;
end;

-- The party snapshot keeps its existing columns when a fresh schema is loaded too.
alter table party add column county_fips county_fips references census_county;

alter table party add column referred_by_party_id uuid references party,
	add constraint party_referred_by_not_self check (referred_by_party_id <> id),
	add constraint party_referred_by_has_referral_source check ((referred_by_party_id is null or how_found = 'referral') is true);
create index party_referred_by_idx on party (referred_by_party_id) where referred_by_party_id is not null;

create function clear_party_county_on_city_change() returns trigger
language plpgsql as $$
begin
	if old.city is distinct from new.city and old.county_fips = new.county_fips then
		new.county_fips := null;
	end if;
	return new;
end $$;
revoke execute on function clear_party_county_on_city_change() from public;

create trigger clear_party_county_on_city_change before update of city on party
	for each row execute function clear_party_county_on_city_change();

-- The engine's role. A login takes it with "grant engine to <login>"; the owner's own login is not the engine's concern.
-- It reads everywhere, adds everywhere but app_user, job, merged_party, change, imported_change, imported_deal_history, imported_deal_party, imported_deal_owner, imported_deal_invoiced, imported_deal_board, platform_metric, platform_format and relationship_level, never empties a table, and changes or removes only what the grants below name.
-- History (document, document_extraction, lease, lease_version, lease_option, critical_date, deal_phase_change, offer, offer_document, offer_claim, post and its text, media and reviews, measurement, social_sign_in, outside_id, change, imported_change, imported_deal_history, imported_deal_party, imported_deal_owner, imported_deal_invoiced, imported_deal_board) is never removed.
do $$ declare role_name text; begin
	foreach role_name in array array['engine', 'engine_reader'] loop
		begin
			execute format('create role %I nologin', role_name);
		-- Roles belong to the server and outlive a database, so a second load reuses them.
		exception when duplicate_object or unique_violation then null;
		end;
		-- A reused role must hold nothing that would reach past the grants below.
		if exists (select from pg_roles where rolname = role_name
				and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
			or exists (select from pg_auth_members where member = role_name::regrole) then
			raise exception 'role % holds rights beyond its grants', role_name;
		end if;
	end loop;
end $$;

do $$ begin
	execute format('grant usage on schema %1$I to engine;
		grant select, insert on all tables in schema %1$I to engine', current_schema());
end $$;
-- Which metrics and formats a platform offers, and the relationship levels, are schema decisions.
revoke insert on platform_metric, platform_format, relationship_level, practice_type, brand_term from engine;
revoke insert on census_county from engine;
-- Only the owner adds a user or a job, because every change is signed with one.
revoke insert on app_user, job from engine;
revoke insert on lead_source_sender from engine;
-- Only a merge leaves a pointer.
revoke insert on merged_party from engine;
revoke insert on deal_open_name, deal_invoice, deal_state from engine;
revoke insert on deal_plan_date from engine;
-- Only a change to a row writes history, so the engine never adds, rewrites or removes it.
revoke insert on change, imported_change, imported_deal_history from engine;
-- Only the owner's copy adds the old system's earlier people, owners and board facts.
revoke insert on imported_automatic_phase_move, imported_deal_party, imported_deal_owner, imported_deal_invoiced, imported_deal_board from engine;
grant execute on function merge_party to engine;
grant execute on function write_deal_plan_date(uuid, text, date) to engine;
grant execute on function carry_weekly_review to engine;
grant execute on function lock_weekly_review(date, uuid, uuid) to engine;
grant execute on function npi_check_digit_holds(text), is_time_zone(text) to engine;
grant execute on function invoice_email_target(invoice_email), invoice_name(text) to engine, engine_reader;
revoke execute on function deal_filing_reason(uuid, uuid) from public;
grant execute on function deal_filing_reason(uuid, uuid) to engine, engine_reader;

-- Only the owner sets when the engine starts publishing for an account, even on an account the engine adds.
revoke insert on social_account from engine;
grant insert (id, created_at, platform, owner_party_id, handle, platform_account_id) on social_account to engine;

grant delete on client_vertical, vendor_vertical, vendor_loan_program, party, party_email, party_phone, do_not_contact, party_specialty, property, market, market_county, market_city,
	territory, territory_piece, party_territory, party_territory_review, deal, party_role, party_company, deal_property, deal_party, activity,
	activity_about, email, next_step, home_mark, deal_attention_alert, social_account, idea, design_template, introduction, party_link, weekly_review to engine;

-- Ids, created_at and the records a link or an about row joins never change; a different link is a removed row and a new one.
-- Who sent an activity and who owns a next step can be corrected.
grant update (label) on table role, stage, phase, specialty, document_kind, deal_kind, deal_reason, how_found, claim_type to engine;
grant update (days) on typical_length to engine;
grant update (lead_client_id) on party_role to engine;
grant update (relationship_origin, rivalry_note, refers_business, offers, seeking, stage, relationship_level, disposition, disposition_reason, is_target, owner_user_id, needs_attention) on party_role to engine;
grant update (acknowledged_by_user_id, acknowledged_at) on lead_email_attention to engine;
grant update (introduced_on, deal_id, note) on introduction to engine;
grant update (started_on, ended_on, note) on party_link to engine;
grant update (name) on party, market, territory, deal, document, design_template to engine;
grant update (kind, reason, renews_lease_id, owner_user_id, market_id, closed_value, parking_reason, parking_note, needs_attention) on deal to engine;
grant update (npi, how_found, city) on party to engine;
grant update (referred_by_party_id) on party to engine;
grant update (until_date) on do_not_contact to engine;
grant update (address, county_fips, latitude, longitude, name, building_class, building_type, year_built, stories) on property to engine;
grant update (title, started_on, ended_on) on party_company to engine;
grant update (started_on, ended_on) on party_territory to engine;
grant update (has_office, coverage, source) on party_territory_review to engine;
grant update (label, is_primary) on party_email, party_phone to engine;
grant update (happened_at, from_party_id, summary) on activity to engine;
grant update (planned_on, planned_start_time, notes, completed_activity_id, cancelled_at) on tour_plan to engine;
grant delete on tour_stop to engine;
grant update (what, owner_party_id, due_on, hold_until, item_bullets, done_at, resolution, resolved_at, resolution_reason) on next_step to engine;
grant update (time_zone, quiet_from, quiet_until, push_to_device) on user_preference to engine;
grant update (disposition, snoozed_until, drop_reason, waiting_on_party_id, waiting_reason) on home_mark to engine;
grant update (read_at) on home_update to engine;
grant update (reason, owner_user_id, alerted_at) on deal_attention_alert to engine;
-- Only the owner's import supplies the old event that closed a step.
revoke insert on next_step from engine;
grant insert (id, created_at, what, owner_party_id, due_on, hold_until, item_title, item_bullets, source_ref,
	done_at, resolution, resolved_at, resolution_reason, deal_id, party_id, property_id,
	call_activity_id, call_evidence_quote) on next_step to engine;
-- Only the owner's import supplies provenance. A user's or job's new round has a known status.
revoke insert on offer from engine;
grant insert (id, deal_id, property_id, round, answers_round, from_party_id, from_role, offered_at,
	expires_on, status, rent_per_sf_yr, nnn_per_sf_yr, term_months, ti_per_sf, free_rent_months,
	escalation_pct, commencement_on, commencement_days_after_delivery, other_terms, submarket_condition) on offer to engine;
grant update (status) on offer to engine;
revoke insert on email from engine;
grant insert (activity_id, message_id, conversation_id, sender, sender_name, subject, body) on email to engine;
grant update (authored, history) on email to engine;
revoke insert on email_summary, email_current_summary from engine;
grant execute on function record_email_summary to engine;
grant update (handle, platform_account_id) on social_account to engine;
grant update (angle, hook, pillar) on idea to engine;
grant update (status, reason, platform_post_id, published_at) on post to engine;

grant update (status, resolution_reason) on critical_date to engine;

grant update (label) on client_type to engine;
grant update (status, client_type) on client to engine;
grant update (started_on, ended_on) on client_brand, national_account_owner to engine;
grant delete on client, national_account, client_brand, national_account_owner to engine;

grant update (status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason) on proposal to engine;
grant update (subject, body, status, dismiss_reason, to_address, cc_address, sent_at, sent_item_id, failure_reason)
	on reply_draft to engine;

grant update (expected, gross, closing_share) on commission to engine;
grant update (amount, invoiced_on, due_on, received_on) on commission_payment to engine;
grant update (share) on commission_share to engine;
grant update (closing_share) on commission_tier to engine;
grant update (from_volume, agent_share, brokerage_party_id) on brokerage_split_tier to engine;
grant update (agent_share) on commission to engine;
grant update (fee_rate) on commission to engine;
grant delete on commission, commission_payment, commission_share, commission_tier, brokerage_split_tier to engine;
revoke insert on commission_closed_deal from engine;

grant update (subject, body, owner_user_id, scheduled_for, time_zone, approved) on lead_contact_draft to engine;
grant delete on lead_contact_draft to engine;


grant update (label) on lead_lane to engine;
grant update (how_found_detail) on party to engine;
grant update (lane, estimated_lease_on, lease_estimate_source, lease_estimate_confidence, segment) on party_role to engine;

grant update (deal_id, kind, content_type, sha256, bytes) on document to engine;
-- A mistaken party link is removed; its file stays.
grant delete on party_document, reply_draft_document to engine;
grant delete on suite, space_need, building_ownership to engine;
grant update (label, floor, area_sf, area_basis, condition) on suite to engine;
grant update (name, min_sf, max_sf, max_rate_sf_yr, space_type, market_id, must_haves, vendor_id, source_ref, source_revision, applicability) on space_need to engine;
grant update (started_on, ended_on, source) on building_ownership to engine;

revoke insert on lead_contact_draft from engine;
grant insert (id, party_id, owner_user_id, subject, body, scheduled_for, time_zone) on lead_contact_draft to engine;

-- The owner chooses trusted senders; captured evidence and application snapshots are never supplied as applied history.
revoke insert on invoice_mailbox, invoice_email from engine;
grant insert (id, created_at, evidence_ref, sender, deal_name, client_name, property_address, occurred_at, email_date, deal_id, payment_id)
	on invoice_email to engine;
grant update (status, deal_id, payment_id) on invoice_email to engine;

-- The owner manages trusted senders; the Engine captures facts and records the application separately.
grant select on payment_receipt_mailbox, payment_receipt_email to engine, engine_reader;
revoke insert, update, delete on payment_receipt_mailbox, payment_receipt_email from engine;
grant insert (id, created_at, evidence_ref, sender, deal_or_client_name, amount, occurred_at, email_date)
	on payment_receipt_email to engine;
grant update (status, deal_id, payment_id, application_id, created_payment) on payment_receipt_email to engine;
revoke execute on function payment_receipt_email_target(payment_receipt_email) from public;
grant execute on function payment_receipt_email_target(payment_receipt_email) to engine, engine_reader;

grant update (status, reason, promoted_party_id) on candidate to engine;

grant update (source_row, name, qualification, estimated_lease_on, lease_estimate_source) on candidate to engine;

-- The read role gets only schema usage and table reads.
do $$ begin
	execute format('grant usage on schema %1$I to engine_reader;
		grant select on all tables in schema %1$I to engine_reader', current_schema());
end $$;

grant execute on function propose_critical_dates(uuid) to engine;
grant execute on function active_lead_on_deal(uuid) to engine;

grant update (observed_at, snapshot) on calendar_agenda to engine;
grant update (revision, status, starts_at, ends_at, observed_at) on calendar_occurrence to engine;

grant select on metric_sync, post_handoff to engine_reader;

revoke select on deal_client_website from engine_reader;
grant select (slug, deal_id, client_party_id, disabled_at) on deal_client_website to engine_reader;

revoke select on deal_client_website_attempt, deal_client_website_grant from engine_reader;
revoke select on lead_email_evidence from engine_reader;
grant update (failed_attempts, window_started_at) on deal_client_website_attempt to engine;
grant delete on deal_client_website_attempt, deal_client_website_grant to engine;

create table doc_conversation (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	forked_from_turn_id uuid,
	forked_from_conversation_id uuid,
	title text constraint doc_conversation_title check (
		length(btrim(title)) between 1 and 120 and title = btrim(title)),
	pinned_at timestamptz,
	archived_at timestamptz,
	seen_at timestamptz,
	unique (id, owner_user_id),
	constraint doc_conversation_fork_pair check (
		(forked_from_turn_id is null) = (forked_from_conversation_id is null)
		and id is distinct from forked_from_conversation_id),
	constraint doc_conversation_forked_from_chat foreign key (forked_from_conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);
create index doc_conversation_forked_from on doc_conversation (forked_from_turn_id)
	where forked_from_turn_id is not null;
create index doc_conversation_recent on doc_conversation (owner_user_id, created_at desc, id desc);

create table doc_turn (
	id uuid primary key default gen_random_uuid(),
	conversation_id uuid not null,
	owner_user_id uuid not null,
	position integer not null check (position > 0),
	created_at timestamptz not null default now(),
	idempotency_key uuid not null,
	request_hash text not null,
	question text not null check (question ~ '\S' and char_length(question) <= 4000),
	context jsonb check (jsonb_typeof(context) = 'object'),
	state text not null,
	claim_id uuid,
	claim_until timestamptz,
	answer jsonb check (jsonb_typeof(answer) = 'object'),
	confirmation_key uuid unique references save_receipt (idempotency_key) deferrable initially deferred,
	claim_state jsonb,
	answered_by text default 'claude' constraint doc_turn_answered_by check (answered_by in ('claude', 'codex', 'grok', 'gemini', 'backup')),
	requeued_at timestamptz,
	cancelled_while_waiting boolean not null default false,
	unique (conversation_id, position),
	unique (owner_user_id, idempotency_key),
	unique (id, owner_user_id),
	foreign key (conversation_id, owner_user_id) references doc_conversation (id, owner_user_id),
	constraint doc_turn_claim_state check (
		(state = 'working' and claim_id is not null and claim_until is not null
			and answer is null and claim_state is not null and jsonb_typeof(claim_state) = 'object')
		or (state in ('queued', 'waiting', 'failed', 'answered', 'cancelled') and claim_id is null and claim_until is null
			and claim_state is null and ((state = 'answered') = (answer is not null)))
	),
	constraint doc_turn_cancelled_while_waiting check (not cancelled_while_waiting or state = 'cancelled'),
	constraint doc_turn_progress check (
		not (claim_state ? 'progress')
		or coalesce(
			jsonb_typeof(claim_state -> 'progress') = 'object'
			and jsonb_typeof(claim_state #> '{progress,text}') = 'string'
			and char_length(claim_state #>> '{progress,text}') <= 8000,
			false
		)
	),
	-- Production's earlier unnamed check took doc_turn_check.
	constraint doc_turn_check1 check (confirmation_key is null or coalesce(jsonb_typeof(answer -> 'proposal') = 'object', false))
);
create unique index doc_turn_one_pending on doc_turn (conversation_id) where state in ('queued', 'working');

create unique index doc_turn_one_waiting on doc_turn (conversation_id) where state = 'waiting';
create index doc_turn_active_by_owner on doc_turn (owner_user_id, state)
	where state in ('queued', 'working', 'waiting');

alter table doc_conversation
	add constraint doc_conversation_forked_from_turn
	foreign key (forked_from_turn_id, owner_user_id)
	references doc_turn (id, owner_user_id) deferrable;

create function stamp_doc_turn_requeue() returns trigger language plpgsql as $$
begin
	new.requeued_at := clock_timestamp();
	return new;
end;
$$;
revoke all on function stamp_doc_turn_requeue() from public;
create trigger stamp_doc_turn_requeue before update of state on doc_turn
	for each row when (old.state <> 'queued' and new.state = 'queued')
	execute function stamp_doc_turn_requeue();

create function stamp_doc_turn_answer() returns trigger language plpgsql as $$
begin
	if new.state = 'answered' and (tg_op = 'INSERT' or old.state <> 'answered') then
		new.answered_at := coalesce(new.answered_at, clock_timestamp());
	end if;
	return new;
end;
$$;
revoke all on function stamp_doc_turn_answer() from public;
create trigger stamp_doc_turn_answer before insert or update of state on doc_turn
	for each row execute function stamp_doc_turn_answer();

create function check_doc_waiting_question() returns trigger language plpgsql as $$
begin
	if old.state <> 'waiting' or new.state <> 'waiting' then
		raise check_violation using constraint = 'doc_turn_waiting_question',
			message = 'Only a waiting Doc question can be edited';
	end if;
	return new;
end;
$$;
revoke all on function check_doc_waiting_question() from public;
create trigger check_doc_waiting_question before update of question on doc_turn
	for each row when (old.question is distinct from new.question)
	execute function check_doc_waiting_question();

alter table doc_conversation enable row level security;
alter table doc_turn enable row level security;
create policy doc_conversation_owner on doc_conversation to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
create policy doc_turn_owner on doc_turn to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_conversation, doc_turn from public, engine_reader;
grant select, insert on doc_conversation, doc_turn to engine;
-- FOR UPDATE needs UPDATE on one column. Row security keeps the owner fixed.
grant update (owner_user_id) on doc_conversation to engine;
grant update (title, pinned_at, archived_at, seen_at) on doc_conversation to engine;
grant update (state, claim_id, claim_until, claim_state, answer, answered_by, confirmation_key, question, request_hash, cancelled_while_waiting) on doc_turn to engine;

create table doc_chat_share (
	id uuid primary key default gen_random_uuid(),
	conversation_id uuid not null,
	owner_user_id uuid not null,
	recipient_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default clock_timestamp(),
	revoked_at timestamptz,
	check (owner_user_id <> recipient_user_id),
	constraint doc_chat_share_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_chat_share_recipient foreign key (recipient_user_id, is_account_partner)
		references app_user (id, is_account_partner)
);
create index doc_chat_share_conversation on doc_chat_share (conversation_id);

alter table doc_chat_share
	add column approved_history jsonb not null default '[]' check (jsonb_typeof(approved_history) = 'array'),
	add column withheld_turn_count integer not null default 0 check (withheld_turn_count >= 0);
alter table doc_turn
	add column share_sources jsonb check (jsonb_typeof(share_sources) = 'array'),
	add column has_question_files boolean not null default false;

alter table doc_chat_share enable row level security;
create policy doc_chat_share_read on doc_chat_share for select to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and (
		owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		or (revoked_at is null
			and recipient_user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
	)
);
create policy doc_chat_share_create on doc_chat_share for insert to engine with check (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
create policy doc_chat_share_revoke on doc_chat_share for update to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and revoked_at is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
) with check (revoked_at is not null);
revoke all on doc_chat_share from public, engine_reader;
-- The recipient can read metadata. The history is only available through its live projection.
revoke select on doc_chat_share from engine;
grant select (id, conversation_id, owner_user_id, recipient_user_id, is_account_partner, created_at, revoked_at) on doc_chat_share to engine;
grant insert (id, conversation_id, owner_user_id, recipient_user_id, approved_history, withheld_turn_count) on doc_chat_share to engine;
grant update (revoked_at) on doc_chat_share to engine;

-- Keep every observed source, even when the final answer cites only some of them.
create function remember_doc_share_sources() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.state = 'working' then
		if new.claim_id = old.claim_id and old.share_sources is null then
			return new;
		end if;
		-- A batch may have removed a source before the claim was stored.
		if (
			coalesce((new.claim_state ->> 'reads')::int, 0) - coalesce((old.claim_state ->> 'reads')::int, 0) +
			coalesce((new.claim_state ->> 'knowledge_reads')::int, 0) - coalesce((old.claim_state ->> 'knowledge_reads')::int, 0)
		) > 1 and new.claim_id = old.claim_id then
			new.share_sources := null;
			return new;
		end if;
		select coalesce(jsonb_agg(distinct ref), '[]'::jsonb) into new.share_sources
		from (
			select value as ref from jsonb_array_elements(
				case when new.claim_id = old.claim_id then coalesce(old.share_sources, '[]'::jsonb)
					else '[]'::jsonb end)
			union all
			select case
				when source ? 'version' and source #>> '{ref,kind}' = 'knowledge'
					then (source -> 'ref') || jsonb_build_object('version', source -> 'version')
				else coalesce(source -> 'ref', 'null'::jsonb) end
				from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			union all
			select value from jsonb_array_elements(new.claim_state -> 'observed_knowledge')
			union all
			select jsonb_build_object('kind', 'mail_priority_review', 'id', new.owner_user_id)
				where new.claim_state @> '{"saw_mail_priority_review":true}'::jsonb
			union all
			-- An email read can also return other messages from the owner's thread.
			select jsonb_build_object('kind', 'email', 'id', related.activity_id)
			from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			join email e on e.activity_id::text = source #>> '{ref,id}'
			join email related on related.conversation_id = e.conversation_id
			join email_mailbox m on (m.activity_id, m.user_id) = (related.activity_id, new.owner_user_id)
			where source #>> '{ref,kind}' = 'email'
		) sources;
	elsif new.state <> 'answered' then
		new.share_sources := null;
	end if;
	return new;
end $$;

revoke all on function remember_doc_share_sources() from public;
create trigger remember_doc_share_sources before update of claim_state on doc_turn
	for each row execute function remember_doc_share_sources();

create function doc_share_visible_turns(history jsonb, recipient uuid)
returns jsonb language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb)
	from (
		select turn, position, bool_and(
			case when jsonb_typeof(turn -> 'evidence') = 'array' then not exists (
				select from jsonb_array_elements(turn -> 'evidence') evidence
				cross join lateral (
					select evidence ->> 'kind' as kind,
						case when pg_input_is_valid(evidence ->> 'id', 'uuid')
							then (evidence ->> 'id')::uuid end as id
				) ref
				where not case kind
					when 'deal' then exists (select from deal where deal.id = ref.id)
					when 'client' then exists (select from client where party_id = ref.id)
					when 'lead' then exists (
						select from party_role r where party_id = ref.id and role = 'lead'
						and stage not in ('active_deal', 'closed_won') and lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
$$;

revoke all on function doc_share_visible_turns(jsonb, uuid) from public;
grant execute on function doc_share_visible_turns(jsonb, uuid) to engine;

-- Hold the active share through continuation creation so revoke and continue have one order.
create function read_doc_chat_share(wanted_share uuid)
returns table (turns jsonb, withheld_turn_count integer)
language sql security definer set search_path = pg_catalog, next, pg_temp as $$
	with active as materialized (
		select approved_history, s.withheld_turn_count
		from doc_chat_share s
		where s.id = wanted_share and s.revoked_at is null
			and s.recipient_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and nullif(current_setting('engine.job', true), '') is null
		for share
	), projected as materialized (
		select doc_share_visible_turns(approved_history, nullif(current_setting('engine.user_id', true), '')::uuid) as visible,
			active.withheld_turn_count + jsonb_array_length(approved_history) as total
		from active
	)
	select visible, total - jsonb_array_length(visible) from projected;
$$;

revoke all on function read_doc_chat_share(uuid) from public;
grant execute on function read_doc_chat_share(uuid) to engine;

create table doc_skill_session (
	conversation_id uuid primary key,
	owner_user_id uuid not null,
	skill text not null,
	deal_id uuid references deal on delete cascade,
	lead_id uuid,
	lead_role text generated always as ('lead') stored,
	completed_position integer,
	completed_at timestamptz,
	vendor_id uuid,
	vendor_role text generated always as ('vendor') stored,
	constraint doc_skill_session_completed_turn foreign key (conversation_id, completed_position)
		references doc_turn (conversation_id, position),
	constraint doc_skill_session_completion check ((completed_position is null) = (completed_at is null)),
	constraint doc_skill_session_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_skill_session_lead foreign key (lead_id, lead_role)
		references party_role (party_id, role) on delete cascade deferrable initially immediate,
	constraint doc_skill_session_vendor foreign key (vendor_id, vendor_role)
		references party_role (party_id, role) on delete cascade deferrable initially immediate,
	constraint doc_skill_session_record check (
		num_nonnulls(deal_id, lead_id, vendor_id) = 1 and (
			(skill in ('client_website', 'requirement_email', 'compare_lois', 'catch_me_up', 'presentation') and deal_id is not null)
			or (skill = 'lead_outreach' and lead_id is not null)
			or (skill = 'vendor_outreach' and vendor_id is not null)
		)
	),
	constraint doc_skill_session_exact unique nulls not distinct (owner_user_id, skill, deal_id, lead_id, vendor_id)
);

alter table doc_skill_session enable row level security;
create policy doc_skill_session_owner on doc_skill_session to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_skill_session from public, engine_reader;
grant select on doc_skill_session to engine;
grant insert (conversation_id, owner_user_id, skill, deal_id, lead_id, vendor_id) on doc_skill_session to engine;
grant update (completed_position, completed_at) on doc_skill_session to engine;

create function vendor_outreach_session(wanted_vendor uuid)
returns table (conversation_id uuid, state text, completed_at text)
language sql stable security definer
begin atomic
	select s.conversation_id,
		case when t.state in ('queued', 'working', 'waiting') then 'working'
			when t.state = 'answered' and t.position = s.completed_position then 'done'
			when t.answer ->> 'kind' = 'clarification'
				or (t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
				then 'needs_input'
			else 'idle'
		end,
		case when t.state = 'answered' and t.position = s.completed_position
			then to_jsonb(s.completed_at) #>> '{}' end
	from doc_skill_session s
	join lateral (
		select t.state, t.position, t.answer, t.confirmation_key
		from doc_turn t
		where t.conversation_id = s.conversation_id and t.owner_user_id = s.owner_user_id
			and not t.cancelled_while_waiting
			and not coalesce(t.context ? 'second_opinion_of', false)
			and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
		order by t.position desc limit 1
	) t on true
	where s.vendor_id = wanted_vendor and s.skill = 'vendor_outreach'
		and s.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null;
end;
revoke all on function vendor_outreach_session(uuid) from public;
grant execute on function vendor_outreach_session(uuid) to engine, engine_reader;

create table doc_link (
	owner_user_id uuid primary key,
	is_account_partner boolean not null generated always as (true) stored,
	credential_hash text not null unique check (credential_hash ~ '^[0-9a-f]{64}$'),
	issued_at timestamptz not null default now(),
	last_seen_at timestamptz,
	readiness text constraint doc_link_readiness check (readiness in ('ready', 'signed_out', 'plan_limited')),
	backend text constraint doc_link_backend check (backend in ('claude', 'codex')),
	readiness_by_kind jsonb constraint doc_link_readiness_by_kind check (
		jsonb_typeof(readiness_by_kind) = 'object'
		and readiness_by_kind ?& array['chat', 'mail']
		and readiness_by_kind - 'chat' - 'mail' = '{}'::jsonb
		and (readiness_by_kind ->> 'chat') in ('ready', 'signed_out', 'plan_limited') is not false
		and (readiness_by_kind ->> 'mail') in ('ready', 'signed_out', 'plan_limited') is not false
	),
	protocol_version integer constraint doc_link_protocol_version check (protocol_version >= 0),
	id uuid not null default gen_random_uuid() unique,
	local_folder jsonb,
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table doc_link enable row level security;
create policy doc_link_owner on doc_link to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
create policy doc_link_credential on doc_link for select to engine using (
	credential_hash = nullif(current_setting('engine.doc_link_hash', true), '')
	and nullif(current_setting('engine.user_id', true), '') is null
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_link from public, engine_reader;
grant select, insert, delete on doc_link to engine;
grant update (credential_hash, issued_at, last_seen_at, readiness, readiness_by_kind, backend, protocol_version) on doc_link to engine;
grant update (id, local_folder) on doc_link to engine;

create table doc_local_filing (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	turn_id uuid not null,
	link_id uuid not null,
	claim_id uuid not null,
	expires_at timestamptz not null,
	mode text not null check (mode in ('local_only', 'both')),
	file jsonb not null,
	inline_bytes jsonb,
	requested_path text not null check (length(requested_path) between 1 and 2048),
	target jsonb,
	approval_id uuid unique,
	deal_receipt jsonb,
	execution_id uuid unique,
	outcome jsonb,
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade,
	check (deal_receipt is null or mode = 'both'),
	check (execution_id is null or (approval_id is not null and target is not null and (mode = 'local_only' or deal_receipt is not null)))
);

alter table doc_local_filing enable row level security;
create policy doc_local_filing_owner on doc_local_filing to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_local_filing from public, engine_reader;
grant select, insert on doc_local_filing to engine;
grant update (claim_id, expires_at, requested_path, target, approval_id, deal_receipt, execution_id, outcome) on doc_local_filing to engine;

create table doc_model_choice (
	owner_user_id uuid primary key,
	is_account_partner boolean generated always as (true) stored,
	first_provider text not null check (first_provider in ('claude', 'codex', 'grok', 'gemini')),
	first_model text check (first_model ~ '\S' and char_length(first_model) <= 100 and lower(btrim(first_model)) <> 'default'),
	first_effort text check (first_effort in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
	second_provider text check (second_provider in ('claude', 'codex', 'grok', 'gemini') and second_provider <> first_provider),
	second_model text check (second_model ~ '\S' and char_length(second_model) <= 100 and lower(btrim(second_model)) <> 'default'),
	second_effort text check (second_effort in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
	updated_at timestamptz not null default now(),
	check (second_provider is not null or num_nonnulls(second_model, second_effort) = 0),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);

create table doc_link_provider (
	owner_user_id uuid not null references doc_link on delete cascade,
	provider text not null check (provider in ('claude', 'codex', 'grok', 'gemini')),
	readiness text check (readiness in ('ready', 'signed_out', 'plan_limited')),
	mail_readiness text check (mail_readiness in ('ready', 'signed_out', 'plan_limited')),
	resets_at timestamptz check (resets_at is null or readiness is not distinct from 'plan_limited'),
	checked_at timestamptz not null default now(),
	models jsonb not null check (jsonb_typeof(models) = 'array'),
	unavailable_reason text,
	primary key (owner_user_id, provider)
);

alter table doc_model_choice enable row level security;
alter table doc_link_provider enable row level security;
create policy doc_model_choice_owner on doc_model_choice to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
create policy doc_link_provider_owner on doc_link_provider to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_model_choice, doc_link_provider from public, engine_reader;
grant select, insert on doc_model_choice to engine;
grant update (first_provider, first_model, first_effort, second_provider, second_model, second_effort, updated_at) on doc_model_choice to engine;
grant select, insert, delete on doc_link_provider to engine;
grant update (readiness, mail_readiness, unavailable_reason, resets_at, checked_at, models) on doc_link_provider to engine;

alter table reply_draft
	add column confirmed_doc_turn_id uuid,
	alter column proposed_by_job drop not null,
	add constraint reply_draft_confirmed_doc_turn_key unique (confirmed_doc_turn_id),
	add constraint reply_draft_confirmed_doc_turn_owner_fkey
		foreign key (confirmed_doc_turn_id, owner_user_id) references doc_turn (id, owner_user_id),
	add constraint reply_draft_one_origin check (num_nonnulls(proposed_by_job, confirmed_doc_turn_id) = 1);

create function reply_draft_doc_origin() returns trigger
language plpgsql as $$
begin
	if new.owner_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		or not exists (
			select from doc_turn t
			where t.id = new.confirmed_doc_turn_id and t.owner_user_id = new.owner_user_id
				and t.confirmation_key is not null
				and t.answer #>> '{proposal,kind}' = 'reply_draft'
				and t.answer #>> '{proposal,target,ref,kind}' = 'email'
				and t.answer #>> '{proposal,target,ref,id}' = new.email_activity_id::text
			for share
		) then
		raise exception 'a Doc draft requires its owner to confirm a reply to that email'
			using errcode = 'check_violation', constraint = 'reply_draft_doc_origin';
	end if;
	return new;
end $$;

do $$ begin
	execute format('alter function reply_draft_doc_origin set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function reply_draft_doc_origin from public;

create trigger reply_draft_doc_origin before insert on reply_draft
	for each row when (new.confirmed_doc_turn_id is not null and new.proposed_by_job is null)
	execute function reply_draft_doc_origin();

create table doc_judgment_job (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	activity_id uuid not null,
	idempotency_key uuid not null,
	created_at timestamptz not null default now(),
	kind text not null check (kind in ('email_summary', 'email_filing', 'email_split', 'introduction')),
	first_destination integer generated always as (case when kind = 'email_filing' then 1 end) stored,
	state text not null default 'queued',
	claim_id uuid unique,
	claim_until timestamptz,
	claim_source_hash bytea,
	result jsonb check (jsonb_typeof(result) = 'object'),
	unique (id, kind),
	unique (owner_user_id, idempotency_key),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (activity_id, owner_user_id) references email_mailbox on delete cascade,
	check ((state = 'working' and claim_id is not null and claim_until is not null
			and claim_source_hash is not null and result is null)
		or (state in ('queued', 'failed', 'answered') and claim_id is null and claim_until is null
			and claim_source_hash is null and ((state = 'answered') = (result is not null)))
	)
);

alter table doc_judgment_job enable row level security;
create policy doc_judgment_owner on doc_judgment_job to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_judgment_job from public, engine_reader;
grant select on doc_judgment_job to engine;
grant update (state, claim_id, claim_until, claim_source_hash, result) on doc_judgment_job to engine;

create function queue_email_summary(email_id uuid) returns void
language plpgsql security definer as $$
begin
	insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind)
	select m.user_id, e.activity_id, e.activity_id, 'email_summary'
	from email e join email_mailbox m using (activity_id)
	join app_user u on u.id = m.user_id
	where current_setting('engine.job', true) = 'mail_capture'
		and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and u.is_account_partner and e.activity_id = email_id
		and not exists (select from email_current_summary s where s.activity_id = e.activity_id)
		and not exists (select from lead_email_source s where s.activity_id = e.activity_id)
		and not exists (
			select from lead_source_sender s
			where lower(s.address) = e.sender or s.domain = split_part(e.sender, '@', 2)
		)
	on conflict (owner_user_id, idempotency_key) do nothing;

	if current_setting('engine.doc_mail_work_ready', true) = '[]'
		and current_setting('engine.job', true) = 'mail_capture' then
		perform set_config('engine.doc_mail_work_ready', coalesce((
			select jsonb_agg(j.id order by j.id)::text from doc_judgment_job j
			where j.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
				and j.activity_id = email_id and j.state = 'queued' and j.kind <> 'follow_up_draft'
		), '[]'), true);
	end if;
end;
$$;

do $$ begin
	execute format('alter function queue_email_summary set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function queue_email_summary from public;
grant execute on function queue_email_summary to engine;

-- Two captures can both pass the not-exists check. The index keeps one row.
create unique index doc_judgment_job_one_split on doc_judgment_job (activity_id) where kind = 'email_split';

-- One split per email, whichever mailbox captured it first.
create function queue_email_split(email_id uuid) returns void
language sql security definer as $$
	insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind)
	select m.user_id, e.activity_id, md5('email_split:' || e.activity_id)::uuid, 'email_split'
	from email e join email_mailbox m using (activity_id)
	join app_user u on u.id = m.user_id
	where current_setting('engine.job', true) = 'mail_capture'
		and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and u.is_account_partner and e.activity_id = email_id and e.authored is null
		and not exists (select from doc_judgment_job j where j.activity_id = e.activity_id and j.kind = 'email_split')
		and not exists (select from lead_email_source s where s.activity_id = e.activity_id)
		and not exists (
			select from lead_source_sender s
			where lower(s.address) = e.sender or s.domain = split_part(e.sender, '@', 2)
		)
	on conflict do nothing;
$$;

do $$ begin
	execute format('alter function queue_email_split set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function queue_email_split from public;
grant execute on function queue_email_split to engine;

create unique index doc_judgment_job_one_introduction on doc_judgment_job (activity_id) where kind = 'introduction';
create index doc_judgment_job_active_by_owner on doc_judgment_job (owner_user_id, state)
	where state in ('queued', 'working');

create function queue_introduction(email_id uuid) returns void
language sql security definer as $$
	insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind)
	select m.user_id, m.activity_id, md5('introduction:' || m.activity_id)::uuid, 'introduction'
	from email_mailbox m join app_user u on u.id = m.user_id
	where current_setting('engine.job', true) = 'mail_capture'
		and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and u.is_account_partner and m.activity_id = email_id
	on conflict do nothing;
$$;

do $$ begin
	execute format('alter function queue_introduction set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function queue_introduction from public;
grant execute on function queue_introduction to engine;

alter table introduction add foreign key (source_job_id) references doc_judgment_job on delete restrict;
alter table introduction enable row level security;
create policy confirmed_introduction on introduction to engine, engine_reader
	using (confirmed) with check (confirmed or current_setting('engine.job', true) = 'mail_capture');
create policy remove_recorded_introduction on introduction as restrictive for delete to engine
	using (confirmed and source_job_id is null);

-- A recorded row wins, including when a partner records it after the mail job.
create function keep_recorded_introduction() returns trigger
language plpgsql security definer as $$
begin
	perform from party where id in (new.vendor_id, new.introduced_party_id) order by id for key share;
	perform pg_advisory_xact_lock(hashtextextended('introduction:' || new.vendor_id, 0));
	if new.confirmed then
		delete from introduction i where not i.confirmed and i.id <> new.id
			and (i.vendor_id, i.made_by, i.introduced_party_id) = (new.vendor_id, new.made_by, new.introduced_party_id)
			and (new.introduced_on is null or i.introduced_on = new.introduced_on);
	elsif exists (
		select from introduction i where i.id <> new.id
			and (i.vendor_id, i.made_by, i.introduced_party_id) = (new.vendor_id, new.made_by, new.introduced_party_id)
			and (i.introduced_on is null or i.introduced_on = new.introduced_on)
	) then
		if tg_when = 'AFTER' then
			delete from introduction where id = new.id;
		end if;
		return null;
	end if;
	return new;
end $$;

do $$ begin
	execute format('alter function keep_recorded_introduction set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function keep_recorded_introduction from public;
create trigger keep_recorded_introduction before insert or update of introduced_on, confirmed on introduction
	for each row execute function keep_recorded_introduction();

-- The old row must move before discarding a duplicate so a party merge can release its foreign keys.
create trigger dedup_moved_introduction after update of vendor_id, introduced_party_id on introduction
	for each row when (old.vendor_id <> new.vendor_id or old.introduced_party_id <> new.introduced_party_id)
	execute function keep_recorded_introduction();

create table doc_judgment_destination (
	job_id uuid not null,
	job_kind text generated always as ('email_filing') stored,
	position integer not null check (position > 0),
	deal_id uuid references deal,
	vendor_id uuid references party,
	vendor_role text generated always as ('vendor') stored,
	primary key (job_id, position),
	foreign key (job_id, job_kind) references doc_judgment_job (id, kind) on delete cascade,
	-- The merge moves roles first, then follows the party reference above.
	foreign key (vendor_id, vendor_role) references party_role (party_id, role) deferrable initially deferred,
	check (num_nonnulls(deal_id, vendor_id) = 1)
);

-- A filing job and its first destination must be written in the same transaction.
alter table doc_judgment_job add foreign key (id, first_destination)
	references doc_judgment_destination (job_id, position) deferrable initially deferred;

alter table doc_judgment_destination enable row level security;
create policy doc_judgment_destination_owner on doc_judgment_destination to engine using (
	exists (select 1 from doc_judgment_job where id = job_id)
);
revoke all on doc_judgment_destination from public, engine_reader;
grant select on doc_judgment_destination to engine;

create or replace function mail_sender_vendors(email_id uuid) returns setof uuid
language sql stable as $$
	with senders as (
		select p.party_id, (a.happened_at at time zone 'America/Chicago')::date as sent_on
		from email e join activity a on a.id = e.activity_id
		join party_email p on p.address = e.sender where e.activity_id = email_id
		limit 2
	)
	select v.party_id from senders p join party_role v on v.role = 'vendor'
	where (select count(*) from senders) = 1 and not exists (select from app_user where id = p.party_id)
		and (v.party_id = p.party_id or exists (select from party_company c
			where c.person_id = p.party_id and c.company_id = v.party_id
				and (c.started_on is null or c.started_on <= p.sent_on)
				and (c.ended_on is null or c.ended_on >= p.sent_on)));
$$;

revoke execute on function mail_sender_vendors from public;
grant execute on function mail_sender_vendors to engine;

create or replace function queue_email_filing(email_id uuid, extra_deal_ids uuid[] default '{}'::uuid[]) returns void
language sql security definer as $$
	with source as (
		select e.*, m.user_id from email e join email_mailbox m using (activity_id)
		where e.activity_id = email_id and current_setting('engine.job', true) = 'mail_capture'
			and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and exists (select from app_user u where u.id = m.user_id and u.is_account_partner)
			and not exists (select from lead_email_source l where l.activity_id = e.activity_id)
			and not exists (select from lead_source_sender l
				where lower(l.address) = e.sender or l.domain = split_part(e.sender, '@', 2))
			and not exists (select from proposal p where p.activity_id = email_id
				and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed'))
	), candidates(deal_id, vendor_id) as (
		select distinct a.deal_id, null::uuid from source s
		join email t on t.activity_id = s.activity_id or t.conversation_id = s.conversation_id
		join activity_about a on a.activity_id = t.activity_id
		where a.deal_id is not null and coalesce((select phase from deal_phase_change
			where deal_id = a.deal_id order by happened_at desc limit 1), '') not in ('closed', 'dead')
		union
		select d.deal_id, null::uuid from source cross join deal_state d
		where d.deal_id = any(extra_deal_ids) and d.cohort = 'open' and not d.parked
		union
		select null::uuid, v.party_id from source s cross join mail_sender_vendors(s.activity_id) v(party_id)
	), allowed as (
		select * from candidates c where not exists (
			select from change h where h.table_name = 'activity_about' and h.action = 'delete'
				and h.changed_by_user_id is not null and h.old_value->>'activity_id' = email_id::text
				and (h.old_value->>'deal_id' = c.deal_id::text or h.old_value->>'party_id' = c.vendor_id::text)
		)
	), queued as (
		insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind)
		select user_id, activity_id, md5('email_filing:' || email_id)::uuid, 'email_filing'
		from source where exists (select from allowed)
		on conflict (owner_user_id, idempotency_key) do nothing returning id
	)
	insert into doc_judgment_destination (job_id, position, deal_id, vendor_id)
	select id, row_number() over (order by deal_id nulls last, vendor_id), deal_id, vendor_id
	from queued cross join allowed;
$$;

do $$ begin
	execute format('alter function mail_sender_vendors set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function queue_email_filing set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function queue_email_filing from public;
grant execute on function queue_email_filing to engine;

-- The partner login reads through these views, never the tables. Both partners see every call.
create schema next_partner;
grant usage on schema next_partner to engine, engine_reader;

create view next_partner.activity as
	select a.* from activity a;

create view next_partner.next_step as
	select s.call_activity_id, s.call_contact_party_id, s.call_kind, s.changed_at, s.changed_by_job,
		s.changed_by_user_id, s.changed_for_user_id, s.created_at, s.deal_id, s.done_at, s.due_on, s.hold_until,
		s.home_call_follow_up_id, s.home_step_id, s.id, s.item_bullets, s.item_title, s.owner_party_id, s.party_id,
		s.property_id, s.resolution, s.resolution_event_id, s.resolved_at, s.source_ref,
		s.status, s.what, s.call_evidence_quote, s.resolution_reason
	from next_step s;

create view next_partner.deal_phase_change as
	-- Plain columns let a deal filter reach the table instead of checking every row.
	select m.deal_id, m.happened_at, m.phase, m.reason,
		m.call_activity_id, m.call_move_id, m.call_kind, m.changed_by_user_id, m.changed_by_job,
		m.changed_for_user_id, m.changed_at, m.source_event_id
	from deal_phase_change m;

create view next_partner.imported_automatic_phase_move as
	select c.source_event_id, c.deal_id, c.happened_at, c.prior_phase, c.reason
	from imported_automatic_phase_move c;

create view next_partner.proposal as
	select p.activity_id, p.activity_kind, p.call_deal_id, p.candidate_id, p.changed_at, p.changed_by_job,
		p.changed_by_user_id, p.changed_for_user_id, p.created_at, p.deal_id, p.decided_at, p.decided_by_user_id,
		p.due_on, p.due_source, p.filed_deal_id, p.filed_vendor_id, p.filing_reason,
		p.filing_scope, p.from_phase, p.from_stage, p.held_deal_id, p.how_found, p.id, p.keeps_deal_date, p.kind,
		p.lead_role, p.merged_step_id, p.next_step_id, p.owner_party_id, p.party_id, p.phase_on, p.phase_stated,
		p.property_id, p.proposed_by_job, p.status, p.step_seen_at, p.strength, p.superseded_reason, p.to_phase,
		p.to_stage, p.evidence, p.reason, p.dismiss_reason, p.what
	from proposal p;

create view next_partner.lead_stage_move as
	select m.* from lead_stage_move m;

-- Each partner reads only their own updates. A checklist update whose item is gone keeps no wording.
create view next_partner.home_update with (security_barrier = true) as
	select u.id, u.user_id, u.deal_id, u.kind,
		case when u.checklist_item_ref like 'deal-item:%' then
			case when exists (
				select from next_step s
				where s.deal_id = u.deal_id and 'deal-item:' || s.id = u.checklist_item_ref
			) then u.what
			else 'A deal checklist item is due. Open the deal checklist for details.' end
		else u.what end as what,
		u.checklist_item_ref, u.due_on, u.property_id, u.created_at, u.read_at,
		u.changed_by_user_id, u.changed_by_job, u.changed_for_user_id, u.changed_at, u.held_until
	from home_update u
	where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;

create view next_partner.change with (security_barrier = true) as
	-- Preserve audit keys so the planner can use the table-name index condition.
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what' else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what' else c.new_value end as new_value,
		c.merge_of, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id, c.changed_at
	from change c
	where case
	when c.table_name = 'lead_stage_move' then exists (
		select from lead_stage_move m left join next_partner.activity a on a.id = m.activity_id
		where m.id = (c.record ->> 'id')::uuid and (m.activity_id is null or a.id is not null))
	when c.table_name = 'home_update' then exists (
		select from next_partner.home_update u where u.id = (c.record ->> 'id')::uuid)
	else true end;

create view next_partner.imported_change as
	select visible.* from imported_change c
	cross join lateral jsonb_populate_record(c, jsonb_build_object('source_event',
		c.source_event - array['human_quote', 'agent_rationale'])) visible;

alter view deal_imported_history set (security_invoker = false);
create view next_partner.deal_imported_history as
	select h.deal_id, h.events from deal_imported_history h;

create view next_partner.deal_next_date as
	select distinct on (s.deal_id) s.deal_id, s.due_on from next_partner.next_step s
	where s.deal_id is not null and s.item_title is null and (s.status = 'open' or (
		(s.id, s.done_at) in (select p.next_step_id, p.decided_at from next_partner.proposal p where p.keeps_deal_date)
		and not exists (select from next_partner.next_step newer where newer.deal_id = s.deal_id
			and newer.item_title is null and newer.created_at > s.done_at
			and (newer.call_activity_id is not null) = (s.call_activity_id is not null))))
	order by s.deal_id, (s.call_activity_id is not null), s.created_at desc, s.id desc;

revoke all on activity, next_step, proposal, deal_phase_change, lead_stage_move, change, imported_change,
	imported_automatic_phase_move, imported_deal_history, deal_imported_history, home_update, doc_turn
	from public, engine_reader;
revoke select (deal_id, happened_at, phase, call_activity_id, call_kind, call_move_id,
	changed_at, changed_by_user_id, changed_by_job, changed_for_user_id) on deal_phase_change from engine_reader;
revoke execute on function everything_about_deal(uuid), everything_about_party(uuid), activity_entry(activity)
	from public, engine_reader;
grant execute on function everything_about_deal(uuid), everything_about_party(uuid), activity_entry(activity) to engine;
grant select on next_partner.activity, next_partner.next_step, next_partner.deal_phase_change,
	next_partner.imported_automatic_phase_move, next_partner.proposal, next_partner.lead_stage_move,
	next_partner.home_update, next_partner.change, next_partner.imported_change,
	next_partner.deal_imported_history, next_partner.deal_next_date to engine_reader;
grant select on next_partner.home_update to engine;

-- Knowledge store. Keep this section in step with add-knowledge-store.sql.
alter table market_city add column retired_on date check (isfinite(retired_on));
grant update (retired_on) on market_city to engine;
alter table deal add column market_city text,
	add foreign key (market_id, market_city) references market_city (market_id, city),
	add check (market_city is null or market_id is not null);
grant update (market_city) on deal to engine;

create table property_market_city (
	property_id uuid not null references property,
	market_id uuid not null,
	city text not null,
	source_locator text not null check (source_locator ~ '\S'),
	observed_on date not null check (isfinite(observed_on)),
	last_checked_on date not null check (isfinite(last_checked_on)),
	confirmed_address text not null check (confirmed_address ~ '\S'),
	confirmed_county_fips county_fips not null,
	primary key (property_id, market_id),
	foreign key (market_id, city) references market_city (market_id, city),
	check (observed_on <= last_checked_on)
);

create table deal_town_history (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	property_id uuid not null references property,
	market_id uuid not null,
	city text not null,
	confirmed_county_fips county_fips not null,
	closed_on date not null check (isfinite(closed_on)),
	close_phase_at timestamptz,
	import_key text check (import_key ~ '\S'),
	evidence_locator text not null check (evidence_locator ~ '\S'),
	confirmed_by_user_id uuid not null,
	confirmer_is_partner boolean generated always as (true) stored,
	confirmed_at timestamptz not null default statement_timestamp(),
	supersedes_id uuid unique references deal_town_history,
	foreign key (confirmed_by_user_id, confirmer_is_partner) references app_user (id, is_account_partner),
	foreign key (market_id, city) references market_city (market_id, city),
	foreign key (deal_id, close_phase_at) references deal_phase_change (deal_id, happened_at),
	check (num_nonnulls(close_phase_at, import_key) = 1)
);
create unique index deal_town_history_original on deal_town_history
	(deal_id, property_id, close_phase_at, import_key) nulls not distinct where supersedes_id is null;

create function valid_evidence_locators(locators text[]) returns boolean
language sql immutable
return cardinality(locators) > 0 and not exists (
	select from unnest(locators) locator where locator is null or locator !~ '\S'
);

create table deal_town_history_agent (
	history_id uuid not null references deal_town_history,
	party_id uuid not null references party,
	evidence_locators text[] not null check (valid_evidence_locators(evidence_locators)),
	primary key (history_id, party_id)
);

create extension if not exists pg_trgm with schema public;

create index doc_conversation_title_trgm on doc_conversation using gin (title public.gin_trgm_ops);
create index doc_turn_question_trgm on doc_turn using gin (question public.gin_trgm_ops)
	where state <> 'cancelled';
create index doc_turn_answer_text_trgm on doc_turn using gin ((answer ->> 'text') public.gin_trgm_ops)
	where state <> 'cancelled';

create table knowledge_import_reconciliation (
	source_key text primary key check (source_key ~ '\S'),
	source_fingerprint text not null check (source_fingerprint ~ '^[0-9a-f]{64}$'),
	disposition text not null check (disposition in ('represented', 'archived', 'unresolved'))
);
revoke all on knowledge_import_reconciliation from public, engine, engine_reader;

create table knowledge_item (
	id uuid primary key default gen_random_uuid(),
	kind text not null check (kind in ('workflow', 'playbook', 'rule_of_thumb', 'market_observation',
		'lender_term', 'company_rule', 'doctrine', 'procedure', 'rubric', 'lesson')),
	private_to_user_id uuid,
	owner_is_partner boolean generated always as (true) stored,
	foreign key (private_to_user_id, owner_is_partner) references app_user (id, is_account_partner),
	check (kind <> 'workflow' or private_to_user_id is null)
);

create table knowledge_revision (
	item_id uuid not null references knowledge_item,
	version integer not null check (version > 0),
	title text not null check (title ~ '\S'),
	notes text check (notes ~ '\S'),
	status text not null default 'draft'
		check (status in ('draft', 'proposed', 'approved', 'declined', 'retired', 'reference')),
	effective_on date check (isfinite(effective_on)),
	last_checked_on date check (isfinite(last_checked_on)),
	approved_by_user_id uuid,
	approved_at timestamptz check (isfinite(approved_at)),
	approver_is_partner boolean generated always as (true) stored,
	import_key text unique check (import_key ~ '\S'),
	measure text,
	unit text,
	amount numeric,
	upper_amount numeric,
	denominator numeric,
	denominator_unit text,
	age_band text,
	vendor_party_id uuid,
	loan_program text,
	expires_on date check (isfinite(expires_on)),
	home_review_id uuid not null default gen_random_uuid() unique,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	gate_on text[] not null default '{}'::text[]
		constraint knowledge_revision_gate_on_check check (
			coalesce(array_ndims(gate_on), 0) <= 1
			and array_position(gate_on, null) is null
			and gate_on <@ array['advisory', 'email_draft', 'save_plan', 'deal_save', 'document_draft', 'marketing_post']::text[]
		),
	search_vector tsvector generated always as (
		setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
		setweight(to_tsvector('english', coalesce(notes, '')), 'B')
	) stored,
	foreign key (vendor_party_id, loan_program) references vendor_loan_program match full on update cascade,
	primary key (item_id, version),
	foreign key (approved_by_user_id, approver_is_partner) references app_user (id, is_account_partner),
	check (case when status in ('approved', 'retired') then
		num_nonnulls(effective_on, last_checked_on, approved_by_user_id, approved_at) = 4
		else num_nonnulls(approved_by_user_id, approved_at) = 0 end)
);

create unique index knowledge_revision_one_proposal on knowledge_revision (item_id)
	where status = 'proposed';
create index knowledge_revision_search_idx on knowledge_revision using gin (search_vector);
create index knowledge_revision_title_trgm_idx on knowledge_revision using gin (title public.gin_trgm_ops);
create index knowledge_revision_gate_on_idx on knowledge_revision using gin (gate_on)
	where cardinality(gate_on) > 0;

create table knowledge_source (
	id uuid primary key default gen_random_uuid(),
	item_id uuid not null,
	version integer not null,
	observed_on date check (isfinite(observed_on)),
	locator text check (locator ~ '\S'),
	document_id uuid references document,
	activity_id uuid references activity,
	deal_id uuid references deal,
	foreign key (item_id, version) references knowledge_revision,
	check (num_nonnulls(locator, document_id, activity_id, deal_id) = 1),
	unique nulls not distinct (item_id, version, locator, document_id, activity_id, deal_id)
);

create table knowledge_topic (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (label ~ '\S')
);

create table knowledge_revision_topic (
	item_id uuid not null,
	version integer not null,
	topic text not null references knowledge_topic,
	primary key (item_id, version, topic),
	foreign key (item_id, version) references knowledge_revision
);

create table knowledge_concept (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (btrim(label) = label and label <> '' and label ~ '\S'),
	definition text not null check (definition ~ '\S'),
	kind text not null check (kind in ('term', 'posture', 'clause', 'calculation', 'document_type'))
);

create table knowledge_concept_synonym (
	alias text primary key check (alias = lower(btrim(alias)) and alias <> '' and alias ~ '\S'),
	concept text not null references knowledge_concept (slug)
);
create index knowledge_concept_synonym_concept on knowledge_concept_synonym (concept);
create index knowledge_concept_synonym_trgm on knowledge_concept_synonym using gin (alias public.gin_trgm_ops);

create table knowledge_supersession (
	item_id uuid not null,
	version integer not null,
	supersedes_item_id uuid not null references knowledge_item (id),
	primary key (item_id, version, supersedes_item_id),
	foreign key (item_id, version) references knowledge_revision (item_id, version),
	constraint knowledge_supersession_not_self check (item_id <> supersedes_item_id)
);
create index knowledge_supersession_superseded on knowledge_supersession (supersedes_item_id);

create function knowledge_partner() returns uuid
language sql stable
return (
	select id from app_user
	where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
		and nullif(current_setting('engine.job', true), '') is null
);

create function knowledge_business_day() returns date
language sql stable
return (now() at time zone 'America/Chicago')::date;

alter table property_market_city add column home_review_id uuid not null default gen_random_uuid() unique;

alter table home_mark
	add column knowledge_revision_id uuid references knowledge_revision (home_review_id),
	add column town_confirmation_id uuid references property_market_city (home_review_id);
alter table home_mark
	alter column item_id set expression as (coalesce(next_step_id, call_follow_up_id, home_update_id, proposal_id, reply_draft_id,
		knowledge_revision_id, town_confirmation_id)),
	alter column item_kind set expression as (
		case when next_step_id is not null then 'next_step'
			when call_follow_up_id is not null then 'call_follow_up'
			when home_update_id is not null then 'home_update'
			when proposal_id is not null then 'proposal'
			when reply_draft_id is not null then 'reply_draft'
			when knowledge_revision_id is not null then 'knowledge_revision'
			when town_confirmation_id is not null then 'town_confirmation' end),
	drop constraint home_mark_one_item,
	drop constraint home_mark_drop_kind,
	add constraint home_mark_one_item check (num_nonnulls(next_step_id, call_follow_up_id, home_update_id,
		proposal_id, reply_draft_id, knowledge_revision_id, town_confirmation_id) = 1),
	add constraint home_mark_drop_kind check (disposition is distinct from 'dropped' or item_kind in (
		'call_follow_up', 'home_update', 'reply_draft', 'knowledge_revision', 'town_confirmation')),
	add constraint home_mark_knowledge_disposition check (
		item_kind not in ('knowledge_revision', 'town_confirmation') or waiting_on_party_id is null);
alter table home_mark enable row level security;
create policy home_mark_knowledge_owner on home_mark to engine, engine_reader using (
	item_kind not in ('knowledge_revision', 'town_confirmation') or user_id = knowledge_partner()
) with check (
	item_kind not in ('knowledge_revision', 'town_confirmation') or user_id = knowledge_partner() and (
		knowledge_revision_id is not null and exists (
			select from knowledge_revision r where r.home_review_id = knowledge_revision_id)
		or town_confirmation_id is not null and exists (
			select from property_market_city t where t.home_review_id = town_confirmation_id)
	)
);

create function valid_knowledge_amounts(metric text, quantity numeric, upper_quantity numeric, base_quantity numeric)
returns boolean language sql immutable
return (
	quantity >= 0 and quantity < 'Infinity'::numeric
	and (upper_quantity is null or (upper_quantity > quantity and upper_quantity < 'Infinity'::numeric))
	and (metric not in ('practice_count', 'population', 'households', 'median_household_income', 'age_band_population')
		or upper_quantity is null)
	and (metric not in ('practice_count', 'population', 'households', 'age_band_population', 'loan_term')
		or quantity = trunc(quantity) and (upper_quantity is null or upper_quantity = trunc(upper_quantity)))
	and (metric <> 'loan_term' or quantity > 0)
	and (metric <> 'ltv' or coalesce(upper_quantity, quantity) <= 1)
	and case when metric = 'vacant_area' then
		base_quantity > 0 and base_quantity < 'Infinity'::numeric
			and coalesce(upper_quantity, quantity) <= base_quantity
		else base_quantity is null end
);

create function check_knowledge_measure(item_kind text, r knowledge_revision) returns void
language plpgsql as $$
begin
	if item_kind not in ('rule_of_thumb', 'market_observation', 'lender_term') then
		-- A generated lesson may expire so a stale tactic stops guiding posts on its own.
		if num_nonnulls(r.measure, r.unit, r.amount, r.upper_amount, r.denominator, r.denominator_unit,
			r.age_band, r.vendor_party_id, r.loan_program) = 0 and (r.expires_on is null or item_kind = 'lesson') then
			return;
		end if;
	elsif r.amount is not null and valid_knowledge_amounts(r.measure, r.amount, r.upper_amount, r.denominator)
		and (r.measure = 'age_band_population' and r.age_band in ('0_17','18_34','35_54','55_64','65_plus')
			or r.measure <> 'age_band_population' and r.age_band is null)
		and (r.measure = 'vacant_area' and r.denominator_unit = 'square_feet'
			or r.measure <> 'vacant_area' and r.denominator_unit is null)
		and (case item_kind
			when 'rule_of_thumb' then
				(r.measure, r.unit) = ('space_per_operatory', 'square_feet_per_operatory')
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'market_observation' then
				(r.measure, r.unit) in (('asking_rent', 'usd_per_square_foot_per_year'),
					('vacant_area', 'square_feet'), ('practice_count', 'practice_locations'),
					('population', 'people'), ('households', 'households'),
					('median_household_income', 'usd'), ('age_band_population', 'people'))
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'lender_term' then
				(r.measure, r.unit) in (('loan_amount', 'usd'), ('loan_term', 'months'),
					('ltv', 'fraction'), ('minimum_dscr', 'ratio'))
				and num_nonnulls(r.vendor_party_id, r.loan_program) = 2
				and (r.expires_on is null or r.effective_on is null or r.expires_on > r.effective_on)
			end) then
		return;
	end if;
	raise exception 'Knowledge measure, unit, or value is invalid' using errcode = 'check_violation';
end $$;

create function knowledge_owner_copy() returns boolean
language sql stable
return current_setting('engine.job', true) is not distinct from 'old_system' and pg_has_role(
	coalesce(nullif(current_setting('role', true), 'none'), session_user::text)::name,
	(select relowner from pg_class where oid = 'knowledge_revision'::regclass), 'USAGE'
);

create function guard_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	copying boolean := new.import_key is not null and knowledge_owner_copy();
	marketing boolean := coalesce(new.import_key like 'marketing:generated:%', false);
	detector_job boolean := marketing and new.import_key like 'marketing:generated:detector:%'
		and current_setting('engine.job', true) is not distinct from 'review_close';
	item knowledge_item;
	latest integer;
begin
	select * into item from knowledge_item where id = new.item_id for update;
	if tg_op = 'UPDATE' and new.vendor_party_id is distinct from old.vendor_party_id
		and new.vendor_party_id = merge_survivor(old.vendor_party_id)
		and (to_jsonb(new) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) =
			(to_jsonb(old) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) then
		return new;
	end if;
	if not found or (item.private_to_user_id is not null and item.private_to_user_id is distinct from partner
		and not copying and not detector_job) then
		raise exception 'Knowledge item unavailable' using errcode = 'no_data_found';
	end if;
	if cardinality(new.gate_on) > 0 and item.kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	perform check_knowledge_measure(item.kind, new);
	if tg_op = 'UPDATE' and new.status in ('approved', 'retired') then
		perform lock_knowledge_scope_markets(new.item_id);
	end if;
	select version into latest from knowledge_revision where item_id = new.item_id order by version desc limit 1;
	if tg_op = 'INSERT' then
		if new.status <> 'draft' or (new.version is not null and new.version <> coalesce(latest, 0) + 1) then
			raise exception 'Knowledge revisions start as the next draft' using errcode = 'check_violation';
		end if;
		if exists (
			select from knowledge_revision where (item_id, version) = (new.item_id, latest)
				and (status = 'proposed' or status = 'draft' and partner is null)
		) then
			raise exception 'Knowledge item already has a pending revision' using errcode = 'unique_violation';
		end if;
		new.version := coalesce(latest, 0) + 1;
		new.approved_by_user_id := null;
		new.approved_at := null;
		return new;
	end if;

	if old.version <> latest then
		raise exception 'Knowledge revision is stale' using errcode = 'no_data_found';
	end if;
	if (new.item_id, new.version, new.import_key) is distinct from (old.item_id, old.version, old.import_key)
		or old.status not in ('draft', 'proposed') then
		raise exception 'Knowledge revision is sealed or stale' using errcode = 'check_violation';
	end if;
	if old.status = 'proposed' and new.status = 'proposed' and partner is not null
		and new.import_key like 'marketing:generated:edit:%' and starts_with(new.notes, old.notes || E'\n\n')
		and to_jsonb(new) - array['notes', 'search_vector', 'approver_is_partner'] =
			to_jsonb(old) - array['notes', 'search_vector', 'approver_is_partner'] then
		return new;
	end if;
	if marketing and old.status = 'draft' and new.status = 'proposed' and (partner is not null or detector_job) then
		return new;
	end if;
	if old.status = 'proposed' and (new.title, new.notes, new.measure, new.unit, new.amount, new.upper_amount, new.denominator,
		new.denominator_unit, new.age_band, new.vendor_party_id, new.loan_program, new.expires_on, new.gate_on)
		is distinct from (old.title, old.notes, old.measure, old.unit, old.amount, old.upper_amount,
			old.denominator, old.denominator_unit, old.age_band, old.vendor_party_id, old.loan_program, old.expires_on, old.gate_on) then
		raise exception 'Knowledge proposal content is sealed' using errcode = 'check_violation';
	end if;
	if copying and old.status = 'draft' and new.status = 'reference' then
		return new;
	end if;
	if new.status <> old.status and (partner is null or not (
		old.status = 'draft' and ((item.kind = 'lesson' and new.status = 'reference')
			or (item.kind <> 'lesson' and new.status = 'proposed'))
		or old.status = 'proposed' and (new.status in ('approved', 'declined')
			or (new.status = 'retired' and item.kind <> 'workflow'))
	)) or (old.status = 'proposed' and new.status = 'proposed') then
		raise exception 'Knowledge transition requires an eligible revision and a direct partner'
			using errcode = 'check_violation';
	end if;

	new.approved_by_user_id := case when new.status in ('approved', 'retired') then partner end;
	new.approved_at := case when new.status in ('approved', 'retired') then statement_timestamp() end;
	return new;
end $$;

create function check_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	item_kind text;
	prior_date date;
begin
	select kind into item_kind from knowledge_item where id = new.item_id;
	if cardinality(new.gate_on) > 0 and item_kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	if (item_kind in ('doctrine', 'playbook', 'lesson', 'company_rule', 'procedure', 'rubric')
		or new.status = 'retired') and new.notes is null then
		raise exception 'Knowledge revision needs notes' using errcode = 'check_violation';
	end if;
	if item_kind = 'company_rule' and new.status in ('proposed', 'approved') and not exists (
		select from knowledge_scope where (item_id, version) = (new.item_id, new.version)
	) then
		raise exception 'Company rule needs a scope' using errcode = 'check_violation';
	end if;
	if new.status in ('approved', 'retired') then
		if item_kind = 'lesson' and not coalesce(new.import_key like 'marketing:generated:%', false) then
			raise exception 'Knowledge kind cannot be approved' using errcode = 'check_violation';
		end if;
		if not exists (select from knowledge_revision_topic where (item_id, version) = (new.item_id, new.version)) then
			raise exception 'Knowledge revision needs a topic' using errcode = 'check_violation';
		end if;
		if new.last_checked_on > (new.approved_at at time zone 'America/Chicago')::date
			or not exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version))
			or exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version)
				and observed_on > new.last_checked_on) then
			raise exception 'Knowledge revision needs a source checked by approval' using errcode = 'check_violation';
		end if;
		if new.status = 'approved' then
			perform check_knowledge_scope_approval(new.item_id, new.version, new.measure, item_kind);
		end if;
		if item_kind = 'market_observation' then
			perform check_observation_counties(new.item_id);
		end if;
		select max(effective_on) into prior_date from knowledge_revision
		where item_id = new.item_id and version < new.version and status in ('approved', 'retired');
		if new.effective_on < prior_date or (new.status = 'retired' and prior_date is null) then
			raise exception 'Knowledge effective dates must follow the revision chain' using errcode = 'check_violation';
		end if;
	end if;
	return null;
end $$;

create trigger guard_knowledge_revision before insert or update on knowledge_revision
	for each row execute function guard_knowledge_revision();
create constraint trigger check_knowledge_revision after update on knowledge_revision
	deferrable initially deferred for each row when (old.status is distinct from new.status)
	execute function check_knowledge_revision();
create function decide_knowledge_revision(wanted_item uuid, wanted_version integer, expected_status text,
	result_status text, effective_day date default null, checked_day date default null)
returns knowledge_revision
language plpgsql as $$
declare
	saved knowledge_revision;
begin
	if knowledge_partner() is null or result_status not in ('proposed', 'reference', 'approved', 'declined', 'retired') then
		raise exception 'Knowledge revision unavailable' using errcode = 'no_data_found';
	end if;
	update knowledge_revision
	set status = result_status, effective_on = effective_day, last_checked_on = checked_day
	where (item_id, version, status) = (wanted_item, wanted_version, expected_status)
		and version = (select max(r.version) from knowledge_revision r where r.item_id = wanted_item)
	returning * into saved;
	if not found then
		raise exception 'Knowledge revision unavailable' using errcode = 'no_data_found';
	end if;
	return saved;
end $$;

create function knowledge_source_accessible(source_activity uuid, source_document uuid) returns boolean
language sql stable
begin atomic
	select (source_activity is null or not exists (select from email where activity_id = source_activity)
		or exists (select from email_mailbox where activity_id = source_activity and user_id = knowledge_partner()))
	and (source_document is null or exists (
		select from document d where d.id = source_document and (
			d.deal_id is not null or exists (select from party_document pd where pd.document_id = d.id)
			or not exists (select from email_document ed where ed.document_id = d.id)
				and not exists (select from reply_draft_document dd where dd.document_id = d.id)
			or exists (select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
				where ed.document_id = d.id and m.user_id = knowledge_partner())
			or exists (select from reply_draft_document dd join reply_draft r on r.id = dd.reply_draft_id
				where dd.document_id = d.id and r.owner_user_id = knowledge_partner())
		)
	));
end;

create function knowledge_source_accessible_to(
	viewer uuid,
	source_activity uuid,
	source_document uuid,
	source_deal uuid
) returns boolean
language sql stable as $$
	select viewer is not null
		and exists (select from app_user u where u.id = viewer and u.is_account_partner)
		and (source_deal is null or exists (select from deal d where d.id = source_deal))
		and (
			source_activity is null
			or (
				exists (select from activity a where a.id = source_activity)
				and (
					not exists (select from email e where e.activity_id = source_activity)
					or exists (select from email_mailbox m where m.activity_id = source_activity and m.user_id = viewer)
				)
			)
		)
		and (
			source_document is null
			or exists (
				select from document d where d.id = source_document and (
					d.deal_id is not null
					or exists (select from party_document pd where pd.document_id = d.id)
					or (
						not exists (select from email_document ed where ed.document_id = d.id)
						and not exists (select from reply_draft_document dd where dd.document_id = d.id)
					)
					or exists (
						select from email_document ed
						join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = viewer
					)
					or exists (
						select from reply_draft_document dd
						join reply_draft r on r.id = dd.reply_draft_id
						where dd.document_id = d.id and r.owner_user_id = viewer
					)
				)
			)
		);
$$;

create or replace function lock_knowledge_draft_sources(sources jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	activities uuid[];
	documents uuid[];
	deals uuid[];
	emails uuid[];
	partner_count integer;
	locked_count integer;
begin
	select array_agg(distinct activity_id) filter (where activity_id is not null),
		array_agg(distinct document_id) filter (where document_id is not null),
		array_agg(distinct deal_id) filter (where deal_id is not null)
	into activities, documents, deals
	from jsonb_to_recordset(sources) as source(activity_id uuid, document_id uuid, deal_id uuid);

	if knowledge_partner() is null then
		return false;
	end if;
	if activities is null and documents is null and deals is null then
		return true;
	end if;

	perform from app_user where is_account_partner order by id for share;
	get diagnostics partner_count = row_count;
	if partner_count < 2 then
		return false;
	end if;

	perform from deal where id = any(deals) order by id for key share;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(deals), 0) then
		return false;
	end if;

	-- Exclusive row locks hold back inserts of foreign-key links that can change access.
	perform from activity where id = any(activities) order by id for update;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(activities), 0) then
		return false;
	end if;

	perform from document where id = any(documents) order by id for update;
	get diagnostics locked_count = row_count;
	if locked_count <> coalesce(cardinality(documents), 0) then
		return false;
	end if;

	perform from party_document where document_id = any(documents)
		order by party_id, document_id for share;
	emails := coalesce(activities, '{}') || array(
		select email_activity_id from email_document where document_id = any(documents)
		order by email_activity_id, document_id for share
	);
	perform from reply_draft_document where document_id = any(documents)
		order by reply_draft_id, document_id for share;
	perform from reply_draft r where exists (
		select from reply_draft_document d where d.reply_draft_id = r.id and d.document_id = any(documents)
	) order by r.id for share;
	perform from email where activity_id = any(emails) order by activity_id for update;
	perform from email_mailbox where activity_id = any(emails)
		order by activity_id, user_id for share;
	return true;
end;
$$;

revoke execute on function lock_knowledge_draft_sources(jsonb) from public;
grant execute on function lock_knowledge_draft_sources(jsonb) to engine;

create or replace function knowledge_shared_evidence_missing(wanted_item uuid, wanted_version integer) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select knowledge_partner() is not null
		and exists (select from knowledge_item item where item.id = wanted_item and item.private_to_user_id is null)
		and (
			not exists (select from knowledge_source source
				where (source.item_id, source.version) = (wanted_item, wanted_version))
			or exists (select from knowledge_source source
				where (source.item_id, source.version) = (wanted_item, wanted_version) and exists (
					select from app_user u where u.is_account_partner and not knowledge_source_accessible_to(
						u.id, source.activity_id, source.document_id, source.deal_id)))
		);
$$;

revoke execute on function knowledge_shared_evidence_missing(uuid, integer) from public;

create or replace function require_shared_knowledge_evidence() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if knowledge_shared_evidence_missing(new.item_id, new.version) then
		raise exception 'Shared knowledge needs evidence both partners can open'
			using errcode = 'check_violation', constraint = 'knowledge_shared_evidence';
	end if;
	return new;
end $$;

revoke execute on function require_shared_knowledge_evidence() from public;

create or replace trigger require_shared_knowledge_evidence before update on knowledge_revision
	for each row when (new.status = 'approved' and old.status <> 'approved')
	execute function require_shared_knowledge_evidence();

create function current_knowledge_revision(wanted_item uuid, on_day date default knowledge_business_day())
returns setof knowledge_revision
language sql stable as $$
	select current_revision.* from (
		select r.* from knowledge_revision r
		where r.item_id = wanted_item and r.status in ('approved', 'retired') and r.effective_on <= on_day
		order by r.version desc limit 1
	) current_revision where status = 'approved' and (expires_on is null or on_day < expires_on) and exists (
		select from knowledge_source source where (source.item_id, source.version) =
			(current_revision.item_id, current_revision.version)
			and knowledge_source_accessible(source.activity_id, source.document_id)
	);
$$;

create function live_knowledge_revision(wanted_item uuid, on_day date default knowledge_business_day())
returns setof knowledge_revision
language sql stable as $$
	select r.* from current_knowledge_revision(wanted_item, on_day) r
	where not exists (
		select from knowledge_supersession s
		cross join lateral current_knowledge_revision(s.item_id, on_day) newer
		where s.supersedes_item_id = wanted_item
			and newer.version = s.version
	);
$$;

create or replace function doc_share_visible_turns(history jsonb, recipient uuid)
returns jsonb language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb)
	from (
		select turn, position, bool_and(
			case when jsonb_typeof(turn -> 'evidence') = 'array' then not exists (
				select from jsonb_array_elements(turn -> 'evidence') evidence
				cross join lateral (
					select evidence ->> 'kind' as kind,
						case when pg_input_is_valid(evidence ->> 'id', 'uuid')
							then (evidence ->> 'id')::uuid end as id
				) ref
				where not case kind
					when 'deal' then exists (select from deal where deal.id = ref.id)
					when 'client' then exists (select from client where party_id = ref.id)
					when 'lead' then exists (
						select from party_role r where party_id = ref.id and role = 'lead'
						and stage not in ('active_deal', 'closed_won') and lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					when 'knowledge' then exists (
						select from knowledge_item i
						join knowledge_revision r on r.item_id = i.id
						where i.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and (
								not (evidence ? 'version')
								or (
									pg_input_is_valid(evidence ->> 'version', 'integer')
									and r.version = (evidence ->> 'version')::integer
								)
							)
							and exists (
								select from knowledge_source s
								where (s.item_id, s.version) = (r.item_id, r.version)
									and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
							)
					)
					when 'knowledge_source' then exists (
						select from knowledge_source s
						join knowledge_item i on i.id = s.item_id
						join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version)
						where s.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
$$;

alter table change enable row level security;
create policy exclude_knowledge_change on change for select to engine using (
	table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override')
	and (table_name <> 'home_mark' or coalesce(record ->> 'item_kind', '') not in ('knowledge_revision', 'town_confirmation')
		or record ->> 'user_id' = knowledge_partner()::text)
);

alter table save_receipt add column knowledge_item_id uuid references knowledge_item;
alter table save_receipt enable row level security;
create policy legacy_receipt on save_receipt to engine, engine_reader using (knowledge_item_id is null);
revoke insert on save_receipt from engine;
grant insert (idempotency_key, created_at, verb, request_hash, answer) on save_receipt to engine;

alter table save_receipt add column knowledge_user_id uuid references app_user;
alter policy legacy_receipt on save_receipt using (knowledge_item_id is null and knowledge_user_id is null);
create policy knowledge_decision_receipt on save_receipt to engine using (
	knowledge_user_id = knowledge_partner()
	and (knowledge_item_id is null or exists (select from knowledge_item where id = knowledge_item_id))
);
grant insert (knowledge_item_id, knowledge_user_id) on save_receipt to engine;

create function protect_knowledge_history() returns void
language sql as $$
create or replace view next_partner.change with (security_barrier = true) as
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what' else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what' else c.new_value end as new_value,
		c.merge_of, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id, c.changed_at
	from change c
	where case
	when c.table_name = 'lead_stage_move' then exists (
		select from lead_stage_move m left join next_partner.activity a on a.id = m.activity_id
		where m.id = (c.record ->> 'id')::uuid and (m.activity_id is null or a.id is not null))
	when c.table_name = 'home_update' then exists (
		select from next_partner.home_update u where u.id = (c.record ->> 'id')::uuid)
	when c.table_name = 'home_mark' and c.record ->> 'item_kind' in ('knowledge_revision', 'town_confirmation')
		then c.record ->> 'user_id' = current_setting('engine.user_id', true)
			and nullif(current_setting('engine.job', true), '') is null
	else c.table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override') end;
$$;

do $$ begin
	execute format('alter function protect_knowledge_history() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function protect_knowledge_history() from public;
select protect_knowledge_history();

create table practice_stage (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (label ~ '\S')
);

create table workflow (
	id uuid primary key references knowledge_item,
	deal_kind text not null references deal_kind,
	selector text not null check (selector in ('standard', 'renewal', 'fallback')),
	unique (deal_kind, selector),
	check ((selector <> 'renewal' or deal_kind = 'lease') and (selector <> 'fallback' or deal_kind = 'other'))
);

create table todo (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	completion_mode text not null check (completion_mode in ('evidence', 'partner_checked', 'timing_only'))
);

create table call_purpose (
	activity_id uuid not null,
	activity_kind text generated always as ('call') stored,
	deal_id uuid not null references deal,
	todo_key text not null references todo,
	participant_party_ids uuid[] not null check (cardinality(participant_party_ids) >= 1),
	primary key (activity_id, deal_id, todo_key),
	foreign key (activity_id, activity_kind) references activity (id, kind)
);

grant insert on call_purpose to engine;
grant select on call_purpose to engine_reader;

create table company_document_template (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	name text not null check (btrim(name) = name and name <> '' and name ~ '\S'),
	file_name text not null check (file_name ~ '^[^/\\]+\.(docx|xlsx)$'),
	format text not null check (format in ('docx', 'xlsx')),
	role text not null check (role in (
		'loi', 'rfp', 'comparison_grid', 'financial_model', 'checklist',
		'clause_library', 'letter', 'agreement', 'intake', 'other'
	)),
	r2_key text not null,
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	bytes integer not null check (bytes > 0),
	phase text references phase (slug)
		constraint company_document_template_phase_check check (phase in (
			'pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'
		)),
	deal_kind text references deal_kind (slug),
	todo_key text references todo (key),
	schema_spec jsonb not null default '{}'::jsonb check (jsonb_typeof(schema_spec) = 'object'),
	retired_on date check (isfinite(retired_on)),
	constraint company_document_template_format_extension
		check (right(file_name, length(format) + 1) = '.' || format),
	constraint company_document_template_r2_key
		check (r2_key = 'company-templates/' || sha256)
);
create index company_document_template_phase_kind
	on company_document_template (phase, deal_kind) where retired_on is null;
create index company_document_template_todo
	on company_document_template (todo_key) where todo_key is not null;

create table playbook_step (
	workflow_id uuid not null references workflow,
	version integer not null,
	todo_key text not null references todo,
	phase text not null references phase check (phase in
		('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')),
	position integer not null check (position > 0),
	label text not null check (label ~ '\S'),
	common boolean not null,
	notes text check (notes ~ '\S'),
	primary key (workflow_id, version, todo_key),
	unique (workflow_id, version, phase, position) deferrable initially deferred,
	foreign key (workflow_id, version) references knowledge_revision
);

create table knowledge_scope (
	id uuid primary key default gen_random_uuid(),
	item_id uuid not null,
	version integer not null,
	deal_kind text references deal_kind,
	practice_type text references practice_type,
	practice_stage text references practice_stage,
	market_id uuid references market,
	market_city text,
	client_party_id uuid,
	client_role text generated always as ('client') stored,
	deal_id uuid references deal,
	workflow_id uuid references workflow,
	todo_key text references todo,
	foreign key (item_id, version) references knowledge_revision,
	foreign key (client_party_id, client_role) references party_role deferrable initially deferred,
	foreign key (market_id, market_city) references market_city (market_id, city),
	check (market_city is null or market_id is not null)
);
create index knowledge_scope_client on knowledge_scope (client_party_id) where client_party_id is not null;

create table deal_todo_progress (
	deal_id uuid not null references deal,
	todo_key text not null references todo (key),
	settled boolean not null default false,
	skip_reason text check (skip_reason ~ '\S'),
	completed_at timestamptz check (isfinite(completed_at)),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	result_summary text check (result_summary is null or result_summary ~ '\S'),
	result_detail text check (result_detail is null or result_detail ~ '\S'),
	primary key (deal_id, todo_key)
);

create table playbook_completion (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null,
	workflow_id uuid not null,
	version integer not null,
	todo_key text not null,
	completed_at timestamptz not null check (isfinite(completed_at)),
	foreign key (deal_id, todo_key) references deal_todo_progress,
	foreign key (workflow_id, version, todo_key) references playbook_step
);

create table playbook_override (
	id uuid primary key default gen_random_uuid(),
	todo_key text not null references todo (key),
	client_party_id uuid,
	client_role text generated always as ('client') stored,
	deal_id uuid references deal,
	item_id uuid not null,
	version integer not null,
	amount numeric not null,
	upper_amount numeric,
	reason text not null check (reason ~ '\S'),
	ended_at timestamptz check (isfinite(ended_at)),
	foreign key (item_id, version) references knowledge_revision,
	foreign key (client_party_id, client_role) references party_role deferrable initially deferred,
	check (num_nonnulls(client_party_id, deal_id) = 1)
);
create unique index playbook_override_one_live
	on playbook_override (todo_key, client_party_id, deal_id, item_id, version) nulls not distinct where ended_at is null;
create index playbook_override_client on playbook_override (client_party_id) where client_party_id is not null;

alter table change add column coalesced_into jsonb
	check (coalesced_into is null or (action = 'delete' and merge_of is not null));

-- Keep deal watch transaction IDs in step with add-deal-watch-xid8.sql.
alter table change add column if not exists saved_in xid8 default pg_current_xact_id();

create or replace function record_change() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	stamp constant text[] := array['changed_by_user_id', 'changed_by_job', 'changed_for_user_id', 'changed_at'];
	hidden text[] := case when tg_table_name = 'deal_client_website' then stamp || array['password_hash'] else stamp end;
	was jsonb := to_jsonb(old) - hidden;
	became jsonb := to_jsonb(new) - hidden;
	whole jsonb := coalesce(was, became);
	row_key jsonb := coalesce((select jsonb_object_agg(k, whole -> k) from unnest(tg_argv) k), whole);
begin
	if tg_op = 'UPDATE' then
		select jsonb_object_agg(field, value), jsonb_object_agg(field, became -> field) into was, became
		from jsonb_each(was) as fields (field, value) where value is distinct from became -> field;
		-- A statement that changes nothing leaves no history.
		if was is null then
			return null;
		end if;
		if tg_table_name = 'weekly_review' then
			was := was || jsonb_build_object('week_of', whole -> 'week_of');
			became := became || jsonb_build_object('week_of', whole -> 'week_of');
		end if;
	end if;
	insert into change (table_name, record, action, old_value, new_value, merge_of, saved_in)
	values (tg_table_name, row_key, lower(tg_op), was, became, (
		-- Only a merge saved in this transaction, so a setting alone cannot pass a change off as a merge's.
		select id from merged_party where id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()
	), pg_current_xact_id());
	return null;
end $$;

create or replace view next_partner.deal_watch_change as
	select id, saved_in from next.change
	where saved_in is not null and action <> 'erase' and table_name in (
		'deal', 'deal_phase_change', 'next_step', 'critical_date', 'proposal', 'lease_version', 'lease_option'
	);

grant select on next_partner.deal_watch_change to engine_reader;

create index if not exists change_deal_watch_saved_in on change (saved_in)
	where saved_in is not null and action <> 'erase' and table_name in (
		'deal', 'deal_phase_change', 'next_step', 'critical_date', 'proposal', 'lease_version', 'lease_option'
	);

create function workflow_baseline()
returns table (todo_key text, phase text, label text, templates text[], completion_mode text, placement integer)
language sql immutable
begin atomic
	select * from (values
		('representation', 'research', 'Signed representation agreement', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('requirements', 'research', 'Completed intake and requirements', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('current_lease_abstraction', 'research', 'Current lease abstraction', array['renewal']::text[], 'evidence', 3),
		('purchase_lease_analysis', 'research', 'Purchase versus lease analysis', array['purchase']::text[], 'evidence', 4),
		('financing_prework', 'research', 'Lender and financing pre-work', array['purchase']::text[], 'evidence', 5),
		('market_survey', 'site_selection', 'Market survey and alternatives', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('tour_notes', 'site_selection', 'Tours and tour notes', array['lease', 'purchase']::text[], 'evidence', 2),
		('renewal_analysis', 'site_selection', 'Renewal versus relocation analysis', array['renewal']::text[], 'evidence', 3),
		('loi_submission', 'negotiation', 'RFP / LOI versions and submission', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('loi_grid', 'negotiation', 'Live terms comparison and counters', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('business_terms', 'negotiation', 'Agreed business terms', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 3),
		('contract_draft', 'legal', 'Lease / PSA draft to attorney', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('attorney_comments', 'legal', 'Attorney review and comments', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('legal_review', 'legal', 'Healthcare lease review', array['lease', 'renewal']::text[], 'evidence', 3),
		('ti_scope', 'legal', 'TI scope and bids versus allowance', array['lease', 'renewal']::text[], 'evidence', 4),
		('earnest_money', 'legal', 'Earnest money / escrow', array['purchase']::text[], 'evidence', 5),
		('title_commitment', 'legal', 'Title commitment and review', array['purchase']::text[], 'evidence', 6),
		('inspections', 'legal', 'Client inspections and objections', array['purchase']::text[], 'evidence', 7),
		('survey', 'legal', 'ALTA survey', array['purchase']::text[], 'evidence', 8),
		('environmental', 'legal', 'Environmental review and Phase I / II as needed', array['purchase']::text[], 'evidence', 9),
		('insurance_restrictions', 'legal', 'Insurance, restrictions and seller documents', array['purchase']::text[], 'evidence', 10),
		('appraisal', 'legal', 'Appraisal', array['purchase']::text[], 'evidence', 11),
		('financing_commitment', 'legal', 'Financing commitment', array['purchase']::text[], 'evidence', 12),
		('critical_dates_document', 'legal', 'Attorney critical dates document', array['purchase']::text[], 'evidence', 13),
		('commission_agreement', 'legal', 'Seller commission agreement', array['purchase']::text[], 'evidence', 14),
		('feasibility', 'legal', 'Soil and site feasibility', array[]::text[], 'evidence', 15),
		('entitlements', 'legal', 'Plans, utilities and city approvals', array[]::text[], 'evidence', 16),
		('executed_lease', 'closing', 'Executed lease / amendment', array['lease', 'renewal']::text[], 'evidence', 1),
		('purchase_close', 'closing', 'Purchase closing and executed documents', array['purchase']::text[], 'evidence', 2),
		('commencement_letter', 'closing', 'Commencement letter and possession dates', array['lease', 'renewal']::text[], 'evidence', 3),
		('executed_comp', 'closing', 'Executed comp', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 4),
		('expiration_recorded', 'closing', 'Lease expiration for renewal', array['lease', 'renewal']::text[], 'evidence', 5),
		('entity_structure', 'closing', 'Entity / lease-back structure for CPA', array['purchase']::text[], 'evidence', 6),
		('move_in', 'closing', 'Move-in', array['lease']::text[], 'partner_checked', 7),
		('check_in_90_day', 'closing', '90-day check-in', array['lease']::text[], 'partner_checked', 8),
		('invoice_recorded', 'closed', 'Invoice', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 1),
		('commission_received', 'closed', 'Commission received', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'evidence', 2),
		('testimonial_request', 'closed', 'Ask client for testimonial', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 3),
		('referral_thank_you', 'closed', 'Thank referral source', array['lease', 'purchase', 'renewal', 'fallback']::text[], 'partner_checked', 4)
	) baseline;
end;

create function guard_workflow() returns trigger
language plpgsql as $$
begin
	if tg_op <> 'INSERT' or not exists (select from knowledge_item where id = new.id and kind = 'workflow') then
		raise exception 'Workflow selector identity stays fixed' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create function guard_todo() returns trigger
language plpgsql as $$
begin
	raise exception 'To-do key and completion mode stay fixed' using errcode = 'check_violation';
end $$;

create trigger guard_workflow before insert or update or delete on workflow
	for each row execute function guard_workflow();
create trigger guard_todo before update or delete on todo
	for each row execute function guard_todo();

create function merge_survivor(duplicate uuid) returns uuid
language sql stable
begin atomic
	select survivor_id from merged_party where id = duplicate
		and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now();
end;

create function guard_knowledge_child() returns trigger
language plpgsql security definer as $$
declare
	item knowledge_item;
	parent_id uuid;
	parent_version integer;
	retained_client uuid;
begin
	if tg_table_name = 'playbook_step' then
		parent_id := case when tg_op = 'INSERT' then new.workflow_id else old.workflow_id end;
	else
		parent_id := case when tg_op = 'INSERT' then new.item_id else old.item_id end;
	end if;
	parent_version := case when tg_op = 'INSERT' then new.version else old.version end;

	if tg_table_name = 'knowledge_supersession' and tg_op <> 'DELETE' then
		perform from knowledge_item where id in (parent_id, new.supersedes_item_id) order by id for update;
	end if;
	select * into item from knowledge_item where id = parent_id for update;
	if not found then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_table_name = 'knowledge_scope' and tg_op <> 'INSERT' then
		retained_client := merge_survivor(old.client_party_id);
		if retained_client is not null and (tg_op = 'DELETE' or (
			new.client_party_id = retained_client
			and to_jsonb(new) - array['client_party_id', 'client_role'] = to_jsonb(old) - array['client_party_id', 'client_role']
		)) then
			return case when tg_op = 'DELETE' then old else new end;
		end if;
	end if;
	if not exists (
		select from knowledge_revision where (item_id, version) = (parent_id, parent_version)
		and (status = 'draft'
			or status = 'proposed' and import_key like 'marketing:generated:edit:%'
				and tg_table_name = 'knowledge_source' and tg_op = 'INSERT')
		and version = (select max(r.version) from knowledge_revision r where r.item_id = parent_id)
		and (item.private_to_user_id is null or item.private_to_user_id = knowledge_partner()
			or import_key is not null and knowledge_owner_copy()
			or import_key like 'marketing:generated:detector:%'
				and current_setting('engine.job', true) is not distinct from 'review_close')
	) then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_op = 'UPDATE' then
		if tg_table_name = 'playbook_step' then
			if new.workflow_id <> parent_id then
				raise exception 'Knowledge step stays on its workflow' using errcode = 'check_violation';
			end if;
		elsif new.item_id <> parent_id then
			raise exception 'Knowledge child stays on its item' using errcode = 'check_violation';
		end if;
		if new.version <> parent_version then
			raise exception 'Knowledge child stays on its version' using errcode = 'check_violation';
		end if;
	end if;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger guard_knowledge_child before insert or update or delete on knowledge_source
	for each row execute function guard_knowledge_child();
create trigger guard_knowledge_child before insert or update or delete on knowledge_revision_topic
	for each row execute function guard_knowledge_child();
create trigger guard_knowledge_child before insert or update or delete on knowledge_supersession
	for each row execute function guard_knowledge_child();

create or replace function guard_knowledge_supersession() returns trigger
language plpgsql security definer as $$
declare
	owning_owner uuid;
	target_owner uuid;
begin
	perform pg_advisory_xact_lock(hashtextextended('knowledge_supersession', 0));
	perform from knowledge_item where id in (new.item_id, new.supersedes_item_id) order by id for update;
	select private_to_user_id into owning_owner from knowledge_item where id = new.item_id;
	select private_to_user_id into target_owner from knowledge_item where id = new.supersedes_item_id;
	if not found then
		raise exception 'Superseded knowledge item does not exist'
			using errcode = 'foreign_key_violation', constraint = 'knowledge_supersession_supersedes_item_id_fkey';
	end if;
	if owning_owner is distinct from target_owner then
		raise exception 'Knowledge supersession cannot cross privacy boundaries'
			using errcode = 'check_violation', constraint = 'knowledge_supersession_privacy';
	end if;
	if current_setting('transaction_isolation') = 'repeatable read' then
		raise exception 'knowledge supersession writes require read committed or serializable isolation'
			using errcode = '40001';
	end if;
	if exists (
		with recursive reach(id) as (
			select new.supersedes_item_id
			union
			select s.supersedes_item_id
			from reach r
			join knowledge_supersession s on s.item_id = r.id
				and not (tg_op = 'UPDATE' and (s.item_id, s.version, s.supersedes_item_id) =
					(old.item_id, old.version, old.supersedes_item_id))
		)
		select from reach where id = new.item_id
	) then
		raise exception 'Knowledge supersession cannot form a cycle'
			using errcode = 'check_violation', constraint = 'knowledge_supersession_acyclic';
	end if;
	return new;
end $$;

create or replace trigger guard_knowledge_supersession before insert or update on knowledge_supersession
	for each row execute function guard_knowledge_supersession();

create function guard_workflow_placement() returns trigger
language plpgsql as $$
begin
	if exists (select from todo where key = new.todo_key and completion_mode = 'timing_only') then
		raise exception 'Timing-only to-dos cannot be workflow steps' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create function market_town_current(wanted_market uuid, wanted_city text) returns boolean
language sql stable
return exists (
	select from market_city town where (town.market_id, town.city) = (wanted_market, wanted_city)
	and (town.retired_on is null or town.retired_on > knowledge_business_day())
);

create function property_town_current(saved property_market_city) returns boolean
language sql stable
return market_town_current(saved.market_id, saved.city)
	and exists (
		select from property p join market_county c on c.county_fips = p.county_fips
		where p.id = saved.property_id and p.address = saved.confirmed_address
		and (c.market_id, c.county_fips) = (saved.market_id, saved.confirmed_county_fips)
	);

create function knowledge_deal_closings(wanted_deal uuid) returns setof deal_town_history
language sql stable as $$
	select h.* from deal_town_history h
	join deal_open_name state on state.deal_id = h.deal_id
	left join lateral (select p.phase, p.happened_at from next_partner.deal_phase_change p
		where p.deal_id = h.deal_id order by p.happened_at desc limit 1) latest on true
	left join imported_deal_board imported on imported.deal_id = h.deal_id
		and imported.phase is not null and imported.phase_at is not distinct from latest.happened_at
	where h.deal_id = wanted_deal and state.name_key is null
		and coalesce(imported.phase, latest.phase) is distinct from 'dead'
		and imported.outcome is distinct from 'lost'
		and not exists (select from deal_town_history newer where newer.supersedes_id = h.id);
$$;

create function knowledge_deal_geography_matches(wanted_deal uuid, wanted_market uuid, wanted_city text)
returns boolean language sql stable as $$
	with closing as (select market_id, city from knowledge_deal_closings(wanted_deal))
	select wanted_market is null or exists (
		select from deal d join deal_open_name state on state.deal_id = d.id
		where d.id = wanted_deal and case
			when exists (select from closing) then exists (
				select from closing h where h.market_id = wanted_market
				and (wanted_city is null or h.city = wanted_city))
			else d.market_id = wanted_market and (wanted_city is null or state.name_key is not null
				and market_town_current(wanted_market, wanted_city)
				and case when market_town_current(d.market_id, d.market_city) then d.market_city = wanted_city
					else exists (select from deal_property p where p.deal_id = d.id)
						and not exists (
							select from deal_property p where p.deal_id = d.id and not exists (
								select from property_market_city t where t.property_id = p.property_id
								and (t.market_id, t.city) = (wanted_market, wanted_city) and property_town_current(t)
							)
						)
				end)
		end
	);
$$;

create function check_knowledge_scope_approval(wanted_item uuid, wanted_version integer, metric text, item_kind text)
returns void language plpgsql as $$
begin
	if exists (
		select from knowledge_scope s where (s.item_id, s.version) = (wanted_item, wanted_version)
		and (s.market_city is not null and not market_town_current(s.market_id, s.market_city)
			or s.deal_id is not null and not knowledge_deal_geography_matches(s.deal_id, s.market_id, s.market_city))
	) then
		raise exception 'Knowledge scope requires matching current geography' using errcode = 'check_violation';
	end if;
	if item_kind <> 'market_observation' then return; end if;
	if not exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is not null
	) or exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is null
	) or not exists (
		select from knowledge_source where (item_id, version) = (wanted_item, wanted_version) and observed_on is not null
	) then
		raise exception 'Market observation requires only market scopes and a dated source' using errcode = 'check_violation';
	end if;
	if metric in ('practice_count', 'population', 'households', 'median_household_income', 'age_band_population')
		and (
			(select count(*) from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)) <> 1
			or exists (
				select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)
				and ((practice_type is not null) <> (metric = 'practice_count') or
					num_nonnulls(deal_kind, practice_stage, client_party_id, deal_id, workflow_id, todo_key, phase, concept) > 0)
			)
			or (select count(distinct observed_on) from knowledge_source
				where (item_id, version) = (wanted_item, wanted_version)) <> 1
		) then
		raise exception 'Market measure requires one geography, its own category, and one observation date'
			using errcode = 'check_violation';
	end if;
end $$;

create function guard_knowledge_scope() returns trigger
language plpgsql security definer as $$
declare
	is_client_merge boolean := tg_op = 'UPDATE' and new.client_party_id is not null
		and merge_survivor(old.client_party_id) = new.client_party_id;
begin
	if new.deal_id is not null and not knowledge_deal_geography_matches(new.deal_id, new.market_id, new.market_city) then
		-- A merge changes only the client, even if later corrections made the geography stale.
		if not is_client_merge then
			raise exception 'Knowledge scope geography does not match the deal' using errcode = 'check_violation';
		end if;
	end if;
	if new.deal_id is not null and (
		new.client_party_id is not null and not exists (select from deal_party
			where deal_id = new.deal_id and role = 'client' and party_id = new.client_party_id)
		or (not is_client_merge and new.deal_kind is not null
			and not exists (select from deal where id = new.deal_id and kind = new.deal_kind))
		or (not is_client_merge and new.phase is not null and not exists (
			select from deal d
			left join lateral (
				select p.phase, p.happened_at from deal_phase_change p
				where p.deal_id = d.id order by p.happened_at desc limit 1
			) latest on true
			left join imported_deal_board imported on imported.deal_id = d.id
				and imported.phase is not null and imported.phase_at is not distinct from latest.happened_at
			where d.id = new.deal_id and coalesce(imported.phase, latest.phase) = new.phase
		))
	) then
		raise exception 'Knowledge scope selectors do not match the deal' using errcode = 'check_violation';
	end if;
	if exists (select from workflow w where w.id = new.item_id) and (
		num_nonnulls(new.workflow_id, new.deal_kind, new.market_id, new.phase, new.concept) <> 0
		or num_nonnulls(new.practice_type, new.practice_stage, new.client_party_id, new.deal_id) = 0
		or not exists (select from playbook_step s where (s.workflow_id, s.version, s.todo_key) =
			(new.item_id, new.version, new.todo_key) and not s.common)
	) then
		raise exception 'Workflow scope must select an added placement' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create trigger guard_knowledge_child before insert or update or delete on playbook_step
	for each row execute function guard_knowledge_child();
create trigger guard_workflow_placement before insert or update of todo_key on playbook_step
	for each row execute function guard_workflow_placement();
create trigger guard_knowledge_child before insert or update or delete on knowledge_scope
	for each row execute function guard_knowledge_child();
create trigger guard_knowledge_scope before insert or update on knowledge_scope
	for each row execute function guard_knowledge_scope();

create function validate_workflow_placements(wanted uuid, wanted_version integer) returns void
language plpgsql as $$
begin
	if exists (
		select from playbook_step step
		where (step.workflow_id, step.version) = (wanted, wanted_version)
			and (step.common = exists (
				select from knowledge_scope s where (s.item_id, s.version, s.todo_key) =
					(wanted, wanted_version, step.todo_key)
			) or step.notes is null and exists (
				select from knowledge_scope s where (s.item_id, s.version, s.todo_key) =
					(wanted, wanted_version, step.todo_key) and num_nonnulls(s.client_party_id, s.deal_id) > 0
			))
	) or exists (
		select from knowledge_scope s where (s.item_id, s.version) = (wanted, wanted_version)
			and not exists (select from playbook_step p where (p.workflow_id, p.version, p.todo_key) =
				(wanted, wanted_version, s.todo_key) and not p.common)
	) then
		raise exception 'Workflow additions need matching selectors and client or deal additions need a reason'
			using errcode = 'check_violation';
	end if;
end $$;

create function check_workflow_approval() returns trigger
language plpgsql security definer as $$
declare
	template text;
	prior_version integer;
begin
	if not exists (select from knowledge_item where id = new.item_id and kind = 'workflow') then return null; end if;
	select case when selector = 'standard' then deal_kind else selector end into template
	from workflow where id = new.item_id;
	if not found then
		raise exception 'Workflow revision needs a selector' using errcode = 'check_violation';
	end if;
	perform validate_workflow_placements(new.item_id, new.version);
	select max(version) into prior_version from knowledge_revision
	where item_id = new.item_id and version < new.version and status = 'approved';
	if not exists (select from playbook_step where (workflow_id, version) = (new.item_id, new.version) and common)
		or exists (
			select todo_key from workflow_baseline() where prior_version is null and template = any(templates)
			union
			select todo_key from playbook_step where (workflow_id, version) = (new.item_id, prior_version) and common
			except
			select todo_key from playbook_step where (workflow_id, version) = (new.item_id, new.version) and common
		) then
		raise exception 'Workflow approval keeps every common to-do' using errcode = 'check_violation';
	end if;
	return null;
end $$;

create constraint trigger check_workflow_approval after update on knowledge_revision deferrable initially deferred
	for each row when (old.status is distinct from new.status and new.status = 'approved')
	execute function check_workflow_approval();

create function merge_knowledge_client() returns trigger
language plpgsql as $$
declare
	survivor uuid;
	link record;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	survivor := merge_survivor(old.party_id);
	if survivor is null then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from party_role where party_id = survivor and role = 'client' for update;
	if tg_op = 'DELETE' then
		if exists (select from party_role where party_id = survivor and role = 'client'
			and practice_stage <> old.practice_stage) then
			raise exception 'Settle the different practice stages before merging'
				using errcode = 'check_violation', constraint = 'merge_party_practice_stages';
		end if;
		update party_role set practice_stage = old.practice_stage
		where party_id = survivor and role = 'client' and practice_stage is null and old.practice_stage is not null;
	end if;
	perform merge_playbook_overrides(old.party_id, survivor);
	if not exists (select from knowledge_scope where client_party_id = old.party_id) then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from knowledge_scope where client_party_id in (old.party_id, survivor) order by id for update;
	-- A scope naming both the client and the deal must see the deal's survivor first.
	update deal_party set party_id = survivor where party_id = old.party_id and role = 'client';
	for link in
		select d.id as discarded, s.id as retained from knowledge_scope d join knowledge_scope s
		on (d.item_id, d.version, d.deal_kind, d.practice_type, d.practice_stage, d.market_id, d.market_city,
			d.deal_id, d.workflow_id, d.todo_key, d.phase, d.concept) is not distinct from
			(s.item_id, s.version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id, s.market_city,
			s.deal_id, s.workflow_id, s.todo_key, s.phase, s.concept)
		where d.client_party_id = old.party_id and s.client_party_id = survivor
	loop
		delete from knowledge_scope where id = link.discarded;
		update change set coalesced_into = jsonb_build_object('id', link.retained)
		where table_name = 'knowledge_scope' and action = 'delete' and merge_of = old.party_id
			and record = jsonb_build_object('id', link.discarded);
	end loop;
	update knowledge_scope set client_party_id = survivor where client_party_id = old.party_id;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function recheck_merged_knowledge_client() returns trigger
language plpgsql security definer as $$
begin
	if exists (select from workflow where id = old.item_id)
		and exists (select from knowledge_revision where (item_id, version, status) = (old.item_id, old.version, 'approved')) then
		perform validate_workflow_placements(old.item_id, old.version);
	end if;
	return null;
end $$;

create trigger merge_knowledge_client before update of party_id or delete on party_role
	for each row when (old.role = 'client') execute function merge_knowledge_client();
create constraint trigger recheck_merged_knowledge_client after update or delete on knowledge_scope
	deferrable initially deferred for each row execute function recheck_merged_knowledge_client();

do $$
declare
	tbl regclass;
	keys text;
begin
	foreach tbl in array array['knowledge_item'::regclass, 'knowledge_revision'::regclass,
		'knowledge_source'::regclass, 'knowledge_topic'::regclass, 'knowledge_revision_topic'::regclass,
		'knowledge_concept'::regclass, 'knowledge_concept_synonym'::regclass, 'knowledge_supersession'::regclass,
		'company_document_template'::regclass,
		'practice_stage'::regclass, 'workflow'::regclass, 'todo'::regclass,
		'playbook_step'::regclass, 'knowledge_scope'::regclass, 'property_market_city'::regclass,
		'deal_town_history'::regclass, 'deal_town_history_agent'::regclass, 'deal_todo_progress'::regclass,
		'playbook_completion'::regclass, 'playbook_override'::regclass] loop
		execute format('alter table %1$s
			add column if not exists changed_by_user_id uuid references app_user,
			add column if not exists changed_by_job text references job,
			add column if not exists changed_for_user_id uuid references app_user,
			add column if not exists changed_at timestamptz not null,
			add constraint %2$I check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
				and (changed_by_job is not null or changed_for_user_id is null));
			create trigger stamp_change before insert or update on %1$s
				for each row execute function stamp_change()', tbl, (select relname from pg_class where oid = tbl) || '_changed_by_a_user_or_a_job');
		select string_agg(quote_literal(a.attname), ', ' order by k.pos) into keys
		from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, pos)
		join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
		where i.indrelid = tbl and i.indisprimary;
		execute format('create trigger record_change after insert or update or delete on %s
			for each row execute function record_change(%s)', tbl, keys);
		execute format('alter table %1$s enable row level security; alter table %1$s force row level security;
			create policy knowledge_owner on %1$s to %2$I using (true)', tbl, current_user);
	end loop;
end $$;

-- Added after the stamps, so a fresh build keeps production's column order.
alter table knowledge_scope
	add column phase text references phase (slug)
		constraint knowledge_scope_phase_check check (phase in (
			'pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'
		)),
	add column concept text references knowledge_concept (slug),
	add constraint knowledge_scope_has_selector check (num_nonnulls(deal_kind, practice_type, practice_stage, market_id,
		client_party_id, deal_id, workflow_id, todo_key, phase, concept) > 0),
	add constraint knowledge_scope_unique_selectors unique nulls not distinct (item_id, version, deal_kind, practice_type,
		practice_stage, market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept);
create index knowledge_scope_phase on knowledge_scope (phase) where phase is not null;
create index knowledge_scope_concept on knowledge_scope (concept) where concept is not null;

create policy progress_partner on deal_todo_progress for select to engine, engine_reader using (knowledge_partner() is not null);
create policy completion_partner on playbook_completion to engine, engine_reader using (knowledge_partner() is not null);
create policy override_partner on playbook_override to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (playbook_override.item_id, playbook_override.version))
);
grant select on deal_todo_progress, playbook_completion, playbook_override to engine, engine_reader;
grant insert (deal_id, workflow_id, version, todo_key) on playbook_completion to engine;
grant insert (todo_key, client_party_id, deal_id, item_id, version, amount, upper_amount, reason)
	on playbook_override to engine;
grant update (ended_at) on playbook_override to engine;

create policy property_town_partner on property_market_city to engine, engine_reader using (knowledge_partner() is not null);
create policy closing_town_partner on deal_town_history for select to engine, engine_reader using (knowledge_partner() is not null);
create policy closing_agent_partner on deal_town_history_agent for select to engine, engine_reader using (knowledge_partner() is not null);
grant select on property_market_city, deal_town_history, deal_town_history_agent to engine, engine_reader;
grant insert (property_id, market_id, city, source_locator, observed_on, last_checked_on, confirmed_address,
	confirmed_county_fips) on property_market_city to engine;
grant update (city, source_locator, observed_on, last_checked_on, confirmed_address, confirmed_county_fips)
	on property_market_city to engine;

create policy knowledge_partner_access on knowledge_item to engine, engine_reader using (
	knowledge_partner() is not null and (private_to_user_id is null or private_to_user_id = knowledge_partner())
);
create policy knowledge_partner_access on knowledge_topic for select to engine, engine_reader using (
	knowledge_partner() is not null
);
create policy knowledge_partner_access on knowledge_revision to engine, engine_reader using (
	exists (select from knowledge_item i where i.id = item_id)
);
create policy knowledge_partner_access on knowledge_source to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (knowledge_source.item_id, knowledge_source.version))
);
create policy knowledge_source_record_access on knowledge_source as restrictive for select to engine, engine_reader using (
	knowledge_source_accessible(activity_id, document_id)
);
create policy knowledge_partner_access on knowledge_revision_topic to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) =
		(knowledge_revision_topic.item_id, knowledge_revision_topic.version))
);
create policy knowledge_partner_access on knowledge_concept for select to engine, engine_reader using (
	knowledge_partner() is not null
);
create policy knowledge_partner_access on knowledge_concept_synonym for select to engine, engine_reader using (
	knowledge_partner() is not null
);
create policy knowledge_partner_access on company_document_template for select to engine, engine_reader using (
	knowledge_partner() is not null
);
create policy knowledge_partner_access on knowledge_supersession to engine, engine_reader using (
	knowledge_partner() is not null
	and exists (select from knowledge_item i where i.id = item_id)
	and exists (select from knowledge_item s where s.id = supersedes_item_id)
);

revoke all on knowledge_concept, knowledge_concept_synonym, company_document_template, knowledge_supersession from public;
grant select on knowledge_item, knowledge_revision, knowledge_source, knowledge_topic, knowledge_revision_topic,
	knowledge_concept, knowledge_concept_synonym, company_document_template, knowledge_supersession to engine, engine_reader;
grant insert (kind, private_to_user_id) on knowledge_item to engine;
grant insert (item_id, version, title, notes, status, effective_on, last_checked_on,
	measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id, loan_program,
	expires_on, gate_on) on knowledge_revision to engine;
grant update (title, notes, status, effective_on, last_checked_on,
	measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id, loan_program,
	expires_on, gate_on) on knowledge_revision to engine;
grant insert (item_id, version, observed_on, locator, document_id, activity_id, deal_id) on knowledge_source to engine;
grant update (observed_on, locator, document_id, activity_id, deal_id) on knowledge_source to engine;
grant insert, delete on knowledge_revision_topic to engine;
grant insert (item_id, version, supersedes_item_id) on knowledge_supersession to engine;
grant delete on knowledge_source, knowledge_supersession to engine;

create function propose_marketing_lesson(owner_id uuid, lesson_key text, lesson_title text, lesson_notes text, locators text[])
returns void language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	item_key text := 'marketing:generated:' || lesson_key || ':' || coalesce(owner_id::text, 'shared');
	item uuid;
	prior knowledge_revision;
	proposal integer;
	-- A performance lesson's tactic goes stale: paid after 60 days, organic after 90, macro or attribution after 180.
	expires date := knowledge_business_day() + case split_part(lesson_key, ':', 3)
		when 'paid' then 60 when 'organic' then 90 when 'macro' then 180 end;
begin
	if lesson_key = 'edit' then
		if partner is null or owner_id is distinct from partner or cardinality(locators) <> 1
			or not exists (
				select from post_review r
				where r.outcome = 'edited' and r.changed_by_user_id = partner
					and locators[1] = 'post:' || r.post_id || '/v' || r.text_version
			) then
			raise exception 'Marketing edit lesson requires its partner review' using errcode = 'insufficient_privilege';
		end if;
	elsif lesson_key ~ '^detector:[0-9]{4}-[0-9]{2}-[0-9]{2}:[a-f0-9]{64}$' then
		if current_setting('engine.job', true) is distinct from 'review_close' or cardinality(locators) < 2 then
			raise exception 'Marketing detector lesson requires the weekly sweep' using errcode = 'insufficient_privilege';
		end if;
	elsif lesson_key ~ '^performance:(linkedin|instagram|facebook|x):(paid|organic|macro):[a-f0-9]{64}$' then
		if partner is null or owner_id is not null or coalesce(cardinality(locators), 0) < 2 then
			raise exception 'Marketing performance lesson requires a partner and a shared cohort'
				using errcode = 'insufficient_privilege';
		end if;
	else
		raise exception 'Unknown marketing lesson key' using errcode = 'invalid_parameter_value';
	end if;

	perform pg_advisory_xact_lock(hashtextextended(item_key, 0));
	select item_id into item from knowledge_revision where import_key = item_key || ':1';
	if item is not null then
		if lesson_key <> 'edit' or exists (
			select from knowledge_source where item_id = item and locator = any(locators)
		) then
			return;
		end if;
		select * into prior from knowledge_revision where item_id = item order by version desc limit 1 for update;
	else
		insert into knowledge_item (kind, private_to_user_id) values ('lesson', owner_id) returning id into item;
	end if;

	if prior.status = 'proposed' then
		update knowledge_revision set notes = notes || E'\n\n' || lesson_notes
		where (item_id, version) = (item, prior.version);
		proposal := prior.version;
	else
		proposal := coalesce(prior.version, 0) + 1;
		insert into knowledge_revision (item_id, version, title, notes, import_key, expires_on)
		values (item, proposal, lesson_title, lesson_notes, item_key || ':' || proposal, expires);
		insert into knowledge_revision_topic (item_id, version, topic)
		values (item, proposal, case when owner_id is null then 'marketing_learning' else 'marketing_voice' end);
	end if;
	insert into knowledge_source (item_id, version, locator)
	select item, proposal, locator from unnest(locators) source(locator);
	if prior.status is distinct from 'proposed' then
		update knowledge_revision set status = 'proposed' where (item_id, version) = (item, proposal);
	end if;
end $$;

do $$ begin
	execute format(
		'alter function propose_marketing_lesson(uuid,text,text,text,text[]) set search_path = pg_catalog, %I, pg_temp',
		current_schema()
	);
end $$;
revoke execute on function propose_marketing_lesson(uuid,text,text,text,text[]) from public;
grant execute on function propose_marketing_lesson(uuid,text,text,text,text[]) to engine;

create policy knowledge_workflow_seeded on knowledge_item as restrictive for insert to engine with check (kind <> 'workflow');
create policy knowledge_partner_access on todo for select to engine, engine_reader using (knowledge_partner() is not null);
create policy call_capture_todo_read on todo for select to engine using (
	current_setting('engine.job', true) = 'call_capture'
	and exists (
		select from app_user
		where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
	)
);
create policy knowledge_partner_access on workflow for select to engine, engine_reader using (knowledge_partner() is not null);
create policy knowledge_partner_access on practice_stage for select to engine, engine_reader using (knowledge_partner() is not null);
create policy knowledge_partner_access on knowledge_scope to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (knowledge_scope.item_id, knowledge_scope.version))
);
create policy knowledge_partner_access on playbook_step to engine, engine_reader using (
	exists (select from knowledge_revision r where (r.item_id, r.version) = (playbook_step.workflow_id, playbook_step.version))
);

grant select on practice_stage, workflow, todo, playbook_step, knowledge_scope to engine, engine_reader;
grant insert (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id,
	deal_id, workflow_id, todo_key, phase, concept) on knowledge_scope to engine;
grant update (deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id,
	deal_id, workflow_id, todo_key, phase, concept) on knowledge_scope to engine;
grant insert (workflow_id, version, todo_key, phase, position, label, common, notes) on playbook_step to engine;
grant update (phase, position, label, common, notes) on playbook_step to engine;
grant delete on playbook_step, knowledge_scope to engine;

alter table party_role add column practice_stage text references practice_stage
	check (practice_stage is null or role = 'client');
grant update (practice_stage) on party_role to engine;

alter table vendor_vertical add column practice_type text references practice_type;
revoke insert on vendor_vertical from engine;
grant insert (party_id, role, vertical, created_at, changed_by_user_id, changed_by_job, changed_for_user_id, changed_at)
	on vendor_vertical to engine;

create function review_vendor_practice_type(vendor uuid, recorded_label text, expected_key text, reviewed_key text)
returns vendor_vertical
language plpgsql security definer as $$
declare
	saved vendor_vertical;
begin
	if knowledge_partner() is null then
		raise exception 'A partner reviews vendor practice labels' using errcode = 'insufficient_privilege';
	end if;
	update vendor_vertical set practice_type = reviewed_key
	where (party_id, vertical) = (vendor, recorded_label) and practice_type is not distinct from expected_key
	returning * into saved;
	if not found then
		raise exception 'Vendor practice label unavailable or changed' using errcode = 'no_data_found';
	end if;
	return saved;
end $$;

create function merge_vendor_practice_type() returns trigger
language plpgsql as $$
declare
	survivor uuid;
	kept_key text;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then return old; end if;
	survivor := merge_survivor(old.party_id);
	if survivor is null or old.practice_type is null then return old; end if;
	select practice_type into kept_key from vendor_vertical
	where (party_id, vertical) = (survivor, old.vertical) for update;
	if kept_key <> old.practice_type then
		raise exception 'Settle the different reviewed vendor practice types before merging'
			using errcode = 'check_violation', constraint = 'merge_party_vendor_practice_types';
	end if;
	update vendor_vertical set practice_type = old.practice_type
	where (party_id, vertical) = (survivor, old.vertical) and practice_type is null;
	return old;
end $$;

create trigger merge_vendor_practice_type before delete on vendor_vertical
	for each row execute function merge_vendor_practice_type();

create function workflow_for_deal(wanted_deal uuid) returns setof workflow
language sql stable
begin atomic
	select w.* from deal d
	cross join lateral (select case
		when d.renews_lease_id is not null then 'lease'
		when d.kind in ('lease', 'purchase') then d.kind
		when d.kind is null and d.reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
		else 'other' end as kind) selected
	join workflow w on w.deal_kind = selected.kind and w.selector = case
		when d.renews_lease_id is not null then 'renewal'
		when selected.kind = 'other' then 'fallback'
		else 'standard' end
	where d.id = wanted_deal and (knowledge_partner() is not null
		or current_setting('engine.job', true) in ('workflow_suggestions', 'attention_alerts'));
end;

create function valid_playbook_resources(resources jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(resources) = 'array' then not exists (
		select from jsonb_array_elements(resources) as resource
		where jsonb_typeof(resource) <> 'object'
			or jsonb_typeof(resource -> 'title') is distinct from 'string'
			or resource ->> 'title' !~ '\S'
			or (resource ? 'guidance' and jsonb_typeof(resource -> 'guidance') <> 'string')
			or (resource ? 'template_key' and (jsonb_typeof(resource -> 'template_key') <> 'string'
				or resource ->> 'template_key' !~ '^[a-z][a-z0-9_]*$'))
			or (resource ? 'href' and (jsonb_typeof(resource -> 'href') <> 'string'
				or resource ->> 'href' !~ '^https://[^[:space:]]+$'))
	) else false end;
end;

revoke all on function valid_playbook_resources(jsonb) from public;
grant execute on function valid_playbook_resources(jsonb) to engine;

alter table playbook_step
	add column owner_role text not null default 'partner'
		check (owner_role in ('partner', 'client', 'counsel', 'vendor', 'lender', 'accounting')),
	add column track text not null default 'main'
		check (track in ('main', 'alongside', 'conditional') or track = 'after_close' and phase = 'closed'),
	add column subtasks text[] not null default '{}'
		check (cardinality(subtasks) = 0 or coalesce(array_ndims(subtasks), 0) = 1 and valid_evidence_locators(subtasks)),
	add column coaching text[] not null default '{}'
		check (cardinality(coaching) = 0 or coalesce(array_ndims(coaching), 0) = 1 and valid_evidence_locators(coaching)),
	add column resources jsonb not null default '[]'
		check (valid_playbook_resources(resources));

grant insert (owner_role, track, subtasks, coaching, resources) on playbook_step to engine;
grant update (owner_role, track, subtasks, coaching, resources) on playbook_step to engine;
grant execute on function valid_evidence_locators(text[]) to engine;
grant execute on function workflow_baseline(), workflow_for_deal(uuid) to engine_reader;

create function valid_playbook_proofs(proofs jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(proofs) = 'array' then not exists (
		select from jsonb_array_elements(proofs) as proof
		where jsonb_typeof(proof) <> 'object'
			or jsonb_typeof(proof -> 'label') is distinct from 'string'
			or proof ->> 'label' !~ '\S'
			or case when jsonb_typeof(proof -> 'todo_keys') = 'array' then exists (
				select from jsonb_array_elements(proof -> 'todo_keys') as key
				where jsonb_typeof(key) <> 'string' or key #>> '{}' !~ '^[a-z][a-z0-9_]*$'
			) else true end
	) else false end;
end;

revoke all on function valid_playbook_proofs(jsonb) from public;
grant execute on function valid_playbook_proofs(jsonb) to engine;

create function valid_playbook_gates(gates jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(gates) = 'array' then
		not exists (
			select from jsonb_array_elements(gates) gate
			where jsonb_typeof(gate) <> 'object'
				or coalesce(gate ->> 'key', '') !~ '^[a-z][a-z0-9_]*$'
				or jsonb_typeof(gate -> 'key') is distinct from 'string'
				or coalesce(gate ->> 'label', '') !~ '\S' or jsonb_typeof(gate -> 'label') is distinct from 'string'
				or jsonb_typeof(gate -> 'target_phase') is distinct from 'string'
				or coalesce(gate ->> 'target_phase', '') not in
					('research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')
				or valid_playbook_proofs(gate -> 'all_of') is distinct from true
				or valid_playbook_proofs(gate -> 'any_of') is distinct from true
				or (gate -> 'all_of', gate -> 'any_of') = ('[]'::jsonb, '[]'::jsonb)
		) and jsonb_array_length(gates) = (select count(distinct gate ->> 'key') from jsonb_array_elements(gates) gate)
	else false end;
end;

create function guard_playbook_gates() returns trigger
language plpgsql as $$
begin
	if (new.playbook_gates <> '[]' and not exists (select from workflow where id = new.item_id))
		or (tg_op = 'UPDATE' and old.status <> 'draft' and old.playbook_gates is distinct from new.playbook_gates) then
		raise exception 'Advisories belong to a workflow draft' using errcode = 'check_violation';
	end if;
	return new;
end $$;

revoke all on function valid_playbook_gates(jsonb), guard_playbook_gates() from public;
grant execute on function valid_playbook_gates(jsonb) to engine;

alter table knowledge_revision add column playbook_gates jsonb not null default '[]'
	check (valid_playbook_gates(playbook_gates));
create trigger guard_playbook_gates before insert or update of playbook_gates on knowledge_revision
	for each row execute function guard_playbook_gates();
grant insert (playbook_gates), update (playbook_gates) on knowledge_revision to engine;

create function workflow_steps_for_deal(wanted_deal uuid)
returns table (workflow_id uuid, version integer, selector text, template_state text,
	phase text, "position" integer, todo_key text, label text)
language sql stable security definer
begin atomic
	with subject as materialized (
		select d.id, w.id as workflow_id, w.selector, client.party_id as client_id,
			pt.slug as practice_type, role.practice_stage, r.version
		from deal d
		cross join lateral workflow_for_deal(d.id) w
		cross join lateral current_knowledge_revision(w.id) r
		left join deal_party client on client.deal_id = d.id and client.role = 'client'
		left join party_role role on role.party_id = client.party_id and role.role = 'client'
		left join client_vertical cv on cv.party_id = client.party_id
		left join practice_type pt on pt.label = cv.vertical
		where d.id = wanted_deal
	)
	select s.workflow_id, s.version, s.selector,
		case when s.selector = 'fallback' then 'deal_type_unknown' else 'current' end,
		p.phase, p.position, p.todo_key, p.label
	from subject s
	join playbook_step p on (p.workflow_id, p.version) = (s.workflow_id, s.version)
	where p.track in ('main', 'alongside') and (p.common or exists (select from knowledge_scope scope
		where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
			and (scope.client_party_id is null or scope.client_party_id = s.client_id)
			and (scope.deal_id is null or scope.deal_id = s.id)
			and (scope.practice_type is null or scope.practice_type = s.practice_type)
			and (scope.practice_stage is null or scope.practice_stage = s.practice_stage)))
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], p.phase), p.position;
end;

create function workflow_calendar_active() returns boolean
language sql stable security definer
begin atomic
	select exists (select from pg_constraint where conrelid = 'proposal'::regclass
		and conname = 'workflow_proposal_requires_key' and convalidated);
end;

create function workflow_plan_for_deal(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select jsonb_build_object(
		'id', w.id, 'version', r.version, 'selector', w.selector, 'deal_kind', w.deal_kind,
		'forecast_kind', case when w.selector = 'renewal' then 'renewal' else w.deal_kind end,
		'state', case when not cutover.active then 'approval_pending'
			when r.version is not null then 'current'
			when exists (select from knowledge_revision past where past.item_id = w.id
				and past.status in ('approved', 'retired') and past.effective_on <= knowledge_business_day())
			then 'unavailable' else 'approval_pending' end,
		'steps', case when r.version is null then '[]'::jsonb else (
			with viewer as materialized (select knowledge_partner() as partner)
			select coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', s.todo_key, 'phase', s.phase, 'position', s.position, 'label', s.label,
			'completion_mode', todo.completion_mode,
			'track', s.track,
			'notes', case when viewer.partner is not null then s.notes end,
			'skipped', p.skip_reason is not null,
			'skip_reason', case when viewer.partner is not null then p.skip_reason end,
			'result_summary', case when viewer.partner is not null then p.result_summary end,
			'result_detail', case when viewer.partner is not null then p.result_detail end,
			'result_by', attribution.result_by,
			'result_at', attribution.result_at,
			'finished_on', (p.completed_at at time zone 'America/Chicago')::date,
			'skip_by', checks.skip_by,
			'checked_by', coalesce(checker.slug, checks.checked_by),
			'legacy_attestation', p.completed_at is not null and todo.completion_mode = 'evidence' and completion.id is null,
			'settled', coalesce(p.settled, false))
			order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
				'due_diligence', 'closing', 'closed'], s.phase), s.position), '[]')
		from workflow_steps_for_deal(wanted_deal) selected
		cross join viewer
		join playbook_step s on (s.workflow_id, s.version, s.todo_key) =
			(selected.workflow_id, selected.version, selected.todo_key)
		join todo on todo.key = s.todo_key
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (wanted_deal, s.todo_key)
		left join playbook_completion completion on viewer.partner is not null and
			(completion.deal_id, completion.todo_key, completion.completed_at) = (p.deal_id, p.todo_key, p.completed_at)
		left join app_user checker on checker.id = completion.changed_by_user_id
		left join lateral (
			select (array_agg(u.slug order by c.id desc) filter (where c.new_value ->> 'skip_reason' = p.skip_reason))[1] as skip_by,
				(array_agg(coalesce(u.slug, c.changed_by_job) order by c.id desc)
					filter (where (c.new_value ->> 'completed_at')::timestamptz = p.completed_at))[1] as checked_by
			from change c left join app_user u on u.id = c.changed_by_user_id
			where viewer.partner is not null and (p.skip_reason is not null or p.completed_at is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
		) checks on true
		left join lateral (
			select coalesce(u.slug, c.changed_by_job) as result_by, c.changed_at as result_at
			from change c left join app_user u on u.id = c.changed_by_user_id
			where viewer.partner is not null and (p.result_summary is not null or p.result_detail is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
				and (c.new_value ->> 'result_summary' is not null or c.new_value ->> 'result_detail' is not null)
			order by c.id desc limit 1
		) attribution on true) end
	)
	from workflow_for_deal(wanted_deal) w
	cross join (select workflow_calendar_active() as active) cutover
	left join lateral current_knowledge_revision(w.id) r on cutover.active;
end;

-- After reconciliation, saved dates no longer block a change of workflow.
drop trigger deal_plan_date_workflow_todo on deal;
drop trigger deal_plan_date_workflow_todo on deal_plan_date;
create constraint trigger deal_plan_date_workflow_todo after update of kind, reason on deal
	for each row when ((old.kind, old.reason) is distinct from (new.kind, new.reason)
		and not workflow_calendar_active()) execute function check_deal_plan_todo();
create constraint trigger deal_plan_date_workflow_todo after insert or update on deal_plan_date
	for each row when ((workflow_plan_for_deal(new.deal_id) ->> 'state') is distinct from 'current')
	execute function check_deal_plan_todo();

create or replace function write_deal_plan_date(for_deal uuid, plan_todo text, end_on date) returns void
language plpgsql security definer as $$
declare
	selected_plan jsonb;
begin
	perform from deal where id = for_deal for update;
	selected_plan := workflow_plan_for_deal(for_deal);
	if plan_todo is null then
		update deal_plan_date set target_on = null
		where deal_id = for_deal and target_on is not null and todo in (
			select step ->> 'todo_key' from jsonb_array_elements(selected_plan -> 'steps') step
			union all
			select b.todo_key from deal d cross join workflow_baseline() b
			cross join lateral (select case
				when d.reason = 'renewal' then 'renewal'
				when coalesce(d.kind, d.reason) in ('lease', 'start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
				when d.kind in ('purchase', 'land') then d.kind
				else 'fallback' end as template) legacy
			where d.id = for_deal and coalesce(selected_plan ->> 'state', 'approval_pending') = 'approval_pending'
				and (case legacy.template when 'land' then 'purchase' else legacy.template end = any(b.templates)
					or (legacy.template = 'land' and b.todo_key in ('feasibility', 'entitlements')))
		);
	else
		if selected_plan ->> 'state' = 'current' and not exists (
			select from jsonb_array_elements(selected_plan -> 'steps') step where step ->> 'todo_key' = plan_todo
		) then
			raise exception 'A plan date belongs to a to-do in the current approved workflow'
				using errcode = 'check_violation', constraint = 'deal_plan_date_workflow_todo';
		end if;
		insert into deal_plan_date (deal_id, todo, target_on) values (for_deal, plan_todo, end_on)
		on conflict (deal_id, todo) do update set target_on = excluded.target_on
		where deal_plan_date.target_on is distinct from excluded.target_on;
	end if;
end $$;

create function lock_county_markets(markets uuid[]) returns void language plpgsql as $$
begin
	perform from market where id = any(markets) order by id for no key update;
	-- Advance the row version for concurrent snapshot transactions and defer the check on the market.
	update market set created_at = created_at where id = any(markets);
end $$;

create function lock_knowledge_scope_markets(wanted_item uuid) returns void language sql
begin atomic
	select lock_county_markets(array(
		select distinct market_id from knowledge_scope where item_id = wanted_item and market_id is not null
	));
end;

create function current_and_future_observation_markets(wanted_item uuid default null) returns setof uuid
language sql stable
begin atomic
	with timeline as (
		select r.*, lead(effective_on) over (partition by r.item_id order by r.version) as next_day
		from knowledge_revision r join knowledge_item i on i.id = r.item_id and i.kind = 'market_observation'
		where r.status in ('approved', 'retired') and (wanted_item is null or r.item_id = wanted_item)
	)
	select distinct s.market_id
	from timeline r join knowledge_scope s using (item_id, version)
	where r.status = 'approved' and (r.next_day is null or r.next_day > greatest(r.effective_on, knowledge_business_day()));
end;

create function market_county_required(wanted_market uuid) returns boolean language sql stable
begin atomic
	select exists (select from current_and_future_observation_markets() m where m = wanted_market)
		or exists (
			select from deal d join deal_open_name state on state.deal_id = d.id and state.name_key is not null
			left join lateral (
				select phase, happened_at from deal_phase_change where deal_id = d.id order by happened_at desc limit 1
			) latest on true
			left join imported_deal_board b on b.deal_id = d.id and b.phase_at is not distinct from latest.happened_at
			where d.market_id = wanted_market and coalesce(b.phase, latest.phase) in
				('site_selection', 'touring', 'negotiation', 'legal', 'due_diligence', 'closing')
		);
end;

create function check_observation_counties(wanted_item uuid) returns void language plpgsql as $$
begin
	if exists (select from current_and_future_observation_markets(wanted_item) m
		where not exists (select from market_county where market_id = m)) then
		raise exception 'A current or future market observation needs a market county' using errcode = 'check_violation';
	end if;
end $$;

create function lock_county_mutation() returns trigger language plpgsql security definer as $$
declare
	previous uuid;
	following uuid;
	previous_deal uuid;
	following_deal uuid;
begin
	if tg_table_name = 'deal' then
		-- A phase writer using an earlier snapshot must retry after the market changes.
		update deal_open_name set name_key = name_key where deal_id = new.id;
	end if;
	if tg_table_name in ('market_county', 'market_city', 'deal') then
		if tg_op <> 'INSERT' then previous := old.market_id; end if;
		if tg_op <> 'DELETE' then following := new.market_id; end if;
	else
		if tg_op <> 'INSERT' then previous_deal := old.deal_id; end if;
		if tg_op <> 'DELETE' then following_deal := new.deal_id; end if;
		perform from deal_open_name where deal_id in (previous_deal, following_deal) order by deal_id for update;
		if tg_table_name = 'deal_phase_change' then
			update deal_open_name set name_key = name_key where deal_id in (previous_deal, following_deal);
		end if;
		select market_id into previous from deal where id = previous_deal;
		select market_id into following from deal where id = following_deal;
	end if;
	perform lock_county_markets(array[previous, following]);
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function check_county_mutation() returns trigger language plpgsql security definer as $$
begin
	if not exists (select from market_county where market_id = new.id)
		and market_county_required(new.id) then
		raise exception 'A market with a due deal or live observation needs a county' using errcode = 'check_violation';
	end if;
	return null;
end $$;

create constraint trigger check_county_mutation after update of created_at on market
	deferrable initially deferred for each row execute function check_county_mutation();
create trigger lock_county_mutation before update or delete on market_county
	for each row execute function lock_county_mutation();
create trigger lock_county_mutation before update of retired_on on market_city
	for each row when (old.retired_on is distinct from new.retired_on) execute function lock_county_mutation();
create trigger zz_lock_county_deal_insert after insert on deal
	for each row when (new.market_id is not null) execute function lock_county_mutation();
create trigger zz_lock_county_mutation after update of market_id, market_city on deal
	for each row when ((old.market_id, old.market_city) is distinct from (new.market_id, new.market_city))
	execute function lock_county_mutation();
-- Provenance-only updates preserve stamps, history and the current phase.
create trigger zz_lock_county_mutation after insert or update of deal_id, happened_at, phase, reason, call_activity_id, call_move_id,
	changed_by_user_id, changed_by_job, changed_for_user_id, changed_at or delete
	on deal_phase_change for each row execute function lock_county_mutation();
create or replace trigger stamp_change before insert or update of deal_id, happened_at, phase, reason, call_activity_id, call_move_id,
	changed_by_user_id, changed_by_job, changed_for_user_id, changed_at
	on deal_phase_change for each row execute function stamp_change();
create or replace trigger record_change after insert or update of deal_id, happened_at, phase, reason, call_activity_id, call_move_id,
	changed_by_user_id, changed_by_job, changed_for_user_id, changed_at or delete
	on deal_phase_change for each row execute function record_change('deal_id', 'happened_at');
create trigger zz_lock_county_mutation after update of invoiced_on or delete on commission_payment
	for each row when (old.invoiced_on is not null) execute function lock_county_mutation();

create function guard_deal_target_town() returns trigger language plpgsql security definer as $$
begin
	if new.market_city is not null and not market_town_current(new.market_id, new.market_city) then
		raise exception 'Select a current target town in the deal market' using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger zz_target_town_current after insert or update of market_id, market_city on deal
	for each row execute function guard_deal_target_town();

create function guard_property_town() returns trigger language plpgsql security definer as $$
begin
	perform lock_county_markets(array[new.market_id]);
	perform from property where id = new.property_id for share;
	if knowledge_partner() is null or not property_town_current(new) then
		raise exception 'A partner must confirm the property address, county and current town'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger guard_property_town before insert or update on property_market_city
	for each row execute function guard_property_town();

create function confirm_deal_town(wanted_deal uuid, wanted_property uuid, wanted_market uuid,
	town text, county county_fips, closed_day date, phase_at timestamptz, reviewed_import_key text,
	source text, prior_confirmation uuid, agents jsonb)
returns uuid language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	closed_at timestamptz := coalesce(phase_at, closed_day::timestamp at time zone 'America/Chicago');
	saved uuid;
begin
	if partner is null or (phase_at is not null and not exists (
		select from deal_phase_change where deal_id = wanted_deal and happened_at = phase_at and phase = 'closed'
	)) then
		raise exception 'A partner and verified closing identity are required' using errcode = 'check_violation';
	end if;
	if prior_confirmation is not null and not exists (
		select from deal_town_history h where id = prior_confirmation and
			(h.deal_id, h.property_id, h.close_phase_at, h.import_key) is not distinct from
			(wanted_deal, wanted_property, phase_at, reviewed_import_key)
	) then
		raise exception 'A correction must name the same closing and property' using errcode = 'check_violation';
	end if;
	insert into deal_town_history (deal_id, property_id, market_id, city, confirmed_county_fips, closed_on,
		close_phase_at, import_key, evidence_locator, confirmed_by_user_id, supersedes_id)
	values (wanted_deal, wanted_property, wanted_market, town, county, closed_day, phase_at, reviewed_import_key,
		source, partner, prior_confirmation) returning id into saved;

	insert into deal_town_history_agent (history_id, party_id, evidence_locators)
	select saved, a.party_id, array(select distinct locator from unnest(a.evidence_locators) locator order by locator)
	from jsonb_to_recordset(agents) as a(party_id uuid, evidence_locators text[]);
	if exists (
		select from deal_town_history_agent a where a.history_id = saved
		and not exists (
			select from deal_party p where (p.deal_id, p.party_id, p.role) = (wanted_deal, a.party_id, 'listing_agent')
		) and not exists (
			select from imported_deal_party p
			where (p.deal_id, p.party_id, p.role) = (wanted_deal, a.party_id, 'listing_agent')
			and tstzrange(p.started_at, p.ended_at) @> closed_at
		) and not exists (
			select from change c where c.table_name = 'deal_party' and c.action = 'delete'
			and c.record = jsonb_build_object('deal_id', wanted_deal, 'party_id', a.party_id, 'role', 'listing_agent')
			and (c.old_value ->> 'created_at')::timestamptz <= closed_at and closed_at < c.changed_at
		)
	) then
		raise exception 'Closing evidence must identify a recorded listing agent' using errcode = 'check_violation';
	end if;
	return saved;
end $$;

create function merge_deal_town_agent() returns trigger language plpgsql as $$
declare
	survivor uuid := new.survivor_id;
	link deal_town_history_agent;
begin
	perform from deal_town_history_agent where party_id in (new.id, survivor)
		order by history_id, party_id for update;
	for link in select * from deal_town_history_agent where party_id = new.id loop
		update deal_town_history_agent set evidence_locators = array(
			select distinct locator from unnest(evidence_locators || link.evidence_locators) locator order by locator
		) where (history_id, party_id) = (link.history_id, survivor);
		if found then
			delete from deal_town_history_agent where (history_id, party_id) = (link.history_id, new.id);
			update change set coalesced_into = jsonb_build_object('history_id', link.history_id, 'party_id', survivor)
			where table_name = 'deal_town_history_agent' and action = 'delete' and merge_of = new.id
				and record = jsonb_build_object('history_id', link.history_id, 'party_id', new.id);
		else
			update deal_town_history_agent set party_id = survivor
			where (history_id, party_id) = (link.history_id, new.id);
		end if;
	end loop;
	return null;
end $$;
create trigger merge_deal_town_agent after insert on merged_party
	for each row execute function merge_deal_town_agent();

create function merge_lender_term_program() returns trigger language plpgsql as $$
declare
	survivor uuid;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then return old; end if;
	survivor := merge_survivor(old.party_id);
	if survivor is not null and exists (select from vendor_loan_program
		where party_id = survivor and loan_program = old.loan_program) then
		update knowledge_revision set vendor_party_id = survivor
		where (vendor_party_id, loan_program) = (old.party_id, old.loan_program);
	end if;
	return old;
end $$;
create trigger merge_lender_term_program before delete on vendor_loan_program
	for each row execute function merge_lender_term_program();

alter table proposal add column todo_key text references todo(key)
	check (todo_key is null or kind = 'workflow_step');

alter table proposal
	add column withdrawn_reason text,
	drop constraint proposal_status_check,
	drop constraint proposal_decision_whole,
	add constraint proposal_status_check check (status in ('pending', 'accepted', 'dismissed', 'superseded', 'withdrawn')),
	add constraint proposal_decision_whole check (
		(status = 'pending' and decided_by_user_id is null and decided_at is null)
		or (status in ('accepted', 'dismissed') and decided_by_user_id is not null and decided_at is not null)
		or (status = 'superseded' and decided_at is not null and kind in ('file_to_deal', 'possible_new_deal'))
		or (status = 'withdrawn' and ((kind = 'workflow_step' and todo_key is not null)
			or (kind = 'next_step' and activity_kind = 'email' and deal_id is not null))
			and decided_by_user_id is null and decided_at is not null)),
	add constraint proposal_withdrawn_reason check (
		(status = 'withdrawn') = (withdrawn_reason is not null) and (withdrawn_reason is null or withdrawn_reason ~ '\S')),
	add constraint workflow_proposal_requires_key check (
		kind <> 'workflow_step' or todo_key is not null);

create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id, filing_reason, dismiss_reason on proposal
	for each row when (new.status not in ('superseded', 'withdrawn') and new.filed_vendor_id is null) execute function decide_proposal();

create function withdraw_workflow_suggestion() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' and old.status = 'pending' and old.kind = 'next_step'
		and (pg_trigger_depth() > 1 or current_user = (select pg_get_userbyid(relowner) from pg_class where oid = tg_relid)) then
		new.decided_at := clock_timestamp();
		new.withdrawn_reason := 'Replaced by a newer suggestion';
		return new;
	end if;
	if tg_op <> 'UPDATE' or old.status <> 'pending' or old.kind <> 'workflow_step' or old.todo_key is null
		or current_setting('engine.job', true) is distinct from 'workflow_suggestions'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise exception 'Only the workflow suggestions job can withdraw a pending keyed suggestion'
			using errcode = 'check_violation', constraint = 'proposal_withdrawal_actor';
	end if;
	new.decided_at := clock_timestamp();
	new.withdrawn_reason := coalesce(new.withdrawn_reason, 'To-do is no longer eligible for this deal');
	return new;
end $$;

create trigger withdraw_workflow_suggestion before insert or update of status, withdrawn_reason on proposal
	for each row when (new.status = 'withdrawn') execute function withdraw_workflow_suggestion();
grant update (withdrawn_reason) on proposal to engine;

create view workflow_suggestion as
	select id, deal_id, todo_key, status, what, evidence, due_on, created_at
	from proposal where kind = 'workflow_step';
grant select on workflow_suggestion to engine, engine_reader;

create function record_playbook_completion() returns trigger
language plpgsql security definer as $$
begin
	perform from deal where id = new.deal_id for no key update;
	perform from knowledge_item where id = new.workflow_id for share;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(new.deal_id) step join todo t on t.key = step.todo_key
		where (step.workflow_id, step.version, step.todo_key) = (new.workflow_id, new.version, new.todo_key)
		and t.completion_mode = 'partner_checked'
	) then
		raise exception 'Completion requires a current, applicable partner-checked to-do'
			using errcode = 'check_violation';
	end if;
	new.completed_at := statement_timestamp();
	insert into deal_todo_progress (deal_id, todo_key, completed_at)
	values (new.deal_id, new.todo_key, new.completed_at)
	on conflict (deal_id, todo_key) do update set completed_at = excluded.completed_at
	where deal_todo_progress.completed_at is null;
	if not found then
		raise exception 'Reopen the to-do before recording a new completion'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger record_playbook_completion before insert on playbook_completion
	for each row execute function record_playbook_completion();

create function complete_deal_todo(wanted_deal uuid, wanted_workflow uuid, wanted_version integer, wanted_todo text)
returns playbook_completion language sql
begin atomic
	insert into playbook_completion (deal_id, workflow_id, version, todo_key)
	values (wanted_deal, wanted_workflow, wanted_version, wanted_todo) returning *;
end;

create function reopen_deal_todo(wanted_deal uuid, wanted_todo text) returns void
language plpgsql security definer as $$
begin
	if knowledge_partner() is null then
		raise exception 'A direct partner must reopen the to-do' using errcode = 'check_violation';
	end if;
	perform from deal where id = wanted_deal for no key update;
	update deal_todo_progress set completed_at = null, skip_reason = null
	where (deal_id, todo_key) = (wanted_deal, wanted_todo)
		and (completed_at is not null or skip_reason is not null);
end $$;

create function write_deal_todo_skip(wanted_deal uuid, wanted_todo text, reason text) returns void
language plpgsql security definer as $$
begin
	perform from deal where id = wanted_deal for no key update;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(wanted_deal) w where w.todo_key = wanted_todo
	) then
		raise exception 'A direct partner must skip an applicable to-do' using errcode = 'check_violation';
	end if;
	insert into deal_todo_progress (deal_id, todo_key, skip_reason)
	values (wanted_deal, wanted_todo, reason)
	on conflict (deal_id, todo_key) do update set skip_reason = excluded.skip_reason;
end $$;

create function write_deal_todo_result(wanted_deal uuid, wanted_todo text, summary text, detail text) returns void
language plpgsql security definer as $$
begin
	perform from deal where id = wanted_deal for no key update;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(wanted_deal) w where w.todo_key = wanted_todo
	) then
		raise exception 'A direct partner must record the result of an applicable to-do' using errcode = 'check_violation';
	end if;
	insert into deal_todo_progress (deal_id, todo_key, result_summary, result_detail)
	values (wanted_deal, wanted_todo, summary, detail)
	on conflict (deal_id, todo_key) do update
	set result_summary = excluded.result_summary, result_detail = excluded.result_detail;
end $$;

-- Exact words stay in the mailbox, separate from the shared progress summary.
create table deal_todo_mail_proof (
	deal_id uuid not null,
	todo_key text not null,
	workflow_id uuid not null,
	version integer not null,
	activity_id uuid not null references email,
	evidence text not null check (length(evidence) between 10 and 2000),
	completed boolean not null,
	primary key (deal_id, todo_key, activity_id),
	foreign key (deal_id, todo_key) references deal_todo_progress,
	foreign key (workflow_id, version, todo_key) references playbook_step
);
alter table deal_todo_mail_proof enable row level security;
create policy read_workflow_proof on deal_todo_mail_proof for select to engine, engine_reader using (
	current_setting('engine.job', true) = 'mail_capture' or exists (
		select from email_mailbox m join activity_about aa on aa.activity_id = m.activity_id
		where m.user_id = knowledge_partner() and m.activity_id = deal_todo_mail_proof.activity_id
			and aa.deal_id = deal_todo_mail_proof.deal_id
	)
);
create policy capture_workflow_proof on deal_todo_mail_proof for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture' and exists (
		select from email e join activity_about aa on aa.activity_id = e.activity_id
		where e.activity_id = deal_todo_mail_proof.activity_id and aa.deal_id = deal_todo_mail_proof.deal_id
			and (strpos(e.subject, evidence) > 0 or strpos(e.body, evidence) > 0)
	)
);
grant select on deal_todo_mail_proof to engine, engine_reader;
grant insert on deal_todo_mail_proof to engine;

create function router_deal_workflow_todos(p_deal_id uuid)
returns table (todo_key text, phase text, label text, completed boolean, skipped boolean,
	partner_edited boolean, result_summary text, workflow_id uuid, version integer)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	capturing boolean := current_setting('engine.job', true) is not distinct from 'mail_capture';
begin
	if capturing then
		perform set_config('engine.job', 'workflow_suggestions', true);
	elsif knowledge_partner() is null then
		return;
	end if;

	return query
	select s.todo_key, s.phase, s.label, p.completed_at is not null,
		p.skip_reason is not null, p.changed_by_user_id is not null, p.result_summary, s.workflow_id, s.version
	from workflow_steps_for_deal(p_deal_id) s
	left join deal_todo_progress p on (p.deal_id, p.todo_key) = (p_deal_id, s.todo_key)
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], s.phase), s.position, s.todo_key;

	if capturing then
		perform set_config('engine.job', 'mail_capture', true);
	end if;
end $$;

create function write_auto_deal_todo_result(p_deal_id uuid, p_todo_key text, p_result_summary text,
	p_result_detail text, p_completed_at timestamptz)
returns table (deal_id uuid, todo_key text, status text, completed boolean)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	applicable boolean;
	progress deal_todo_progress;
begin
	if current_setting('engine.job', true) is distinct from 'mail_capture'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended mail capture can record an automatic to-do result';
	end if;
	if (p_result_summary ~ '\S' and char_length(p_result_summary) <= 300
		and p_result_detail ~ '\S' and char_length(p_result_detail) <= 2000) is not true then
		raise check_violation using message = 'automatic to-do results require a summary and detail within their length limits';
	end if;

	perform from deal where id = p_deal_id for update;
	if not found then
		raise no_data_found using message = 'deal not found';
	end if;

	perform set_config('engine.job', 'workflow_suggestions', true);
	select exists (select from workflow_steps_for_deal(p_deal_id) s where s.todo_key = p_todo_key) into applicable;
	perform set_config('engine.job', 'mail_capture', true);
	if not applicable then
		raise check_violation using message = 'automatic results require an applicable to-do',
			constraint = 'deal_todo_progress_applicable';
	end if;

	select p.* into progress from deal_todo_progress p
	where (p.deal_id, p.todo_key) = (p_deal_id, p_todo_key);
	if progress.skip_reason is not null then
		return query select p_deal_id, p_todo_key, 'skipped_preserved'::text, progress.completed_at is not null;
	elsif progress.changed_by_user_id is not null then
		return query select p_deal_id, p_todo_key, 'partner_preserved'::text, progress.completed_at is not null;
	elsif progress.completed_at is not null then
		return query select p_deal_id, p_todo_key, 'completion_preserved'::text, true;
	else
		insert into deal_todo_progress as p (deal_id, todo_key, completed_at, result_summary, result_detail)
		values (p_deal_id, p_todo_key, p_completed_at, p_result_summary, p_result_detail)
		on conflict on constraint deal_todo_progress_pkey do update set
			result_summary = excluded.result_summary, result_detail = excluded.result_detail,
			completed_at = coalesce(p.completed_at, excluded.completed_at)
		where p.skip_reason is null and p.changed_by_user_id is null
		returning p.* into progress;
		return query select p_deal_id, p_todo_key, 'saved'::text, progress.completed_at is not null;
	end if;
end $$;

revoke execute on function router_deal_workflow_todos(uuid),
	write_auto_deal_todo_result(uuid, text, text, text, timestamptz) from public;
grant execute on function router_deal_workflow_todos(uuid) to engine, engine_reader;
grant execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) to engine;

create function deal_todo_history(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select coalesce(jsonb_agg(jsonb_build_object(
		'todo_key', c.record ->> 'todo_key', 'action', event.action,
		'actor', u.slug, 'changed_at', c.changed_at, 'reason', c.new_value ->> 'skip_reason'
	) order by c.id desc), '[]')
	from change c join app_user u on u.id = c.changed_by_user_id
	cross join lateral (select case
		when c.new_value ->> 'skip_reason' is not null then 'skipped'
		when c.new_value ->> 'completed_at' is not null then 'completed'
		when (c.old_value ->> 'completed_at' is not null and c.new_value @> '{"completed_at":null}')
			or (c.old_value ->> 'skip_reason' is not null and c.new_value @> '{"skip_reason":null}')
			then 'reopened'
	end as action) event
	where knowledge_partner() is not null and c.table_name = 'deal_todo_progress'
		and c.record @> jsonb_build_object('deal_id', wanted_deal) and event.action is not null;
end;

create function settle_workflow_proposal() returns trigger
language plpgsql security definer as $$
begin
	perform from deal where id = new.deal_id for no key update;
	insert into deal_todo_progress (deal_id, todo_key, settled)
	values (new.deal_id, new.todo_key, true)
	on conflict (deal_id, todo_key) do update set settled = true where not deal_todo_progress.settled;
	return null;
end $$;
create trigger settle_workflow_proposal after update of status on proposal
	for each row when (old.status = 'pending' and new.status in ('accepted', 'dismissed') and new.todo_key is not null)
	execute function settle_workflow_proposal();

create function guard_playbook_override() returns trigger
language plpgsql security definer as $$
begin
	if tg_op = 'UPDATE' and new.client_party_id = merge_survivor(old.client_party_id)
		and (to_jsonb(new) - array['client_party_id', 'client_role']) =
			(to_jsonb(old) - array['client_party_id', 'client_role']) then
		return new;
	end if;
	if knowledge_partner() is null then
		raise exception 'A direct partner must change the override' using errcode = 'check_violation';
	end if;
	if tg_op = 'UPDATE' then
		if old.ended_at is not null or new.ended_at is null then
			raise exception 'An override can only be ended' using errcode = 'check_violation';
		end if;
		new.ended_at := statement_timestamp();
		return new;
	end if;
	if new.ended_at is not null or not exists (
		select from current_knowledge_revision(new.item_id) r join knowledge_item i on i.id = r.item_id
		where (i.private_to_user_id is null or i.private_to_user_id = knowledge_partner()) and r.version = new.version and r.measure is not null
		and valid_knowledge_amounts(r.measure, new.amount, new.upper_amount, r.denominator)
	) or not exists (select from todo where key = new.todo_key and completion_mode <> 'timing_only') then
		raise exception 'An override must pin an approved quantitative revision and valid values'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
create trigger guard_playbook_override before insert or update on playbook_override
	for each row execute function guard_playbook_override();

create function merge_playbook_overrides(duplicate uuid, survivor uuid) returns void
language plpgsql as $$
declare
	link record;
begin
	perform from playbook_override where client_party_id in (duplicate, survivor) order by id for update;
	for link in
		select d.id as discarded, s.id as retained,
			(d.amount, d.upper_amount, d.reason) is distinct from (s.amount, s.upper_amount, s.reason) as conflict
		from playbook_override d join playbook_override s using (todo_key, item_id, version)
		where d.client_party_id = duplicate and s.client_party_id = survivor
			and d.ended_at is null and s.ended_at is null
	loop
		if link.conflict then
			raise exception 'Settle the different client override values before merging' using errcode = 'check_violation';
		end if;
		delete from playbook_override where id = link.discarded;
		update change set coalesced_into = jsonb_build_object('id', link.retained)
		where table_name = 'playbook_override' and action = 'delete' and merge_of = duplicate
			and record = jsonb_build_object('id', link.discarded);
	end loop;
	update playbook_override set client_party_id = survivor where client_party_id = duplicate;
end $$;

create function workflow_todo_suppressed(wanted_deal uuid, wanted_todo text) returns boolean
language sql stable security definer
begin atomic
	select exists (
		select from deal_todo_progress p
		where (p.deal_id, p.todo_key) = (wanted_deal, wanted_todo)
			and (p.settled or p.skip_reason is not null or p.completed_at is not null)
			and exists (select from workflow_steps_for_deal(wanted_deal) s where s.todo_key = wanted_todo)
	);
end;

create function seed_knowledge_workflows() returns void
language plpgsql as $$
declare
	seed record;
	new_id uuid;
	actor text := coalesce(current_setting('engine.user_id', true), '');
	acting_job text := coalesce(current_setting('engine.job', true), '');
begin
	lock table workflow in share row exclusive mode;
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'old_system', true);
	for seed in
		select candidate.* from (values
			('lease', 'standard', 'lease', 'Standard lease workflow'),
			('purchase', 'standard', 'purchase', 'Standard purchase workflow'),
			('lease', 'renewal', 'renewal', 'Recorded lease renewal workflow'),
			('other', 'fallback', 'fallback', 'Fallback deal workflow')
		) candidate (kind, selector, template, title)
		join deal_kind k on k.slug = candidate.kind
		where not exists (select from workflow w where (w.deal_kind, w.selector) = (candidate.kind, candidate.selector))
	loop
		insert into knowledge_item (kind) values ('workflow') returning id into new_id;
		insert into workflow (id, deal_kind, selector) values (new_id, seed.kind, seed.selector);
		insert into knowledge_revision (item_id, title) values (new_id, seed.title);
		insert into knowledge_revision_topic (item_id, version, topic)
		values (new_id, 1, 'deal_workflow'), (new_id, 1, 'deal_follow_up');
		insert into knowledge_source (item_id, version, locator)
		values (new_id, 1, 'DoctorCRE/doctorcre-engine@ef5d20882d0f5b3aecd40bcdcf9c30c636f0dc17:src/deals/checklist.ts');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select new_id, 1, todo_key, phase, row_number() over (partition by phase order by placement), label, true
		from workflow_baseline() where seed.template = any(templates);
	end loop;
	perform set_config('engine.user_id', actor, true);
	perform set_config('engine.job', acting_job, true);
end $$;

insert into job (slug, label) values ('workflow_knowledge_draft', 'Workflow suggestions knowledge drafts');

create function draft_workflow_knowledge(kind text, revision jsonb, sources jsonb, scopes jsonb, topics text[])
returns table (item_id uuid, version integer)
language plpgsql security definer as $$
declare
	saved_item uuid;
	saved_version integer;
begin
	if current_setting('engine.job', true) is distinct from 'workflow_suggestions' or kind = 'workflow' then
		raise exception 'Workflow knowledge draft unavailable' using errcode = 'insufficient_privilege';
	end if;
	if coalesce(jsonb_array_length(sources), 0) = 0 or exists (
		select from jsonb_populate_recordset(null::knowledge_source, sources) s
		where not knowledge_source_accessible(s.activity_id, s.document_id)
	) then
		raise exception 'Workflow knowledge draft needs shared sources' using errcode = 'check_violation';
	end if;

	perform set_config('engine.job', 'workflow_knowledge_draft', true);
	insert into knowledge_item (kind) values (kind) returning id into saved_item;
	insert into knowledge_revision as saved (item_id, title, notes, measure, unit, amount, upper_amount, denominator,
		denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on)
	select saved_item, r.title, r.notes, r.measure, r.unit, r.amount, r.upper_amount, r.denominator,
		r.denominator_unit, r.age_band, r.vendor_party_id, r.loan_program, r.expires_on, coalesce(r.gate_on, '{}'::text[])
	from jsonb_populate_record(null::knowledge_revision, revision) r
	returning saved.version into saved_version;
	insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id)
	select saved_item, saved_version, s.locator, s.observed_on, s.document_id, s.activity_id, s.deal_id
	from jsonb_populate_recordset(null::knowledge_source, sources) s;
	insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage, market_id,
		market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)
	select saved_item, saved_version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id,
		s.market_city, s.client_party_id, s.deal_id, s.workflow_id, s.todo_key, s.phase, s.concept
	from jsonb_populate_recordset(null::knowledge_scope, scopes) s;
	insert into knowledge_revision_topic (item_id, version, topic)
	select saved_item, saved_version, topic from unnest(topics) topic;
	perform set_config('engine.job', 'workflow_suggestions', true);
	return query select saved_item, saved_version;
end $$;

create function deal_active_concepts(wanted_deal uuid)
returns table (concept text, label text, kind text, matched_by text)
language sql stable as $$
	with target_deal as (
		select d.id, d.kind, d.reason, d.renews_lease_id
		from deal d
		where d.id = wanted_deal and knowledge_partner() is not null
	),
	deal_clients as (
		select dp.party_id as client_party_id
		from target_deal t
		join deal_party dp on dp.deal_id = t.id and dp.role = 'client'
	),
	candidate_properties as (
		select dp.property_id
		from target_deal t
		join deal_property dp on dp.deal_id = t.id
		union
		select o.property_id
		from target_deal t
		join offer o on o.deal_id = t.id
	),
	active_properties as (
		select count(*)::int as total
		from target_deal t
		join candidate_properties cp on true
		where not exists (
			select from offer a where a.deal_id = t.id and a.status = 'accepted'
		)
		and coalesce((
			select o.status from offer o
			where o.deal_id = t.id and o.property_id = cp.property_id
			order by o.round desc, o.offered_at desc, o.id desc limit 1
		), 'open') not in ('rejected', 'withdrawn')
	),
	haystacks as (
		select lower(btrim(raw.val)) as haystack
		from (
			select brand.name as val
			from deal_clients dc
			join client_brand cb on cb.location_id = dc.client_party_id
				and (cb.started_on is null or cb.started_on <= knowledge_business_day())
				and (cb.ended_on is null or cb.ended_on > knowledge_business_day())
			join party brand on brand.id = cb.brand_id
			union all
			select p.how_found_detail
			from deal_clients dc
			join party p on p.id = dc.client_party_id
			where p.how_found_detail is not null
			union all
			select vp.name
			from target_deal t
			join introduction i on i.deal_id = t.id and i.confirmed
			join party vp on vp.id = i.vendor_id
			union all
			select p.name
			from target_deal t
			join deal_party dp on dp.deal_id = t.id and dp.role <> 'client'
			join party p on p.id = dp.party_id
		) raw
		where raw.val is not null and btrim(raw.val) <> ''
	),
	matched(concept, matched_by) as (
		select 'competing_leverage'::text, 'structural'::text
		from active_properties
		where total >= 2
		union all
		select 'cash_deal_cya'::text, 'structural'::text
		from target_deal t
		where t.kind = 'purchase'
			and not exists (
				select from deal_party dp where dp.deal_id = t.id and dp.role = 'lender'
			)
		union all
		select 'renewal_posture'::text, 'structural'::text
		from target_deal t
		where t.reason = 'renewal' or t.renews_lease_id is not null
		union all
		select 'de_novo_startup'::text, 'structural'::text
		from target_deal t
		where t.reason = 'start_up'
			or exists (
				select from deal_clients dc
				join party_role pr on (pr.party_id, pr.role) = (dc.client_party_id, 'client')
				where pr.practice_stage in ('starting', 'pre_opening', 'start_up', 'de_novo')
			)
		union all
		select syn.concept, 'synonym'::text
		from haystacks h
		join knowledge_concept_synonym syn on (
			h.haystack = syn.alias
			or (
				btrim(regexp_replace(syn.alias, '[^a-z0-9]+', ' ', 'g')) <> ''
				and (' ' || btrim(regexp_replace(h.haystack, '[^a-z0-9]+', ' ', 'g')) || ' ')
					like ('% ' || btrim(regexp_replace(syn.alias, '[^a-z0-9]+', ' ', 'g')) || ' %')
			)
		)
		join knowledge_concept c on c.slug = syn.concept and c.kind = 'posture'
	)
	select distinct on (c.slug collate "C")
		c.slug as concept,
		c.label,
		c.kind,
		m.matched_by
	from matched m
	join knowledge_concept c on c.slug = m.concept
	order by c.slug collate "C", (m.matched_by = 'structural') desc;
$$;

do $$
begin
	execute format('alter function marketing_attribution_party_found_by_post() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function marketing_attribution_party_found_by_post() from public;

alter table idea_scope add foreign key (practice_stage) references practice_stage;
alter table idea_source add foreign key (item_id) references knowledge_item;
revoke insert on rotation_rule from engine;
grant select on rotation_rule to engine_reader;
grant update (is_approved) on design_template to engine;
grant execute on function post_rotation_conflicts(uuid) to engine, engine_reader;
grant execute on function post_latest_quality_checks(uuid) to engine;

do $$
declare
	routine regprocedure;
	actor text := coalesce(current_setting('engine.user_id', true), '');
	acting_job text := coalesce(current_setting('engine.job', true), '');
begin
	foreach routine in array array['knowledge_partner()'::regprocedure, 'knowledge_business_day()'::regprocedure,
		'knowledge_owner_copy()'::regprocedure,
		'guard_knowledge_revision()'::regprocedure, 'guard_knowledge_child()'::regprocedure,
		'check_knowledge_revision()'::regprocedure,
		'draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[])'::regprocedure,
		'decide_knowledge_revision(uuid,integer,text,text,date,date)'::regprocedure,
		'current_knowledge_revision(uuid,date)'::regprocedure, 'live_knowledge_revision(uuid,date)'::regprocedure,
		'knowledge_source_accessible(uuid,uuid)'::regprocedure,
		'knowledge_source_accessible_to(uuid,uuid,uuid,uuid)'::regprocedure,
		'guard_knowledge_supersession()'::regprocedure, 'deal_active_concepts(uuid)'::regprocedure,
		'workflow_baseline()'::regprocedure, 'guard_workflow()'::regprocedure,
		'guard_todo()'::regprocedure, 'merge_survivor(uuid)'::regprocedure, 'guard_workflow_placement()'::regprocedure,
		'guard_knowledge_scope()'::regprocedure, 'validate_workflow_placements(uuid,integer)'::regprocedure,
		'check_workflow_approval()'::regprocedure, 'merge_knowledge_client()'::regprocedure,
		'recheck_merged_knowledge_client()'::regprocedure, 'seed_knowledge_workflows()'::regprocedure,
		'review_vendor_practice_type(uuid,text,text,text)'::regprocedure, 'merge_vendor_practice_type()'::regprocedure,
		'valid_knowledge_amounts(text,numeric,numeric,numeric)'::regprocedure,
		'check_knowledge_measure(text,knowledge_revision)'::regprocedure, 'valid_evidence_locators(text[])'::regprocedure,
		'market_town_current(uuid,text)'::regprocedure, 'property_town_current(property_market_city)'::regprocedure,
		'knowledge_deal_closings(uuid)'::regprocedure, 'knowledge_deal_geography_matches(uuid,uuid,text)'::regprocedure,
		'check_knowledge_scope_approval(uuid,integer,text,text)'::regprocedure,
		'guard_property_town()'::regprocedure, 'guard_deal_target_town()'::regprocedure,
		'confirm_deal_town(uuid,uuid,uuid,text,county_fips,date,timestamptz,text,text,uuid,jsonb)'::regprocedure,
		'merge_deal_town_agent()'::regprocedure, 'merge_lender_term_program()'::regprocedure,
		'lock_county_markets(uuid[])'::regprocedure, 'lock_knowledge_scope_markets(uuid)'::regprocedure,
		'current_and_future_observation_markets(uuid)'::regprocedure, 'market_county_required(uuid)'::regprocedure,
		'check_observation_counties(uuid)'::regprocedure, 'lock_county_mutation()'::regprocedure,
		'check_county_mutation()'::regprocedure,
		'record_playbook_completion()'::regprocedure, 'complete_deal_todo(uuid,uuid,integer,text)'::regprocedure,
		'reopen_deal_todo(uuid,text)'::regprocedure, 'write_deal_todo_skip(uuid,text,text)'::regprocedure,
		'write_deal_todo_result(uuid,text,text,text)'::regprocedure,
		'deal_todo_history(uuid)'::regprocedure, 'withdraw_workflow_suggestion()'::regprocedure,
		'settle_workflow_proposal()'::regprocedure, 'guard_playbook_override()'::regprocedure,
		'merge_playbook_overrides(uuid,uuid)'::regprocedure, 'workflow_todo_suppressed(uuid,text)'::regprocedure,
		'workflow_steps_for_deal(uuid)'::regprocedure, 'workflow_for_deal(uuid)'::regprocedure,
		'workflow_plan_for_deal(uuid)'::regprocedure,
		'workflow_calendar_active()'::regprocedure,
		'write_deal_plan_date(uuid,text,date)'::regprocedure] loop
		execute format('alter function %s set search_path = pg_catalog, %I, pg_temp', routine, current_schema());
		execute format('revoke execute on function %s from public', routine);
	end loop;
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'old_system', true);
	insert into knowledge_topic (slug, label) values ('deal_workflow', 'Deal workflow'), ('deal_follow_up', 'Deal follow-up'),
		('email_reply', 'Email reply'), ('email_filing', 'Email filing'),
		('prospecting', 'Prospecting'), ('client_intake', 'Client intake'), ('site_selection', 'Site selection'),
		('negotiation', 'Negotiation'), ('lease_terms', 'Lease terms'), ('purchase_and_ground_up', 'Purchase and ground-up'),
		('financing', 'Financing'), ('legal_and_due_diligence', 'Legal and due diligence'),
		('vendor_relationships', 'Vendor relationships'), ('vertical_guide', 'Vertical guide'),
		('client_education', 'Client education'), ('compliance_and_policy', 'Compliance and policy'),
		('case_study', 'Case study'), ('doc_behavior', 'Doc behavior'),
		('marketing_voice', 'Marketing voice'), ('marketing_playbook', 'Marketing playbook'),
		('marketing_claims', 'Marketing claims'), ('marketing_visuals', 'Marketing visuals'),
		('marketing_learning', 'Marketing learning');
	insert into knowledge_concept (slug, label, definition, kind) values
		('competing_leverage', 'Competing leverage',
			'Two or more active property options give negotiating leverage across landlords or sellers.', 'posture'),
		('cash_deal_cya', 'Cash purchase protection',
			'Purchase transaction with no financing lender recorded on the deal.', 'posture'),
		('renewal_posture', 'Lease renewal posture',
			'Renewal deal or deal linked to an existing lease being renewed.', 'posture'),
		('de_novo_startup', 'De novo start-up',
			'First-location or start-up practice transaction.', 'posture')
	on conflict (slug) do nothing;
	insert into todo (key, completion_mode)
	select todo_key, completion_mode from workflow_baseline()
	union select 'before_research', 'timing_only'
	union select todo, 'timing_only' from typical_length t
		where t.todo not in (select todo_key from workflow_baseline());
	perform set_config('engine.user_id', actor, true);
	perform set_config('engine.job', acting_job, true);
end $$;

grant execute on function knowledge_partner(), knowledge_business_day(), current_knowledge_revision(uuid,date),
	live_knowledge_revision(uuid,date), knowledge_source_accessible(uuid,uuid),
	knowledge_source_accessible_to(uuid,uuid,uuid,uuid), deal_active_concepts(uuid) to engine, engine_reader;
grant select (deal_id, phase, happened_at) on next_partner.deal_phase_change to engine;
grant execute on function confirm_deal_town(uuid,uuid,uuid,text,county_fips,date,timestamptz,text,text,uuid,jsonb) to engine;
grant execute on function property_town_current(property_market_city), market_town_current(uuid,text),
	knowledge_deal_closings(uuid), knowledge_deal_geography_matches(uuid,uuid,text)
	to engine, engine_reader;
grant execute on function draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[]) to engine;
grant execute on function decide_knowledge_revision(uuid,integer,text,text,date,date) to engine;
grant execute on function review_vendor_practice_type(uuid,text,text,text) to engine;
grant execute on function complete_deal_todo(uuid,uuid,integer,text), reopen_deal_todo(uuid,text),
	write_deal_todo_skip(uuid,text,text), write_deal_todo_result(uuid,text,text,text),
	workflow_todo_suppressed(uuid,text) to engine;
grant execute on function deal_todo_history(uuid) to engine, engine_reader;
grant execute on function workflow_steps_for_deal(uuid), workflow_plan_for_deal(uuid) to engine, engine_reader;
grant execute on function workflow_calendar_active() to engine;
grant execute on function knowledge_deal_geography_matches(uuid,uuid,text) to engine, engine_reader;

alter table typical_length add foreign key (todo) references todo(key);
alter table deal_plan_date add foreign key (todo) references todo(key) deferrable initially deferred;
select seed_knowledge_workflows();

create function lock_shared_knowledge_draft(wanted_item uuid, expected_version integer)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	item_kind text;
	latest knowledge_revision;
begin
	if knowledge_partner() is null then return null; end if;
	select kind into item_kind from knowledge_item
	where id = wanted_item and private_to_user_id is null for update;
	if not found then return null; end if;
	select * into latest from knowledge_revision where item_id = wanted_item order by version desc limit 1;
	if latest.version is distinct from expected_version or latest.status = 'proposed' then
		raise exception 'Knowledge revision is stale or already proposed' using errcode = 'no_data_found';
	end if;
	if exists (
		select from knowledge_source s where (s.item_id, s.version) = (wanted_item, expected_version)
			and not knowledge_source_accessible(s.activity_id, s.document_id)
	) then
		raise exception 'Knowledge revision has hidden rows' using errcode = '42501';
	end if;
	return item_kind;
end $$;
revoke all on function lock_shared_knowledge_draft(uuid,integer) from public;
grant execute on function lock_shared_knowledge_draft(uuid,integer) to engine;

-- Partner-authored workflow drafts can introduce manual to-dos.
create policy partner_checked_todo_insert on todo for insert to engine with check (
	knowledge_partner() is not null and completion_mode = 'partner_checked'
);
grant insert (key, completion_mode) on todo to engine;

create table doc_knowledge_revision (
	turn_id uuid not null references doc_turn on delete cascade,
	item_id uuid not null,
	version integer not null,
	primary key (turn_id, item_id, version),
	foreign key (item_id, version) references knowledge_revision
);
create index doc_knowledge_revision_evidence on doc_knowledge_revision (item_id, version);
alter table doc_knowledge_revision enable row level security;
create policy doc_knowledge_owner on doc_knowledge_revision to engine using (
	exists (select from doc_turn t where t.id = turn_id and t.state = 'answered')
	and exists (select from knowledge_revision r where (r.item_id, r.version) =
		(doc_knowledge_revision.item_id, doc_knowledge_revision.version)
		and r.status in ('approved', 'reference')
		and exists (select from knowledge_item i where i.id = r.item_id))
);
grant select, insert on doc_knowledge_revision to engine;

create table playbook_snapshot (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	prepared_by_user_id uuid not null default knowledge_partner() references app_user,
	prepared_at timestamptz not null default statement_timestamp(),
	content text not null check (content <> ''),
	input_hash text not null check (input_hash ~ '^[a-f0-9]{64}$'),
	released_by_user_id uuid references app_user,
	released_at timestamptz,
	check ((released_at is null) = (released_by_user_id is null) and released_at >= prepared_at)
);
create index playbook_snapshot_deal on playbook_snapshot (deal_id);

create table playbook_snapshot_revision (
	snapshot_id uuid not null references playbook_snapshot,
	item_id uuid not null,
	version integer not null,
	primary key (snapshot_id, item_id, version),
	foreign key (item_id, version) references knowledge_revision
);
create index playbook_snapshot_revision_evidence on playbook_snapshot_revision (item_id, version);

alter table playbook_snapshot enable row level security;
alter table playbook_snapshot_revision enable row level security;
create policy snapshot_partner_read on playbook_snapshot for select to engine, engine_reader using (
	knowledge_partner() is not null and exists (select from deal d where d.id = deal_id)
);
create policy snapshot_partner_prepare on playbook_snapshot for insert to engine with check (
	prepared_by_user_id = knowledge_partner() and released_at is null
	and exists (select from deal d where d.id = deal_id)
);
create policy snapshot_pin_read on playbook_snapshot_revision for select to engine using (
	exists (select from playbook_snapshot p where p.id = snapshot_id)
);
create policy snapshot_pin_prepare on playbook_snapshot_revision for insert to engine with check (
	exists (select from playbook_snapshot p where p.id = snapshot_id and p.released_at is null
		and p.prepared_by_user_id = knowledge_partner() and p.xmin = pg_current_xact_id()::xid)
	and exists (select from knowledge_item i
		cross join lateral current_knowledge_revision(i.id) r
		where i.private_to_user_id is null and (r.item_id, r.version) =
			(playbook_snapshot_revision.item_id, playbook_snapshot_revision.version))
);
grant select on playbook_snapshot to engine, engine_reader;
grant insert (deal_id, content, input_hash) on playbook_snapshot to engine;
grant select, insert on playbook_snapshot_revision to engine;

create function release_playbook_snapshot(wanted_deal uuid, wanted_snapshot uuid, rendered text, rendered_hash text)
returns boolean
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	saved playbook_snapshot;
	partner uuid := knowledge_partner();
begin
	if partner is null then return false; end if;
	select * into saved from playbook_snapshot where (id, deal_id) = (wanted_snapshot, wanted_deal) for update;
	if not found or saved.content is distinct from rendered or saved.input_hash is distinct from rendered_hash
		or not exists (select from playbook_snapshot_revision where snapshot_id = saved.id)
		or exists (
			select from playbook_snapshot_revision p join knowledge_item i on i.id = p.item_id
			where p.snapshot_id = saved.id and (i.private_to_user_id is not null or not exists (
				select from current_knowledge_revision(i.id) r where r.version = p.version
					and (i.kind = 'workflow' or least(r.expires_on, r.last_checked_on +
						case when r.measure in ('asking_rent', 'vacant_area') or i.kind = 'lender_term'
							then 90 else 365 end) > knowledge_business_day())
			))
		) then return false;
	end if;
	update playbook_snapshot set released_by_user_id = partner, released_at = statement_timestamp()
	where id = saved.id and released_at is null;
	return true;
end $$;
revoke all on function release_playbook_snapshot(uuid,uuid,text,text) from public;
grant execute on function release_playbook_snapshot(uuid,uuid,text,text) to engine;

create table lead_document (
	document_id uuid primary key references document,
	lead_id uuid not null references party,
	kind text not null references document_kind,
	version integer not null default 1 check (version >= 1),
	supersedes_id uuid unique,
	previous_version integer generated always as (nullif(version - 1, 0)) stored,
	unique (document_id, lead_id, kind, version),
	constraint lead_document_version_has_predecessor check ((version = 1) = (supersedes_id is null)),
	constraint lead_document_previous_version foreign key (supersedes_id, lead_id, kind, previous_version)
		references lead_document (document_id, lead_id, kind, version)
);
create index lead_document_lead_id_idx on lead_document (lead_id);

create function lead_document_stored() returns trigger
language plpgsql as $$
begin
	perform from party where id = new.lead_id for key share;
	if not exists (select from party_role where party_id = new.lead_id and role = 'lead' for key share)
		or not exists (select from document where id = new.document_id
			and deal_id is null and r2_bucket = 'deal_documents'
			and content_type ~ '\S' and sha256 is not null and bytes is not null for share) then
		raise exception 'a lead document links a lead to a stored file'
			using errcode = 'check_violation', constraint = 'lead_document_stored';
	end if;
	return new;
end $$;
revoke execute on function lead_document_stored() from public;

create trigger lead_document_stored before insert on lead_document
	for each row execute function lead_document_stored();

create function keep_lead_document_scope() returns trigger
language plpgsql as $$
begin
	if exists (select from lead_document where document_id = new.id) then
		raise exception 'a filed lead document keeps its record'
			using errcode = 'check_violation', constraint = 'lead_document_keeps_record';
	end if;
	return new;
end $$;
revoke execute on function keep_lead_document_scope() from public;

create trigger keep_lead_document_scope before update of deal_id on document
	for each row when (old.deal_id is null and new.deal_id is not null)
	execute function keep_lead_document_scope();

-- A deal-less extraction must refer to a filed lead document.
alter table document_extraction
	alter column deal_id drop not null,
	add column lead_document_id uuid generated always as (
		case when deal_id is null then document_id end
	) stored references lead_document (document_id);

grant select on lead_document to engine, engine_reader;
grant insert (document_id, lead_id, kind, version, supersedes_id) on lead_document to engine;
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

alter table reply_draft_release
	add column if not exists scheduled_for timestamptz,
	add column if not exists cancelled_at timestamptz;

alter table reply_draft_release drop constraint if exists reply_draft_release_schedule;
alter table reply_draft_release add constraint reply_draft_release_schedule check (
	(scheduled_for is null or (isfinite(scheduled_for) and ready_at <= scheduled_for
		and (dispatched_at is null or dispatched_at >= ready_at)))
	and (cancelled_at is null or (
		scheduled_for is not null and outcome = 'pending'
		and num_nonnulls(claim_token, dispatched_at, attempt_id) = 0)));

grant insert (scheduled_for, ready_at), update (ready_at, cancelled_at) on reply_draft_release to engine;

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
		if by_owner and managed.cancelled_at is not null and (old.status, new.status) = ('approved', 'pending')
			and (new.subject, new.body, new.email_activity_id, new.evidence, new.owner_user_id)
				is not distinct from (old.subject, old.body, old.email_activity_id, old.evidence, old.owner_user_id) then
			new.revision := old.revision + 1;
			new.decided_at := null;
			return new;
		end if;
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
	if old.status <> 'pending' and exists (select from reply_draft_release where draft_id = old.id) then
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

create or replace function keep_reply_draft_schedule() returns trigger
language plpgsql as $$
declare
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	acting_job text := nullif(current_setting('engine.job', true), '');
begin
	if tg_op = 'INSERT' then
		if new.cancelled_at is not null or (new.scheduled_for is not null and (
			new.ready_at <> new.scheduled_for or new.scheduled_for <= clock_timestamp()
			or acting_user is distinct from new.mailbox_user_id or acting_job is not null)) then
			raise check_violation using constraint = 'reply_draft_release_schedule';
		end if;
		if exists (
			select from jsonb_array_elements(new.manifest -> 'attachments') as a(file)
			where not exists (select from document d where
				(d.id::text, d.name, d.content_type, d.sha256, to_jsonb(d.bytes))
					= (file->>'document_id', file->>'name', file->>'content_type', file->>'sha256', file->'bytes')
				and (
					d.deal_id is not null
					or exists (select from party_document pd where pd.document_id = d.id)
					or exists (select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = new.mailbox_user_id)
					or exists (select from reply_draft_document dd join reply_draft r on r.id = dd.reply_draft_id
						where dd.document_id = d.id and r.owner_user_id = new.mailbox_user_id)))
		) or exists (
			select from jsonb_array_elements(new.manifest -> 'attachments') as a(file)
			group by file->>'document_id' having count(*) > 1
		) or (new.previous_attempt_id is not null and not exists (
			select from reply_draft_release previous where previous.attempt_id = new.previous_attempt_id
				and previous.manifest -> 'attachments' = new.manifest -> 'attachments'
		)) then
			raise check_violation using constraint = 'reply_draft_release_attachments';
		end if;
		return new;
	end if;
	if (new.draft_id, new.approved_revision, new.mailbox_user_id, new.manifest, new.manifest_sha256, new.scheduled_for)
			is distinct from (old.draft_id, old.approved_revision, old.mailbox_user_id, old.manifest, old.manifest_sha256, old.scheduled_for)
		or (old.cancelled_at is not null and new is distinct from old)
		or (new.cancelled_at is distinct from old.cancelled_at and (
			acting_user is distinct from old.mailbox_user_id or acting_job is not null
			or old.scheduled_for is null or old.outcome <> 'pending' or old.dispatched_at is not null))
		or (old.scheduled_for is not null and new.ready_at is distinct from old.ready_at and (
			acting_user is distinct from old.mailbox_user_id or acting_job is not null
			or old.ready_at <= clock_timestamp() or new.ready_at > clock_timestamp()
			or old.dispatched_at is not null or old.review_required_at is not null or old.outcome <> 'pending'))
		or (old.scheduled_for is not null and old.ready_at > clock_timestamp() and (
			new.claim_token is not null or new.dispatched_at is not null)) then
		raise check_violation using constraint = 'reply_draft_release_schedule';
	end if;
	return new;
end $$;

create or replace trigger reply_draft_release_schedule before insert or update on reply_draft_release
	for each row execute function keep_reply_draft_schedule();

create or replace function reopen_cancelled_reply_draft() returns trigger
language plpgsql as $$
begin
	update reply_draft set status = 'pending', to_address = null, cc_address = null
	where id = new.draft_id and revision = new.approved_revision and status = 'approved';
	if not found then
		raise check_violation using constraint = 'reply_draft_release_schedule';
	end if;
	return null;
end $$;

create or replace trigger reply_draft_release_cancel after update of cancelled_at on reply_draft_release
	for each row when (old.cancelled_at is null and new.cancelled_at is not null)
	execute function reopen_cancelled_reply_draft();

revoke execute on function keep_reply_draft_schedule(), reopen_cancelled_reply_draft() from public;

create or replace trigger reply_draft_delivery before insert or update on reply_draft
	for each row execute function reply_draft_delivery();

-- Partner asks. Keep this section in step with add-partner-asks.sql.
create unique index next_step_id_party_id on next_step (id, party_id);

create table partner_ask (
	id uuid primary key,
	created_at timestamptz not null default now(),
	author_id uuid not null,
	recipient_id uuid not null,
	is_account_partner boolean generated always as (true) stored,
	target_kind text not null,
	deal_id uuid,
	party_id uuid references party,
	note_id uuid,
	note_kind text generated always as ('note') stored,
	step_id uuid,
	assignment_change_id bigint references change,
	first_read_at timestamptz,
	resolved_at timestamptz,
	reply_id uuid,
	result_step_id uuid,
	result_step_change_id bigint references change,
	foreign key (author_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (recipient_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (party_id, target_kind) references party_role (party_id, role) deferrable initially deferred,
	foreign key (note_id, note_kind) references activity (id, kind) on delete cascade,
	foreign key (note_id, deal_id) references activity_about (activity_id, deal_id) on delete cascade,
	foreign key (note_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (step_id, deal_id) references next_step (id, deal_id) on delete cascade,
	foreign key (step_id, party_id) references next_step (id, party_id) on delete cascade deferrable initially deferred,
	foreign key (reply_id, note_kind) references activity (id, kind) on delete cascade,
	foreign key (reply_id, deal_id) references activity_about (activity_id, deal_id) on delete cascade,
	foreign key (reply_id, party_id) references activity_about (activity_id, party_id) deferrable initially deferred,
	foreign key (result_step_id, deal_id) references next_step (id, deal_id) on delete cascade,
	foreign key (result_step_id, party_id) references next_step (id, party_id) on delete cascade deferrable initially deferred,
	unique (note_id, recipient_id),
	unique (assignment_change_id, recipient_id),
	constraint partner_ask_distinct_partners check (author_id <> recipient_id),
	constraint partner_ask_target check (
		(target_kind = 'deal' and deal_id is not null and party_id is null)
		or (target_kind in ('lead', 'vendor') and party_id is not null and deal_id is null)),
	constraint partner_ask_source check (
		num_nonnulls(note_id, step_id) = 1 and (step_id is null) = (assignment_change_id is null)),
	constraint partner_ask_resolution check (
		(result_step_id is null) = (result_step_change_id is null)
		and ((resolved_at is null and num_nonnulls(reply_id, result_step_id) = 0)
			or (resolved_at is not null and first_read_at is not null and note_id is not null
				and num_nonnulls(reply_id, result_step_id) = 1)))
);

create index partner_ask_recipient_feed on partner_ask (recipient_id, created_at desc, id);
create index partner_ask_source_step on partner_ask (step_id) where step_id is not null;
create index partner_ask_reply on partner_ask (reply_id) where reply_id is not null;
create index partner_ask_result_step on partner_ask (result_step_id) where result_step_id is not null;
create index partner_ask_target_role on partner_ask (party_id, target_kind) where party_id is not null;

alter table partner_ask enable row level security;
create policy partner_ask_recipient on partner_ask for select to engine, engine_reader
	using (recipient_id = knowledge_partner());
create policy partner_ask_author on partner_ask for insert to engine
	with check (author_id = knowledge_partner());
create policy partner_ask_recipient_update on partner_ask for update to engine
	using (recipient_id = knowledge_partner());

grant select on partner_ask to engine, engine_reader;
grant insert (id, author_id, recipient_id, target_kind, deal_id, party_id, note_id, step_id, assignment_change_id)
	on partner_ask to engine;
grant update (first_read_at, resolved_at, reply_id, result_step_id, result_step_change_id)
	on partner_ask to engine;

alter table next_step
	add column if not exists repeat_cadence text,
	add column if not exists repeat_anchor_on date,
	add column if not exists repeat_predecessor_id uuid;

do $$ begin
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_repeat_shape'
	) then
		alter table next_step add constraint next_step_repeat_shape check (
			(repeat_cadence is null and repeat_anchor_on is null)
			or (repeat_cadence is not null and repeat_cadence in ('every_week', 'every_2_weeks', 'every_month', 'every_quarter', 'every_year')
				and due_on is not null and isfinite(due_on) and repeat_anchor_on is not null and isfinite(repeat_anchor_on)
				and item_title is null and call_activity_id is null));
	end if;
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_repeat_predecessor'
	) then
		alter table next_step add constraint next_step_repeat_predecessor
			foreign key (repeat_predecessor_id) references next_step;
	end if;
end $$;

-- Undo expires a successor and frees its slot while keeping its link in history.
create unique index if not exists next_step_repeat_one_successor on next_step (repeat_predecessor_id)
	where repeat_predecessor_id is not null and resolution is distinct from 'expired';

create or replace function set_next_step_repeat_anchor() returns trigger
language plpgsql as $$
declare
	prior_anchor date;
begin
	if new.repeat_cadence is null then
		new.repeat_anchor_on := null;
	elsif tg_op = 'INSERT' then
		new.repeat_anchor_on := coalesce(new.repeat_anchor_on, new.due_on);
	elsif new.due_on is distinct from old.due_on or new.repeat_cadence is distinct from old.repeat_cadence then
		if new.repeat_cadence is not distinct from old.repeat_cadence then
			select coalesce((old_value->>'repeat_anchor_on')::date, old.repeat_anchor_on) into prior_anchor
			from change where id = nullif(current_setting('engine.next_step_undo_move_version', true), '')::bigint
				and table_name = 'next_step' and record = jsonb_build_object('id', old.id)
				and action = 'update' and old_value - array['due_on', 'repeat_anchor_on'] = '{}'::jsonb
				and (old_value->>'due_on')::date = new.due_on
				and (new_value->>'due_on')::date = old.due_on;
		end if;
		new.repeat_anchor_on := coalesce(prior_anchor, new.due_on);
	end if;
	return new;
end $$;

create or replace trigger set_next_step_repeat_anchor before insert or update of due_on, repeat_cadence on next_step
	for each row execute function set_next_step_repeat_anchor();

create or replace trigger next_step_default_owner before insert on next_step
	for each row when (new.owner_party_id is null and new.repeat_predecessor_id is null) execute function next_step_default_owner();

create or replace function next_step_repeat_due(anchor_on date, after_on date, cadence text) returns date
language plpgsql immutable strict as $$
declare
	days int := case cadence when 'every_week' then 7 when 'every_2_weeks' then 14 end;
	months int := case cadence when 'every_month' then 1 when 'every_quarter' then 3 when 'every_year' then 12 end;
	elapsed_months int;
	candidate date;
begin
	if anchor_on > after_on then return anchor_on; end if;
	if days is not null then
		return anchor_on + days * ((after_on - anchor_on) / days + 1);
	end if;
	elapsed_months := ((extract(year from after_on) - extract(year from anchor_on)) * 12
		+ extract(month from after_on) - extract(month from anchor_on))::int / months * months;
	candidate := (anchor_on + make_interval(months => elapsed_months))::date;
	if candidate > after_on then return candidate; end if;
	return (anchor_on + make_interval(months => elapsed_months + months))::date;
end $$;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

revoke execute on function set_next_step_repeat_anchor(), next_step_repeat_due(date, date, text),
	complete_next_step(uuid, timestamptz, text) from public;
grant execute on function next_step_repeat_due(date, date, text), complete_next_step(uuid, timestamptz, text) to engine;
grant insert (repeat_cadence, repeat_anchor_on, repeat_predecessor_id) on next_step to engine;
grant update (repeat_cadence) on next_step to engine;

create or replace view next_partner.next_step as
	select s.call_activity_id, s.call_contact_party_id, s.call_kind, s.changed_at, s.changed_by_job,
		s.changed_by_user_id, s.changed_for_user_id, s.created_at, s.deal_id, s.done_at, s.due_on, s.hold_until,
		s.home_call_follow_up_id, s.home_step_id, s.id, s.item_bullets, s.item_title, s.owner_party_id, s.party_id,
		s.property_id, s.resolution, s.resolution_event_id, s.resolved_at, s.source_ref,
		s.status, s.what, s.call_evidence_quote, s.resolution_reason, s.repeat_cadence, s.repeat_predecessor_id
	from next_step s;

-- Filing checks. Keep this section in step with add-updates-filing-checks.sql.
create table updates_filing_check (
	change_id bigint not null references change,
	user_id uuid not null references app_user,
	checked_at timestamptz not null default now(),
	primary key (change_id, user_id)
);

alter table updates_filing_check enable row level security;
create policy updates_filing_check_partner on updates_filing_check for select to engine, engine_reader
	using (user_id = knowledge_partner());
create policy updates_filing_check_write on updates_filing_check for insert to engine
	with check (user_id = knowledge_partner());

grant select on updates_filing_check to engine, engine_reader;
grant insert (change_id, user_id) on updates_filing_check to engine;

create table if not exists doc_email_draft (
	id uuid primary key,
	owner_user_id uuid not null,
	conversation_id uuid not null,
	target_kind text not null check (target_kind in ('deal', 'lead', 'vendor')),
	target_id uuid not null,
	recipients email_address[] not null check (
		cardinality(recipients) between 1 and 50 and array_position(recipients, null) is null),
	subject text not null check (subject ~ '\S' and char_length(subject) <= 998),
	body text not null check (body ~ '\S'),
	version integer not null default 1 check (version > 0),
	approval_id uuid unique references save_receipt (idempotency_key) deferrable initially deferred,
	plan_line_key uuid references save_receipt (idempotency_key),
	document_ids uuid[] not null default '{}' check (
		cardinality(document_ids) <= 10 and array_position(document_ids, null) is null),
	unique (id, owner_user_id),
	foreign key (id, owner_user_id) references doc_turn (id, owner_user_id),
	foreign key (conversation_id, owner_user_id) references doc_conversation (id, owner_user_id)
);
create index if not exists doc_email_draft_conversation on doc_email_draft (conversation_id);

create or replace function doc_email_destination(draft doc_email_draft) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select case when draft.plan_line_key is not null then
		draft.target_kind = 'deal' and exists (select from deal where id = draft.target_id)
	else exists (
		select from doc_skill_session s
		where s.conversation_id = draft.conversation_id and s.owner_user_id = draft.owner_user_id
			and case draft.target_kind
				when 'deal' then s.skill = 'requirement_email' and s.deal_id = draft.target_id
				when 'vendor' then s.skill = 'vendor_outreach' and s.vendor_id = draft.target_id
				when 'lead' then s.skill = 'lead_outreach' and s.lead_id = draft.target_id and exists (
					select from party_role r where r.party_id = s.lead_id and r.role = 'lead'
						and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
						and not exists (select from client where party_id = r.party_id)
						and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
				)
			end
	) end
$$;

create or replace function keep_doc_email_draft() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.approval_id is not null or new.version <> 1
			or not exists (
				select from doc_turn t where t.id = new.id and t.owner_user_id = new.owner_user_id
					and t.conversation_id = new.conversation_id and t.state = 'answered'
					and case when new.plan_line_key is null then
						t.context ->> 'kind' = new.target_kind and t.context ->> 'id' = new.target_id::text
						and t.context ->> 'skill' = case new.target_kind
							when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
						and t.answer #>> '{proposal,kind}' = 'new_email'
						and t.answer #>> '{proposal,target,ref,kind}' = new.target_kind
						and t.answer #>> '{proposal,target,ref,id}' = new.target_id::text
						and (t.answer #> '{proposal,recipients}', t.answer #>> '{proposal,subject}', t.answer #>> '{proposal,body}')
							= (to_jsonb(new.recipients), new.subject, new.body)
					else new.target_kind = 'deal' and t.answer #>> '{proposal,kind}' = 'save_plan'
						and exists (
							select from save_receipt r
							cross join lateral jsonb_array_elements(t.answer #> '{proposal,lines}') as lines(line)
							where r.idempotency_key = new.plan_line_key and r.verb = 'doc-save-plan-line'
								and r.knowledge_user_id = t.owner_user_id
								and r.answer ->> 'confirmation_key' = t.confirmation_key::text
								and r.answer ->> 'line_id' = line ->> 'line_id'
								and line ->> 'kind' = 'requirement_email'
								and r.answer #>> '{result,kind}' = 'requirement_email'
								and r.answer #>> '{result,id}' = new.id::text
								and r.answer #>> '{result,deal_id}' = new.target_id::text
								and r.answer -> 'draft_fields' = jsonb_build_object(
									'recipients', to_jsonb(new.recipients), 'subject', new.subject, 'body', new.body)
								and (
									(line #>> '{target,ref,kind}' = 'deal' and line #>> '{target,ref,id}' = new.target_id::text)
									or exists (
										select from save_receipt d
										where d.idempotency_key = (r.answer ->> 'dependency_key')::uuid
											and d.verb = 'doc-save-plan-line' and d.knowledge_user_id = t.owner_user_id
											and d.answer ->> 'confirmation_key' = t.confirmation_key::text
											and d.answer ->> 'line_id' = line #>> '{target,line_id}'
											and d.answer #>> '{result,kind}' = 'new_deal'
											and d.answer #>> '{result,id}' = new.target_id::text
									)
								)
						)
					end
			) then
			raise check_violation using constraint = 'doc_email_draft_origin', message = 'A Doc email draft needs its exact answered skill turn or confirmed plan line';
		end if;
	elsif old.approval_id is not null or new.version <> old.version + 1 then
		raise check_violation using constraint = 'doc_email_draft_frozen', message = 'A Doc email approval freezes the current edits';
	end if;
	if cardinality(new.recipients) <> (select count(distinct address) from unnest(new.recipients) address) then
		raise check_violation using constraint = 'doc_email_draft_recipients', message = 'Each recipient gets one exact copy';
	end if;
	return new;
end $$;

create or replace trigger doc_email_draft_facts before insert or update on doc_email_draft
	for each row execute function keep_doc_email_draft();

alter table doc_email_draft enable row level security;
drop policy if exists doc_email_draft_owner on doc_email_draft;
create policy doc_email_draft_owner on doc_email_draft to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_email_draft_mailbox_job on doc_email_draft;
create policy doc_email_draft_mailbox_job on doc_email_draft for select to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and current_setting('engine.job', true) = 'mail_capture'
);
revoke all on doc_email_draft from public, engine_reader;
grant select on doc_email_draft to engine;
grant insert (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body, document_ids, plan_line_key) on doc_email_draft to engine;
grant update (recipients, subject, body, version, approval_id) on doc_email_draft to engine;

alter table reply_draft_release
	add column if not exists doc_email_draft_id uuid,
	add column if not exists home_draft_id uuid generated always as (
		case when doc_email_draft_id is null then draft_id end) stored,
	add column if not exists doc_filing_added boolean not null default false,
	add column if not exists doc_refusal_reason text;

alter table reply_draft_release
	drop constraint if exists reply_draft_release_draft_id_mailbox_user_id_fkey,
	drop constraint if exists reply_draft_release_home_draft_fkey,
	drop constraint if exists reply_draft_release_doc_draft_fkey,
	drop constraint if exists doc_email_release_refusal,
	add constraint reply_draft_release_home_draft_fkey
		foreign key (home_draft_id, mailbox_user_id) references reply_draft (id, owner_user_id),
	add constraint reply_draft_release_doc_draft_fkey
		foreign key (doc_email_draft_id, mailbox_user_id) references doc_email_draft (id, owner_user_id),
	add constraint doc_email_release_refusal check (
		doc_refusal_reason is null or (doc_email_draft_id is not null and dispatched_at is null
			and outcome = 'failed' and doc_refusal_reason in ('destination_unavailable', 'recipient_blocked')));

create unique index if not exists doc_email_release_recipient_revision
	on reply_draft_release (doc_email_draft_id, (manifest ->> 'to'), approved_revision)
	where doc_email_draft_id is not null;

alter policy reply_draft_release_engine on reply_draft_release using (
	doc_email_draft_id is null or
	(mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and coalesce(nullif(current_setting('engine.job', true), ''), 'mail_capture') = 'mail_capture')
);
grant insert (doc_email_draft_id) on reply_draft_release to engine;
grant update (doc_refusal_reason) on reply_draft_release to engine;

create or replace function keep_doc_email_release() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if old.outcome <> 'pending' and old.doc_refusal_reason is distinct from new.doc_refusal_reason then
			raise check_violation using constraint = 'doc_email_release_refusal',
				message = 'A recorded dispatch refusal cannot be replaced';
		end if;
		return new;
	end if;
	if nullif(current_setting('engine.job', true), '') is not null
		or new.mailbox_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		or not exists (
			select from doc_email_draft d
			where d.id = new.doc_email_draft_id and d.owner_user_id = new.mailbox_user_id
				and (new.manifest ->> 'approval_id', new.manifest ->> 'subject', new.manifest ->> 'body',
					new.manifest ->> 'target_kind', new.manifest ->> 'target_id')
					= (d.approval_id::text, d.subject, d.body, d.target_kind, d.target_id::text)
				and new.manifest ->> 'to' = any(d.recipients::text[])
				and new.manifest ->> 'kind' = 'doc_new_email' and new.manifest ->> 'doc_email_draft_id' = d.id::text
				and new.manifest ->> 'cc' = ''
				and jsonb_array_length(new.manifest -> 'attachments') = cardinality(d.document_ids)
				and jsonb_path_query_array(new.manifest -> 'attachments', '$[*].document_id') = to_jsonb(d.document_ids)
				and (case when new.previous_attempt_id is null then
					new.approved_revision = d.version and new.attempt_id is null
				else new.attempt_id is not null and exists (
					select from reply_draft_release previous
					where previous.draft_id = new.draft_id and previous.doc_email_draft_id = d.id
						and previous.approved_revision = new.approved_revision - 1
						and previous.attempt_id = new.previous_attempt_id and previous.outcome = 'failed'
						and previous.manifest ->> 'to' = new.manifest ->> 'to'
				) end)
		) then
		raise check_violation using constraint = 'doc_email_release_approval', message = 'A copy needs the exact approval or a failed predecessor';
	end if;
	return new;
end $$;

drop trigger if exists reply_draft_release_facts on reply_draft_release;
create or replace trigger home_reply_release_approval before insert on reply_draft_release
	for each row when (new.doc_email_draft_id is null) execute function keep_reply_draft_release_facts();
create or replace trigger doc_email_release_approval before insert on reply_draft_release
	for each row when (new.doc_email_draft_id is not null) execute function keep_doc_email_release();
create or replace trigger doc_email_release_refusal before update of doc_refusal_reason on reply_draft_release
	for each row when (new.doc_email_draft_id is not null) execute function keep_doc_email_release();
create or replace trigger reply_draft_release_facts before update on reply_draft_release
	for each row execute function keep_reply_draft_release_facts();

create or replace function doc_email_approval_copies() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if cardinality(new.recipients) <> (
		select count(*) from reply_draft_release r
		where r.doc_email_draft_id = new.id and r.approved_revision = new.version
	) then
		raise check_violation using constraint = 'doc_email_approval_copies',
			message = 'Approval freezes one copy for each recipient';
	end if;
	return null;
end $$;

drop trigger if exists doc_email_approval_copies on doc_email_draft;
create constraint trigger doc_email_approval_copies after update on doc_email_draft
	deferrable initially deferred for each row when (new.approval_id is not null)
	execute function doc_email_approval_copies();

create or replace function file_doc_email_copy() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	draft doc_email_draft;
	filed_deal uuid;
	filed_party uuid;
begin
	select * into strict draft from doc_email_draft where id = new.doc_email_draft_id;
	filed_deal := case when draft.target_kind = 'deal' then draft.target_id end;
	filed_party := case when draft.target_kind <> 'deal' then draft.target_id end;
	if new.outcome = 'confirmed_sent' and not exists (
		select from email e where e.activity_id = new.email_activity_id
			and e.subject = new.manifest ->> 'subject'
			and (select array_agg(array[r.kind, r.address::text] order by r.position)
				from email_recipient r where r.activity_id = e.activity_id)
				= array[array['to', new.manifest ->> 'to']]
	) then
		new.outcome := 'pending';
		new.sent_item_id := null;
		new.sent_at := null;
		new.confirmed_at := null;
		new.email_activity_id := null;
		return new;
	end if;
	if new.outcome = 'confirmed_sent' and doc_email_destination(draft) then
		insert into activity_about (activity_id, deal_id, party_id)
			values (new.email_activity_id, filed_deal, filed_party)
			on conflict do nothing;
		new.doc_filing_added := found;
	elsif old.doc_filing_added and new.outcome = 'pending' then
		delete from activity_about a where a.activity_id = old.email_activity_id
			and (a.deal_id, a.party_id, a.property_id) is not distinct from (filed_deal, filed_party, null::uuid);
		new.doc_filing_added := false;
	end if;
	return new;
end $$;

create or replace trigger doc_email_file_copy before update of outcome, email_activity_id on reply_draft_release
	for each row when (new.doc_email_draft_id is not null
		and (old.outcome, old.email_activity_id) is distinct from (new.outcome, new.email_activity_id))
	execute function file_doc_email_copy();

create or replace function settle_doc_email_skill() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	draft doc_email_draft;
	finished_position integer;
	finished_at timestamptz;
begin
	select * into strict draft from doc_email_draft where id = new.doc_email_draft_id;
	select max(t.position) into finished_position
	from doc_turn t
	where (t.conversation_id, t.owner_user_id) = (draft.conversation_id, draft.owner_user_id)
		and t.state = 'answered' and (
			t.id = draft.id or (
				t.context #>> '{email_revision,draft_id}' = draft.id::text
				and t.answer #>> '{proposal,kind}' = 'new_email_revision'
			)
		);

	if new.outcome = 'confirmed_sent' and doc_email_destination(draft) then
		select max(copy.confirmed_at) into finished_at from (
			select distinct on (r.draft_id) r.outcome, r.email_activity_id, r.confirmed_at
			from reply_draft_release r where r.doc_email_draft_id = draft.id
			order by r.draft_id, r.approved_revision desc
		) copy
		having count(*) = cardinality(draft.recipients)
			and bool_and(copy.outcome = 'confirmed_sent' and copy.email_activity_id is not null);
	end if;

	update doc_skill_session s
	set completed_position = case when finished_at is not null then finished_position end,
		completed_at = finished_at
	where (s.conversation_id, s.owner_user_id) = (draft.conversation_id, draft.owner_user_id)
		and finished_position is not null
		and (
			(finished_at is not null and (s.completed_position is null or s.completed_position <= finished_position))
			or (finished_at is null and s.completed_position = finished_position)
		);
	return null;
end $$;

revoke all on function settle_doc_email_skill() from public;

create or replace trigger doc_email_skill_completion after update of outcome, email_activity_id on reply_draft_release
	for each row when (new.doc_email_draft_id is not null
		and (old.outcome = 'confirmed_sent' or new.outcome = 'confirmed_sent')
		and (old.outcome, old.email_activity_id) is distinct from (new.outcome, new.email_activity_id))
	execute function settle_doc_email_skill();

-- An unfiled Sent observation may wait in its own mailbox for the dispatch binding.
create index if not exists reply_draft_sent_capture_activity
	on reply_draft_sent_capture (email_activity_id) where email_activity_id is not null;

create or replace function email_about_a_record() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted)
		and not exists (
			select from email e where e.activity_id = wanted
				and (exists (select from invoice_mailbox im where im.address = e.sender)
					or exists (select from payment_receipt_mailbox pm where pm.address = e.sender))
		)
		and not exists (
			select from email_mailbox m join activity a on a.id = m.activity_id
			where m.activity_id = wanted and a.changed_by_job = 'mail_capture'
		)
		and not exists (
			select from reply_draft_sent_capture c
			join reply_draft_release r using (mailbox_user_id)
			join email e on e.activity_id = c.email_activity_id
			where c.email_activity_id = wanted
				and r.doc_email_draft_id is not null and r.dispatched_at is not null
				and e.subject = r.manifest ->> 'subject'
				and (select array_agg(array[er.kind, er.address::text] order by er.position)
					from email_recipient er where er.activity_id = wanted)
					= array[array['to', r.manifest ->> 'to']]
		) then
		raise check_violation using message = 'an email needs a record, a mail capture mailbox binding, a trusted accounting sender, or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

revoke execute on function email_about_a_record(), doc_email_destination(doc_email_draft), keep_doc_email_draft(),
	keep_doc_email_release(), doc_email_approval_copies(), file_doc_email_copy() from public;
grant execute on function doc_email_destination(doc_email_draft) to engine;

create unique index doc_turn_child_parent on doc_turn (id, owner_user_id, conversation_id);

create table doc_child_job (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	conversation_id uuid not null,
	parent_turn_id uuid not null,
	lead_id uuid not null references party on delete cascade,
	queue_position integer not null check (queue_position > 0),
	created_at timestamptz not null default clock_timestamp(),
	idempotency_key uuid not null,
	retry_of uuid unique,
	prompt text not null check (prompt ~ '\S' and char_length(prompt) <= 4000),
	state text not null default 'queued',
	queue_slot integer check (queue_slot between 1 and 5),
	claim_id uuid unique,
	claim_until timestamptz,
	clarification jsonb,
	result_text text check (result_text ~ '\S' and char_length(result_text) <= 8000),
	result_href text generated always as (
		case when state = 'ready' then '/api/engine/doc/child-jobs/' || id::text end
	) stored,
	working_slot smallint check (working_slot in (1, 2)),
	unique (owner_user_id, idempotency_key),
	unique (conversation_id, queue_position),
	unique (owner_user_id, queue_slot),
	unique (id, owner_user_id, conversation_id, parent_turn_id, lead_id),
	foreign key (parent_turn_id, owner_user_id, conversation_id)
		references doc_turn (id, owner_user_id, conversation_id) on delete cascade,
	foreign key (retry_of, owner_user_id, conversation_id, parent_turn_id, lead_id)
		references doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id),
	check (retry_of is distinct from id),
	check (state in ('queued', 'working', 'needs_answer', 'ready', 'failed', 'cancelled')),
	check ((state in ('queued', 'working', 'needs_answer')) = (queue_slot is not null)),
	check ((state = 'working') = (claim_until is not null)),
	constraint doc_child_job_working_has_slot check ((state = 'working') = (working_slot is not null)),
	check ((state in ('working', 'needs_answer', 'ready', 'failed')) = (claim_id is not null)),
	check ((state = 'ready') = (result_text is not null)),
	check (state <> 'needs_answer' or coalesce(jsonb_typeof(clarification -> 'question') = 'string'
		and clarification ->> 'answer' is null, false))
);
create index doc_child_job_pending on doc_child_job (owner_user_id, created_at, conversation_id, queue_position)
	where queue_slot is not null;
create unique index doc_child_job_working_slot on doc_child_job (owner_user_id, working_slot)
	where state = 'working';
create index doc_child_job_ready_lead on doc_child_job (lead_id, owner_user_id, queue_position)
	where state = 'ready';

alter table doc_child_job enable row level security;
create policy doc_child_job_owner on doc_child_job to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
create policy doc_child_job_ready_owner on doc_child_job for select to engine_reader using (
	state = 'ready' and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_child_job from public, engine_reader;
grant select, insert on doc_child_job to engine;
grant update (state, queue_slot, claim_id, claim_until, clarification, result_text, working_slot) on doc_child_job to engine;
grant select (id, lead_id, owner_user_id, queue_position, state, result_text, result_href) on doc_child_job to engine_reader;

-- Step items. Keep this section in step with add-step-item-progress.sql.
alter table next_step add column if not exists step_items jsonb not null default '[]';

create or replace function step_items_from_bullets(bullets jsonb, prior_items jsonb) returns jsonb
language sql volatile as $$
	with incoming as (
		select bullet, ord, row_number() over (partition by bullet order by ord) as occurrence
		from jsonb_array_elements(
			case when jsonb_typeof(bullets) = 'array' then bullets else '[]'::jsonb end
		) with ordinality as b(bullet, ord)
	), prior as (
		select item, item->'bullet' as bullet,
			row_number() over (partition by item->'bullet' order by ord) as occurrence
		from jsonb_array_elements(prior_items) with ordinality as previous(item, ord)
	)
	select coalesce(jsonb_agg(coalesce(item, jsonb_build_object(
		'id', gen_random_uuid(), 'bullet', bullet, 'completed_at', null, 'completed_by_user_id', null
	)) order by ord), '[]'::jsonb)
	from incoming left join prior using (bullet, occurrence)
$$;

create or replace function sync_next_step_items() returns trigger
language plpgsql as $$
begin
	if tg_op = 'INSERT' then
		if new.repeat_predecessor_id is not null then
			select item_bullets into new.item_bullets from next_step where id = new.repeat_predecessor_id;
		end if;
		new.step_items := step_items_from_bullets(new.item_bullets, '[]');
	elsif new.step_items is distinct from old.step_items then
		if jsonb_typeof(new.step_items) is distinct from 'array' then
			raise check_violation using constraint = 'next_step_items_shape';
		end if;
		if exists (
			select from jsonb_array_elements(new.step_items) as items(item)
			where not coalesce(pg_input_is_valid(item->>'id', 'uuid'), false)
				or not (item ?& array['bullet', 'completed_at', 'completed_by_user_id'])
				or ((item->>'completed_at' is null) <> (item->>'completed_by_user_id' is null))
				or (item->>'completed_at' is not null and (
					not pg_input_is_valid(item->>'completed_at', 'timestamp with time zone')
					or not pg_input_is_valid(item->>'completed_by_user_id', 'uuid')
				))
		) or exists (
			select from jsonb_array_elements(new.step_items) as items(item)
			group by (item->>'id')::uuid having count(*) > 1
		) then
			raise check_violation using constraint = 'next_step_items_shape';
		end if;
		select coalesce(jsonb_agg(item->'bullet' order by ord), '[]'::jsonb) into new.item_bullets
		from jsonb_array_elements(new.step_items) with ordinality as items(item, ord);
	elsif new.item_bullets is distinct from old.item_bullets then
		new.step_items := step_items_from_bullets(new.item_bullets, old.step_items);
	end if;
	return new;
end $$;

-- Adding item IDs is a backfill, so the original step stamp and version still describe the last save.
alter table next_step disable trigger stamp_change;
alter table next_step disable trigger record_change;
update next_step set step_items = step_items_from_bullets(item_bullets, '[]')
where step_items = '[]' and jsonb_typeof(item_bullets) = 'array' and item_bullets <> '[]';
alter table next_step enable trigger stamp_change;
alter table next_step enable trigger record_change;

create or replace trigger set_next_step_items before insert or update of item_bullets, step_items on next_step
	for each row execute function sync_next_step_items();

revoke execute on function step_items_from_bullets(jsonb, jsonb), sync_next_step_items() from public;
grant execute on function step_items_from_bullets(jsonb, jsonb) to engine;
grant update (step_items) on next_step to engine;

create or replace view next_partner.next_step_items as
	select id, step_items from next_step;
grant select on next_partner.next_step_items to engine, engine_reader;

insert into job (slug, label) values ('follow_up_draft', 'Quiet email follow-up')
on conflict (slug) do nothing;

alter table doc_judgment_job add column if not exists follow_up_deal_id uuid references deal on delete cascade;
alter table doc_judgment_job drop constraint if exists doc_judgment_job_kind_check;
alter table doc_judgment_job add constraint doc_judgment_job_kind_check
	check (kind in ('email_summary', 'email_filing', 'email_split', 'introduction', 'follow_up_draft'));
alter table doc_judgment_job drop constraint if exists doc_judgment_job_follow_up_scope;
alter table doc_judgment_job add constraint doc_judgment_job_follow_up_scope
	check ((kind = 'follow_up_draft') = (follow_up_deal_id is not null));
create unique index if not exists doc_judgment_job_one_follow_up
	on doc_judgment_job (owner_user_id, activity_id) where kind = 'follow_up_draft';

alter policy doc_judgment_owner on doc_judgment_job to engine using (
	kind <> 'follow_up_draft'
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_judgment_follow_up_worker on doc_judgment_job;
create policy doc_judgment_follow_up_worker on doc_judgment_job to engine using (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'follow_up_draft'
);
drop policy if exists doc_judgment_follow_up_read on doc_judgment_job;
create policy doc_judgment_follow_up_read on doc_judgment_job for select to engine using (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
drop policy if exists doc_judgment_follow_up_queue on doc_judgment_job;
create policy doc_judgment_follow_up_queue on doc_judgment_job for insert to engine with check (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
drop policy if exists doc_judgment_insert_scope on doc_judgment_job;
create policy doc_judgment_insert_scope on doc_judgment_job as restrictive for insert to engine with check (
	kind = 'follow_up_draft' and current_setting('engine.job', true) = 'attention_alerts'
);
grant insert (owner_user_id, activity_id, idempotency_key, kind, follow_up_deal_id) on doc_judgment_job to engine;

create table if not exists follow_up_dispatch (
	singleton boolean primary key default true check (singleton),
	paused boolean not null default false,
	retry_at timestamptz
);
insert into follow_up_dispatch default values on conflict do nothing;
alter table follow_up_dispatch enable row level security;
drop policy if exists follow_up_dispatch_worker on follow_up_dispatch;
create policy follow_up_dispatch_worker on follow_up_dispatch to engine using (
	current_setting('engine.job', true) = 'follow_up_draft'
);
revoke all on follow_up_dispatch from public, engine_reader;
grant select, update (paused, retry_at) on follow_up_dispatch to engine;

-- Doc skill Updates. Keep this section in step with add-doc-skill-updates.sql.
alter table home_update
	alter column deal_id drop not null,
	add column if not exists lead_id uuid,
	add column if not exists vendor_id uuid,
	add column if not exists doc_conversation_id uuid,
	add column if not exists doc_turn_id uuid,
	add column if not exists doc_child_job_id uuid,
	add column if not exists event_key uuid,
	add column if not exists lead_role text generated always as ('lead') stored,
	add column if not exists vendor_role text generated always as ('vendor') stored;

do $$ begin
	if not exists (select from pg_constraint where conrelid = 'home_update'::regclass
			and conname = 'home_update_target') then
		alter table home_update
			drop constraint home_update_kind_check,
			add constraint home_update_kind_check check (kind in ('update', 'tour_feedback', 'doc_skill_question', 'doc_skill_result')),
			add constraint home_update_target check (
				(kind in ('update', 'tour_feedback') and deal_id is not null
					and num_nonnulls(lead_id, vendor_id, doc_conversation_id, doc_turn_id, doc_child_job_id, event_key) = 0)
				or (kind in ('doc_skill_question', 'doc_skill_result')
					and num_nonnulls(deal_id, lead_id, vendor_id) = 1
					and doc_conversation_id is not null and doc_turn_id is not null and event_key is not null
					and (case when doc_child_job_id is null then event_key = doc_turn_id else lead_id is not null end))
			),
			add constraint home_update_lead foreign key (lead_id, lead_role)
				references party_role (party_id, role) on delete cascade deferrable initially immediate,
			add constraint home_update_vendor foreign key (vendor_id, vendor_role)
				references party_role (party_id, role) on delete cascade deferrable initially immediate,
			add constraint home_update_doc_turn foreign key (doc_turn_id, user_id, doc_conversation_id)
				references doc_turn (id, owner_user_id, conversation_id) on delete cascade,
			add constraint home_update_doc_child foreign key (doc_child_job_id, user_id, doc_conversation_id, doc_turn_id, lead_id)
				references doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id)
				on delete cascade deferrable initially immediate,
			add constraint home_update_event_key unique (user_id, event_key);
	end if;
end $$;

alter table home_update enable row level security;
drop policy if exists home_update_engine on home_update;
create policy home_update_engine on home_update to engine using (
	event_key is null or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);

-- Project columns directly so PostgreSQL can push predicates through security_barrier and skip next_step when unused.
create or replace view next_partner.home_update with (security_barrier = true) as
	select u.id, u.user_id, u.deal_id, u.kind,
		case when u.checklist_item_ref like 'deal-item:%' then
			case when exists (
				select from next_step s
				where s.deal_id = u.deal_id and 'deal-item:' || s.id = u.checklist_item_ref
			) then u.what
			else 'A deal checklist item is due. Open the deal checklist for details.' end
		else u.what end as what,
		u.checklist_item_ref, u.due_on, u.property_id, u.created_at, u.read_at,
		u.changed_by_user_id, u.changed_by_job, u.changed_for_user_id, u.changed_at, u.held_until,
		u.lead_id, u.vendor_id, u.doc_conversation_id, u.doc_turn_id, u.doc_child_job_id,
		u.event_key, u.lead_role, u.vendor_role
	from home_update u
	where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;

create table if not exists doc_skill_push_event (
	user_id uuid not null,
	event_key uuid not null,
	reserved_at timestamptz,
	primary key (user_id, event_key),
	foreign key (user_id, event_key) references home_update (user_id, event_key) on delete cascade
);

create index if not exists doc_skill_push_event_pending on doc_skill_push_event (user_id, event_key)
	where reserved_at is null;

alter table doc_skill_push_event enable row level security;
drop policy if exists doc_skill_push_event_owner on doc_skill_push_event;
create policy doc_skill_push_event_owner on doc_skill_push_event to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_skill_push_event from public, engine_reader;
grant select, insert on doc_skill_push_event to engine;
grant update (reserved_at) on doc_skill_push_event to engine;

create or replace function admit_doc_skill_push() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.doc_child_job_id is not null then
		if not exists (
			select from doc_child_job j where j.id = new.doc_child_job_id and j.claim_id = new.event_key
				and j.state = case new.kind when 'doc_skill_question' then 'needs_answer' else 'ready' end
		) then
			raise check_violation using constraint = 'home_update_doc_event';
		end if;
	elsif not exists (
		select from doc_skill_session s
		join doc_turn t on t.conversation_id = s.conversation_id and t.owner_user_id = s.owner_user_id
		where t.id = new.doc_turn_id and t.owner_user_id = new.user_id
			and t.state = 'answered'
			and t.answer ->> 'kind' = case new.kind when 'doc_skill_question' then 'clarification' else 'answer' end
			and not coalesce(t.context ? 'second_opinion_of', false)
			and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
			and (new.kind = 'doc_skill_question'
				or jsonb_typeof(t.answer -> 'proposal') is distinct from 'object'
				or t.position = s.completed_position)
			and s.deal_id is not distinct from new.deal_id
			and s.lead_id is not distinct from new.lead_id
			and s.vendor_id is not distinct from new.vendor_id
	) then
		raise check_violation using constraint = 'home_update_doc_event';
	end if;

	insert into doc_skill_push_event (user_id, event_key) values (new.user_id, new.event_key);
	return new;
end $$;
revoke all on function admit_doc_skill_push() from public;

drop trigger if exists admit_doc_skill_push on home_update;
create trigger admit_doc_skill_push after insert on home_update
	for each row when (new.event_key is not null) execute function admit_doc_skill_push();

create function record_doc_skill_completion() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	insert into home_update (user_id, deal_id, lead_id, vendor_id, doc_conversation_id,
		doc_turn_id, event_key, kind, what)
	select new.owner_user_id, new.deal_id, new.lead_id, new.vendor_id, new.conversation_id,
		t.id, t.id, 'doc_skill_result', 'Doc''s result is ready'
	from doc_turn t
	where t.conversation_id = new.conversation_id and t.position = new.completed_position
		and t.state = 'answered' and t.answer ->> 'kind' = 'answer'
		and not coalesce(t.context ? 'second_opinion_of', false)
		and t.answer #>> '{proposal,kind}' in ('loi_comparison', 'website_publish', 'new_email', 'new_email_revision')
	on conflict (user_id, event_key) do nothing;
	return null;
end $$;
revoke all on function record_doc_skill_completion() from public;

create trigger record_doc_skill_completion after update of completed_position on doc_skill_session
	for each row when (new.completed_position is not null
		and new.completed_position is distinct from old.completed_position)
	execute function record_doc_skill_completion();

create table if not exists doc_action_policy (
	action_kind text primary key constraint doc_action_policy_configurable check (action_kind in ('filing', 'next_step')),
	locked_choice text constraint doc_action_policy_choice check (locked_choice in ('current_rules', 'always_ask'))
);
insert into doc_action_policy (action_kind) values ('filing'), ('next_step') on conflict (action_kind) do nothing;

create table if not exists doc_action_preference (
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	action_kind text not null references doc_action_policy,
	choice text not null constraint doc_action_preference_choice check (choice in ('current_rules', 'always_ask')),
	primary key (owner_user_id, action_kind),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table doc_action_policy enable row level security;
alter table doc_action_preference enable row level security;
drop policy if exists doc_action_policy_read on doc_action_policy;
create policy doc_action_policy_read on doc_action_policy for select to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (select from app_user where
		id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner)
);
drop policy if exists doc_action_policy_owner on doc_action_policy;
create policy doc_action_policy_owner on doc_action_policy for update to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (select from app_user where
		id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner and slug = 'joe')
);
drop policy if exists doc_action_preference_owner on doc_action_preference;
create policy doc_action_preference_owner on doc_action_preference to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_action_policy, doc_action_preference from public, engine_reader;
grant select on doc_action_policy, doc_action_preference to engine;
grant update (locked_choice) on doc_action_policy to engine;
grant insert (owner_user_id, action_kind, choice), update (choice), delete on doc_action_preference to engine;

create or replace function mail_filing_choice() returns text
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(a.locked_choice, p.choice, 'current_rules')
	from app_user u cross join doc_action_policy a
	left join doc_action_preference p on p.action_kind = a.action_kind and p.owner_user_id = u.id
	where current_setting('engine.job', true) = 'mail_capture'
		and u.id = nullif(current_setting('engine.user_id', true), '')::uuid
		and u.is_account_partner and a.action_kind = 'filing'
$$;
revoke execute on function mail_filing_choice() from public, engine_reader;
grant execute on function mail_filing_choice() to engine;

create table if not exists doc_turn_attachment (
	id uuid primary key default gen_random_uuid(),
	turn_id uuid not null,
	owner_user_id uuid not null,
	position smallint not null check (position between 1 and 4),
	name text not null check (name ~ '\S' and char_length(name) <= 255),
	content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
	bytes integer not null check (bytes between 1 and 5000000),
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	r2_key text not null,
	expires_at timestamptz not null,
	claim_id uuid,
	link_hash text,
	unique (turn_id, position),
	constraint doc_turn_attachment_claim check ((claim_id is null) = (link_hash is null)),
	constraint doc_turn_attachment_turn foreign key (turn_id, owner_user_id)
		references doc_turn (id, owner_user_id) on delete cascade
);

alter table doc_turn_attachment enable row level security;
drop policy if exists doc_turn_attachment_bind on doc_turn_attachment;
create policy doc_turn_attachment_bind on doc_turn_attachment for insert to engine with check (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
	and exists (
		select from doc_turn t where t.id = turn_id and t.owner_user_id = doc_turn_attachment.owner_user_id
			and t.has_question_files and t.state in ('queued', 'waiting')
	)
);
drop policy if exists doc_turn_attachment_read on doc_turn_attachment;
create policy doc_turn_attachment_read on doc_turn_attachment for select to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
	and claim_id::text = current_setting('engine.doc_attachment_claim', true)
	and link_hash = current_setting('engine.doc_link_hash', true)
	and expires_at > clock_timestamp()
	and exists (
		select from doc_turn t where t.id = turn_id and t.owner_user_id = doc_turn_attachment.owner_user_id
			and t.state = 'working' and t.claim_until > clock_timestamp() + interval '15 seconds'
			and t.claim_id = doc_turn_attachment.claim_id
			and not (t.claim_state @> '{"cancel_requested":true}'::jsonb)
	)
);
revoke all on doc_turn_attachment from public, engine_reader;
grant select (id, turn_id, position, name, content_type, bytes, r2_key, sha256) on doc_turn_attachment to engine;
grant insert (id, turn_id, owner_user_id, position, name, content_type, bytes, r2_key, sha256, expires_at)
	on doc_turn_attachment to engine;

create or replace function bind_doc_turn_attachments() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update doc_turn_attachment set claim_id = new.claim_id, link_hash = l.credential_hash
	from doc_link l
	where turn_id = new.id and doc_turn_attachment.owner_user_id = new.owner_user_id
		and doc_turn_attachment.claim_id is null and expires_at > clock_timestamp()
		and l.owner_user_id = new.owner_user_id
		and l.credential_hash = current_setting('engine.doc_link_hash', true)
		and new.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
	return null;
end $$;
revoke all on function bind_doc_turn_attachments() from public;
drop trigger if exists bind_doc_turn_attachments on doc_turn;
create trigger bind_doc_turn_attachments after update of claim_id on doc_turn
	for each row when (new.has_question_files and new.claim_id is not null
		and new.claim_state @> '{"prompt_released":false}'::jsonb)
	execute function bind_doc_turn_attachments();

create table if not exists doc_standing_job (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	instruction text not null check (instruction ~ '\S' and char_length(instruction) <= 4000),
	schedule_kind text not null,
	start_on date,
	weekday_mask smallint,
	local_time time not null check (local_time < '24:00' and extract(second from local_time) = 0),
	schedule_from timestamptz not null,
	conversation_id uuid,
	paused boolean not null,
	version integer not null default 1 check (version > 0),
	unique (id, owner_user_id),
	constraint doc_standing_job_schedule check (
		(schedule_kind = 'once' and start_on is not null and isfinite(start_on)
			and start_on between date '0001-01-01' and date '9999-12-31' and weekday_mask is null)
		or (schedule_kind = 'weekly' and start_on is null and weekday_mask is not null and weekday_mask between 1 and 127)
	),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint doc_standing_job_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id)
);

create table if not exists doc_standing_occurrence (
	id uuid primary key default gen_random_uuid(),
	run_order bigint generated always as identity,
	job_id uuid not null,
	owner_user_id uuid not null,
	job_version integer not null check (job_version > 0),
	instruction text not null check (instruction ~ '\S' and char_length(instruction) <= 4000),
	conversation_id uuid,
	scheduled_for timestamptz,
	manual_key uuid,
	skipped integer not null check (skipped >= 0),
	queued_at timestamptz not null,
	finished_at timestamptz,
	result_conversation_id uuid,
	turn_id uuid unique,
	unique (job_id, scheduled_for),
	unique (job_id, manual_key),
	constraint doc_standing_occurrence_origin check (
		(scheduled_for is not null and manual_key is null)
		or (scheduled_for is null and manual_key is not null and skipped = 0)
	),
	constraint doc_standing_occurrence_result check (
		result_conversation_id is null or
		(finished_at is not null and (conversation_id is null or result_conversation_id = conversation_id))
	),
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade,
	foreign key (job_id, owner_user_id) references doc_standing_job (id, owner_user_id) on delete cascade,
	foreign key (conversation_id, owner_user_id) references doc_conversation (id, owner_user_id),
	foreign key (result_conversation_id, owner_user_id) references doc_conversation (id, owner_user_id)
);
create unique index if not exists doc_standing_occurrence_one_active on doc_standing_occurrence (job_id) where finished_at is null;
create index if not exists doc_standing_occurrence_latest on doc_standing_occurrence (job_id, run_order desc);

alter table doc_standing_job enable row level security;
alter table doc_standing_occurrence enable row level security;
drop policy if exists doc_standing_job_owner on doc_standing_job;
create policy doc_standing_job_owner on doc_standing_job to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_standing_occurrence_owner on doc_standing_occurrence;
create policy doc_standing_occurrence_owner on doc_standing_occurrence to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_standing_job, doc_standing_occurrence from public, engine_reader;
grant select, insert on doc_standing_job, doc_standing_occurrence to engine;
grant delete on doc_standing_job to engine;
grant update (instruction, schedule_kind, start_on, weekday_mask, local_time, schedule_from, conversation_id, paused, version)
	on doc_standing_job to engine;
grant update (finished_at, result_conversation_id, turn_id) on doc_standing_occurrence to engine;

create or replace function settle_doc_standing_turn() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	update doc_standing_occurrence
	set finished_at = clock_timestamp(),
		result_conversation_id = case when new.state = 'answered' then new.conversation_id end
	where turn_id = new.id and owner_user_id = new.owner_user_id and finished_at is null;
	return null;
end $$;
revoke all on function settle_doc_standing_turn() from public;
drop trigger if exists settle_doc_standing_turn on doc_turn;
create trigger settle_doc_standing_turn after update of state on doc_turn
	for each row when (old.state is distinct from new.state and new.state in ('answered', 'failed', 'cancelled')
		and new.context @> '{"standing_job":true}'::jsonb)
	execute function settle_doc_standing_turn();

-- Own Claude proposals. Keep in sync with add-own-claude-proposals.sql.
create table if not exists claude_proposal (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	owner_is_partner boolean generated always as (true) stored,
	grant_id uuid not null,
	issuer text not null check (issuer ~ '^https://[^/?#]+$'),
	resource text not null check (resource ~ '^https://[^/?#]+/mcp$'),
	request_id uuid not null,
	request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
	deal_id uuid not null,
	action jsonb not null check (jsonb_typeof(action) = 'object'
		and action ?& array['deal_id', 'kind']
		and action->'deal_id' = to_jsonb(deal_id)
		and action->'kind' in ('"add_deal_note"', '"set_next_step"',
			'"complete_deal_actions"', '"add_critical_date"', '"mark_paid"')),
	evidence jsonb not null check (case when jsonb_typeof(evidence) = 'array' then
		jsonb_array_length(evidence) between 1 and 5 and evidence @>
			jsonb_build_array(jsonb_build_object('kind', 'deal', 'id', deal_id))
		else false end),
	step_evidence jsonb not null default '[]' check (case when jsonb_typeof(step_evidence) = 'array' then
		jsonb_array_length(step_evidence) between 0 and 2 else false end),
	save_key uuid not null unique default gen_random_uuid(),
	created_at timestamptz not null default statement_timestamp(),
	expires_at timestamptz not null default (statement_timestamp() + interval '30 minutes'),
	status text not null default 'pending' check (status in ('pending', 'saved', 'denied', 'expired', 'stale', 'refused', 'revoked')),
	check (expires_at = created_at + interval '30 minutes'),
	unique (grant_id, request_id),
	foreign key (owner_user_id, owner_is_partner) references app_user (id, is_account_partner)
);

-- The writer locks the same grant row as revocation without access to auth tables.
create or replace function lock_claude_proposal_grant(token_digest text, app_origin text, audience text)
returns table (owner_user_id uuid, grant_id uuid, slug text, has_scope boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
	locked_grant uuid;
	access_expires_at timestamptz;
begin
	select g.id, t.expires_at into locked_grant, access_expires_at
	from doctorcre_auth.claude_token t
	join doctorcre_auth.claude_grant g on g.id = t.grant_id
	where t.digest = token_digest and t.kind = 'access'
		and g.revoked_at is null and g.issuer = app_origin and g.resource = audience
	for update of g;

	return query
	select g.partner_id, g.id, p.slug, 'mcp:propose' = any(g.scopes)
	from doctorcre_auth.claude_grant g
	join doctorcre_auth.partner p on p.app_user_id = g.partner_id
	where g.id = locked_grant and g.expires_at > clock_timestamp()
		and access_expires_at > clock_timestamp();
end $$;
revoke all on function lock_claude_proposal_grant(text, text, text) from public;
grant execute on function lock_claude_proposal_grant(text, text, text) to engine;

-- The auth schema is installed separately. Use its grant row to prove ownership and order inserts with revocation.
create or replace function guard_claude_proposal() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if (to_jsonb(old) - 'status' - 'owner_is_partner') is distinct from
			(to_jsonb(new) - 'status' - 'owner_is_partner')
			or (old.status <> 'pending' and new.status <> old.status) then
			raise exception 'a Claude proposal keeps its original request and terminal state'
				using errcode = 'check_violation';
		end if;
	elsif new.status <> 'pending' or not exists (
		select from doctorcre_auth.claude_grant g
		join doctorcre_auth.partner p on p.app_user_id = g.partner_id
		where g.id = new.grant_id and g.partner_id = new.owner_user_id
			and g.issuer = new.issuer and g.resource = new.resource
			and 'mcp:propose' = any(g.scopes)
			and g.revoked_at is null and g.expires_at > clock_timestamp()
		for update of g
	) then
		raise exception 'a Claude proposal needs its live proposal grant'
			using errcode = 'check_violation';
	end if;
	return new;
end $$;
revoke all on function guard_claude_proposal() from public;
create or replace trigger guard_claude_proposal before insert or update on claude_proposal
	for each row execute function guard_claude_proposal();

alter table claude_proposal enable row level security;
drop policy if exists claude_proposal_owner on claude_proposal;
create policy claude_proposal_owner on claude_proposal for select to engine
	using (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
drop policy if exists claude_proposal_create on claude_proposal;
create policy claude_proposal_create on claude_proposal for insert to engine
	with check (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and grant_id = nullif(current_setting('engine.claude_grant_id', true), '')::uuid);
drop policy if exists claude_proposal_decide on claude_proposal;
create policy claude_proposal_decide on claude_proposal for update to engine
	using (owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
revoke all on claude_proposal from public, engine_reader;
grant select on claude_proposal to engine;
grant insert (owner_user_id, grant_id, issuer, resource, request_id, request_hash,
	deal_id, action, evidence, step_evidence) on claude_proposal to engine;
grant update (status) on claude_proposal to engine;

-- Keep this section in sync with add-deal-step-completion-outcome.sql.
alter table next_step add column if not exists completion_outcome text;

do $$ begin
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_completion_outcome'
	) then
		alter table next_step add constraint next_step_completion_outcome check (
			completion_outcome is null or (status = 'done' and completion_outcome ~ '\S'
				and char_length(completion_outcome) <= 4000));
	end if;
end $$;

grant update (completion_outcome) on next_step to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text, outcome text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason,
		completion_outcome = outcome
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

revoke all on function complete_next_step(uuid, timestamptz, text, text) from public;
grant execute on function complete_next_step(uuid, timestamptz, text, text) to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text) returns void
language sql as $$
	select complete_next_step(step_id, completed_at, reason, null);
$$;

-- Decide under the same grant row lock as revocation, without granting auth table access.
create or replace function lock_claude_decision_grant(wanted_grant uuid, owner_id uuid, app_origin text, audience text)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
	deadline timestamptz;
begin
	select case when g.revoked_at is null and 'mcp:propose' = any(g.scopes) then g.expires_at end into deadline
	from doctorcre_auth.claude_grant g
	join doctorcre_auth.partner p on p.app_user_id = g.partner_id
	where g.id = wanted_grant and g.partner_id = owner_id
		and g.partner_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and g.issuer = app_origin and g.resource = audience
	for update of g;
	return deadline;
end $$;
revoke all on function lock_claude_decision_grant(uuid, uuid, text, text) from public;
grant execute on function lock_claude_decision_grant(uuid, uuid, text, text) to engine;

-- The brokerage's standard client emails. Template text stays out of this repo; scripts/load-email-templates.ts loads it.
create table if not exists email_template (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	name text not null check (name ~ '\S')
);

-- When Doc drafts each template, and for whom. Stored only; firing on phase events is #1652.
create table if not exists email_template_trigger (
	template_key text primary key references email_template,
	phase text check (phase in ('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')),
	event text check (event ~ '^[a-z][a-z0-9_]*$'),
	deal_kind text check (deal_kind in ('lease', 'purchase')),
	recipients text[] not null check (cardinality(recipients) between 1 and 2 and recipients
		<@ array['client', 'vendor', 'landlord_or_seller_broker', 'closing_agent', 'event_contact']),
	copies text[] not null default '{}' check (copies <@ array['deal_partner']),
	constraint email_template_trigger_when check (num_nonnulls(phase, event) > 0)
);

-- One wording of a template for one combination of deal facts. An empty fact fits every deal.
create table if not exists email_template_variant (
	id uuid primary key default gen_random_uuid(),
	template_key text not null references email_template,
	property_type text check (property_type in ('building', 'condo', 'land')),
	financing text check (financing in ('financed', 'cash')),
	space text check (space in ('existing', 'new_construction')),
	tone text check (tone in ('warm', 'cold')),
	source_file text not null check (source_file ~ '^[^/\\]+\.emltpl$'),
	constraint email_template_variant_once unique nulls not distinct (template_key, property_type, financing, space, tone)
);

-- A variant's subject and body in order: plain text, a FILL slot naming what fills it, or a CHOOSE between options.
create table if not exists email_template_part (
	variant_id uuid not null references email_template_variant on delete cascade,
	field text not null check (field in ('subject', 'body')),
	position integer not null check (position >= 0),
	kind text not null check (kind in ('text', 'fill', 'choose')),
	text text,
	label text,
	fills_from text check (fills_from ~ '^(deal\.(name|property_address|partner_name)|party\.[a-z][a-z0-9_]*\.(name|first_name|email)|date\.[a-z][a-z0-9_]*)$'),
	options text[],
	primary key (variant_id, field, position),
	constraint email_template_part_shape check (coalesce(case kind
		when 'text' then text <> '' and num_nulls(label, fills_from, options) = 3
		when 'fill' then label ~ '\S' and text is null and options is null
		when 'choose' then cardinality(options) >= 2 and array_ndims(options) = 1
			and array_position(options, null) is null and num_nulls(text, label, fills_from) = 3
	end, false))
);

insert into email_template (key, name) values
	('agency_follow_up', 'Agency agreement follow-up'),
	('vendor_meeting_request', 'Vendor meeting request'),
	('vendor_introduction', 'Vendor introduction'),
	('rfp_loi', 'RFP / LOI'),
	('financials', 'Financials (PFS)'),
	('due_diligence_timeline', 'Due diligence timeline'),
	('lease_execution', 'Lease execution'),
	('closing_documents', 'Closing documents'),
	('closing_statement', 'Closing statement to client'),
	('testimonial_request', 'Testimonial request'),
	('lease_renewal', 'Lease renewal'),
	('estoppel_certificate', 'Estoppel certificate'),
	('speaking_opportunities', 'Speaking opportunities')
on conflict (key) do nothing;

insert into email_template_trigger (template_key, phase, event, deal_kind, recipients, copies) values
	('agency_follow_up', 'research', 'representation_agreement_sent', null, '{client}', '{}'),
	('vendor_meeting_request', null, 'partner_asks_to_meet_vendor', null, '{vendor}', '{}'),
	('vendor_introduction', null, 'vendor_added_to_deal', null, '{client,vendor}', '{}'),
	('rfp_loi', 'negotiation', null, null, '{landlord_or_seller_broker}', '{}'),
	('financials', 'negotiation', 'landlord_asks_for_financials', null, '{client}', '{}'),
	('due_diligence_timeline', 'due_diligence', null, 'purchase', '{client}', '{deal_partner}'),
	('lease_execution', 'closing', 'attorney_clears_lease', 'lease', '{client}', '{}'),
	('closing_documents', 'closing', null, null, '{closing_agent}', '{}'),
	('closing_statement', null, 'closing_statement_arrives', null, '{client}', '{}'),
	('testimonial_request', 'closed', null, null, '{client}', '{}'),
	('lease_renewal', null, 'lease_end_in_renewal_window', null, '{client}', '{}'),
	('estoppel_certificate', null, 'client_forwards_estoppel_request', null, '{client}', '{}'),
	('speaking_opportunities', null, 'on_request', null, '{event_contact}', '{}')
on conflict (template_key) do update
set phase = excluded.phase, event = excluded.event, deal_kind = excluded.deal_kind,
	recipients = excluded.recipients, copies = excluded.copies
where (email_template_trigger.phase, email_template_trigger.event, email_template_trigger.deal_kind,
	email_template_trigger.recipients, email_template_trigger.copies)
	is distinct from (excluded.phase, excluded.event, excluded.deal_kind, excluded.recipients, excluded.copies);

revoke all on email_template, email_template_trigger, email_template_variant, email_template_part from public;
grant select on email_template, email_template_trigger, email_template_variant, email_template_part to engine, engine_reader;

-- National corporate vendor partners from the brokerage's directory. Most have never spoken with the team, so they
-- live apart from party_role: no Vendors list, tile or quiet alert counts one until a partner promotes it (docs/decisions.md).
insert into job (slug, label) values ('corporate_directory', 'Corporate directory import');

create function trimmed_texts(items text[]) returns boolean
language sql immutable
return not exists (select from unnest(items) item where item is null or item <> btrim(item) or item !~ '\S');
revoke execute on function trimmed_texts(text[]) from public;

create table corporate_vendor (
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
	-- The local vendor a partner promoted this entry to, or linked it with.
	promoted_party_id uuid references party,
	promoted_role text generated always as (case when promoted_party_id is not null then 'vendor' end) stored,
	foreign key (promoted_party_id, promoted_role) references party_role deferrable initially deferred
);
create index corporate_vendor_promoted_party_id on corporate_vendor (promoted_party_id);

alter table role add constraint role_category unique (slug, category_of);

create table corporate_vendor_category (
	corporate_vendor_id uuid not null references corporate_vendor,
	category text not null,
	category_of text not null generated always as ('vendor') stored,
	primary key (corporate_vendor_id, category),
	foreign key (category, category_of) references role (slug, category_of)
);

-- The import never links a local vendor. A partner does, once; only a merge moves the link.
create function corporate_vendor_promotion() returns trigger
language plpgsql as $$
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
do $$ begin
	execute format('alter function corporate_vendor_promotion() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

create trigger corporate_vendor_promotion after insert or update of promoted_party_id on corporate_vendor
	for each row execute function corporate_vendor_promotion();

do $$
declare
	tbl regclass;
	keys text;
begin
	foreach tbl in array array['corporate_vendor'::regclass, 'corporate_vendor_category'::regclass] loop
		execute format('alter table %1$s
			add changed_by_user_id uuid references app_user,
			add changed_by_job text references job,
			add changed_for_user_id uuid references app_user,
			add changed_at timestamptz not null,
			add constraint %2$I check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
				and (changed_by_job is not null or changed_for_user_id is null));
			create trigger stamp_change before insert or update on %1$s
				for each row execute function stamp_change()', tbl, (select relname from pg_class where oid = tbl) || '_changed_by_a_user_or_a_job');
		select string_agg(quote_literal(a.attname), ', ' order by k.pos) into keys
		from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, pos)
		join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
		where i.indrelid = tbl and i.indisprimary;
		execute format('create trigger record_change after insert or update or delete on %s
			for each row execute function record_change(%s)', tbl, keys);
	end loop;
end $$;

revoke all on corporate_vendor, corporate_vendor_category from public;
grant select on corporate_vendor, corporate_vendor_category to engine, engine_reader;
grant update (promoted_party_id) on corporate_vendor to engine;
grant execute on function trimmed_texts(text[]) to engine;

-- Filed clause comments, Activity citations, and clause email draft origin (#1660).
-- Keep in sync with schema/add-deal-document-comments.sql.
create table if not exists deal_document_comment (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	deal_id uuid not null,
	document_id uuid not null,
	content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
	extraction_id uuid not null references document_extraction (id),
	page integer not null check (page >= 1),
	utf16_start integer not null check (utf16_start >= 0),
	utf16_end integer not null check (utf16_end > utf16_start),
	quote text not null check (quote ~ '\S' and char_length(quote) <= 4000),
	comment text not null check (comment = btrim(comment) and comment ~ '\S' and char_length(comment) <= 4000),
	author_user_id uuid not null references app_user (id),
	revision integer not null default 1 check (revision >= 1),
	foreign key (document_id, deal_id) references document (id, deal_id)
);

create index if not exists deal_document_comment_deal_doc
	on deal_document_comment (deal_id, document_id, created_at, id);
create index if not exists deal_document_comment_extraction
	on deal_document_comment (extraction_id);

create table if not exists activity_document_citation (
	activity_id uuid primary key,
	activity_kind text not null generated always as ('note') stored,
	created_at timestamptz not null default now(),
	deal_id uuid not null,
	document_id uuid not null,
	content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
	extraction_id uuid not null references document_extraction (id),
	comment_id uuid references deal_document_comment (id) on delete set null,
	page integer not null check (page >= 1),
	utf16_start integer not null check (utf16_start >= 0),
	utf16_end integer not null check (utf16_end > utf16_start),
	quote text not null check (quote ~ '\S' and char_length(quote) <= 4000),
	foreign key (activity_id, activity_kind) references activity (id, kind),
	foreign key (activity_id, deal_id) references activity_about (activity_id, deal_id) deferrable initially deferred,
	foreign key (document_id, deal_id) references document (id, deal_id)
);

create index if not exists activity_document_citation_deal
	on activity_document_citation (deal_id, created_at desc, activity_id desc);
create index if not exists activity_document_citation_extraction
	on activity_document_citation (extraction_id);

create or replace function check_deal_document_anchor(
	p_deal_id uuid,
	p_document_id uuid,
	p_content_hash text,
	p_extraction_id uuid,
	p_page integer,
	p_quote text
) returns void
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if not exists (
		select from document d
		join document_extraction e on e.id = p_extraction_id
			and e.document_id = d.id and e.deal_id = d.deal_id
		where d.id = p_document_id and d.deal_id = p_deal_id
			and d.sha256 = p_content_hash
			and e.status = 'produced'
			and p_page between 1 and cardinality(e.pages)
			and strpos(e.pages[p_page], p_quote) > 0
	) then
		raise check_violation using constraint = 'deal_document_anchor_valid',
			message = 'A clause citation requires a produced extraction matching the deal, document hash, page and quote';
	end if;
end $$;

create or replace function keep_deal_document_comment() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	acting uuid := nullif(current_setting('engine.user_id', true), '')::uuid;
	running_job text := nullif(current_setting('engine.job', true), '');
begin
	if tg_op = 'INSERT' then
		if running_job is not null or acting is null or new.author_user_id is distinct from acting then
			raise check_violation using constraint = 'deal_document_comment_author_only',
				message = 'Only the signed-in partner can author a clause comment';
		end if;
		perform check_deal_document_anchor(
			new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page, new.quote
		);
		new.revision := 1;
		new.updated_at := new.created_at;
		return new;
	end if;
	if running_job is not null or acting is null or old.author_user_id is distinct from acting then
		raise check_violation using constraint = 'deal_document_comment_author_only',
			message = 'Only the comment author can edit or remove a clause comment';
	end if;
	if tg_op = 'DELETE' then
		return old;
	end if;
	if (new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page,
		new.utf16_start, new.utf16_end, new.quote, new.author_user_id, new.created_at)
		is distinct from (old.deal_id, old.document_id, old.content_hash, old.extraction_id, old.page,
		old.utf16_start, old.utf16_end, old.quote, old.author_user_id, old.created_at) then
		raise check_violation using constraint = 'deal_document_comment_anchor_immutable',
			message = 'A clause comment keeps its original extraction, range, quote and author';
	end if;
	new.revision := old.revision + 1;
	new.updated_at := now();
	return new;
end $$;

create or replace function keep_activity_document_citation() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	perform check_deal_document_anchor(
		new.deal_id, new.document_id, new.content_hash, new.extraction_id, new.page, new.quote
	);
	if new.comment_id is not null and not exists (
		select from deal_document_comment c
		where c.id = new.comment_id
			and c.deal_id = new.deal_id
			and c.document_id = new.document_id
			and c.content_hash = new.content_hash
			and c.extraction_id = new.extraction_id
			and c.page = new.page
			and c.utf16_start = new.utf16_start
			and c.utf16_end = new.utf16_end
			and c.quote = new.quote
	) then
		raise check_violation using constraint = 'activity_document_citation_comment_match',
			message = 'A note citation linked to a clause comment must match its exact anchor';
	end if;
	return new;
end $$;

create or replace trigger deal_document_comment_facts
	before insert or update or delete on deal_document_comment
	for each row execute function keep_deal_document_comment();

create or replace trigger activity_document_citation_facts
	before insert on activity_document_citation
	for each row execute function keep_activity_document_citation();

do $$
declare
	stamped text;
begin
	foreach stamped in array array['deal_document_comment', 'activity_document_citation'] loop
		execute format('alter table %1$I
			add column if not exists changed_by_user_id uuid references app_user,
			add column if not exists changed_by_job text references job,
			add column if not exists changed_for_user_id uuid references app_user,
			add column if not exists changed_at timestamptz not null', stamped);
		if not exists (select from pg_constraint where conrelid = stamped::regclass
			and conname = stamped || '_changed_by_a_user_or_a_job') then
			execute format('alter table %1$I add constraint %2$I
				check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
					and (changed_by_job is not null or changed_for_user_id is null))',
				stamped, stamped || '_changed_by_a_user_or_a_job');
		end if;
		execute format('create or replace trigger stamp_change before insert or update on %I
			for each row execute function stamp_change()', stamped);
	end loop;
end $$;

create or replace trigger record_change after insert or update or delete on deal_document_comment
	for each row execute function record_change('id');
create or replace trigger record_change after insert or update or delete on activity_document_citation
	for each row execute function record_change('activity_id');

create or replace function doc_email_destination(draft doc_email_draft) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select case
		when draft.plan_line_key is not null then
			draft.target_kind = 'deal' and exists (select from deal where id = draft.target_id)
		when draft.target_kind = 'deal' and exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id
				and t.conversation_id = draft.conversation_id
				and t.context ->> 'kind' = 'deal'
				and t.context ->> 'id' = draft.target_id::text
				and t.context ->> 'skill' = 'clause_comments'
		) then
			exists (select from deal where id = draft.target_id)
			and exists (
				select from doc_turn t
				where t.id = draft.id and t.owner_user_id = draft.owner_user_id
					and t.conversation_id = draft.conversation_id
					and t.context ->> 'kind' = 'deal'
					and t.context ->> 'id' = draft.target_id::text
					and t.context ->> 'skill' = 'clause_comments'
					and jsonb_typeof(t.context -> 'comments') = 'array'
					and jsonb_array_length(t.context -> 'comments') > 0
					and not exists (
						select from jsonb_array_elements(t.context -> 'comments') comment
						cross join lateral (
							select
								case when pg_input_is_valid(comment ->> 'document_id', 'uuid')
									then (comment ->> 'document_id')::uuid end as document_id,
								case when pg_input_is_valid(comment ->> 'extraction_id', 'uuid')
									then (comment ->> 'extraction_id')::uuid end as extraction_id,
								case when pg_input_is_valid(comment ->> 'page', 'integer')
									then (comment ->> 'page')::integer end as page,
								case when pg_input_is_valid(comment ->> 'start', 'integer')
									then (comment ->> 'start')::integer end as utf16_start,
								case when pg_input_is_valid(comment ->> 'end', 'integer')
									then (comment ->> 'end')::integer end as utf16_end,
								comment ->> 'content_hash' as content_hash,
								comment ->> 'quote' as quote
						) item
						where (
							item.document_id is not null
							and item.extraction_id is not null
							and item.page is not null
							and item.utf16_start is not null
							and item.utf16_end is not null
							and item.utf16_start >= 0
							and item.utf16_end > item.utf16_start
							and coalesce(item.quote, '') <> ''
							and exists (
								select from document d
								join document_extraction e on e.id = item.extraction_id
									and e.document_id = d.id and e.deal_id = d.deal_id
								where d.id = item.document_id
									and d.deal_id = draft.target_id
									and d.sha256 = item.content_hash
									and e.status = 'produced'
									and item.page between 1 and cardinality(e.pages)
									and strpos(e.pages[item.page], item.quote) > 0
							)
						) is not true
					)
			)
		when exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id
				and t.conversation_id = draft.conversation_id and t.context ->> 'skill' is null
		) then
			case draft.target_kind
				when 'deal' then exists (select from deal where id = draft.target_id)
				else exists (select from party_role where party_id = draft.target_id and role = draft.target_kind)
			end
		else exists (
			select from doc_skill_session s
			where s.conversation_id = draft.conversation_id and s.owner_user_id = draft.owner_user_id
				and case draft.target_kind
					when 'deal' then s.skill = 'requirement_email' and s.deal_id = draft.target_id
					when 'vendor' then s.skill = 'vendor_outreach' and s.vendor_id = draft.target_id
					when 'lead' then s.skill = 'lead_outreach' and s.lead_id = draft.target_id and exists (
						select from party_role r where r.party_id = s.lead_id and r.role = 'lead'
							and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
							and not exists (select from client where party_id = r.party_id)
							and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
					)
				end
		) end
$$;

create or replace function keep_doc_email_draft() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'INSERT' then
		if new.approval_id is not null or new.version <> 1
			or not exists (
				select from doc_turn t where t.id = new.id and t.owner_user_id = new.owner_user_id
					and t.conversation_id = new.conversation_id and t.state = 'answered'
					and case when new.plan_line_key is null then
						(t.context ->> 'skill' is null or (
							t.context ->> 'kind' = new.target_kind and t.context ->> 'id' = new.target_id::text
							and (
								t.context ->> 'skill' = case new.target_kind
									when 'deal' then 'requirement_email' when 'lead' then 'lead_outreach' when 'vendor' then 'vendor_outreach' end
								or (new.target_kind = 'deal' and t.context ->> 'skill' = 'clause_comments')
							)
						))
						and t.answer #>> '{proposal,kind}' = 'new_email'
						and t.answer #>> '{proposal,target,ref,kind}' = new.target_kind
						and t.answer #>> '{proposal,target,ref,id}' = new.target_id::text
						and (t.answer #> '{proposal,recipients}', t.answer #>> '{proposal,subject}', t.answer #>> '{proposal,body}')
							= (to_jsonb(new.recipients), new.subject, new.body)
						and coalesce(t.answer #> '{proposal,document_ids}', '[]') = to_jsonb(new.document_ids)
					else new.target_kind = 'deal' and cardinality(new.document_ids) = 0
						and t.answer #>> '{proposal,kind}' = 'save_plan'
						and exists (
							select from save_receipt r
							cross join lateral jsonb_array_elements(t.answer #> '{proposal,lines}') as lines(line)
							where r.idempotency_key = new.plan_line_key and r.verb = 'doc-save-plan-line'
								and r.knowledge_user_id = t.owner_user_id
								and r.answer ->> 'confirmation_key' = t.confirmation_key::text
								and r.answer ->> 'line_id' = line ->> 'line_id'
								and line ->> 'kind' = 'requirement_email'
								and r.answer #>> '{result,kind}' = 'requirement_email'
								and r.answer #>> '{result,id}' = new.id::text
								and r.answer #>> '{result,deal_id}' = new.target_id::text
								and r.answer -> 'draft_fields' = jsonb_build_object(
									'recipients', to_jsonb(new.recipients), 'subject', new.subject, 'body', new.body)
								and (
									(line #>> '{target,ref,kind}' = 'deal' and line #>> '{target,ref,id}' = new.target_id::text)
									or exists (
										select from save_receipt d
										where d.idempotency_key = (r.answer ->> 'dependency_key')::uuid
											and d.verb = 'doc-save-plan-line' and d.knowledge_user_id = t.owner_user_id
											and d.answer ->> 'confirmation_key' = t.confirmation_key::text
											and d.answer ->> 'line_id' = line #>> '{target,line_id}'
											and d.answer #>> '{result,kind}' = 'new_deal'
											and d.answer #>> '{result,id}' = new.target_id::text
									)
								)
						)
					end
			) then
			raise check_violation using constraint = 'doc_email_draft_origin', message = 'A Doc email draft needs its exact answered skill turn or confirmed plan line';
		end if;
	elsif old.approval_id is not null or new.version <> old.version + 1 then
		raise check_violation using constraint = 'doc_email_draft_frozen', message = 'A Doc email approval freezes the current edits';
	end if;
	if cardinality(new.recipients) <> (select count(distinct address) from unnest(new.recipients) address) then
		raise check_violation using constraint = 'doc_email_draft_recipients', message = 'Each recipient gets one exact copy';
	end if;
	if cardinality(new.document_ids) <> (select count(distinct document) from unnest(new.document_ids) document) then
		raise check_violation using constraint = 'doc_email_draft_documents', message = 'Each document attaches once';
	end if;
	return new;
end $$;

-- A chat draft has no skill record behind it, so its recipients must be the target's own contacts.
create or replace function doc_email_known_recipients(draft doc_email_draft, recipients text[]) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with parties as (
		select party_id from deal_party where draft.target_kind = 'deal' and deal_id = draft.target_id
		union select draft.target_id where draft.target_kind <> 'deal'
	), contacts as (
		select party_id from parties
		union select link.person_id from party_company link join parties p on p.party_id = link.company_id
		where (link.started_on is null or link.started_on <= current_date)
			and (link.ended_on is null or link.ended_on > current_date)
	)
	select draft.plan_line_key is not null or draft.target_kind = 'vendor'
		or not exists (
			select from doc_turn t
			where t.id = draft.id and t.owner_user_id = draft.owner_user_id and t.context ->> 'skill' is null
		)
		or recipients <@ coalesce((
			select array_agg(e.address::text) from party_email e join contacts c on c.party_id = e.party_id
		), '{}')
$$;

revoke execute on function check_deal_document_anchor(uuid, uuid, text, uuid, integer, text),
	keep_deal_document_comment(), keep_activity_document_citation(),
	doc_email_destination(doc_email_draft), doc_email_known_recipients(doc_email_draft, text[]),
	keep_doc_email_draft() from public;
grant execute on function check_deal_document_anchor(uuid, uuid, text, uuid, integer, text),
	doc_email_destination(doc_email_draft), doc_email_known_recipients(doc_email_draft, text[]) to engine;

revoke all on deal_document_comment, activity_document_citation from public;
grant select, insert on deal_document_comment, activity_document_citation to engine;
grant select on deal_document_comment, activity_document_citation to engine_reader;
grant update (comment) on deal_document_comment to engine;
grant delete on deal_document_comment to engine;

-- Deal scalar field restore receipts and 7-day Undo links (T3-03, #1669).
-- Keep this section in step with schema/add-deal-field-restore.sql.
create table deal_field_restore (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	kind text not null check (kind in ('restore', 'undo')),
	source_kind text not null check (source_kind in ('change', 'imported_change', 'multi', 'restore_receipt')),
	source_ref text not null check (source_ref ~ '\S'),
	undoes_restore_id uuid unique,
	undoes_kind text generated always as (case when undoes_restore_id is not null then 'restore' end) stored,
	deal_change_id bigint not null unique references change (id),
	fields jsonb not null check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) > 0),
	idempotency_key uuid not null unique,
	actor_user_id uuid not null references app_user,
	created_at timestamptz not null default now(),
	undo_expires_at timestamptz,
	constraint deal_field_restore_target_unique unique (id, deal_id, kind),
	constraint deal_field_restore_undoes_same_deal_restore foreign key (undoes_restore_id, deal_id, undoes_kind)
		references deal_field_restore (id, deal_id, kind),
	constraint deal_field_restore_kind_shape check (
		(kind = 'restore' and undoes_restore_id is null and undo_expires_at is not null and undo_expires_at > created_at
			and source_kind in ('change', 'imported_change', 'multi'))
		or (kind = 'undo' and undoes_restore_id is not null and undo_expires_at is null
			and source_kind = 'restore_receipt')
	)
);

create index deal_field_restore_deal_created_at
	on deal_field_restore (deal_id, created_at desc, id desc);

alter table deal_field_restore enable row level security;
create policy deal_field_restore_read on deal_field_restore
	for select to engine, engine_reader using (true);
create policy deal_field_restore_insert on deal_field_restore
	for insert to engine with check (
		actor_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	);

revoke all on deal_field_restore from public;
grant select on deal_field_restore to engine, engine_reader;
grant insert on deal_field_restore to engine;

-- Per-partner record visit watermarks and acknowledged change sets. Keep in step with add-record-seen.sql.
create table if not exists record_seen (
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	last_seen_change_id bigint not null default 0 check (last_seen_change_id >= 0),
	last_seen_at timestamptz not null default now(),
	baseline_established_at timestamptz not null default now(),
	primary key (user_id, record_kind, record_id),
	constraint record_seen_partner_fk foreign key (user_id, is_account_partner)
		references app_user (id, is_account_partner),
	constraint record_seen_times_ordered check (last_seen_at >= baseline_established_at)
);

create table if not exists record_seen_change (
	user_id uuid not null,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	change_source text not null check (change_source in ('change', 'imported')),
	change_key text not null check (change_key ~ '\S'),
	acknowledged_at timestamptz not null default now(),
	primary key (user_id, record_kind, record_id, change_source, change_key),
	constraint record_seen_change_visit_fk foreign key (user_id, record_kind, record_id)
		references record_seen (user_id, record_kind, record_id),
	constraint record_seen_change_key_shape check (
		(change_source = 'change' and change_key ~ '^[1-9][0-9]{0,18}$')
		or (change_source = 'imported'
			and change_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
	)
);

create function record_seen_monotonic() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if new.last_seen_change_id < old.last_seen_change_id then
		raise exception 'record visit watermark cannot move backward'
			using errcode = 'check_violation', constraint = 'record_seen_monotonic';
	end if;
	if new.last_seen_at < old.last_seen_at then
		raise exception 'record visit time cannot move backward'
			using errcode = 'check_violation', constraint = 'record_seen_monotonic';
	end if;
	if new.baseline_established_at is distinct from old.baseline_established_at then
		raise exception 'record visit baseline time cannot change'
			using errcode = 'check_violation', constraint = 'record_seen_baseline_immutable';
	end if;
	return new;
end $$;
revoke execute on function record_seen_monotonic() from public;

create trigger record_seen_monotonic before update on record_seen
	for each row execute function record_seen_monotonic();

alter table record_seen enable row level security;
create policy record_seen_partner_read on record_seen for select to engine, engine_reader
	using (user_id = knowledge_partner());
create policy record_seen_partner_insert on record_seen for insert to engine
	with check (user_id = knowledge_partner());
create policy record_seen_partner_update on record_seen for update to engine
	using (user_id = knowledge_partner())
	with check (user_id = knowledge_partner());

alter table record_seen_change enable row level security;
create policy record_seen_change_partner_read on record_seen_change for select to engine, engine_reader
	using (user_id = knowledge_partner());
create policy record_seen_change_partner_insert on record_seen_change for insert to engine
	with check (user_id = knowledge_partner());

revoke all on record_seen, record_seen_change from public;
grant select on record_seen, record_seen_change to engine, engine_reader;
grant insert (user_id, record_kind, record_id, last_seen_change_id, last_seen_at, baseline_established_at)
	on record_seen to engine;
grant update (last_seen_change_id, last_seen_at) on record_seen to engine;
grant insert (user_id, record_kind, record_id, change_source, change_key)
	on record_seen_change to engine;

-- Contract date warnings (G02). Keep this section in step with add-contract-date-warnings.sql.
insert into job (slug, label) values ('contract_date_warnings', 'Contract date warnings')
on conflict (slug) do nothing;

create or replace function valid_warning_offsets(offsets smallint[]) returns boolean
language sql immutable as $$
	select offsets is not null
		and coalesce(array_length(offsets, 1), 0) <= 10
		and not exists (
			select from unnest(offsets) as item(days)
			where item.days is null or item.days < 1 or item.days > 3650
		)
		and not exists (
			select from generate_series(2, coalesce(array_length(offsets, 1), 0)) as idx
			where offsets[idx - 1] <= offsets[idx]
		);
$$;
revoke execute on function valid_warning_offsets(smallint[]) from public;
grant execute on function valid_warning_offsets(smallint[]) to engine, engine_reader;

create table if not exists contract_date_warning_preference (
	user_id uuid primary key references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	option_notice_offsets smallint[] not null default array[180, 90, 30]::smallint[]
		constraint contract_date_warning_option_notice_offsets check (valid_warning_offsets(option_notice_offsets)),
	lease_end_offsets smallint[] not null default array[365, 180, 90]::smallint[]
		constraint contract_date_warning_lease_end_offsets check (valid_warning_offsets(lease_end_offsets)),
	loi_expiry_offsets smallint[] not null default array[3, 1]::smallint[]
		constraint contract_date_warning_loi_expiry_offsets check (valid_warning_offsets(loi_expiry_offsets)),
	other_offsets smallint[] not null default array[7]::smallint[]
		constraint contract_date_warning_other_offsets check (valid_warning_offsets(other_offsets)),
	delivery_time time not null default time '08:00',
	push_enabled boolean not null default true,
	effective_from timestamptz,
	revision integer not null default 1 check (revision >= 1),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table contract_date_warning_preference enable row level security;
drop policy if exists contract_date_warning_preference_read on contract_date_warning_preference;
create policy contract_date_warning_preference_read on contract_date_warning_preference for select to engine using (
	current_setting('engine.job', true) = 'contract_date_warnings'
	or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);
drop policy if exists contract_date_warning_preference_reader on contract_date_warning_preference;
create policy contract_date_warning_preference_reader on contract_date_warning_preference for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
drop policy if exists contract_date_warning_preference_insert on contract_date_warning_preference;
create policy contract_date_warning_preference_insert on contract_date_warning_preference for insert to engine with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists contract_date_warning_preference_update on contract_date_warning_preference;
create policy contract_date_warning_preference_update on contract_date_warning_preference for update to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
) with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);

revoke all on contract_date_warning_preference from public, engine_reader;
grant select on contract_date_warning_preference to engine, engine_reader;
grant insert (
	user_id, option_notice_offsets, lease_end_offsets, loi_expiry_offsets, other_offsets,
	delivery_time, push_enabled, effective_from
) on contract_date_warning_preference to engine;
grant update (
	option_notice_offsets, lease_end_offsets, loi_expiry_offsets, other_offsets,
	delivery_time, push_enabled, effective_from, revision
) on contract_date_warning_preference to engine;

create table if not exists contract_date_warning (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	critical_date_id uuid not null references critical_date,
	deal_id uuid not null references deal,
	applicable_due_on date not null,
	offset_days smallint not null check (offset_days between 1 and 3650),
	owner_id uuid not null references app_user,
	warning_on date not null,
	scheduled_for timestamptz not null,
	dedupe_key text not null unique check (dedupe_key ~ '\S'),
	push_state text not null default 'pending'
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled')),
	push_reserved_at timestamptz,
	push_delivered_at timestamptz,
	push_attempt_count integer not null default 0 check (push_attempt_count >= 0),
	push_payload jsonb,
	push_error text check (push_error is null or push_error ~ '\S'),
	constraint contract_date_warning_occurrence unique (critical_date_id, applicable_due_on, offset_days, owner_id),
	constraint contract_date_warning_day check (warning_on = applicable_due_on - offset_days),
	constraint contract_date_warning_push_reserved check (
		(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
		or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
		or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
	),
	constraint contract_date_warning_push_delivered check (
		(push_state = 'delivered') = (push_delivered_at is not null)
	)
);

create index if not exists contract_date_warning_pending
	on contract_date_warning (warning_on, scheduled_for, id)
	where push_state in ('pending', 'retry_ready', 'reserved');
create index if not exists contract_date_warning_by_date
	on contract_date_warning (critical_date_id, applicable_due_on, offset_days);

alter table contract_date_warning enable row level security;
drop policy if exists contract_date_warning_job on contract_date_warning;
create policy contract_date_warning_job on contract_date_warning to engine using (
	current_setting('engine.job', true) = 'contract_date_warnings'
) with check (
	current_setting('engine.job', true) = 'contract_date_warnings'
);
drop policy if exists contract_date_warning_reader on contract_date_warning;
create policy contract_date_warning_reader on contract_date_warning for select to engine_reader using (true);

revoke all on contract_date_warning from public, engine_reader;
grant select on contract_date_warning to engine, engine_reader;
grant insert (
	critical_date_id, deal_id, applicable_due_on, offset_days, owner_id,
	warning_on, scheduled_for, dedupe_key
) on contract_date_warning to engine;
grant update (
	push_state, push_reserved_at, push_delivered_at, push_attempt_count, push_payload, push_error
) on contract_date_warning to engine;

-- Brokerage concept links across knowledge items, QuickPart email templates, and company document templates (#1818).
-- Keep in step with schema/add-brokerage-ontology.sql.
create table knowledge_concept_link (
	id uuid primary key default gen_random_uuid(),
	concept text not null references knowledge_concept (slug),
	knowledge_item_id uuid references knowledge_item (id),
	email_template_key text references email_template (key),
	document_template_key text references company_document_template (key),
	enforcement text not null check (enforcement in ('advisory', 'mandatory_read', 'mandatory_template')),
	constraint knowledge_concept_link_one_target
		check (num_nonnulls(knowledge_item_id, email_template_key, document_template_key) = 1),
	constraint knowledge_concept_link_enforcement_target
		check (
			(enforcement <> 'mandatory_read' or knowledge_item_id is not null)
			and (enforcement <> 'mandatory_template' or knowledge_item_id is null)
		),
	constraint knowledge_concept_link_unique
		unique nulls not distinct (concept, knowledge_item_id, email_template_key, document_template_key)
);
create index knowledge_concept_link_concept on knowledge_concept_link (concept);
create index knowledge_concept_link_knowledge_item
	on knowledge_concept_link (knowledge_item_id) where knowledge_item_id is not null;
create index knowledge_concept_link_email_template
	on knowledge_concept_link (email_template_key) where email_template_key is not null;
create index knowledge_concept_link_document_template
	on knowledge_concept_link (document_template_key) where document_template_key is not null;

do $$
declare
	tbl regclass := 'knowledge_concept_link'::regclass;
	keys text;
begin
	execute format('alter table %1$s
		add changed_by_user_id uuid references app_user,
		add changed_by_job text references job,
		add changed_for_user_id uuid references app_user,
		add changed_at timestamptz not null,
		add constraint %2$I check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
			and (changed_by_job is not null or changed_for_user_id is null));
		create trigger stamp_change before insert or update on %1$s
			for each row execute function stamp_change()', tbl, (select relname from pg_class where oid = tbl) || '_changed_by_a_user_or_a_job');
	select string_agg(quote_literal(a.attname), ', ' order by k.pos) into keys
	from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, pos)
	join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
	where i.indrelid = tbl and i.indisprimary;
	execute format('create trigger record_change after insert or update or delete on %s
		for each row execute function record_change(%s)', tbl, keys);
	execute format('alter table %1$s enable row level security; alter table %1$s force row level security;
		create policy knowledge_owner on %1$s to %2$I using (true)', tbl, current_user);
end $$;

create policy knowledge_partner_access on knowledge_concept_link for select to engine, engine_reader using (
	knowledge_partner() is not null
	and (knowledge_item_id is null or exists (select from knowledge_item i where i.id = knowledge_item_id))
);
revoke all on knowledge_concept_link from public;
grant select on knowledge_concept_link to engine, engine_reader;

-- Doc multi-model continuity. Keep in step with schema/add-doc-continuity.sql.
create function valid_doc_working_state(snapshot jsonb) returns boolean
language plpgsql immutable strict set search_path = pg_catalog as $$
declare
	uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
	slug_pattern constant text := '^[a-z][a-z0-9_-]{0,62}$';
	positive_integer constant jsonpath := 'strict $ ? (@.type() == "number" && @ >= 1 && @ <= 2147483647 && @ == @.floor())';
	group_name text;
	group_limit integer;
	entry jsonb;
	choice jsonb;
begin
	if jsonb_typeof(snapshot) <> 'object' then return false; end if;
	if (snapshot -> 'version' = '1'::jsonb
		and snapshot - array['version', 'active_entities', 'hypotheses', 'verified_refs', 'pending_decisions'] = '{}'::jsonb
	) is not true then return false; end if;

	for group_name, group_limit in values
		('active_entities', 8), ('hypotheses', 8), ('verified_refs', 16), ('pending_decisions', 8)
	loop
		if jsonb_typeof(snapshot -> group_name) is distinct from 'array' then return false; end if;
		if jsonb_array_length(snapshot -> group_name) > group_limit then return false; end if;
	end loop;

	if (select count(*) from jsonb_array_elements(snapshot -> 'verified_refs') as ref
		where ref ->> 'kind' = 'knowledge') > 6 then return false; end if;

	foreach group_name in array array['active_entities', 'hypotheses', 'verified_refs'] loop
		for entry in select value from jsonb_array_elements(snapshot -> group_name) loop
			if jsonb_typeof(entry) <> 'object' then return false; end if;
			if (jsonb_typeof(entry -> 'id') = 'string' and entry ->> 'id' collate "C" ~ uuid_pattern
				and jsonb_path_exists(entry -> 'last_position', positive_integer)
				and case group_name
					when 'active_entities' then entry ->> 'kind' in ('party', 'deal')
					when 'hypotheses' then entry ->> 'kind' in ('party', 'deal', 'offer')
					else entry ->> 'kind' in ('party', 'deal', 'offer', 'activity_link', 'email', 'knowledge')
				end
			) is not true then return false; end if;

			if group_name = 'verified_refs' then
				if jsonb_typeof(entry -> 'revision') is distinct from 'object' then return false; end if;
				if (case when entry ->> 'kind' = 'knowledge' then
					(entry -> 'revision') - 'version' = '{}'::jsonb
					and jsonb_path_exists(entry #> '{revision,version}', positive_integer)
				else
					(entry -> 'revision') - 'change_sha256' = '{}'::jsonb
					and jsonb_typeof(entry #> '{revision,change_sha256}') = 'string'
					and entry #>> '{revision,change_sha256}' collate "C" ~ '^[0-9a-f]{64}$'
				end) is not true then return false; end if;
				entry := entry - 'revision';
			end if;
			if entry - array['kind', 'id', 'last_position'] <> '{}'::jsonb then return false; end if;
		end loop;
	end loop;

	for entry in select value from jsonb_array_elements(snapshot -> 'pending_decisions') loop
		if jsonb_typeof(entry) <> 'object' then return false; end if;
		if (entry - array['kind', 'key', 'resolved_choices', 'slot_keys'] = '{}'::jsonb
			and jsonb_typeof(entry -> 'key') = 'string'
			and case entry ->> 'kind'
				when 'template' then entry ->> 'key' collate "C" ~ '^[a-z][a-z0-9_]{0,62}$'
				when 'draft' then entry ->> 'key' collate "C" ~ uuid_pattern
				else false
			end
			and jsonb_typeof(entry -> 'resolved_choices') = 'array'
			and jsonb_typeof(entry -> 'slot_keys') = 'array'
		) is not true then return false; end if;
		if jsonb_array_length(entry -> 'resolved_choices') > 8
			or jsonb_array_length(entry -> 'slot_keys') > 8 then return false; end if;
		for choice in select value from jsonb_array_elements(entry -> 'resolved_choices') loop
			if jsonb_typeof(choice) <> 'object' then return false; end if;
			if (choice - array['key', 'value'] = '{}'::jsonb
				and jsonb_typeof(choice -> 'key') = 'string' and choice ->> 'key' collate "C" ~ slug_pattern
				and jsonb_typeof(choice -> 'value') = 'string' and choice ->> 'value' collate "C" ~ slug_pattern
				and not ((entry -> 'slot_keys') ? (choice ->> 'key'))
			) is not true then return false; end if;
		end loop;
		if exists (select from jsonb_array_elements(entry -> 'slot_keys') as slot
			where jsonb_typeof(slot) <> 'string' or slot #>> '{}' collate "C" !~ slug_pattern
		) then return false; end if;
	end loop;
	return true;
end $$;

revoke all on function valid_doc_working_state(jsonb) from public;
grant execute on function valid_doc_working_state(jsonb) to engine;

alter table doc_turn add column working_state jsonb;
alter table doc_turn
	add constraint doc_turn_working_state_bytes check (octet_length(convert_to(working_state::text, 'UTF8')) <= 2048),
	add constraint doc_turn_working_state_shape check (
		working_state is null or (state = 'answered' and valid_doc_working_state(working_state))
	);
grant update (working_state) on doc_turn to engine;
alter table doc_turn add column continuity_sources_complete boolean not null default false
	constraint doc_turn_continuity_sources_complete
	check (not continuity_sources_complete or (state = 'answered' and share_sources is not null));
grant update (continuity_sources_complete) on doc_turn to engine;
alter table doc_turn add column answered_at timestamptz;

create or replace function keep_doc_working_state() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
	raise check_violation using constraint = 'doc_turn_working_state_immutable',
		message = 'An answered Doc turn keeps its working state';
end;
$$;

revoke all on function keep_doc_working_state() from public;
create or replace trigger keep_doc_working_state before update of working_state on doc_turn
	for each row when (old.state = 'answered' and old.working_state is distinct from new.working_state)
	execute function keep_doc_working_state();


create type doc_native_provider as enum ('claude', 'codex');

create function valid_doc_observed_sources(sources jsonb) returns boolean
language sql immutable strict set search_path = pg_catalog
return case when jsonb_typeof(sources) = 'array' then (
	select count(*) = count(distinct ref)
		and coalesce(bool_and((case when jsonb_typeof(ref) = 'object' then
			ref - array['kind', 'id'] = '{}'::jsonb
			and jsonb_typeof(ref -> 'kind') = 'string'
			and ref ->> 'kind' collate "C" ~ '^[a-z][a-z0-9_]*$'
			and jsonb_typeof(ref -> 'id') = 'string'
			and ref ->> 'id' collate "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
		end) is true), true)
	from jsonb_array_elements(sources) as ref
) else false end;

revoke all on function valid_doc_observed_sources(jsonb) from public;
grant execute on function valid_doc_observed_sources(jsonb) to engine;

create table doc_provider_thread (
	conversation_id uuid not null,
	owner_user_id uuid not null,
	provider doc_native_provider not null,
	native_session_id text not null check (native_session_id ~ '\S'),
	last_synced_turn_id uuid not null,
	link_credential_hash text not null check (link_credential_hash collate "C" ~ '^[0-9a-f]{64}$'),
	prompt_boundary text not null check (prompt_boundary ~ '\S'),
	observed_sources jsonb not null check (valid_doc_observed_sources(observed_sources)),
	expires_at timestamptz not null,
	stale_reason text check (stale_reason is null),
	primary key (conversation_id, provider),
	constraint doc_provider_thread_conversation foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_provider_thread_cursor foreign key (last_synced_turn_id, owner_user_id, conversation_id)
		references doc_turn (id, owner_user_id, conversation_id) on delete cascade
);

alter table doc_provider_thread enable row level security;
create policy doc_provider_thread_owner on doc_provider_thread to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_provider_thread from public, engine_reader;
grant select, insert, delete on doc_provider_thread to engine;
grant update (native_session_id, last_synced_turn_id, link_credential_hash, prompt_boundary, observed_sources, expires_at)
	on doc_provider_thread to engine;

-- Morning summary (G15). Keep this section in step with add-morning-digest.sql.
insert into job (slug, label) values ('morning_digest', 'Morning summary')
on conflict (slug) do nothing;

create table if not exists morning_digest_preference (
	user_id uuid primary key references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	enabled boolean not null default false,
	delivery_time time not null default time '07:30'
		constraint morning_digest_delivery_time_morning check (delivery_time < time '12:00'),
	effective_from timestamptz,
	revision integer not null default 1 check (revision >= 1),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table morning_digest_preference enable row level security;
drop policy if exists morning_digest_preference_read on morning_digest_preference;
create policy morning_digest_preference_read on morning_digest_preference for select to engine using (
	current_setting('engine.job', true) = 'morning_digest'
	or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);
drop policy if exists morning_digest_preference_reader on morning_digest_preference;
create policy morning_digest_preference_reader on morning_digest_preference for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
drop policy if exists morning_digest_preference_insert on morning_digest_preference;
create policy morning_digest_preference_insert on morning_digest_preference for insert to engine with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists morning_digest_preference_update on morning_digest_preference;
create policy morning_digest_preference_update on morning_digest_preference for update to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
) with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);

revoke all on morning_digest_preference from public, engine_reader;
grant select on morning_digest_preference to engine, engine_reader;
grant insert (
	user_id, enabled, delivery_time, effective_from
) on morning_digest_preference to engine;
grant update (
	enabled, delivery_time, effective_from, revision
) on morning_digest_preference to engine;

create table if not exists morning_digest_delivery (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	user_id uuid not null references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	summary_on date not null,
	scheduled_for timestamptz not null,
	dedupe_key text not null unique check (dedupe_key ~ '\S'),
	push_state text not null default 'pending'
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled')),
	push_reserved_at timestamptz,
	push_delivered_at timestamptz,
	push_attempt_count integer not null default 0 check (push_attempt_count >= 0),
	push_payload jsonb,
	push_error text check (push_error is null or push_error ~ '\S'),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint morning_digest_delivery_day unique (user_id, summary_on),
	constraint morning_digest_delivery_push_reserved check (
		(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
		or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
		or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
	),
	constraint morning_digest_delivery_push_delivered check (
		(push_state = 'delivered') = (push_delivered_at is not null)
	)
);

create index if not exists morning_digest_delivery_pending
	on morning_digest_delivery (summary_on, scheduled_for, id)
	where push_state in ('pending', 'retry_ready', 'reserved');

alter table morning_digest_delivery enable row level security;
drop policy if exists morning_digest_delivery_job on morning_digest_delivery;
create policy morning_digest_delivery_job on morning_digest_delivery to engine using (
	current_setting('engine.job', true) = 'morning_digest'
) with check (
	current_setting('engine.job', true) = 'morning_digest'
);
drop policy if exists morning_digest_delivery_reader on morning_digest_delivery;
create policy morning_digest_delivery_reader on morning_digest_delivery for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);

revoke all on morning_digest_delivery from public, engine_reader;
grant select on morning_digest_delivery to engine, engine_reader;
grant insert (
	user_id, summary_on, scheduled_for, dedupe_key
) on morning_digest_delivery to engine;
grant update (
	push_state, push_reserved_at, push_delivered_at, push_attempt_count, push_payload, push_error
) on morning_digest_delivery to engine;

create or replace function doc_share_visible_turns_v2(history jsonb, recipient uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, next, pg_temp as $$
declare
	previous_actor text := coalesce(current_setting('engine.user_id', true), '');
	previous_job text := coalesce(current_setting('engine.job', true), '');
	visible jsonb;
begin
	perform set_config('engine.user_id', coalesce(recipient::text, ''), true);
	perform set_config('engine.job', '', true);
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb) into visible
	from (
		select turn, position, bool_and(
			case when jsonb_typeof(turn -> 'evidence') = 'array' then not exists (
				select from jsonb_array_elements(turn -> 'evidence') evidence
				cross join lateral (
					select evidence ->> 'kind' as kind,
						case when pg_input_is_valid(evidence ->> 'id', 'uuid')
							then (evidence ->> 'id')::uuid end as id
				) ref
				where not case kind
					when 'deal' then exists (select from deal where deal.id = ref.id)
					when 'party' then exists (select from party where party.id = ref.id)
						or exists (select from merged_party m join party p on p.id = m.survivor_id where m.id = ref.id)
					when 'offer' then exists (
						select from offer o join deal d on d.id = o.deal_id where o.id = ref.id
					)
					when 'activity_link' then exists (
						select from activity a join activity_about link on link.activity_id = a.id
						where a.id = ref.id and (a.kind <> 'email' or exists (
							select from email_mailbox m where m.activity_id = a.id and m.user_id = recipient
						))
					)
					when 'document' then exists (
						select from document d where d.id = ref.id
							and knowledge_source_accessible_to(recipient, null, d.id, d.deal_id)
					)
					when 'vendor' then exists (
						select from party_role r join party p on p.id = r.party_id
						where r.party_id = ref.id and r.role in ('vendor', 'corporate_vendor')
					)
					when 'reply_draft' then exists (
						select from reply_draft r where r.id = ref.id and r.owner_user_id = recipient
							and r.status = 'pending' and exists (
								select from email_mailbox m where m.activity_id = r.email_activity_id and m.user_id = recipient
							)
					)
					when 'doc_email_draft' then exists (
						select from doc_email_draft d where d.id = ref.id and d.owner_user_id = recipient
							and case d.target_kind
								when 'deal' then exists (select from deal where deal.id = d.target_id)
								else exists (select from party where party.id = d.target_id)
							end
					)
					when 'client' then exists (
						select from client c join party p on p.id = c.party_id where c.party_id = ref.id
					)
					when 'lead' then exists (
						select from party_role r join party p on p.id = r.party_id
						where r.party_id = ref.id and r.role = 'lead'
						and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						join party p on p.id = pc.person_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					when 'knowledge' then exists (
						select from knowledge_item i
						join knowledge_revision r on r.item_id = i.id
						where i.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and (
								not (evidence ? 'version')
								or (
									pg_input_is_valid(evidence ->> 'version', 'integer')
									and r.version = (evidence ->> 'version')::integer
								)
							)
							and exists (
								select from knowledge_source s
								where (s.item_id, s.version) = (r.item_id, r.version)
									and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
							)
					)
					when 'knowledge_source' then exists (
						select from knowledge_source s
						join knowledge_item i on i.id = s.item_id
						join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version)
						where s.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
	perform set_config('engine.user_id', previous_actor, true);
	perform set_config('engine.job', previous_job, true);
	return visible;
end $$;

revoke all on function doc_share_visible_turns_v2(jsonb, uuid) from public;
grant execute on function doc_share_visible_turns_v2(jsonb, uuid) to engine;

-- The lock owner can bypass RLS, so a separate role with engine's grants checks the evidence.
do $$
declare
	schema_name name := current_schema();
begin
	begin
		create role engine_doc_share nologin;
		grant engine to engine_doc_share with inherit true, set false;
	exception when duplicate_object or unique_violation then null;
	end;
	if not pg_has_role('engine_doc_share', 'engine', 'USAGE')
		or pg_has_role('engine', 'engine_doc_share', 'MEMBER')
		or pg_has_role('engine_reader', 'engine_doc_share', 'MEMBER')
		or exists (select from pg_roles where rolname = 'engine_doc_share'
			and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
		or exists (select from pg_auth_members where member = 'engine_doc_share'::regrole
			and roleid <> 'engine'::regrole)
	then
		raise exception 'role engine_doc_share holds rights beyond its grants';
	end if;
	if not pg_has_role(current_user, 'engine_doc_share', 'SET')
		or not pg_has_role(current_user, 'engine_doc_share', 'USAGE')
	then
		execute format('grant engine_doc_share to %I with inherit true, set true', current_user);
	end if;
	execute format('grant create on schema %I to engine_doc_share', schema_name);
	alter function doc_share_visible_turns_v2(jsonb, uuid) owner to engine_doc_share;
	execute format('revoke create on schema %I from engine_doc_share', schema_name);
	execute format('grant execute on function doc_share_visible_turns_v2(jsonb, uuid) to %I', current_user);
end $$;

-- Hold the active share through continuation creation so revoke and continue have one order.
create or replace function read_doc_chat_share_v2(wanted_share uuid)
returns table (turns jsonb, withheld_turn_count integer)
language sql security definer set search_path = pg_catalog, next, pg_temp as $$
	with active as materialized (
		select approved_history, s.withheld_turn_count
		from doc_chat_share s
		where s.id = wanted_share and s.revoked_at is null
			and s.recipient_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and nullif(current_setting('engine.job', true), '') is null
		for share
	), projected as materialized (
		select doc_share_visible_turns_v2(approved_history, nullif(current_setting('engine.user_id', true), '')::uuid) as visible,
			active.withheld_turn_count + jsonb_array_length(approved_history) as total
		from active
	)
	select visible, total - jsonb_array_length(visible) from projected;
$$;

revoke all on function read_doc_chat_share_v2(uuid) from public;
grant execute on function read_doc_chat_share_v2(uuid) to engine;

-- Partner Attention OS. Keep this section in step with add-attention-os.sql.
alter table proposal
	add column if not exists ball_user_id uuid references app_user,
	add column if not exists routing_revision bigint not null default 0 check (routing_revision >= 0),
	add column if not exists ball_is_account_partner boolean generated always as (true) stored;
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'proposal'::regclass and conname = 'proposal_ball_partner') then
		alter table proposal add constraint proposal_ball_partner
			foreign key (ball_user_id, ball_is_account_partner) references app_user (id, is_account_partner);
	end if;
end $$;

create or replace function proposal_partner_can_route(p proposal, partner_id uuid) returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select exists (select from app_user where id = partner_id and is_account_partner)
		and case
		when p.kind = 'email_lead' then exists (
			select from candidate c left join email e on e.message_id = c.source_row->>'message_id'
			where c.id = p.candidate_id and (p.status <> 'pending' or c.status = 'unreviewed') and c.source = 'outlook-intake'
				and c.changed_for_user_id = partner_id
				and (e.activity_id is null or exists (
					select from email_mailbox m where (m.activity_id, m.user_id) = (e.activity_id, partner_id))))
		when p.activity_kind = 'email' then
			exists (select from email_mailbox m where (m.activity_id, m.user_id) = (p.activity_id, partner_id))
			or (p.proposed_by_job = 'old_system' and p.changed_for_user_id = partner_id
				and not exists (select from email_mailbox where activity_id = p.activity_id)
				and not exists (select from change where table_name = 'email_mailbox' and action = 'delete'
					and record @> jsonb_build_object('activity_id', p.activity_id)))
		when p.activity_kind = 'meeting' then coalesce(p.changed_for_user_id = partner_id, false) or exists (
			select from activity a where a.id = p.activity_id and partner_id in (a.changed_by_user_id, a.changed_for_user_id))
		else true end
		and (p.kind <> 'next_step_done' or p.status <> 'pending' or exists (
			select from next_step s where s.id = p.next_step_id and s.status = 'open' and s.owner_party_id = partner_id));
$$;

create or replace function attention_proposal_holder(p proposal) returns uuid
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select u.id
	from app_user u
	left join deal d on d.id = p.deal_id
	left join activity a on a.id = p.activity_id and a.kind = 'call'
	left join lateral (
		select array_agg(distinct pe.party_id) as partners
		from email_recipient r join party_email pe on pe.address = r.address
		join app_user addressed on addressed.id = pe.party_id and addressed.is_account_partner
		where p.deal_id is null and r.activity_id = p.activity_id and r.kind = 'to'
	) addressed on true
	where p.status = 'pending' and u.is_account_partner and proposal_partner_can_route(p, u.id)
	order by (u.id = p.ball_user_id) desc nulls last,
		(u.id = case when p.kind = 'next_step' then p.owner_party_id end) desc nulls last,
		(u.id = case when a.id is not null then coalesce(a.call_owner_user_id,
			case when p.proposed_by_job = 'old_system' then p.changed_for_user_id end) end) desc nulls last,
		(u.id = d.owner_user_id) desc nulls last,
		(cardinality(addressed.partners) = 1 and u.id = addressed.partners[1]) desc nulls last,
		u.id
	limit 1;
$$;

-- The read role can only request routes scoped to its own signed-in partner.
-- Set-based form of proposal_partner_can_route(p, knowledge_partner()) and proposal_partner_can_route(p, p.ball_user_id):
-- each source lists the partners it routes to once, and a proposal needs both the signed-in partner and its holder there.
create or replace function attention_proposal_routes()
returns table (proposal_id uuid, deal_id uuid, ball_user_id uuid, routing_revision bigint)
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with pending as (
		select p.*, k.id as partner_id
		from app_user k
		join proposal p on p.status = 'pending'
		join app_user holder on holder.id = p.ball_user_id and holder.is_account_partner
		where k.id = knowledge_partner()
	), routable (proposal_id, user_id) as (
		select p.id, c.changed_for_user_id
		from pending p
		join candidate c on c.id = p.candidate_id
		left join email e on e.message_id = c.source_row->>'message_id'
		where c.status = 'unreviewed' and c.source = 'outlook-intake'
			and (e.activity_id is null or exists (
				select from email_mailbox m where (m.activity_id, m.user_id) = (e.activity_id, c.changed_for_user_id)))
		union all
		select p.id, m.user_id
		from pending p
		join email_mailbox m on m.activity_id = p.activity_id
		where p.activity_kind = 'email'
		union all
		select p.id, p.changed_for_user_id
		from pending p
		where p.activity_kind = 'email' and p.proposed_by_job = 'old_system'
			and p.changed_for_user_id is not null
			and not exists (select from email_mailbox where activity_id = p.activity_id)
			and not exists (select from change where table_name = 'email_mailbox' and action = 'delete'
				and record @> jsonb_build_object('activity_id', p.activity_id))
		union all
		select p.id, u.id
		from pending p
		left join activity a on a.id = p.activity_id
		cross join lateral (values (p.changed_for_user_id), (a.changed_by_user_id), (a.changed_for_user_id)) u (id)
		where p.activity_kind = 'meeting'
		union all
		select p.id, u.id
		from pending p
		cross join lateral (values (p.partner_id), (p.ball_user_id)) u (id)
		where p.kind <> 'email_lead' and p.activity_kind is distinct from 'email' and p.activity_kind is distinct from 'meeting'
	)
	select p.id, p.deal_id, p.ball_user_id, p.routing_revision
	from pending p
	where (p.id, p.partner_id) in (select * from routable) and (p.id, p.ball_user_id) in (select * from routable)
		and (p.kind <> 'next_step_done' or exists (
			select from next_step s
			where s.id = p.next_step_id and s.status = 'open' and s.owner_party_id = p.partner_id and s.owner_party_id = p.ball_user_id));
$$;

create or replace function keep_attention_proposal_route() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid;
begin
	if tg_op = 'INSERT' then
		new.ball_user_id := attention_proposal_holder(new);
		new.routing_revision := 0;
	elsif new.ball_user_id is distinct from old.ball_user_id then
		actor := knowledge_partner();
		if old.status <> 'pending' or new.status <> 'pending' then
			raise check_violation using constraint = 'proposal_handoff';
		end if;
		if pg_trigger_depth() > 1 and new.ball_user_id is not distinct from attention_proposal_holder(old) then
			-- A mailbox change reroutes the proposal without taking ownership of its source.
			new.changed_by_user_id := old.changed_by_user_id;
			new.changed_by_job := old.changed_by_job;
			new.changed_for_user_id := old.changed_for_user_id;
			new.changed_at := old.changed_at;
		elsif (actor is not null and actor = old.ball_user_id and proposal_partner_can_route(old, actor)
			and new.ball_user_id is distinct from actor and proposal_partner_can_route(old, new.ball_user_id)) is not true then
			raise check_violation using constraint = 'proposal_handoff';
		end if;
		new.routing_revision := old.routing_revision + 1;
	elsif new.routing_revision is distinct from old.routing_revision then
		raise check_violation using constraint = 'proposal_routing_revision_check';
	end if;
	return new;
end $$;

alter table partner_ask
	add column if not exists proposal_id uuid references proposal on delete cascade,
	drop constraint partner_ask_target,
	drop constraint partner_ask_source,
	drop constraint partner_ask_resolution,
	add constraint partner_ask_target check (
		(target_kind = 'deal' and deal_id is not null and party_id is null)
		or (target_kind in ('lead', 'vendor') and party_id is not null and deal_id is null)
		or (target_kind = 'proposal' and proposal_id is not null and deal_id is null and party_id is null)),
	add constraint partner_ask_source check (
		num_nonnulls(note_id, step_id, proposal_id) = 1 and (step_id is null) = (assignment_change_id is null)),
	add constraint partner_ask_resolution check (
		(result_step_id is null) = (result_step_change_id is null)
		and (
			(num_nonnulls(reply_id, result_step_id) = 0 and (resolved_at is null or proposal_id is not null))
			or (resolved_at is not null and first_read_at is not null and note_id is not null
				and num_nonnulls(reply_id, result_step_id) = 1)));
create index if not exists partner_ask_proposal on partner_ask (proposal_id) where proposal_id is not null;
create unique index if not exists partner_ask_one_open_proposal on partner_ask (proposal_id)
	where proposal_id is not null and resolved_at is null;

create or replace function keep_proposal_ask() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if (new.proposal_id, new.author_id, new.recipient_id, new.target_kind, new.deal_id, new.party_id)
				is distinct from (old.proposal_id, old.author_id, old.recipient_id, old.target_kind, old.deal_id, old.party_id)
			or (old.first_read_at is not null and new.first_read_at is distinct from old.first_read_at)
			or (old.resolved_at is not null and new.resolved_at is distinct from old.resolved_at) then
			raise check_violation using constraint = 'partner_ask_proposal_history';
		end if;
		return new;
	end if;

	perform from proposal p
	where p.id = new.proposal_id and p.status = 'pending' and p.ball_user_id = new.recipient_id
		and p.routing_revision > 0 and p.changed_by_user_id = new.author_id
		and proposal_partner_can_route(p, new.author_id) and proposal_partner_can_route(p, new.recipient_id)
		and case new.target_kind
			when 'deal' then p.deal_id = new.deal_id
			when 'lead' then p.party_id = new.party_id
			when 'vendor' then coalesce(p.party_id, p.filed_vendor_id) = new.party_id
			when 'proposal' then p.deal_id is null and p.party_id is null
			else false end
	for share;
	if not found or new.resolved_at is not null then
		raise check_violation using constraint = 'partner_ask_pending_proposal';
	end if;
	return new;
end $$;

create or replace function resolve_proposal_ask() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	update partner_ask set resolved_at = clock_timestamp()
	where proposal_id = new.id and resolved_at is null;
	return null;
end $$;

create or replace function require_handoff_ask() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (select from proposal p where p.id = new.id and p.status = 'pending'
			and p.routing_revision = new.routing_revision)
		and not exists (select from partner_ask
			where proposal_id = new.id and recipient_id = new.ball_user_id and resolved_at is null) then
		raise check_violation using constraint = 'proposal_handoff_requires_ask';
	end if;
	return null;
end $$;

create or replace trigger keep_proposal_ask before insert or update on partner_ask
	for each row when (new.proposal_id is not null) execute function keep_proposal_ask();
create or replace trigger resolve_proposal_ask after update of status, ball_user_id on proposal
	for each row when (old.status = 'pending'
		and (new.status <> 'pending' or new.ball_user_id is distinct from old.ball_user_id))
	execute function resolve_proposal_ask();

create or replace function can_read_proposal_ask(id uuid, resolved boolean) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from proposal p where p.id = can_read_proposal_ask.id
			and proposal_partner_can_route(p, knowledge_partner())
			and (resolved or (p.status = 'pending' and p.ball_user_id = knowledge_partner()))
	);
$$;

alter policy partner_ask_recipient on partner_ask using (
	recipient_id = knowledge_partner()
	and (proposal_id is null or can_read_proposal_ask(proposal_id, resolved_at is not null))
);

revoke execute on function proposal_partner_can_route(proposal, uuid), attention_proposal_holder(proposal),
	attention_proposal_routes(), can_read_proposal_ask(uuid, boolean), keep_attention_proposal_route(), keep_proposal_ask(), resolve_proposal_ask(), require_handoff_ask()
	from public;
grant execute on function proposal_partner_can_route(proposal, uuid), attention_proposal_holder(proposal) to engine;
grant execute on function attention_proposal_routes(), can_read_proposal_ask(uuid, boolean) to engine, engine_reader;
grant update (ball_user_id) on proposal to engine;
grant insert (proposal_id) on partner_ask to engine;

create or replace function valid_sweep_times(times time[]) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp as $$
	select coalesce(array_ndims(times) = 1 and array_lower(times, 1) = 1
		and cardinality(times) between 1 and 4, false)
		and not exists (
			select from generate_subscripts(times, 1) as i
			where times[i] is null or times[i] = time '24:00' or extract(second from times[i]) <> 0
				or times[i] <= times[i - 1]);
$$;

alter table user_preference add column if not exists sweep_times time[] not null
	default array[time '08:00', time '12:30', time '16:30'] check (valid_sweep_times(sweep_times));
grant update (sweep_times) on user_preference to engine;
alter table user_preference add column if not exists sweep_holds_enabled boolean not null default false;
grant update (sweep_holds_enabled) on user_preference to engine;

create or replace function attention_sweep_window(day date, wall_time time) returns timestamptz
language sql immutable strict set search_path = pg_catalog, pg_temp as $$
	select case
		when (instant - interval '1 hour') at time zone 'America/Chicago' = wall
			then instant - interval '1 hour'
		when instant at time zone 'America/Chicago' > wall
			then (date_trunc('hour', wall) + interval '1 hour') at time zone 'America/Chicago'
		else instant end
	from (select day + wall_time as wall) local_clock
	cross join lateral (select wall at time zone 'America/Chicago' as instant) utc_clock;
$$;
revoke execute on function valid_sweep_times(time[]), attention_sweep_window(date, time) from public;
grant execute on function valid_sweep_times(time[]), attention_sweep_window(date, time) to engine, engine_reader;

create or replace function next_attention_sweep(partner_id uuid, at timestamptz) returns timestamptz
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select min(window_at)
	from generate_series(0, 1) as days(offset_days)
	cross join lateral unnest(coalesce(
		(select sweep_times from user_preference where user_id = partner_id),
		array[time '08:00', time '12:30', time '16:30']
	)) as hours(wall_time)
	cross join lateral (
		select attention_sweep_window((at at time zone 'America/Chicago')::date + days.offset_days, hours.wall_time) as window_at
	) scheduled
	where window_at > at;
$$;
revoke execute on function next_attention_sweep(uuid, timestamptz) from public;
grant execute on function next_attention_sweep(uuid, timestamptz) to engine;

create table if not exists attention_release_assignment (
	recipient_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	source_kind text not null check (source_kind in ('proposal', 'reply_draft', 'home_update')),
	source_id uuid not null,
	tier smallint not null check (tier in (1, 2)),
	release_at timestamptz check (release_at is null or (isfinite(release_at) and source_kind <> 'home_update')),
	unseen_when_immediate boolean not null default false,
	primary key (recipient_id, source_kind, source_id),
	foreign key (recipient_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists attention_release_window on attention_release_assignment (recipient_id, release_at)
	where release_at is not null;
alter table attention_release_assignment enable row level security;
drop policy if exists attention_release_partner on attention_release_assignment;
create policy attention_release_partner on attention_release_assignment to engine, engine_reader
	using (recipient_id = knowledge_partner());
drop policy if exists attention_release_job on attention_release_assignment;
create policy attention_release_job on attention_release_assignment to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke all on attention_release_assignment from public, engine_reader;
grant select on attention_release_assignment to engine, engine_reader;
grant insert (recipient_id, source_kind, source_id, tier, release_at, unseen_when_immediate) on attention_release_assignment to engine;

create table if not exists attention_sweep_delivery (
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	window_at timestamptz not null check (isfinite(window_at)),
	reserved_at timestamptz not null check (isfinite(reserved_at) and reserved_at >= window_at),
	primary key (user_id, window_at),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);
alter table attention_sweep_delivery enable row level security;
drop policy if exists attention_sweep_job on attention_sweep_delivery;
create policy attention_sweep_job on attention_sweep_delivery to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke all on attention_sweep_delivery from public, engine_reader;
grant select on attention_sweep_delivery to engine;
grant insert (user_id, window_at, reserved_at) on attention_sweep_delivery to engine;

create table if not exists attention_interrupt_delivery (
	user_id uuid not null references app_user on delete cascade,
	source_kind text not null check (source_kind in ('partner_ask', 'doc_child_job', 'reply_draft')),
	source_id uuid not null,
	source_revision integer not null default 0 check (
		(source_kind = 'reply_draft' and source_revision > 0)
		or (source_kind <> 'reply_draft' and source_revision = 0)),
	reserved_at timestamptz not null,
	primary key (user_id, source_kind, source_id, source_revision)
);
alter table attention_interrupt_delivery enable row level security;
drop policy if exists attention_interrupt_owner on attention_interrupt_delivery;
create policy attention_interrupt_owner on attention_interrupt_delivery to engine
	using (user_id = knowledge_partner());
revoke all on attention_interrupt_delivery from public, engine_reader;
grant select, insert on attention_interrupt_delivery to engine;

alter table doc_skill_push_event
	add column if not exists sweep_window_at timestamptz,
	add column if not exists sweep_deliver_after timestamptz,
	add column if not exists sweep_exempt boolean not null default true,
	alter column sweep_exempt set default false,
	drop constraint if exists doc_skill_push_event_sweep_window,
	add constraint doc_skill_push_event_sweep_window check (
		(sweep_window_at is null and sweep_deliver_after is null)
		or (not sweep_exempt and sweep_window_at is not null and sweep_deliver_after is not null
			and isfinite(sweep_window_at) and isfinite(sweep_deliver_after) and sweep_deliver_after >= sweep_window_at));
create index if not exists doc_skill_push_event_sweep_pending on doc_skill_push_event (user_id, sweep_window_at, sweep_deliver_after)
	where sweep_window_at is not null and reserved_at is null;
drop policy if exists doc_skill_push_event_sweep_job on doc_skill_push_event;
create policy doc_skill_push_event_sweep_job on doc_skill_push_event to engine
	using (current_setting('engine.job', true) = 'morning_digest');
revoke insert on doc_skill_push_event from engine;
grant insert (user_id, event_key, reserved_at) on doc_skill_push_event to engine;
grant update (sweep_window_at, sweep_deliver_after, sweep_exempt) on doc_skill_push_event to engine;

create or replace function keep_doc_push_sweep_window() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if (old.sweep_exempt or old.sweep_window_at is not null or old.reserved_at is not null)
		and (new.sweep_window_at, new.sweep_deliver_after, new.sweep_exempt)
			is distinct from (old.sweep_window_at, old.sweep_deliver_after, old.sweep_exempt) then
		raise check_violation using constraint = 'doc_skill_push_event_sweep_window';
	end if;
	if new.sweep_window_at is not null and new.reserved_at is distinct from old.reserved_at
		and (old.reserved_at is not null or new.reserved_at < new.sweep_deliver_after
			or (current_setting('engine.job', true) is distinct from 'morning_digest'
				and next.knowledge_partner() is distinct from new.user_id)) then
		raise check_violation using constraint = 'doc_skill_push_event_sweep_reservation';
	end if;
	return new;
end $$;
revoke execute on function keep_doc_push_sweep_window() from public;
create or replace trigger keep_doc_push_sweep_window before update on doc_skill_push_event
	for each row execute function keep_doc_push_sweep_window();

alter table morning_digest_delivery
	add column if not exists sweep_window_at timestamptz,
	drop constraint morning_digest_delivery_push_state_check,
	drop constraint morning_digest_delivery_push_reserved,
	drop constraint if exists morning_digest_delivery_sweep,
	add constraint morning_digest_delivery_sweep foreign key (user_id, sweep_window_at) references attention_sweep_delivery,
	add constraint morning_digest_delivery_push_state_check
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled', 'combined')),
	add constraint morning_digest_delivery_push_reserved check (
		(sweep_window_at is null and (
			(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
			or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
			or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
		)) or (push_state = 'combined' and sweep_window_at is not null
			and push_reserved_at is not null and push_reserved_at >= sweep_window_at));
create unique index if not exists morning_digest_one_per_sweep on morning_digest_delivery (user_id, sweep_window_at)
	where sweep_window_at is not null;

create or replace function keep_morning_digest_sweep() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if (old.sweep_window_at is not null and (new.sweep_window_at, new.push_reserved_at)
			is distinct from (old.sweep_window_at, old.push_reserved_at))
		or (new.sweep_window_at is not null and old.sweep_window_at is null
			and old.push_state not in ('pending', 'retry_ready')) then
		raise check_violation using constraint = 'morning_digest_delivery_sweep';
	end if;
	return new;
end $$;
revoke execute on function keep_morning_digest_sweep() from public;
create or replace trigger keep_morning_digest_sweep before update on morning_digest_delivery
	for each row execute function keep_morning_digest_sweep();
grant update (sweep_window_at) on morning_digest_delivery to engine;

create or replace function reserve_attention_sweep(recipient uuid, window_at timestamptz, attempt_at timestamptz,
	summary_id uuid default null) returns boolean
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if summary_id is not null then
		perform from morning_digest_delivery
		where id = summary_id and user_id = recipient and push_state in ('pending', 'retry_ready')
			and summary_on = (attempt_at at time zone 'America/Chicago')::date
			and (attempt_at at time zone 'America/Chicago')::time < time '12:00'
		for update;
		if not found then return false; end if;
	end if;
	insert into attention_sweep_delivery (user_id, window_at, reserved_at)
	values (recipient, window_at, attempt_at) on conflict do nothing;
	if not found then return false; end if;
	if summary_id is not null then
		update morning_digest_delivery
		set push_state = 'combined', sweep_window_at = reserve_attention_sweep.window_at,
			push_reserved_at = attempt_at, push_error = null
		where id = summary_id;
	end if;
	return true;
end $$;
revoke execute on function reserve_attention_sweep(uuid, timestamptz, timestamptz, uuid) from public;
grant execute on function reserve_attention_sweep(uuid, timestamptz, timestamptz, uuid) to engine;

create table if not exists record_visit_snapshot (
	token text primary key check (token collate "C" ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	native_change_ids bigint[] not null check (case
		when cardinality(native_change_ids) = 0 then true
		when array_ndims(native_change_ids) = 1 and array_lower(native_change_ids, 1) = 1
			then array_position(native_change_ids, null) is null and 0 < all (native_change_ids)
		else false end),
	imported_keys uuid[] not null check (case
		when cardinality(imported_keys) = 0 then true
		when array_ndims(imported_keys) = 1 and array_lower(imported_keys, 1) = 1
			then array_position(imported_keys, null) is null
		else false end),
	snapshot_change_id bigint not null check (snapshot_change_id >= 0),
	is_baseline boolean not null,
	created_at timestamptz not null default statement_timestamp(),
	expires_at timestamptz not null default (statement_timestamp() + interval '24 hours'),
	constraint record_visit_snapshot_lifetime check (
		isfinite(created_at) and isfinite(expires_at) and expires_at - created_at = interval '24 hours'),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists record_visit_snapshot_expiry on record_visit_snapshot (user_id, expires_at);
create index if not exists record_visit_snapshot_global_expiry on record_visit_snapshot (expires_at);
alter table record_visit_snapshot enable row level security;
drop policy if exists record_visit_snapshot_read on record_visit_snapshot;
create policy record_visit_snapshot_read on record_visit_snapshot for select to engine
	using (user_id = knowledge_partner() and expires_at > statement_timestamp());
drop policy if exists record_visit_snapshot_create on record_visit_snapshot;
create policy record_visit_snapshot_create on record_visit_snapshot for insert to engine
	with check (user_id = knowledge_partner() and expires_at > statement_timestamp());
revoke all on record_visit_snapshot from public, engine_reader;
grant select on record_visit_snapshot to engine;
grant insert (token, user_id, record_kind, record_id, native_change_ids, imported_keys,
	snapshot_change_id, is_baseline) on record_visit_snapshot to engine;

create or replace function prune_record_visit_snapshots() returns integer
language sql volatile security definer set search_path = pg_catalog, next, pg_temp as $$
	with expired as (
		select token from record_visit_snapshot
		where expires_at <= statement_timestamp()
			and (user_id = knowledge_partner() or current_setting('engine.job', true) = 'morning_digest')
		order by expires_at limit 256 for update skip locked
	), removed as (
		delete from record_visit_snapshot s using expired e where s.token = e.token returning 1
	)
	select count(*)::integer from removed;
$$;
revoke execute on function prune_record_visit_snapshots() from public;
grant execute on function prune_record_visit_snapshots() to engine;

create or replace function protect_knowledge_history() returns void
language sql as $$
create or replace view next_partner.change with (security_barrier = true) as
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what'
			when c.table_name = 'proposal' then c.old_value - array['ball_user_id', 'routing_revision', 'ball_is_account_partner']
			else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what'
			when c.table_name = 'proposal' then c.new_value - array['ball_user_id', 'routing_revision', 'ball_is_account_partner']
			else c.new_value end as new_value,
		c.merge_of, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id, c.changed_at
	from change c
	where case
	when c.table_name = 'lead_stage_move' then exists (
		select from lead_stage_move m left join next_partner.activity a on a.id = m.activity_id
		where m.id = (c.record ->> 'id')::uuid and (m.activity_id is null or a.id is not null))
	when c.table_name = 'home_update' then exists (
		select from next_partner.home_update u where u.id = (c.record ->> 'id')::uuid)
	when c.table_name = 'home_mark' and c.record ->> 'item_kind' in ('knowledge_revision', 'town_confirmation')
		then c.record ->> 'user_id' = current_setting('engine.user_id', true)
			and nullif(current_setting('engine.job', true), '') is null
	else c.table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override') end;
$$;

do $$ begin
	execute format('alter function protect_knowledge_history() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function protect_knowledge_history() from public;
select protect_knowledge_history();

do $$ begin
	if not exists (
		select from pg_trigger where tgrelid = 'proposal'::regclass and tgname = 'zz_keep_attention_proposal_route'
	) then
		-- Routing existing rows must keep their original proposal stamps and audit history.
		alter table proposal disable trigger stamp_change;
		alter table proposal disable trigger record_change;
		update proposal p set ball_user_id = attention_proposal_holder(p) where p.status = 'pending';
		alter table proposal enable trigger record_change;
		alter table proposal enable trigger stamp_change;

		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		select ball_user_id, 'proposal', id, 2, null::timestamptz
		from proposal where status = 'pending' and ball_user_id is not null and kind <> 'workflow_step'
		union all
		select r.owner_user_id, 'reply_draft', r.id, 2, null
		from reply_draft r join app_user u on u.id = r.owner_user_id
		where u.is_account_partner and r.status in ('pending', 'approved', 'failed')
			and (r.status <> 'pending' or exists (
				select from email_mailbox m where m.activity_id = r.email_activity_id))
		on conflict do nothing;
	end if;
end $$;

drop trigger if exists require_handoff_ask on proposal;
create constraint trigger require_handoff_ask after update on proposal deferrable initially deferred
	for each row when (old.ball_user_id is distinct from new.ball_user_id and pg_trigger_depth() = 0)
	execute function require_handoff_ask();

create or replace trigger zz_keep_attention_proposal_route before insert or update of ball_user_id, routing_revision on proposal
	for each row execute function keep_attention_proposal_route();

create or replace function reconcile_proposal_release() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	sweep_holds boolean;
begin
	perform pg_advisory_xact_lock(hashtextextended('user_preference:' || new.ball_user_id, 0));
	select coalesce((select sweep_holds_enabled from user_preference where user_id = new.ball_user_id), false)
		into sweep_holds;
	insert into attention_release_assignment (
		recipient_id, source_kind, source_id, tier, release_at, unseen_when_immediate
	)
	values (
		new.ball_user_id,
		'proposal',
		new.id,
		2,
		case when sweep_holds then next_attention_sweep(new.ball_user_id, statement_timestamp()) else null end,
		not sweep_holds
	)
	on conflict do nothing;
	return null;
end $$;

-- Old Worker mailbox changes keep work released during pre-apply.
create or replace trigger reconcile_proposal_release after update of ball_user_id on proposal
	for each row when (old.ball_user_id is distinct from new.ball_user_id
		and new.ball_user_id is not null and new.kind <> 'workflow_step'
		and current_setting('engine.attention_sweep_holds', true) = 'on')
	execute function reconcile_proposal_release();

create or replace function reconcile_mailbox_proposals() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	source_id uuid := coalesce(new.activity_id, old.activity_id);
	message text;
begin
	select coalesce(message_id, activity_id::text) into message from email where activity_id = source_id;
	if message is null then return null; end if;
	perform pg_advisory_xact_lock(hashtextextended('email ' || message, 0));
	update proposal p set ball_user_id = attention_proposal_holder(p)
	where p.status = 'pending'
		and (p.activity_id = source_id or (p.kind = 'email_lead' and exists (
			select from candidate c where c.id = p.candidate_id and c.source_row->>'message_id' = message)))
		and p.ball_user_id is distinct from attention_proposal_holder(p);
	return null;
end $$;

create or replace trigger zz_reconcile_mailbox_proposals after insert or delete on email_mailbox
	for each row execute function reconcile_mailbox_proposals();

revoke execute on function reconcile_proposal_release(), reconcile_mailbox_proposals() from public;

create or replace function settle_filing_proposals() returns trigger
language plpgsql as $$
begin
	if current_setting('engine.attention_holder_settlement', true) = 'selected_only' then return null; end if;
	update proposal p set status = 'superseded'
	where activity_id = new.activity_id and status = 'pending' and kind in ('file_to_deal', 'possible_new_deal')
		and (current_setting('engine.attention_holder_settlement', true) is distinct from 'on' or p.ball_user_id = knowledge_partner()
			and proposal_partner_can_route(p, knowledge_partner()));
	return null;
end $$;

-- Exact ontology pins. add-ontology.sql attaches the membership foreign key.
create table if not exists doc_ontology_revision (
	turn_id uuid not null references doc_turn on delete cascade,
	release_key text not null,
	kind text not null check (kind in ('concept', 'relationship', 'metric')),
	key text not null,
	version integer not null,
	access_binding jsonb not null check (jsonb_typeof(access_binding) = 'array'),
	primary key (turn_id, release_key, kind, key, version)
);
alter table doc_ontology_revision enable row level security;
drop policy if exists doc_ontology_owner on doc_ontology_revision;
create policy doc_ontology_owner on doc_ontology_revision to engine using (
	exists (select from doc_turn t where t.id = turn_id and t.state = 'answered')
);
grant select, insert on doc_ontology_revision to engine;

create table ad (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	created_by_user_id uuid not null references app_user,
	post_id uuid not null,
	post_platform text not null default 'facebook' check (post_platform = 'facebook'),
	name text not null check (name ~ '\S' and length(name) <= 80),
	status text not null default 'draft'
		check (status in ('draft', 'approved', 'launching', 'live', 'paused', 'stopped', 'ended', 'failed', 'discarded')),
	reason text check (reason ~ '\S'),
	launch_claimed_at timestamptz,
	launch_claimed_until timestamptz,
	final_at timestamptz,
	constraint ad_promotes_facebook_post foreign key (post_id, post_platform) references post (id, platform),
	constraint ad_stopped_or_failed_says_why check ((status in ('stopped', 'failed')) = (reason is not null)),
	constraint ad_final_at check ((status in ('stopped', 'ended', 'failed', 'discarded')) = (final_at is not null)),
	unique (id, post_id)
);

create table ad_version (
	ad_id uuid not null,
	version smallint not null check (version >= 1),
	previous_version smallint generated always as (nullif(version - 1, 0)) stored,
	created_at timestamptz not null default now(),
	created_by_user_id uuid not null references app_user,
	post_id uuid not null,
	text_version smallint not null,
	headline text not null check (headline ~ '^\S(.*\S)?$' and length(headline) <= 40),
	call_to_action text not null check (call_to_action in ('LEARN_MORE', 'CONTACT_US', 'SIGN_UP')),
	special_ad_category text not null default 'none'
		constraint ad_version_special_ad_category check (special_ad_category in ('none', 'housing')),
	audience jsonb not null check (jsonb_typeof(audience) = 'object'),
	placements text[] not null check (
		case when array_ndims(placements) = 1 then
			cardinality(placements) between 1 and 2
			and array_position(placements, null) is null
			and placements <@ array['facebook', 'instagram']
			and (cardinality(placements) = 1 or placements[array_lower(placements, 1)] <> placements[array_upper(placements, 1)])
		else false end
	),
	starts_at timestamptz not null,
	ends_at timestamptz not null,
	daily_cap_cents bigint not null constraint ad_version_daily_cap_floor check (daily_cap_cents >= 1000),
	lifetime_cap_cents bigint not null constraint ad_version_lifetime_cap_floor check (lifetime_cap_cents >= 10000),
	constraint ad_version_daily_within_lifetime check (daily_cap_cents <= lifetime_cap_cents),
	-- The flight is 90 elapsed days, even when a session uses a time zone with daylight saving.
	constraint ad_version_flight check (ends_at > starts_at and ends_at <= starts_at + interval '2160 hours'),
	primary key (ad_id, version),
	foreign key (ad_id, previous_version) references ad_version (ad_id, version),
	foreign key (ad_id, post_id) references ad (id, post_id),
	foreign key (post_id, text_version) references post_text (post_id, version)
);

create table ad_approval (
	ad_id uuid primary key references ad,
	version smallint not null,
	approved_by_user_id uuid not null,
	by_account_partner boolean generated always as (true) stored,
	approved_at timestamptz not null default now(),
	foreign key (ad_id, version) references ad_version (ad_id, version),
	constraint ad_approval_by_account_partner foreign key (approved_by_user_id, by_account_partner)
		references app_user (id, is_account_partner)
);

create table ad_spend_ceiling (
	month date primary key constraint ad_spend_ceiling_month_start check (month = date_trunc('month', month::timestamp)::date),
	ceiling_cents bigint not null check (ceiling_cents >= 10000)
);

create table ad_handoff (
	ad_id uuid not null references ad,
	step text not null check (step in ('campaign', 'ad_set', 'image', 'creative', 'ad', 'verified', 'activated', 'archived')),
	external_id text not null check (external_id ~ '\S'),
	recorded_at timestamptz not null default now(),
	primary key (ad_id, step)
);

create table ad_control (
	id uuid primary key default gen_random_uuid(),
	ad_id uuid not null references ad,
	action text not null check (action in ('pause', 'resume', 'stop')),
	requested_by_user_id uuid references app_user,
	guard_reason text check (guard_reason in ('lifetime_cap', 'daily_cap', 'monthly_ceiling', 'meta_disapproved')),
	requested_at timestamptz not null default now(),
	outcome text not null default 'pending' check (outcome in ('pending', 'applied', 'refused', 'superseded')),
	settled_at timestamptz,
	constraint ad_control_one_asker check (num_nonnulls(requested_by_user_id, guard_reason) = 1),
	constraint ad_control_settled check ((outcome = 'pending') = (settled_at is null))
);

create unique index ad_control_one_pending on ad_control (ad_id) where outcome = 'pending';

create table ad_spend_reading (
	ad_id uuid not null references ad,
	day date not null,
	read_at timestamptz not null default now(),
	spend_cents bigint not null check (spend_cents >= 0),
	impressions bigint not null check (impressions >= 0),
	link_clicks bigint not null check (link_clicks >= 0),
	primary key (ad_id, day, read_at)
);

alter table tracked_link add column ad_id uuid,
	add constraint tracked_link_ad_promotes_post foreign key (ad_id, post_id) references ad (id, post_id),
	add constraint tracked_link_one_per_ad unique (ad_id);

create function ad_status_moves() returns trigger
language plpgsql as $$
begin
	if not (case tg_op
		when 'INSERT' then new.status = 'draft'
		else old.status = new.status
			or old.status = 'draft' and new.status in ('approved', 'discarded')
			or old.status = 'approved' and new.status in ('launching', 'discarded', 'stopped')
			or old.status = 'launching' and new.status in ('live', 'failed', 'stopped')
			or old.status = 'live' and new.status in ('paused', 'stopped', 'ended')
			or old.status = 'paused' and new.status in ('live', 'stopped', 'ended')
	end) then
		raise exception 'ad status cannot move from its previous state'
			using errcode = 'check_violation', constraint = 'ad_status_moves';
	end if;
	return new;
end $$;

create trigger ad_status_moves before insert or update of status on ad
	for each row execute function ad_status_moves();

create function ad_never_changes() returns trigger
language plpgsql as $$
begin
	raise exception 'the ad record cannot change'
		using errcode = 'check_violation', constraint = tg_name;
end $$;

create trigger ad_final before update or delete on ad
	for each row when (old.status in ('stopped', 'ended', 'failed', 'discarded'))
	execute function ad_never_changes();
create trigger ad_version_never_changes before update or delete on ad_version
	for each row execute function ad_never_changes();
create trigger ad_approval_never_changes before update or delete on ad_approval
	for each row execute function ad_never_changes();

create function ad_version_while_draft() returns trigger
language plpgsql as $$
begin
	perform from ad where id = new.ad_id and status = 'draft' for no key update;
	if not found then
		raise exception 'ad versions can only be saved while the ad is a draft'
			using errcode = 'check_violation', constraint = 'ad_version_while_draft';
	end if;
	return new;
end $$;

create trigger ad_version_while_draft before insert on ad_version
	for each row execute function ad_version_while_draft();

create function ad_approval_latest_version() returns trigger
language plpgsql as $$
begin
	-- Share the parent lock with version inserts so an edit cannot race the approval.
	perform from ad where id = new.ad_id for no key update;
	if new.version is distinct from (select max(version) from ad_version where ad_id = new.ad_id) then
		raise exception 'only the latest version can be approved'
			using errcode = 'check_violation', constraint = 'ad_approval_latest_version';
	end if;
	return new;
end $$;

create trigger ad_approval_latest_version before insert on ad_approval
	for each row execute function ad_approval_latest_version();

create function ad_approval_starts_ahead() returns trigger
language plpgsql as $$
begin
	if exists (select from ad_version where (ad_id, version) = (new.ad_id, new.version) and starts_at <= new.approved_at) then
		raise exception 'the approved flight must start after approval'
			using errcode = 'check_violation', constraint = 'ad_approval_starts_ahead';
	end if;
	return new;
end $$;

create trigger ad_approval_starts_ahead before insert on ad_approval
	for each row execute function ad_approval_starts_ahead();

create function ad_approved_has_approval() returns trigger
language plpgsql as $$
declare
	ad_key uuid;
	ad_status text;
	has_approval boolean;
begin
	if tg_table_name = 'ad' then
		ad_key := new.id;
	else
		ad_key := new.ad_id;
	end if;
	select status into ad_status from ad where id = ad_key;
	select exists (select from ad_approval where ad_id = ad_key) into has_approval;
	if (ad_status = 'draft' and has_approval) or
		(ad_status not in ('draft', 'discarded') and not has_approval) then
		raise exception 'the ad status and approval must agree'
			using errcode = 'check_violation', constraint = 'ad_approved_has_approval';
	end if;
	return null;
end $$;

create constraint trigger ad_approved_has_approval after insert or update of status on ad
	deferrable initially deferred for each row execute function ad_approved_has_approval();
create constraint trigger ad_approved_has_approval after insert on ad_approval
	deferrable initially deferred for each row execute function ad_approved_has_approval();

create function ad_month_commitment(first_day date) returns numeric
language sql stable as $$
	with bounds as (
		select (first_day + interval '1 month')::date as next_month
	)
	select coalesce((
		select sum(v.lifetime_cap_cents)
		from ad a join ad_approval p on p.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (p.ad_id, p.version)
		where a.status in ('approved', 'launching', 'live', 'paused')
			and v.starts_at < bounds.next_month::timestamp at time zone 'America/Chicago'
			and v.ends_at > first_day::timestamp at time zone 'America/Chicago'
	), 0) + coalesce((
		select sum(latest.spend_cents)
		from (
			select distinct on (r.ad_id, r.day) r.spend_cents
			from ad_spend_reading r join ad a on a.id = r.ad_id
			where a.status in ('stopped', 'ended', 'failed')
				and r.day >= first_day and r.day < bounds.next_month
			order by r.ad_id, r.day, r.read_at desc
		) latest
	), 0)
	from bounds;
$$;

create function ad_approval_within_ceiling() returns trigger
language plpgsql security definer as $$
declare
	flight record;
	flight_month date;
	ceiling bigint;
	ceilings bigint[] := '{}';
	months date[] := '{}';
	missing text[] := '{}';
	exceeded text[] := '{}';
begin
	select starts_at at time zone 'America/Chicago' as starts_at,
		ends_at at time zone 'America/Chicago' as ends_at
	into strict flight from ad_version where (ad_id, version) = (new.ad_id, new.version);

	for flight_month in
		select m::date
		from generate_series(date_trunc('month', flight.starts_at),
			date_trunc('month', flight.ends_at), interval '1 month') m
		where m < flight.ends_at
		order by m
	loop
		-- Lock in calendar order. Only the trigger owner can take these row locks.
		select ceiling_cents into ceiling from ad_spend_ceiling where month = flight_month for update;
		if not found then
			missing := array_append(missing, to_char(flight_month, 'YYYY-MM'));
		end if;
		months := array_append(months, flight_month);
		ceilings := array_append(ceilings, ceiling);
	end loop;
	if cardinality(missing) > 0 then
		raise exception 'the flight needs a ceiling for every month'
			using errcode = 'check_violation', constraint = 'ad_approval_needs_ceiling',
				detail = to_json(missing)::text;
	end if;

	for i in 1..cardinality(months) loop
		if ad_month_commitment(months[i]) > ceilings[i] then
			exceeded := array_append(exceeded, to_char(months[i], 'YYYY-MM'));
		end if;
	end loop;
	if cardinality(exceeded) > 0 then
		raise exception 'the flight would exceed the monthly ceiling'
			using errcode = 'check_violation', constraint = 'ad_approval_within_ceiling',
				detail = to_json(exceeded)::text;
	end if;
	return null;
end $$;

create constraint trigger ad_approval_within_ceiling after insert on ad_approval
	deferrable initially deferred for each row execute function ad_approval_within_ceiling();

do $$ begin
	execute format('alter function ad_approval_within_ceiling() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function ad_status_moves(), ad_never_changes(), ad_version_while_draft(),
	ad_approval_latest_version(), ad_approval_starts_ahead(), ad_approved_has_approval(),
	ad_approval_within_ceiling(), ad_month_commitment(date) from public;

grant execute on function ad_month_commitment(date) to engine, engine_reader;
grant select on ad, ad_version, ad_approval, ad_handoff, ad_control, ad_spend_reading, ad_spend_ceiling to engine, engine_reader;
grant insert on ad, ad_version, ad_approval, ad_handoff, ad_control, ad_spend_reading to engine;
grant update (status, reason, launch_claimed_at, launch_claimed_until, final_at) on ad to engine;
grant update (outcome, settled_at) on ad_control to engine;

insert into job (slug, label) values ('marketing_inquiry', 'Marketing inquiries');

create table inquiry_offer (
	slug text primary key check (slug ~ '^[a-z][a-z_]{2,39}$'),
	label text not null unique check (label ~ '^\S(.*\S)?$' and length(label) <= 60),
	ask text not null check (ask ~ '^\S(.*\S)?$' and length(ask) <= 400),
	active boolean not null default true
);

insert into inquiry_offer (slug, label, ask) values
	('lease_timeline_audit', 'Lease timeline audit', 'Tell us about your lease and we''ll map every date that matters before your renewal window closes.'),
	('lease_math_review', 'Lease math review', 'Send us the basics and we''ll check the rent, escalations and pass-throughs in your current lease.'),
	('own_vs_lease_model', 'Own-versus-lease model', 'Tell us about your practice and we''ll model what owning would cost against renewing your lease.'),
	('site_benchmark', 'Site benchmark', 'Tell us where your practice is and we''ll compare your site and rent with nearby options and growing corridors.'),
	('fl_rent_tax', 'Florida rent tax check', 'Send us your recent rent and CAM invoices and we''ll check that the repealed Florida rent tax is gone from every line.'),
	('lease_checklist', 'Healthcare lease and site checklist', 'Tell us where to send it and we''ll email the pre-signing lease and site checklist for healthcare practices.');

alter table tracked_link add column offer text references inquiry_offer,
	add constraint tracked_link_offer_page
		check (offer is null or destination ~ ('^https://[^/[:space:]]+/inquire/' || code || '$')),
	add constraint tracked_link_code_offer unique (code, offer);

create table marketing_inquiry (
	id uuid primary key,
	received_at timestamptz not null default now(),
	link_code text not null,
	post_id uuid not null,
	offer text not null,
	name text not null check (name ~ '^\S(.*\S)?$' and length(name) <= 120),
	email email_address,
	phone phone_number,
	practice_name text check (practice_name ~ '^\S(.*\S)?$' and length(practice_name) <= 120),
	city text check (city ~ '^\S(.*\S)?$' and length(city) <= 80),
	timing text check (timing in ('within_12_months', 'twelve_to_24_months', 'twenty_four_to_48_months',
		'over_48_months', 'not_sure', 'one_to_three_years', 'over_three_years')),
	note text check (note ~ '\S' and length(note) <= 2000),
	outcome text not null check (outcome in ('new_lead', 'known_contact', 'needs_review')),
	party_id uuid references party,
	constraint marketing_inquiry_reachable check (num_nonnulls(email, phone) >= 1),
	constraint marketing_inquiry_outcome_names_party check ((outcome = 'needs_review') = (party_id is null)),
	constraint marketing_inquiry_link_for_post foreign key (link_code, post_id) references tracked_link (code, post_id),
	constraint marketing_inquiry_link_for_offer foreign key (link_code, offer) references tracked_link (code, offer),
	heard_about text,
	sms_opt_in boolean not null default false,
	sms_opt_in_at timestamptz,
	sms_opt_in_route text,
	sms_consent_version text,
	constraint marketing_inquiry_sms_consent_complete check (
		(not sms_opt_in and sms_opt_in_at is null and sms_opt_in_route is null and sms_consent_version is null)
		or (sms_opt_in and sms_opt_in_at is not null and sms_opt_in_route is not null and sms_consent_version is not null)
	)
);

create index marketing_inquiry_party_time on marketing_inquiry (party_id, received_at) where party_id is not null;
create index marketing_inquiry_link_time on marketing_inquiry (link_code, received_at);

create function marketing_inquiry_never_changes() returns trigger
language plpgsql as $$
begin
	if tg_op = 'UPDATE' and new.party_id is distinct from old.party_id
		and to_jsonb(new) - 'party_id' = to_jsonb(old) - 'party_id'
		and exists (select from merged_party where id = old.party_id and survivor_id = new.party_id
			and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
		return new;
	end if;
	raise exception 'only a party merge can repoint a marketing inquiry'
		using errcode = 'check_violation', constraint = 'marketing_inquiry_never_changes';
end $$;

create trigger marketing_inquiry_never_changes before update or delete on marketing_inquiry
	for each row execute function marketing_inquiry_never_changes();

create function marketing_inquiry_new_lead_attributed() returns trigger
language plpgsql as $$
begin
	if new.outcome = 'new_lead' and not exists (
		select from party p join party_role r on r.party_id = p.id
		join marketing_attribution a on a.party_id = p.id
		where p.id = new.party_id and p.how_found = 'marketing_post'
			and r.role = 'lead' and r.stage = 'new' and r.owner_user_id is null
			and a.how = 'tracked_link' and a.link_code = new.link_code and a.post_id = new.post_id
	) or new.outcome = 'known_contact' and exists (
		-- The audit transaction ID survives updates to the party and inserts inside savepoints.
		select from change where table_name = 'party' and record = jsonb_build_object('id', new.party_id)
			and action = 'insert' and saved_in = pg_current_xact_id()
	) then
		raise exception 'a new marketing lead needs matching attribution and a known contact must already exist'
			using errcode = 'check_violation', constraint = 'marketing_inquiry_new_lead_attributed';
	end if;
	return null;
end $$;

create constraint trigger marketing_inquiry_new_lead_attributed after insert on marketing_inquiry
	deferrable initially deferred for each row when (new.party_id is not null)
	execute function marketing_inquiry_new_lead_attributed();

create table marketing_inquiry_seen (
	inquiry_id uuid primary key references marketing_inquiry,
	seen_by_user_id uuid not null references app_user,
	seen_at timestamptz not null default now()
);

do $$ begin
	execute format('alter function marketing_inquiry_never_changes() set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function marketing_inquiry_new_lead_attributed() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function marketing_inquiry_never_changes(), marketing_inquiry_new_lead_attributed() from public;
grant select on inquiry_offer, marketing_inquiry, marketing_inquiry_seen to engine, engine_reader;
grant insert on marketing_inquiry, marketing_inquiry_seen to engine;
grant update (party_id) on marketing_inquiry to engine;

alter table marketing_inquiry add column practice_type text
	check (practice_type in ('dental', 'medical', 'veterinary', 'optometry', 'physical_therapy', 'other'));
alter table marketing_inquiry add column brief_opt_in boolean not null default false;

-- A responder belongs to one request. An additional offer is a separate request.
create table marketing_inquiry_response (
	inquiry_id uuid not null references marketing_inquiry,
	revision integer not null check (revision > 0),
	responder_id uuid not null references app_user,
	action text not null check (action in ('claim', 'zone', 'email', 'call', 'text', 'reached', 'replied', 'opt_out', 'prepared', 'reviewed', 'delivered')),
	recorded_at timestamptz not null default clock_timestamp(),
	detail text check (detail ~ '\S' and length(detail) <= 300),
	primary key (inquiry_id, revision),
	check ((revision = 1) = (action = 'claim')),
	check ((action in ('zone', 'prepared', 'delivered')) = (detail is not null)),
	check (action <> 'zone' or detail in ('America/New_York', 'America/Chicago')),
	unique (inquiry_id, responder_id, revision),
	first_revision integer generated always as (1) stored,
	foreign key (inquiry_id, responder_id, first_revision)
		references marketing_inquiry_response (inquiry_id, responder_id, revision)
);
create unique index marketing_inquiry_once on marketing_inquiry_response (inquiry_id, action)
	where action in ('reached', 'replied', 'opt_out', 'prepared', 'reviewed', 'delivered');
grant select on marketing_inquiry_response to engine, engine_reader;
grant insert (inquiry_id, revision, responder_id, action, detail) on marketing_inquiry_response to engine;

create table inquiry_page_view (
	id uuid primary key default gen_random_uuid(),
	link_code text references tracked_link (code),
	viewed_at timestamptz not null default now(),
	is_bot boolean not null default false
);

create index inquiry_page_view_human_time
	on inquiry_page_view (viewed_at, link_code) where not is_bot;

grant select on inquiry_page_view to engine, engine_reader;
grant insert on inquiry_page_view to engine;

create function marketing_week(owner_user_id uuid, week_start date) returns jsonb
language sql stable security definer as $$
	with bounds as (
		select week_start::timestamp at time zone 'America/Chicago' as starts_at,
			(week_start + 7)::timestamp at time zone 'America/Chicago' as ends_at,
			(week_start - 7)::timestamp at time zone 'America/Chicago' as last_week_at,
			(week_start - 28)::timestamp at time zone 'America/Chicago' as four_weeks_at,
			now() as as_of
	), active as (
		select p.* from post p where status not in ('cancelled', 'failed')
	), planned as (
		select p.* from active p cross join bounds b where p.scheduled_at >= b.starts_at and p.scheduled_at < b.ends_at
	), recent as (
		select p.* from post p cross join bounds b
		where p.scheduled_at >= b.four_weeks_at and p.scheduled_at < least(b.as_of, b.ends_at)
	), last_week as (
		select p.id, p.social_account_id, p.idea_id, p.design_template_id, p.platform, p.format,
			p.scheduled_at, p.published_at, p.status, p.reason
		from post p cross join bounds b where p.scheduled_at >= b.last_week_at and p.scheduled_at < b.starts_at
	), weekly_readings as (
		select d.id, jsonb_object_agg(d.metric, jsonb_build_object(
			'value', d.value, 'not_measured_reason', d.not_measured_reason, 'taken_at', d.taken_at, 'source', d.source
		)) as readings
		from bounds b cross join lateral post_day_7(b.as_of) d join last_week p on p.id = d.id
		group by d.id
	), template_locks as (
		select p.id as post_id, p.social_account_id, p.design_template_id, p.scheduled_at,
			p.scheduled_at - interval '504 hours' as locked_after, p.scheduled_at + interval '504 hours' as locked_until
		from active p cross join bounds b where p.design_template_id is not null
			and p.scheduled_at > b.starts_at - interval '504 hours' and p.scheduled_at < b.ends_at + interval '504 hours'
	), format_locks as (
		select social_account_id, format from planned group by social_account_id, format having count(*) >= 2
	), image_locks as (
		select distinct m.document_id, p.platform from planned p join post_media m on m.post_id = p.id
		where m.content_type in ('image/jpeg', 'image/png')
	), idea_locks as (
		select idea_id, array_agg(distinct platform order by platform) as platforms
		from planned where idea_id is not null group by idea_id having count(distinct platform) >= 2
	), hook_locks as (
		select p.id as post_id, p.social_account_id, p.scheduled_at, i.hook
		from (
			select id, social_account_id, scheduled_at, idea_id from planned
			union all
			(select distinct on (p.social_account_id) p.id, p.social_account_id, p.scheduled_at, p.idea_id
				from active p cross join bounds b where p.scheduled_at < b.starts_at
				order by p.social_account_id, p.scheduled_at desc, p.id desc)
			union all
			(select distinct on (p.social_account_id) p.id, p.social_account_id, p.scheduled_at, p.idea_id
				from active p cross join bounds b where p.scheduled_at >= b.ends_at
				order by p.social_account_id, p.scheduled_at, p.id)
		) p left join idea i on i.id = p.idea_id
	), source_usage as (
		select s.item_id, s.spike_key, count(*) as posts,
			count(*) filter (where p.scheduled_at >= b.starts_at and p.scheduled_at < b.ends_at) as week_posts,
			count(distinct date_trunc('week', p.scheduled_at at time zone 'America/Chicago')) as weeks
		from active p join idea_source s on s.idea_id = p.idea_id cross join bounds b
		group by s.item_id, s.spike_key
	), weekly_targets as (
		select count(*) as posts,
			count(*) filter (where t.introduced_on between
				(p.scheduled_at at time zone 'America/Chicago')::date - 60
				and (p.scheduled_at at time zone 'America/Chicago')::date) as recent_template_posts,
			count(*) filter (where i.is_exploration) as exploration_posts
		from planned p left join design_template t on t.id = p.design_template_id left join idea i on i.id = p.idea_id
	), covered as (
		select s.practice_type, s.practice_stage, s.market_id from post p
		join idea_scope s on s.idea_id = p.idea_id cross join bounds b
		where p.published_at >= b.four_weeks_at and p.published_at < b.starts_at
	), visible_knowledge as (
		select i.id as item_id, i.kind, i.private_to_user_id
		from knowledge_item i where i.private_to_user_id is null or i.private_to_user_id = owner_user_id
	), current_revisions as (
		select distinct on (r.item_id) r.item_id, r.version, r.status, r.expires_on
		from visible_knowledge k join knowledge_revision r using (item_id)
		where r.status in ('approved', 'retired') and r.effective_on <= week_start
		order by r.item_id, r.version desc
	), live_revisions as (
		select r.item_id, r.version from current_revisions r
		where r.status = 'approved' and (r.expires_on is null or r.expires_on > week_start)
			and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
				and knowledge_source_accessible_to(owner_user_id, s.activity_id, s.document_id, s.deal_id))
	), marketing_revisions as (
		select k.*, r.version, r.title, r.notes, r.status, r.changed_at, r.expires_on
		from visible_knowledge k join knowledge_revision r using (item_id)
		where exists (
			select from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)
			and t.topic in ('marketing_voice', 'marketing_playbook', 'marketing_claims', 'marketing_visuals', 'marketing_learning')
		)
	), edits as (
		select r.post_id, r.text_version, r.changed_at, before.body as before, after.body as after
		from post_review r
		join post_text before on (before.post_id, before.version) = (r.post_id, r.text_version - 1)
		join post_text after on (after.post_id, after.version) = (r.post_id, r.text_version)
		cross join bounds b
		where r.outcome = 'edited' and r.changed_by_user_id = owner_user_id
			and r.changed_at >= b.as_of - interval '672 hours' and r.changed_at <= b.as_of
	), recurring_findings as (
		select f.finding, count(distinct q.post_id) as posts
		from recent p join social_account a on a.id = p.social_account_id
		join party account_owner on account_owner.id = a.owner_party_id
		join post_quality_check q on q.post_id = p.id
		cross join lateral jsonb_array_elements(case jsonb_typeof(q.findings)
			when 'array' then q.findings else '[]' end) f(finding)
		where q.check_kind = 'ai_writing_detector' and q.result = 'flagged'
			and (account_owner.kind = 'company' or a.owner_party_id = owner_user_id)
		group by f.finding having count(distinct q.post_id) > 1
	)
	select jsonb_build_object(
		'posts', (select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('day_7', d.readings)
			order by p.scheduled_at, p.id), '[]')
			from last_week p left join weekly_readings d using (id)),
		'day_7', posts_at_day_7(b.as_of) || marketing_day_7_averages(b.as_of),
		'rotation', jsonb_build_object(
			'locks', (
				select jsonb_agg(jsonb_build_object('rule_id', r.id, 'description', r.description, 'locked', coalesce(
					case r.id
						when 1 then (select jsonb_agg(l order by social_account_id, design_template_id, scheduled_at, post_id) from template_locks l)
						when 2 then (select jsonb_agg(l order by social_account_id, format) from format_locks l)
						when 3 then (select jsonb_agg(l order by document_id, platform) from image_locks l)
						when 4 then (select jsonb_agg(l order by idea_id) from idea_locks l)
						when 5 then (select jsonb_agg(l order by social_account_id, scheduled_at, post_id) from hook_locks l where hook is not null)
						when 6 then (select jsonb_agg(l order by item_id, spike_key) from source_usage l where posts >= 3 or week_posts = 2)
					end, '[]')) order by r.id) from rotation_rule r where r.id <= 6
			),
			'fatigued_templates', (select coalesce(jsonb_agg(id order by id), '[]')
				from (select distinct design_template_id as id from template_locks where scheduled_at < b.starts_at) t),
			'targets', (
				select jsonb_build_array(
					jsonb_build_object('rule_id', 7, 'target', 1, 'posts', recent_template_posts,
						'met', recent_template_posts >= 1),
					jsonb_build_object('rule_id', 8, 'target', 0.20, 'posts', exploration_posts, 'total_posts', posts,
						'actual', round(exploration_posts::numeric / nullif(posts, 0), 4),
						'met', exploration_posts::numeric / nullif(posts, 0) >= 0.20)
				) from weekly_targets
			)
		),
		'cold', jsonb_build_object(
			'practice_types', (select coalesce(jsonb_agg(slug order by slug), '[]') from practice_type t
				where not exists (select from covered c where c.practice_type = t.slug)),
			'practice_stages', (select coalesce(jsonb_agg(slug order by slug), '[]') from practice_stage t
				where not exists (select from covered c where c.practice_stage = t.slug)),
			'markets', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id), '[]') from market t
				where not exists (select from covered c where c.market_id = t.id))
		),
		'fuel', (select coalesce(jsonb_agg(r order by r.item_id, r.version), '[]') from marketing_revisions r
			join live_revisions approved using (item_id, version)
			where not exists (select from knowledge_supersession s join live_revisions replacement using (item_id, version)
				where s.supersedes_item_id = r.item_id)
			and not exists (select from idea_source s where s.item_id = r.item_id)),
		'lessons', jsonb_build_object(
			'revisions', (select coalesce(jsonb_agg(r order by r.changed_at desc, r.item_id, r.version), '[]')
				from marketing_revisions r where r.kind = 'lesson' and r.status in ('proposed', 'approved')
					and (r.expires_on is null or r.expires_on > knowledge_business_day())
					and r.changed_at >= b.as_of - interval '672 hours' and r.changed_at <= b.as_of),
			'edits', (select coalesce(jsonb_agg(e order by e.changed_at desc, e.post_id, e.text_version), '[]') from edits e),
			'cancellations', (select coalesce(jsonb_agg(jsonb_build_object('post_id', id, 'reason', reason)
				order by scheduled_at, id), '[]') from recent where status = 'cancelled'),
			'recurring_detector_findings', (select coalesce(jsonb_agg(f order by f.posts desc, f.finding), '[]')
				from recurring_findings f)
		),
		'demand', jsonb_build_object(
			'links', (select coalesce(jsonb_agg((to_jsonb(l) - 'offer') || jsonb_build_object('human_clicks', (
				select count(*) from link_click c where c.code = l.code and not c.is_bot
					and c.clicked_at >= b.as_of - interval '720 hours' and c.clicked_at <= b.as_of
			)) order by l.code), '[]') from tracked_link l),
			'attributions', (select coalesce(jsonb_agg(a order by a.post_id, a.party_id), '[]') from marketing_attribution a),
			'inquiries', (select coalesce(jsonb_agg(jsonb_build_object(
				'link_code', i.link_code, 'post_id', i.post_id, 'ad_id', l.ad_id,
				'outcome', i.outcome, 'received_at', i.received_at
			) order by i.received_at, i.id), '[]')
			from marketing_inquiry i join tracked_link l on l.code = i.link_code
			where i.received_at >= b.starts_at and i.received_at < b.ends_at)
		),
		'stale_sources', (
			select coalesce(jsonb_agg(source order by source), '[]')
			from (values ('meta_insights'), ('linkedin_chrome')) s(source)
			where not exists (select from metric_sync m where m.source = s.source and m.outcome in ('ok', 'partial')
				and (m.owner_party_id is null or (s.source = 'linkedin_chrome' and m.owner_party_id = owner_user_id))
				and m.finished_at >= b.as_of - interval '48 hours' and m.finished_at <= b.as_of)
		)
	) from bounds b
	where owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		or current_setting('engine.job', true) = 'intake';
$$;

do $$ begin
	execute format('alter function marketing_week(uuid,date) set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function marketing_week(uuid,date) from public;
grant execute on function marketing_week(uuid,date) to engine, engine_reader;
-- Older drafts have no recorded guidance. New Studio drafts pin the account and its applicable evidence.

create or replace function marketing_guidance(account uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with audience as (
		select p.id, p.kind = 'company' as shared
		from social_account a join party p on p.id = a.owner_party_id
		where a.id = account
			and (p.kind = 'company' or exists (select from app_user u where u.id = p.id and u.is_account_partner))
			and (
				current_setting('engine.job', true) = 'intake'
				or (knowledge_partner() is not null and (p.kind = 'company' or p.id = knowledge_partner()))
			)
	), marketing as (
		select item_id, version, min(case when item_id = 'd0c00001-0000-4000-8000-000000000017'::uuid
			then 'marketing_voice' else topic end) as topic
		from knowledge_revision_topic
		where (item_id <> 'd0c00001-0000-4000-8000-000000000017'::uuid
			and topic in ('marketing_claims','marketing_voice','marketing_playbook','marketing_visuals','marketing_learning'))
			or (item_id = 'd0c00001-0000-4000-8000-000000000017'::uuid and topic = 'doc_behavior')
		group by item_id, version
	), candidates as (
		select item_id from marketing
		union select s.item_id from knowledge_supersession s join marketing m on m.item_id = s.supersedes_item_id
	), current_rules as materialized (
		select i.kind, r.item_id, r.version, r.title, r.notes, r.status, r.gate_on,
			r.last_checked_on + case when i.kind = 'lender_term' or r.measure in ('asking_rent', 'vacant_area')
				then 90 else 365 end as review_due
		from audience a join knowledge_item i on i.private_to_user_id is null or i.private_to_user_id = a.id
		join candidates c on c.item_id = i.id
		cross join lateral (
			select r.* from knowledge_revision r
			where r.item_id = i.id and r.status in ('approved', 'retired') and r.effective_on <= knowledge_business_day()
			order by r.version desc limit 1
		) r
		where r.status = 'approved' and (r.expires_on is null or r.expires_on > knowledge_business_day())
			and (i.id <> 'd0c00001-0000-4000-8000-000000000017'::uuid
				or (i.kind = 'procedure' and i.private_to_user_id is null))
			and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version))
			and not exists (
				select from knowledge_source s cross join app_user viewer
				where (s.item_id, s.version) = (r.item_id, r.version)
					and viewer.is_account_partner and (a.shared or viewer.id = a.id
						or i.id = 'd0c00001-0000-4000-8000-000000000017'::uuid)
					and not knowledge_source_accessible_to(viewer.id, s.activity_id, s.document_id, s.deal_id)
			)
	), applicable as (
		select r.item_id, r.version, r.status, r.title, r.notes, r.kind, t.topic
		from current_rules r join marketing t using (item_id, version)
		where r.review_due > knowledge_business_day()
			and (r.kind <> 'company_rule' or 'marketing_post' = any(r.gate_on))
			and not exists (
				select from knowledge_supersession s join current_rules newer using (item_id, version)
				where s.supersedes_item_id = r.item_id
			)
			-- An organic slot has no trusted deal, practice, market or workflow selectors, so only an unscoped rule
			-- or one scoped to every deal kind and nothing else applies.
			and not exists (
				select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
					and num_nonnulls(s.practice_type, s.practice_stage, s.market_id, s.client_party_id, s.deal_id,
						s.workflow_id, s.todo_key, s.phase, s.concept) > 0
			)
			and (
				not exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))
				or not exists (
					select from deal_kind k where not exists (
						select from knowledge_scope s where (s.item_id, s.version, s.deal_kind) = (r.item_id, r.version, k.slug)
					)
				)
			)
	)
	select coalesce(jsonb_agg(a order by a.item_id), '[]') from applicable a;
$$;

revoke execute on function marketing_guidance(uuid) from public;
grant execute on function marketing_guidance(uuid) to engine;

-- Marketing Brain ranks each channel's mature posts from the same day-7 readings.
grant execute on function post_day_7(timestamptz) to engine_reader;

-- A partner can pause a post or ask for a slide to be redrawn; either keeps it drafted until a partner approves it again.
alter table post add column paused_at timestamptz,
	add constraint post_paused_is_drafted check (paused_at is null or status = 'drafted');
alter table post add column if not exists guidance_hash text check (guidance_hash ~ '^[0-9a-f]{64}$');

create table post_visual_revision (
	id uuid primary key default gen_random_uuid(),
	post_id uuid not null,
	position smallint not null,
	document_id uuid not null references document,
	status text not null default 'open' check (status in ('open', 'resolved')),
	note text check (note ~ '\S'),
	annotations jsonb not null default '[]'
		check (jsonb_typeof(annotations) = 'array' and jsonb_array_length(annotations) <= 30),
	replaced_document_id uuid references document,
	requested_by_user_id uuid not null references app_user,
	requested_at timestamptz not null default now(),
	resolved_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint post_visual_revision_says_what check (note is not null or jsonb_array_length(annotations) > 0),
	constraint post_visual_revision_resolved_at check ((status = 'resolved') = (resolved_at is not null)),
	constraint post_visual_revision_replacement_resolves check (replaced_document_id is null or status = 'resolved'),
	constraint post_visual_revision_changed_by_a_user_or_a_job check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
		and (changed_by_job is not null or changed_for_user_id is null)),
	foreign key (post_id, position) references post_media
);

create unique index post_visual_revision_one_open on post_visual_revision (post_id, position) where status = 'open';
create index post_visual_revision_post_time on post_visual_revision (post_id, requested_at desc);

create trigger stamp_change before insert or update on post_visual_revision
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on post_visual_revision
	for each row execute function record_change('id');

create function post_visual_revision_holds_post() returns trigger
language plpgsql as $$
declare
	held uuid;
begin
	if tg_table_name = 'post' then
		held := new.id;
	else
		held := new.post_id;
	end if;
	if exists (select from post p where p.id = held and p.status in ('scheduled', 'publishing', 'published')
		and exists (select from post_visual_revision r where r.post_id = p.id and r.status = 'open')) then
		raise exception 'a post with an open visual revision stays drafted'
			using errcode = 'check_violation', constraint = 'post_visual_revision_holds_post';
	end if;
	return null;
end $$;

create constraint trigger post_visual_revision_holds_post after insert or update on post
	deferrable initially deferred for each row when (new.status in ('scheduled', 'publishing', 'published'))
	execute function post_visual_revision_holds_post();
create constraint trigger post_visual_revision_holds_post after insert or update on post_visual_revision
	deferrable initially deferred for each row when (new.status = 'open')
	execute function post_visual_revision_holds_post();

grant update (paused_at, scheduled_at) on post to engine;
grant update (document_id, content_type) on post_media to engine;
grant delete on post_handoff to engine;
grant select, insert, delete on post_visual_revision to engine;
grant update (document_id, status, note, annotations, replaced_document_id, requested_by_user_id, requested_at, resolved_at)
	on post_visual_revision to engine;
grant select on post_visual_revision to engine_reader;

create table territory_radar_run (
	id uuid primary key default gen_random_uuid(),
	run_key uuid not null unique,
	collector_version text not null,
	started_at timestamptz not null,
	finished_at timestamptz not null,
	received_at timestamptz not null default now(),
	request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
	items_received integer not null check (items_received between 0 and 2000)
);

create index territory_radar_run_finished on territory_radar_run (finished_at desc, id desc);

create table territory_radar_source (
	id text primary key,
	name text not null,
	jurisdiction text,
	adapter text check (adapter in ('civicclerk', 'nwfwmd-json', 'arcgis-rest', 'rss', 'html-index', 'shpda-http')),
	url text check (url ~ '^https?://'),
	params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
	corridors text[] not null default '{}' check (
		corridors <@ array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay',
			'eastern-shore', 'south-baldwin', 'mobile', 'tallahassee', 'dothan']
	),
	signal_tier smallint check (signal_tier between 1 and 5),
	default_confidence text check (default_confidence in ('official', 'reported', 'rumor')),
	access text not null check (access in ('open', 'gated')),
	enabled boolean not null,
	open_alternative text,
	last_run_id uuid references territory_radar_run (id),
	last_status text check (last_status in ('ok', 'failed', 'skipped')),
	last_ok_at timestamptz,
	last_error_kind text check (last_error_kind in ('blocked', 'timeout', 'shape_changed', 'truncated', 'http_error')),
	items_last_run integer check (items_last_run >= 0),
	constraint territory_radar_source_gated_stays_off check (access <> 'gated' or not enabled),
	constraint territory_radar_source_open_config check (
		access <> 'open' or (adapter is not null and url is not null and jurisdiction is not null
			and cardinality(corridors) > 0 and signal_tier is not null and default_confidence is not null)
	),
	constraint territory_radar_source_gated_alternative check (access <> 'gated' or open_alternative is not null)
);

create table territory_radar_item (
	id uuid primary key default gen_random_uuid(),
	fingerprint text not null unique check (fingerprint ~ '^[0-9a-f]{64}$'),
	story_key text not null check (story_key ~ '^[0-9a-f]{64}$'),
	source_id text not null references territory_radar_source (id),
	first_run_id uuid not null references territory_radar_run (id),
	last_run_id uuid not null references territory_radar_run (id),
	external_id text not null,
	corridor text not null check (corridor in ('pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay',
		'eastern-shore', 'south-baldwin', 'mobile', 'tallahassee', 'dothan')),
	market_id uuid references market (id),
	jurisdiction text not null,
	category text not null check (category in ('medical', 'mixed_use', 'restaurant', 'retail', 'hospitality',
		'multifamily', 'industrial', 'office', 'infrastructure', 'land_sale', 'other')),
	stage text not null check (stage in ('rumored', 'announced', 'pre_application', 'filed', 'hearing_scheduled',
		'approved', 'permitted', 'under_construction', 'land_sold', 'withdrawn')),
	previous_stage text check (previous_stage in ('rumored', 'announced', 'pre_application', 'filed', 'hearing_scheduled',
		'approved', 'permitted', 'under_construction', 'land_sold', 'withdrawn')),
	stage_changed_at timestamptz,
	signal_tier smallint not null check (signal_tier between 1 and 5),
	confidence text not null check (confidence in ('official', 'reported', 'rumor')),
	relevance smallint not null check (relevance between 0 and 100),
	title text not null check (char_length(title) between 1 and 200),
	summary text not null check (char_length(summary) <= 1000),
	location_text text check (char_length(location_text) <= 200),
	source_url text not null check (source_url ~ '^https?://'),
	source_name text not null,
	published_at timestamptz,
	detected_at timestamptz not null,
	updated_at timestamptz not null,
	county_fips text constraint territory_radar_item_county_fips check (county_fips ~ '^[0-9]{5}$'),
	zip text constraint territory_radar_item_zip check (zip ~ '^[0-9]{5}$'),
	parcel_id text constraint territory_radar_item_parcel_id check (char_length(parcel_id) between 1 and 80 and parcel_id = btrim(parcel_id)),
	constraint territory_radar_item_stage_change_whole check ((previous_stage is null) = (stage_changed_at is null))
);

create index territory_radar_item_detected on territory_radar_item (detected_at desc, id desc);
create index territory_radar_item_changed on territory_radar_item (stage_changed_at) where stage_changed_at is not null;
create index territory_radar_item_story on territory_radar_item (story_key);
create index territory_radar_item_title_trgm on territory_radar_item using gin (title public.gin_trgm_ops);

create table territory_radar_snapshot (
	id uuid primary key default gen_random_uuid(),
	week_of date not null unique check (extract(isodow from week_of) = 1),
	composed_at timestamptz not null,
	latest_run_id uuid references territory_radar_run (id),
	payload jsonb not null check (jsonb_typeof(payload) = 'object'),
	item_count integer not null check (item_count >= 0)
);

create table territory_radar_delivery (
	snapshot_id uuid not null references territory_radar_snapshot (id),
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	status text not null check (status in ('sending', 'sent', 'failed')),
	attempts smallint not null check (attempts between 1 and 3),
	claimed_at timestamptz not null,
	sent_at timestamptz,
	failure_kind text,
	primary key (snapshot_id, user_id),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint territory_radar_delivery_sent_evidence check ((status = 'sent') = (sent_at is not null)),
	constraint territory_radar_delivery_failure_evidence check ((status = 'failed') = (failure_kind is not null))
);

create table territory_radar_partner_state (
	item_id uuid not null references territory_radar_item (id) on delete cascade,
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	state text not null check (state in ('watching', 'pinned', 'dismissed')),
	updated_at timestamptz not null,
	primary key (item_id, user_id),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

create index territory_radar_partner_state_user on territory_radar_partner_state (user_id, state, item_id);

insert into job (slug, label) values
	('territory_radar', 'Territory Radar collector'),
	('territory_radar_mail', 'Territory Radar Monday email');

grant select on territory_radar_run, territory_radar_source, territory_radar_item,
	territory_radar_snapshot, territory_radar_delivery, territory_radar_partner_state to engine, engine_reader;
grant insert on territory_radar_run, territory_radar_item, territory_radar_snapshot,
	territory_radar_delivery, territory_radar_partner_state to engine;
grant update (last_run_id, last_status, last_ok_at, last_error_kind, items_last_run)
	on territory_radar_source to engine;
grant update (story_key, last_run_id, corridor, market_id, jurisdiction, category, stage,
	previous_stage, stage_changed_at, signal_tier, confidence, relevance, title, summary,
	location_text, source_url, source_name, published_at, updated_at, county_fips, zip, parcel_id)
on territory_radar_item to engine;
grant update (status, attempts, claimed_at, sent_at, failure_kind) on territory_radar_delivery to engine;
grant update (payload) on territory_radar_snapshot to engine;
grant update (state, updated_at) on territory_radar_partner_state to engine;
grant delete on territory_radar_partner_state to engine;

insert into territory_radar_source
	(id, name, jurisdiction, adapter, url, params, corridors, signal_tier, default_confidence, access, enabled)
values
	('civicclerk-pensacolafl', 'City of Pensacola meetings', 'City of Pensacola', 'civicclerk', 'https://pensacolafl.api.civicclerk.com/v1/Events', '{"tenant":"pensacolafl","category_ids":[26,27,28,31,32,35,36,37,38,50,51,56,60,64]}', array['pensacola'], 1, 'official', 'open', true),
	('civicclerk-escambiacofl', 'Escambia County meetings', 'Escambia County', 'civicclerk', 'https://escambiacofl.api.civicclerk.com/v1/Events', '{"tenant":"escambiacofl","category_ids":[26,32,36,39,41]}', array['pensacola'], 1, 'official', 'open', true),
	('civicclerk-santarosacofl', 'Santa Rosa County meetings', 'Santa Rosa County', 'civicclerk', 'https://santarosacofl.api.civicclerk.com/v1/Events', '{"tenant":"santarosacofl","category_ids":[26,27,28]}', array['santa-rosa'], 1, 'official', 'open', true),
	('civicclerk-miltonfl', 'City of Milton meetings', 'City of Milton', 'civicclerk', 'https://miltonfl.api.civicclerk.com/v1/Events', '{"tenant":"miltonfl","category_ids":[24,27,28,30,32]}', array['santa-rosa'], 1, 'official', 'open', true),
	('civicclerk-crestviewfl', 'City of Crestview meetings', 'City of Crestview', 'civicclerk', 'https://crestviewfl.api.civicclerk.com/v1/Events', '{"tenant":"crestviewfl","category_ids":[24,27,28]}', array['okaloosa'], 1, 'official', 'open', true),
	('civicclerk-destinfl', 'City of Destin meetings', 'City of Destin', 'civicclerk', 'https://destinfl.api.civicclerk.com/v1/Events', '{"tenant":"destinfl","category_ids":[27,29,34,36,43]}', array['okaloosa'], 1, 'official', 'open', true),
	('civicclerk-daphneal', 'City of Daphne meetings', 'City of Daphne', 'civicclerk', 'https://daphneal.api.civicclerk.com/v1/Events', '{"tenant":"daphneal","category_ids":[26,32,33]}', array['eastern-shore'], 1, 'official', 'open', true),
	('civicclerk-fairhopeal', 'City of Fairhope meetings', 'City of Fairhope', 'civicclerk', 'https://fairhopeal.api.civicclerk.com/v1/Events', '{"tenant":"fairhopeal","category_ids":[26,27,28]}', array['eastern-shore'], 1, 'official', 'open', true),
	('civicclerk-orangebeachal', 'City of Orange Beach meetings', 'City of Orange Beach', 'civicclerk', 'https://orangebeachal.api.civicclerk.com/v1/Events', '{"tenant":"orangebeachal","category_ids":[26,27,30]}', array['south-baldwin'], 1, 'official', 'open', true),
	('civicclerk-mobileal', 'City of Mobile meetings', 'City of Mobile', 'civicclerk', 'https://mobileal.api.civicclerk.com/v1/Events', '{"tenant":"mobileal","category_ids":[26]}', array['mobile'], 1, 'official', 'open', true),
	('civicclerk-tallahasseefl', 'Tallahassee-Leon County meetings', 'Tallahassee-Leon County', 'civicclerk', 'https://tallahasseefl.api.civicclerk.com/v1/Events', '{"tenant":"tallahasseefl","category_ids":[28,29,30,33,34]}', array['tallahassee'], 1, 'official', 'open', true),
	('nwfwmd-notices-of-receipt', 'NWFWMD Notices of Receipt', 'Northwest Florida Water Management District', 'nwfwmd-json', 'https://permitting.sjrwmd.com/restapi-nw/api/custom/search/NWRcptNoticesList/', '{}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('fdep-erp-nwd', 'FDEP Environmental Resource Permits, NW District', 'Florida Department of Environmental Protection', 'arcgis-rest', 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1', '{"layer_url":"https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1","where":"DISTRICT = ''NWD''","out_fields":["OBJECTID","APPLICATION_ID","PERMIT_ID","PROJECT_NAME","PERMIT_TYPE","PERMIT_STATUS","STREET_ADDRESS","CITY","ZIP5","RECEIVED_DATE","DOCUMENTS"],"page_size":500,"cap_records":2000}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('shpda-con-announcements', 'Alabama SHPDA CON announcements and CONRB meetings', 'Alabama State Health Planning and Development Agency', 'shpda-http', 'http://shpda.alabama.gov/Announcements/certificateofneed/conannouncements.aspx', '{}', array['eastern-shore', 'south-baldwin', 'mobile', 'dothan'], 2, 'official', 'open', true),
	('floridagio-cadastral', 'Florida Statewide Cadastral', 'Florida', 'arcgis-rest', 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0', '{"layer_url":"https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0","where":"CO_NO IN (13, 27, 47, 56, 67, 76) AND DOR_UC IN (''010'', ''050'', ''051'', ''052'', ''053'', ''054'', ''055'', ''056'', ''057'', ''058'', ''059'', ''060'', ''061'', ''062'', ''063'', ''064'', ''065'', ''066'', ''067'', ''068'', ''069'') AND SALE_YR1 = EXTRACT(YEAR FROM CURRENT_DATE)","out_fields":["OBJECTID","CO_NO","PARCEL_ID","DOR_UC","SALE_YR1","SALE_MO1","SALE_PRC1","PHY_ADDR1","PHY_CITY","PHY_ZIPCD","LND_SQFOOT"],"page_size":200,"cap_records":1000}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 3, 'official', 'open', true),
	('rss-ricksblog', 'Rick''s Blog', 'Rick''s Blog', 'rss', 'https://ricksblog.biz/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('rss-inweekly', 'Inweekly', 'Inweekly', 'rss', 'https://inweekly.net/feed/', '{"strip_publisher":false}', array['pensacola'], 4, 'reported', 'open', true),
	('rss-getthecoast', 'Get The Coast', 'Get The Coast', 'rss', 'https://getthecoast.com/feed/', '{"strip_publisher":false}', array['santa-rosa', 'okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('rss-northescambia', 'NorthEscambia.com', 'NorthEscambia.com', 'rss', 'https://www.northescambia.com/feed', '{"strip_publisher":false}', array['pensacola'], 4, 'reported', 'open', true),
	('rss-850business', '850 Business Magazine', '850 Business Magazine', 'rss', 'https://www.850businessmagazine.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 4, 'reported', 'open', true),
	('rss-wkrg', 'WKRG', 'WKRG', 'rss', 'https://www.wkrg.com/feed/', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-fox10', 'FOX10', 'FOX10', 'rss', 'https://www.fox10tv.com/arc/outboundfeeds/rss/?outputType=xml', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-alcom-business', 'AL.com business', 'AL.com business', 'rss', 'https://www.al.com/arc/outboundfeeds/rss/category/business/', '{"strip_publisher":false}', array['mobile', 'eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('rss-tallahasseereports', 'Tallahassee Reports', 'Tallahassee Reports', 'rss', 'https://www.tallahasseereports.com/feed/', '{"strip_publisher":false}', array['tallahassee'], 4, 'reported', 'open', true),
	('rss-mobilechamber', 'Mobile Chamber', 'Mobile Chamber', 'rss', 'https://www.mobilechamber.com/feed/', '{"strip_publisher":false}', array['mobile'], 4, 'reported', 'open', true),
	('rss-naipensacola', 'NAI Pensacola', 'NAI Pensacola', 'rss', 'https://naipensacola.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa', 'okaloosa'], 5, 'reported', 'open', true),
	('gnews-pnj', 'pnj.com via Google News', 'pnj.com', 'rss', 'https://news.google.com/rss/search?q=site:pnj.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('gnews-nwfdailynews', 'nwfdailynews.com via Google News', 'nwfdailynews.com', 'rss', 'https://news.google.com/rss/search?q=site:nwfdailynews.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('gnews-newsherald', 'newsherald.com via Google News', 'newsherald.com', 'rss', 'https://news.google.com/rss/search?q=site:newsherald.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['bay'], 4, 'reported', 'open', true),
	('gnews-destinlog', 'thedestinlog.com via Google News', 'thedestinlog.com', 'rss', 'https://news.google.com/rss/search?q=site:thedestinlog.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa', 'south-walton'], 4, 'reported', 'open', true),
	('gnews-tallahassee', 'tallahassee.com via Google News', 'tallahassee.com', 'rss', 'https://news.google.com/rss/search?q=site:tallahassee.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['tallahassee'], 4, 'reported', 'open', true),
	('gnews-dothaneagle', 'dothaneagle.com via Google News', 'dothaneagle.com', 'rss', 'https://news.google.com/rss/search?q=site:dothaneagle.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['dothan'], 4, 'reported', 'open', true),
	('gnews-midbaynews', 'midbaynews.com via Google News', 'midbaynews.com', 'rss', 'https://news.google.com/rss/search?q=site:midbaynews.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['okaloosa'], 4, 'reported', 'open', true),
	('gnews-businessalabama', 'businessalabama.com via Google News', 'businessalabama.com', 'rss', 'https://news.google.com/rss/search?q=site:businessalabama.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore', 'south-baldwin', 'dothan'], 4, 'reported', 'open', true),
	('gnews-lagniappe', 'lagniappemobile.com via Google News', 'lagniappemobile.com', 'rss', 'https://news.google.com/rss/search?q=site:lagniappemobile.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore'], 4, 'reported', 'open', true),
	('gnews-gulfcoastmedia', 'gulfcoastmedia.com via Google News', 'gulfcoastmedia.com', 'rss', 'https://news.google.com/rss/search?q=site:gulfcoastmedia.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('gnews-floridatrend', 'floridatrend.com via Google News', 'floridatrend.com', 'rss', 'https://news.google.com/rss/search?q=site:floridatrend.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 4, 'reported', 'open', true),
	('gnews-850business', '850businessmagazine.com via Google News', '850businessmagazine.com', 'rss', 'https://news.google.com/rss/search?q=site:850businessmagazine.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 4, 'reported', 'open', true),
	('html-okaloosa-iqm2', 'Okaloosa County board calendar', 'Okaloosa County board calendar', 'html-index', 'https://okaloosacountyfl.iqm2.com/Citizens/Calendar.aspx', '{"link_pattern":"(?:Detail_Meeting|FileOpen|MeetingView|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-fwb-iqm2', 'City of Fort Walton Beach meetings', 'City of Fort Walton Beach meetings', 'html-index', 'https://fortwaltonbeachcityfl.iqm2.com/Citizens/Calendar.aspx', '{"link_pattern":"(?:Detail_Meeting|FileOpen|MeetingView|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-niceville-agendas', 'City of Niceville Agenda Center (incl. TRC, Planning Commission)', 'City of Niceville Agenda Center (incl. TRC, Planning Commission)', 'html-index', 'https://www.cityofniceville.org/agendacenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-okaloosa-growth', 'Okaloosa Growth Management news and development orders', 'Okaloosa Growth Management news and development orders', 'html-index', 'https://myokaloosa.gov/gm/news', '{"link_pattern":"(?:development[-_/ ]orders?|/gm/news/|\\.pdf(?:[?#]|$))"}', array['okaloosa'], 1, 'official', 'open', true),
	('html-walton-civicweb', 'Walton County meetings (Design Review Board, planning workshops)', 'Walton County meetings (Design Review Board, planning workshops)', 'html-index', 'https://walton.civicweb.net/Portal/MeetingTypeList.aspx', '{"link_pattern":"(?:Meeting(?:TypeList|Information|Schedule)|\\.pdf(?:[?#]|$))"}', array['south-walton'], 1, 'official', 'open', true),
	('html-gulfshores-agendas', 'City of Gulf Shores Agenda Center', 'City of Gulf Shores Agenda Center', 'html-index', 'https://www.gulfshoresal.gov/AgendaCenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['south-baldwin'], 1, 'official', 'open', true),
	('html-foley-agendas', 'City of Foley boards and council agendas', 'City of Foley boards and council agendas', 'html-index', 'https://cityoffoley.org/city-boards/agenda-and-minutes/', '{"link_pattern":"(?:agenda[^/]*\\.pdf|/city-boards/[^/]+/(?:agenda|meeting))"}', array['south-baldwin'], 1, 'official', 'open', true),
	('html-baldwin-planning', 'Baldwin County Planning Commission and BOA agendas', 'Baldwin County Planning Commission and BOA agendas', 'html-index', 'https://www.baldwincountyal.gov/services/planning-zoning/meeting-agenda', '{"link_pattern":"(?:agenda|\\.pdf(?:[?#]|$))"}', array['eastern-shore', 'south-baldwin'], 1, 'official', 'open', true),
	('html-dothan-agendas', 'City of Dothan Agenda Center', 'City of Dothan Agenda Center', 'html-index', 'https://dothan.org/AgendaCenter', '{"link_pattern":"(?:/agendacenter/(?:viewfile|data|agendas)|/documentcenter/view/)"}', array['dothan'], 1, 'official', 'open', true),
	('html-fdot-d3', 'FDOT District 3 project notices', 'FDOT District 3 project notices', 'html-index', 'https://www.fdot.gov/contracts/district-offices/d3/lettings', '{"link_pattern":"(?:/d3/lettings?|/projects?(?:/|[-_])|\\.pdf(?:[?#]|$))"}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay', 'tallahassee'], 2, 'official', 'open', true),
	('html-floridawest', 'FloridaWest EDC', 'FloridaWest EDC', 'html-index', 'https://www.floridawesteda.com/news-media-center/', '{"link_pattern":"^https?://(?:www\\.)?floridawesteda\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}', array['pensacola'], 4, 'reported', 'open', true),
	('html-santarosa-edo', 'Santa Rosa EDO', 'Santa Rosa EDO', 'html-index', 'https://www.santarosaedo.com/', '{"link_pattern":"(?:/news/|/press-releases?/|/blog/)"}', array['santa-rosa'], 4, 'reported', 'open', true),
	('html-oneokaloosa', 'One Okaloosa EDC', 'One Okaloosa EDC', 'html-index', 'https://www.oneokaloosa.org/news', '{"link_pattern":"(?:/news-item/|/news/|/press-releases?/|/blog/)"}', array['okaloosa'], 4, 'reported', 'open', true),
	('html-bay-edc', 'Bay EDC', 'Bay EDC', 'html-index', 'https://bayeda.com/news/', '{"link_pattern":"^https?://(?:www\\.)?bayeda\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}', array['bay'], 4, 'reported', 'open', true),
	('html-baldwin-eda', 'Baldwin EDA', 'Baldwin EDA', 'html-index', 'https://baldwinalliance.com/news/', '{"link_pattern":"^https?://(?:www\\.)?baldwinalliance\\.com/(?:news/|press-releases?/|blog/)?[a-z0-9]+(?:-[a-z0-9]+)+/?(?:[?#]|$)"}', array['eastern-shore', 'south-baldwin'], 4, 'reported', 'open', true),
	('html-stirling-news', 'Stirling Properties news', 'Stirling Properties news', 'html-index', 'https://www.stirlingprop.com/news', '{"link_pattern":"(?:/\\d{4}/\\d{2}/\\d{2}/|/news/|/press-releases?/|/blog/)"}', array['pensacola'], 5, 'reported', 'open', true),
	('rss-ballinger', 'Ballinger Publishing', 'Ballinger Publishing', 'rss', 'https://www.ballingerpublishing.com/feed/', '{"strip_publisher":false}', array['pensacola', 'santa-rosa'], 4, 'reported', 'open', true),
	('html-pensacola-dib', 'Pensacola Downtown Improvement Board news', 'Pensacola Downtown Improvement Board', 'html-index', 'https://downtownpensacola.com/news', '{"link_pattern":"(?:/news/(?!p\\d+$)[^/?#]+)"}', array['pensacola'], 4, 'reported', 'open', true),
	('html-triumph-gulf-coast', 'Triumph Gulf Coast grant proposals', 'Triumph Gulf Coast', 'html-index', 'https://www.myfloridatriumph.com/proposals/current-proposals/', '{"link_pattern":"(?:/proposal-details/\\d+/?)"}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 2, 'official', 'open', true),
	('gnews-baptist-health', 'ebaptisthealthcare.org via Google News', 'Baptist Health Care', 'rss', 'https://news.google.com/rss/search?q=site:ebaptisthealthcare.org+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa'], 5, 'reported', 'open', true),
	('gnews-infirmary-health', 'infirmaryhealth.org via Google News', 'Infirmary Health', 'rss', 'https://news.google.com/rss/search?q=site:infirmaryhealth.org+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore', 'south-baldwin'], 5, 'reported', 'open', true),
	('gnews-usa-health', 'usahealthsystem.com via Google News', 'USA Health', 'rss', 'https://news.google.com/rss/search?q=site:usahealthsystem.com+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['mobile', 'eastern-shore'], 5, 'reported', 'open', true),
	('gnews-ascension-sacred-heart', 'ascension.org Pensacola via Google News', 'Ascension Sacred Heart', 'rss', 'https://news.google.com/rss/search?q=site:ascension.org+Pensacola+when:30d&hl=en-US&gl=US&ceid=US:en', '{"strip_publisher":true}', array['pensacola', 'santa-rosa', 'okaloosa', 'south-walton', 'bay'], 5, 'reported', 'open', true);

insert into territory_radar_source (id, name, open_alternative, access, enabled) values
	('gated-gannett-articles', 'gannett articles', 'Google News site: feeds above', 'gated', false),
	('gated-waltonsun-news', 'waltonsun news', 'rss-getthecoast, gnews-destinlog', 'gated', false),
	('gated-reddit', 'reddit', 'None automated', 'gated', false),
	('gated-sunbiz-search', 'sunbiz search', 'Sunbiz quarterly bulk files (not in Wave 1, see questions)', 'gated', false),
	('gated-okaloosa-walton-bay-appraisers', 'okaloosa walton bay appraisers', 'floridagio-cadastral', 'gated', false),
	('gated-pcb-agendas', 'pcb agendas', 'None found: open gap for Panama City Beach', 'gated', false),
	('gated-leon-county-drc', 'leon county drc', 'civicclerk-tallahasseefl (joint Planning Commission)', 'gated', false),
	('gated-legistar-pensacola', 'legistar pensacola', 'civicclerk-pensacolafl (current meetings); Legistar is the 2017–Oct 2023 archive only', 'gated', false),
	('gated-mid-bay-business-feeds', 'mid bay business feeds', 'gnews-midbaynews, gnews-businessalabama', 'gated', false),
	('gated-health-system-news', 'health system news', 'gnews-baptist-health, gnews-infirmary-health, gnews-usa-health, gnews-ascension-sacred-heart', 'gated', false),
	('gated-permit-portals', 'permit portals', 'Agendas and state filings above', 'gated', false),
	('gated-oev-growdothan', 'oev growdothan', 'gnews-tallahassee, gnews-dothaneagle', 'gated', false);

-- An email settles a partner's open step only from their own mailbox, from around the step's start on, quoting its proof.
create or replace function settle_next_step_by_email(step_id uuid, email_id uuid, outcome text, quote text, reason text)
returns void
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	acting uuid := nullif(current_setting('engine.user_id', true), '')::uuid;
	began timestamptz;
	sent_at timestamptz;
	settled next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	select created_at into began from next_step
	where id = step_id and owner_party_id = acting and status = 'open' for update;
	if not found then
		raise exception 'only the partner''s own open step is settled by email'
			using errcode = 'check_violation', constraint = 'next_step_settled_open';
	end if;
	select a.happened_at into sent_at from email e
	join activity a on a.id = e.activity_id
	join email_mailbox m on m.activity_id = e.activity_id and m.user_id = acting
	where e.activity_id = email_id
		and char_length(btrim(quote)) >= 10 and (strpos(e.subject, quote) > 0 or strpos(e.body, quote) > 0);
	if not found then
		raise exception 'the settling email is in the partner''s mailbox and quotes its proof'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_quoted';
	end if;
	if sent_at < began - interval '1 hour' then
		raise exception 'the settling email comes after the step began'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_after_step';
	end if;
	if outcome not in ('done', 'cancelled') then
		raise exception 'an email marks a step done or cancelled'
			using errcode = 'check_violation', constraint = 'next_step_settled_outcome';
	end if;
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	-- One update keeps the email on the same change Home reads to offer an undo.
	update next_step set resolution = outcome, resolution_event_id = email_id, resolution_reason = reason,
		done_at = case when outcome = 'done' then sent_at end,
		resolved_at = case when outcome = 'cancelled' then now() end
	where id = step_id
	returning * into settled;
	if outcome = 'cancelled' or settled.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(settled.repeat_anchor_on,
		greatest(settled.due_on, (sent_at at time zone 'America/Chicago')::date), settled.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), settled.what, settled.owner_party_id, next_due,
		settled.deal_id, settled.party_id, settled.property_id,
		settled.repeat_cadence, settled.repeat_anchor_on, settled.id)
	returning id into successor_id;
	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', sent_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || settled.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, settled.deal_id, settled.party_id, settled.property_id);
end $$;

revoke all on function settle_next_step_by_email(uuid, uuid, text, text, text) from public;
grant execute on function settle_next_step_by_email(uuid, uuid, text, text, text) to engine;

insert into job (slug, label) values
	('lead_radar', 'Lead radar capture'),
	('lead_outreach', 'Lead outreach automation');

create index candidate_status_source on candidate (status, source);
create index candidate_email on candidate (
	(lower(coalesce(source_row->>'email', source_row#>>'{pool,email}', source_row->>'address')))
);
create index candidate_reservoir_play on candidate (status, play_category, vertical);
create index candidate_reservoir_channel on candidate (status, action_channel);
create index candidate_reservoir_place on candidate (status, state, county);
create index candidate_reservoir_lease on candidate (status, estimated_lease_on);
create index candidate_npi on candidate ((coalesce(source_row->>'npi', source_row#>>'{pool,npi}')));

create table lead_radar_source (
	id text primary key,
	name text not null,
	adapter text not null,
	enabled boolean not null default false,
	cadence text not null check (cadence in ('daily', 'weekly', 'quarterly', 'manual')),
	last_run_id uuid,
	last_status text check (last_status in ('ok', 'failed', 'skipped')),
	last_ok_at timestamptz,
	items_last_run integer not null default 0 check (items_last_run >= 0)
);

create table lead_radar_run (
	id uuid primary key default gen_random_uuid(),
	run_key uuid not null unique,
	source_id text not null references lead_radar_source,
	request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
	started_at timestamptz not null,
	finished_at timestamptz not null check (finished_at >= started_at),
	items_new integer not null default 0 check (items_new >= 0),
	items_updated integer not null default 0 check (items_updated >= 0),
	signals_added integer not null default 0 check (signals_added >= 0)
);

alter table lead_radar_source add constraint lead_radar_source_last_run_fkey
	foreign key (last_run_id) references lead_radar_run;

create index lead_radar_run_source_finished on lead_radar_run (source_id, finished_at desc, id);
create index lead_radar_run_finished on lead_radar_run (finished_at desc, id);

create table candidate_signal (
	id uuid primary key default gen_random_uuid(),
	candidate_id uuid not null references candidate,
	source_id text not null references lead_radar_source,
	signal_kind text not null check (signal_kind ~ '\S'),
	signal_date date,
	summary text not null check (summary ~ '\S'),
	source_url text,
	payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object')
);

create unique index candidate_signal_non_radar_unique
	on candidate_signal (candidate_id, source_id, signal_kind, signal_date) nulls not distinct
	where signal_kind <> 'practice_location_added';
create unique index candidate_signal_practice_radar_unique
	on candidate_signal (candidate_id, (payload ->> 'radar_item_id'))
	where signal_kind = 'practice_location_added' and (payload ->> 'radar_item_id') is not null;
create index candidate_signal_by_candidate
	on candidate_signal (candidate_id, signal_date desc nulls last, id desc);

create table candidate_email_check (
	email text primary key check (email = lower(btrim(email)) and email ~ '\S'),
	status text not null check (status in ('unverified', 'mx_ok', 'verified', 'role_address', 'invalid')),
	provider text not null check (provider ~ '\S'),
	checked_at timestamptz not null,
	mx_host text,
	reason text
);

create table lead_sequence (
	id uuid primary key default gen_random_uuid(),
	slug text not null unique check (slug ~ '\S'),
	name text not null check (name ~ '\S'),
	play_category text not null check (play_category in (
		'lease_renewal', 'associate', 'startup', 'expansion', 'relocating', 'transition', 'unclassified')),
	vertical text check (vertical in (
		'dental', 'medical', 'aprn', 'optometry', 'chiropractic', 'therapy', 'behavioral', 'podiatry', 'veterinary', 'other')),
	description text not null default '',
	active boolean not null default true,
	updated_at timestamptz not null default now(),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_sequence_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table lead_sequence_step (
	id uuid primary key default gen_random_uuid(),
	sequence_id uuid not null references lead_sequence,
	step_order integer not null check (step_order > 0),
	delay_days integer not null check (delay_days >= 0),
	subject_template text not null check (subject_template ~ '\S' and subject_template !~ '[\r\n]'),
	body_template text not null check (body_template ~ '\S'),
	offer_label text not null check (offer_label ~ '\S'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	unique (sequence_id, step_order),
	constraint lead_sequence_step_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table lead_sequence_enrollment (
	id uuid primary key default gen_random_uuid(),
	sequence_id uuid not null references lead_sequence,
	candidate_id uuid references candidate,
	party_id uuid references party,
	owner_user_id uuid not null references app_user,
	recipient_email text not null check (
		recipient_email = lower(btrim(recipient_email)) and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
	status text not null default 'draft_batch' check (status in (
		'draft_batch', 'active', 'paused', 'completed', 'stopped_reply', 'stopped_bounce', 'stopped_dnc', 'stopped_manual')),
	approved_by_user_id uuid references app_user,
	approved_at timestamptz,
	batch_id uuid not null,
	stop_reason text,
	stopped_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_sequence_enrollment_has_prospect check (num_nonnulls(candidate_id, party_id) >= 1),
	constraint lead_sequence_enrollment_approval check ((approved_by_user_id is null) = (approved_at is null)
		and (status <> 'active' or approved_at is not null)),
	constraint lead_sequence_enrollment_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create unique index lead_sequence_enrollment_held_email
	on lead_sequence_enrollment (recipient_email) where status in ('draft_batch', 'active');
create unique index lead_sequence_enrollment_held_candidate
	on lead_sequence_enrollment (candidate_id) where candidate_id is not null and status in ('draft_batch', 'active');
create index lead_sequence_enrollment_batch on lead_sequence_enrollment (batch_id, owner_user_id);
create index lead_sequence_enrollment_candidate on lead_sequence_enrollment (candidate_id);
create index lead_sequence_enrollment_party on lead_sequence_enrollment (party_id);
create index lead_sequence_enrollment_sequence on lead_sequence_enrollment (sequence_id);

create table lead_outreach_send (
	id uuid primary key default gen_random_uuid(),
	enrollment_id uuid not null references lead_sequence_enrollment,
	step_order integer not null check (step_order > 0),
	owner_user_id uuid not null references app_user,
	recipient_email text not null check (
		recipient_email = lower(btrim(recipient_email)) and recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
	subject text not null check (subject ~ '\S' and subject !~ '[\r\n]'),
	body text not null check (body ~ '\S'),
	scheduled_for timestamptz not null,
	status text not null default 'queued' check (status in ('queued', 'dispatched', 'sent', 'failed', 'cancelled', 'bounced')),
	sent_at timestamptz,
	sent_item_id text,
	failure_reason text,
	body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	sent_message_id text,
	personalized_at timestamptz,
	unique (enrollment_id, step_order),
	constraint lead_outreach_send_receipt check (
		(sent_at is null) = (sent_item_id is null) and (status <> 'sent' or sent_at is not null)),
	-- Stored bare, like email.message_id, so a threaded follow-up can reply to it.
	constraint lead_outreach_send_message_id check (sent_message_id is null or (sent_at is not null
		and sent_message_id ~ '\S' and sent_message_id !~ '^[[:space:]<>]|[[:space:]<>]$|[\r\n]')),
	constraint lead_outreach_send_personalized check (
		personalized_at is null or (step_order > 1 and isfinite(personalized_at)
			and (sent_at is null or personalized_at <= sent_at))),
	constraint lead_outreach_send_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create index lead_outreach_send_owner_schedule on lead_outreach_send (owner_user_id, scheduled_for, id);
create index lead_outreach_send_bounce on lead_outreach_send (owner_user_id, changed_at)
	where status = 'bounced';

create table lead_outreach_control (
	owner_user_id uuid primary key references app_user,
	daily_cap integer not null default 5 check (daily_cap between 0 and 15),
	paused boolean not null default false,
	allow_mx_only boolean not null default false,
	pause_reason text,
	updated_at timestamptz not null default now(),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_outreach_control_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create table lead_walkin_log (
	id uuid primary key default gen_random_uuid(),
	candidate_id uuid references candidate,
	party_id uuid references party,
	owner_user_id uuid not null references app_user,
	visited_at timestamptz not null,
	staff_contact_name text,
	outcome text not null check (outcome in (
		'spoke_staff', 'met_office_mgr', 'met_doctor', 'left_materials', 'not_interested', 'wrong_address')),
	notes text,
	next_visit_on date,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint lead_walkin_log_has_prospect check (num_nonnulls(candidate_id, party_id) >= 1),
	constraint lead_walkin_log_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);

create index lead_walkin_log_candidate on lead_walkin_log (candidate_id, visited_at desc);
create index lead_walkin_log_party on lead_walkin_log (party_id, visited_at desc);

do $$
declare
	table_name text;
begin
	foreach table_name in array array['lead_sequence', 'lead_sequence_step', 'lead_sequence_enrollment',
		'lead_outreach_send', 'lead_outreach_control', 'lead_walkin_log'] loop
		execute format('create trigger stamp_change before insert or update on %I
			for each row execute function stamp_change()', table_name);
		execute format('create trigger record_change after insert or update or delete on %I
			for each row execute function record_change(%L)', table_name,
			case when table_name = 'lead_outreach_control' then 'owner_user_id' else 'id' end);
	end loop;
end $$;

grant select on lead_radar_source, lead_radar_run, candidate_signal, candidate_email_check, lead_sequence,
	lead_sequence_step, lead_sequence_enrollment, lead_outreach_send, lead_outreach_control, lead_walkin_log
	to engine, engine_reader;
grant insert on lead_radar_run, candidate_signal, candidate_email_check, lead_sequence_enrollment,
	lead_outreach_send, lead_outreach_control, lead_walkin_log to engine;
grant update (last_run_id, last_status, last_ok_at, items_last_run) on lead_radar_source to engine;
grant update (status, provider, checked_at, mx_host, reason) on candidate_email_check to engine;
grant update (name, description, active, updated_at) on lead_sequence to engine;
grant update (delay_days, subject_template, body_template, offer_label) on lead_sequence_step to engine;
grant update (party_id, status, approved_by_user_id, approved_at, stop_reason, stopped_at) on lead_sequence_enrollment to engine;
grant update (scheduled_for, status, sent_at, sent_item_id, sent_message_id, failure_reason,
	subject, body, body_sha256, personalized_at) on lead_outreach_send to engine;
grant update (daily_cap, paused, allow_mx_only, pause_reason, updated_at) on lead_outreach_control to engine;
grant execute on function candidate_field(jsonb, text[]), candidate_play(jsonb, date),
	candidate_vertical(jsonb), candidate_action_channel(jsonb, date),
	candidate_county(jsonb), candidate_state(jsonb), candidate_city(jsonb) to engine;

-- A partner's own wording for one touch of a drafted enrollment, sent in place of the filled template.
create table lead_outreach_draft_edit (
	enrollment_id uuid not null references lead_sequence_enrollment on delete cascade,
	step_order integer not null check (step_order > 0),
	subject text not null check (subject ~ '\S' and subject !~ '[\r\n]'),
	body text not null check (body ~ '\S'),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	primary key (enrollment_id, step_order),
	constraint lead_outreach_draft_edit_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null))
);
create trigger stamp_change before insert or update on lead_outreach_draft_edit
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on lead_outreach_draft_edit
	for each row execute function record_change('enrollment_id', 'step_order');
grant select on lead_outreach_draft_edit to engine, engine_reader;
grant insert, update (subject, body) on lead_outreach_draft_edit to engine;

insert into lead_radar_source (id, name, adapter, enabled, cadence) values
	('territory-radar', 'Territory Radar', 'territory-radar', false, 'manual'),
	('nppes-weekly', 'CMS NPPES weekly provider file', 'nppes', true, 'weekly'),
	('costar-lease-csv', 'CoStar lease-event CSV', 'costar-csv', true, 'manual'),
	('pecos-quarterly', 'CMS PECOS quarterly file', 'pecos', true, 'quarterly'),
	('fl-doh-licensure', 'Florida health licensure', 'fl-doh-licensure', true, 'manual'),
	('sunbiz-fl-daily', 'Florida Sunbiz daily filings', 'sunbiz', true, 'daily'),
	('practice-website', 'Practice website contact check', 'enrich-contact', true, 'daily');

do $$
declare
	previous_job text := coalesce(current_setting('engine.job', true), '');
	previous_user text := coalesce(current_setting('engine.user_id', true), '');
begin
	perform set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', '', true);
	with seeded as (
		insert into lead_sequence (slug, name, play_category, description) values
			('dental-opto-associates', 'Dental and Optometry Associates', 'associate',
				'Planning an independent dental or optometry office.'),
			('medical-aprn-associates', 'Medical and APRN Associates', 'associate',
				'Comparing first-office options for a medical practice.'),
			('practice-owner-expansion', 'Practice Owners and Second Locations', 'expansion',
				'Comparing corridors and occupancy costs for a second location.'),
			('practice-transitions', 'Practice Transitions and Exits', 'transition',
				'Preparing the lease or property for a practice handoff.'),
			('startup-practices', 'Startups and New Formations', 'startup',
				'Building an opening budget and timeline for a new practice.')
		returning id, slug
	)
	insert into lead_sequence_step (sequence_id, step_order, delay_days, subject_template, body_template, offer_label)
	select seeded.id, touch.step_order, touch.delay_days, touch.subject, touch.body
		|| E'\n\nBest regards,\n{{partner_name}}\n\nIf you prefer no further emails, reply and I will close the loop.', touch.offer
	from seeded join (values
		('dental-opto-associates', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may shape where an independent office makes sense.

Our team works with dental and optometry professionals along the Gulf Coast on their real estate plans for startups and independent offices, and we are currently working on a couple of projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help you — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('dental-opto-associates', 2, 14, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up in case an independent office is on your radar in the next year or two.

Before comparing asking rents, we are happy to walk through total rent, build-out, and equipment layout math around {{city}} so you know what a first office actually takes.

No pressure at all — everything stays strictly confidential, and we are glad to talk whenever the timing makes sense.$body$, 'Startup Budget'),
		('dental-opto-associates', 3, 30, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

Whenever you start thinking about a target opening window around {{city}}, feel free to reply anytime and we will gladly map the search and build-out timeline with you.$body$, 'Timeline Audit'),
		('medical-aprn-associates', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may shape where a first office makes sense.

Our team works with medical professionals along the Gulf Coast on their real estate plans for startups and first offices, and we are currently active on a couple of projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

Please let me know if you have a few minutes to talk soon — we would be glad to learn about your plans.$body$, 'Confidential Consult'),
		('medical-aprn-associates', 2, 14, 'Re: {{city}} market', $body${{first_name}},

Just checking back in case launching your own clinic or comparing a first suite is on your horizon.

We are glad to compare small medical suites around {{city}} on monthly occupancy cost, room layout, and parking before you ever step onto a tour.

Everything stays completely confidential — just let us know a good time to talk.$body$, 'Lease Math Review'),
		('medical-aprn-associates', 3, 30, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If an independent office or first suite ever comes up down the road around {{city}}, reply anytime and we will be glad to help.$body$, 'Timeline Audit'),
		('practice-owner-expansion', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

I saw {{practice_signal}} in public records and wanted to reach out. Planning ahead pays off, since your current lease may wrap up {{lease_timing}}. We are following {{corridor_signal}} nearby, which may shape where a second location makes sense.

Our team works with healthcare practice owners along the Gulf Coast on second locations, relocations, and growth plans, including active projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property for their next office.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help {{practice_name}} — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('practice-owner-expansion', 2, 14, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up in case an additional location, renewal, or purchase is on the table for {{practice_name}}.

We can put together a quick side-by-side of owning versus leasing around {{city}} so you can weigh upfront cash and five-year occupancy cost before anything goes public.

Happy to keep it strictly confidential — just let us know whenever it is convenient to talk.$body$, 'Own-vs-Lease Model'),
		('practice-owner-expansion', 3, 30, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If {{practice_name}} ever looks at another corridor, a renewal, or buying a building around {{city}}, reply anytime and we will be glad to help.$body$, 'Site Shortlist'),
		('practice-transitions', 1, 0, 'Confidential — {{practice_name}}', $body$*Confidential*

{{first_name}},

Good to connect with you.

Lease terms shape the value of any transition, and your current lease may wrap up {{lease_timing}}. We are following {{corridor_signal}} nearby, which may matter to a future buyer or landlord.

Our team works with healthcare practice owners along the Gulf Coast on lease strategy and property planning ahead of a transition, partnership, or exit.

We stand in a fiduciary role and do not charge our clients a fee when representing healthcare practices on their lease or real estate negotiations.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

If a future transition is anywhere on your horizon, we are glad to talk confidentially — just let us know a good time.$body$, 'Confidential Consult'),
		('practice-transitions', 2, 14, 'Re: Confidential — {{practice_name}}', $body${{first_name}},

Just checking back in case lease assignment terms, renewal options, or real estate ownership structure are coming up ahead of a handoff.

Reviewing those dates well before a buyer or landlord gets involved usually protects the most value and keeps the conversation quiet.

No rush at all — just let us know if you would like a few minutes to talk through your timeline.$body$, 'Timeline Audit'),
		('practice-transitions', 3, 30, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

Whenever you start lining up the lease or property side of a future handoff, feel free to reply anytime and we will be glad to help confidentially.$body$, 'Handoff Checklist'),
		('startup-practices', 1, 0, '{{city}} market', $body$*Confidential*

{{first_name}},

Good to connect with you.

I saw {{practice_signal}} in public records and wanted to reach out. We are following {{corridor_signal}} nearby, which may matter as you weigh locations.

Our team works with healthcare professionals along the Gulf Coast on locating space and negotiating terms for startups and new practices, including active projects in the {{city}} market.

We stand in a fiduciary role and do not charge our clients a fee to help find and negotiate the space or property needed to open a practice.

We do not work for landlords or landowners, only for our clients with their interest as our priority.

We are glad to help with {{practice_name}} — just let us know a good time to talk.$body$, 'Confidential Consult'),
		('startup-practices', 2, 14, 'Re: {{city}} market', $body${{first_name}},

Just floating this back up as your plans for {{practice_name}} take shape.

We can separate rent, tenant improvement allowance, and free rent into a clean opening budget for {{city}} so you see the real cash needed before day one.

Everything stays strictly confidential — please let me know if you have a few minutes to talk soon.$body$, 'Startup Budget'),
		('startup-practices', 3, 30, 'Quick check-in', $body${{first_name}},

I do not want to crowd your inbox, so I will leave it here for now.

If you want to map out when to tour, sign, and build out around {{city}} for your target opening month, reply anytime and we will be glad to help.$body$, 'Timeline Audit')
	) as touch(slug, step_order, delay_days, subject, body, offer) using (slug);
	perform set_config('engine.job', previous_job, true), set_config('engine.user_id', previous_user, true);
end $$;

-- A filed message can report two distinct rounds. Keep the original quote inside mailbox scope.
create table deal_mail_change (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	deal_id uuid not null references deal,
	activity_id uuid not null references email,
	kind text not null check (kind in ('offer', 'tour')),
	evidence text not null check (length(evidence) between 10 and 2000),
	report jsonb not null check (jsonb_typeof(report) = 'object'),
	report_hash text not null check (report_hash ~ '^[0-9a-f]{64}$'),
	original jsonb check (jsonb_typeof(original) = 'object'),
	decision text not null check (decision in ('pending', 'filed', 'duplicate', 'dismiss', 'round', 'replace', 'separate')),
	offer_id uuid,
	tour_plan_id uuid references tour_plan,
	decided_at timestamptz,
	decided_by uuid references app_user,
	unique (deal_id, activity_id, kind, report_hash),
	foreign key (offer_id, deal_id) references offer (id, deal_id),
	check (num_nonnulls(decided_at, decided_by) =
		case when decision in ('pending', 'filed', 'duplicate') then 0 else 2 end),
	check (case when kind = 'offer' then tour_plan_id is null and decision not in ('replace', 'separate')
		else offer_id is null and decision <> 'round' end),
	check (num_nonnulls(offer_id, tour_plan_id) = case when decision in ('pending', 'dismiss') then 0 else 1 end)
);

create index deal_mail_change_pending on deal_mail_change (deal_id, created_at) where decision = 'pending';
alter table deal_mail_change enable row level security;
create policy mail_capture_reports on deal_mail_change for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture' and decision in ('pending', 'filed', 'duplicate')
);
create policy mail_capture_read on deal_mail_change for select to engine using (
	current_setting('engine.job', true) = 'mail_capture'
);
create policy review_filed_mail on deal_mail_change to engine, engine_reader using (
	exists (select from email_mailbox m join activity_about a on a.activity_id = m.activity_id
		where m.activity_id = deal_mail_change.activity_id and a.deal_id = deal_mail_change.deal_id
			and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
) with check (
	decided_by = nullif(current_setting('engine.user_id', true), '')::uuid
	and decision in ('round', 'replace', 'separate', 'dismiss')
);

grant select on deal_mail_change to engine, engine_reader;
grant insert (deal_id, activity_id, kind, evidence, report, report_hash, original, decision, offer_id, tour_plan_id)
	on deal_mail_change to engine;
grant update (decision, decided_by, decided_at, offer_id, tour_plan_id) on deal_mail_change to engine;

-- Each new attempt's grounded evidence, written once beside it. A missing row means the attempt predates this table.
-- It keeps its parent's stamps and change record, and its own grants, so raw history stays separate.
create table if not exists document_extraction_projection (
	extraction_id uuid primary key references document_extraction (id),
	source_id uuid unique references document_extraction (id),
	coverage text,
	grounded jsonb,
	check (source_id is distinct from extraction_id),
	check ((source_id is null) = (coverage is not null)),
	check (coverage in ('complete', 'partial', 'no_text', 'unavailable', 'unknown')),
	check ((grounded is not null) = (source_id is not null or coverage in ('complete', 'partial', 'unknown'))),
	check (grounded is null or (
		jsonb_typeof(grounded) = 'object' and grounded @> '{"v":1}'
		and jsonb_typeof(grounded -> 'readings') = 'array'
		and jsonb_typeof(grounded -> 'problems') = 'array') is true)
);
create index if not exists document_extraction_latest_pdf
	on document_extraction (document_id, extracted_at desc, id desc)
	where method = 'pdf_text';

alter table document_extraction_projection enable row level security;
revoke all on document_extraction_projection from public, engine_reader, engine;
grant select, insert on document_extraction_projection to engine;

-- A filed PDF with any email link stays mailbox-scoped for mail capture.
drop policy if exists mail_capture_projects on document_extraction_projection;
create policy mail_capture_projects on document_extraction_projection for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture'
	and exists (select from app_user u
		where u.id = nullif(current_setting('engine.user_id', true), '')::uuid and u.is_account_partner)
	and exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and e.changed_by_job = 'mail_capture'
			and e.changed_for_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and (not exists (select from email_document ed where ed.document_id = d.id)
				or exists (
					select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
					where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid))
			and case e.method
				when 'pdf_text' then e.model is null and document_extraction_projection.source_id is null
					and e.status = case when document_extraction_projection.coverage in ('complete', 'partial', 'unknown')
						then 'produced' else document_extraction_projection.coverage end
				when 'structured_extraction' then e.model is not null and e.status = 'receipt_only'
					and exists (
						select from document_extraction s
						where s.id = document_extraction_projection.source_id and s.method = 'pdf_text'
							and s.status = 'produced' and s.document_id = e.document_id and s.deal_id = e.deal_id
							and s.text_format_version = e.text_format_version)
				else false
			end)
);

drop policy if exists current_pdf_projection on document_extraction_projection;
create policy current_pdf_projection on document_extraction_projection for select to engine using (
	exists (
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where e.id = document_extraction_projection.extraction_id
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
			and (knowledge_partner() is not null
				or current_setting('engine.job', true) = 'mail_capture'
				and exists (select from app_user u
					where u.id = nullif(current_setting('engine.user_id', true), '')::uuid and u.is_account_partner)
				and (not exists (select from email_document ed where ed.document_id = d.id)
					or exists (
						select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = nullif(current_setting('engine.user_id', true), '')::uuid))))
);

-- The owner bypasses row security, so the view repeats the partner and current filed PDF checks.
create or replace view next_partner.lease_projection with (security_barrier = true) as
select d.deal_id, d.id as document_id, e.id as extraction_id, p.coverage,
	p.grounded as pdf_grounded, s.grounded as structured_grounded
from document d
cross join lateral (
	select pdf.id, pdf.text_format_version from document_extraction pdf
	where pdf.document_id = d.id and pdf.deal_id = d.deal_id and pdf.method = 'pdf_text'
	order by pdf.extracted_at desc, pdf.id desc
	limit 1
) e
left join document_extraction_projection p on p.extraction_id = e.id and p.source_id is null
left join (document_extraction_projection s
	join document_extraction r on r.id = s.extraction_id and r.method = 'structured_extraction'
		and r.status = 'receipt_only')
	on s.source_id = e.id and r.document_id = d.id and r.deal_id = d.deal_id
		and r.text_format_version = e.text_format_version
where knowledge_partner() is not null and d.deal_id is not null and d.content_type = 'application/pdf'
	and not exists (select from document successor where successor.supersedes_id = d.id);

revoke all on next_partner.lease_projection from public, engine;
grant select on next_partner.lease_projection to engine_reader;

-- Private partner watches. Wording is computed on read. Only status, source fingerprints and private edits are stored.
create table if not exists doc_watch (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	target text not null check (char_length(target) between 1 and 200),
	settings jsonb not null check (jsonb_typeof(settings) = 'object'),
	version integer not null default 1 check (version > 0),
	paused boolean not null default false,
	ended boolean not null default false,
	snoozed_until timestamptz,
	doc_only boolean not null default false,
	note text check (note ~ '\S' and char_length(note) <= 4000),
	note_revision text check (note_revision ~ '^[0-9a-f]{64}$'),
	revision text check (revision ~ '^[0-9a-f]{64}$'),
	checked_at timestamptz,
	history jsonb not null default '[]'::jsonb
		check (jsonb_typeof(history) = 'array' and jsonb_array_length(history) <= 12),
	constraint doc_watch_target check ((settings -> 'key') is not distinct from to_jsonb(target)),
	constraint doc_watch_note check ((note is null) = (note_revision is null)),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);
create unique index if not exists doc_watch_active on doc_watch (owner_user_id, target) where not ended;

alter table doc_watch enable row level security;
drop policy if exists doc_watch_owner on doc_watch;
create policy doc_watch_owner on doc_watch to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_watch from public, engine_reader;
grant select, insert on doc_watch to engine;
grant update (version, paused, ended, snoozed_until, doc_only, note, note_revision, revision, checked_at, history)
	on doc_watch to engine;

-- Who owes a mailed action. Keep this section in sync with add-mail-task-purpose.sql.
alter table proposal add column if not exists mail_event text
	constraint proposal_mail_event check (mail_event is null or (
		kind = 'next_step' and activity_kind = 'email' and proposed_by_job = 'mail_capture'
		and owner_party_id is not null and (deal_id is not null or party_id is not null)
		and mail_event in ('inbound_request', 'sent_promise', 'inbound_promise', 'sent_request')
	) is true);
alter table next_step add column if not exists purpose text
	constraint next_step_purpose check (purpose in ('fulfill', 'follow_up', 'vendor_hunt', 'vendor_nurture'));
grant insert (purpose), update (purpose) on next_step to engine;

create or replace view next_partner.next_step as
	select s.call_activity_id, s.call_contact_party_id, s.call_kind, s.changed_at, s.changed_by_job,
		s.changed_by_user_id, s.changed_for_user_id, s.created_at, s.deal_id, s.done_at, s.due_on, s.hold_until,
		s.home_call_follow_up_id, s.home_step_id, s.id, s.item_bullets, s.item_title, s.owner_party_id, s.party_id,
		s.property_id, s.resolution, s.resolution_event_id, s.resolved_at, s.source_ref,
		s.status, s.what, s.call_evidence_quote, s.resolution_reason, s.repeat_cadence, s.repeat_predecessor_id, s.purpose
	from next_step s;

create or replace function decide_proposal() returns trigger
language plpgsql as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	current_phase text;
	phase_started_at timestamptz;
	move_at timestamptz;
	today date;
	sender_name text;
	sender_address email_address;
	lead_party_id uuid;
	held_step next_step%rowtype;
begin
	if tg_op = 'INSERT' then
		if new.status <> 'pending' or new.decided_by_user_id is not null or new.decided_at is not null
			or acting_job is distinct from new.proposed_by_job then
			raise exception 'a job creates a pending proposal' using errcode = 'check_violation', constraint = 'proposal_starts_pending';
		end if;
		if new.kind = 'email_lead' and (acting_job <> 'mail_capture' or acting_user is null or not exists (
			select from candidate where id = new.candidate_id and source = 'outlook-intake' and status = 'unreviewed'
			and changed_for_user_id = acting_user and source_row->>'address' is not null
		)) then
			raise exception 'mail capture proposes an unreviewed candidate for its mailbox owner'
				using errcode = 'check_violation', constraint = 'email_lead_proposal_source';
		end if;
		if new.kind = 'workflow_step' and acting_job <> 'workflow_suggestions' then
			raise exception 'the workflow suggestions job proposes the next checklist step'
				using errcode = 'check_violation', constraint = 'workflow_step_proposal_source';
		end if;
		if new.kind = 'next_step_done' then
			perform from deal where id = new.deal_id for no key update;
			select * into held_step from next_step where id = new.next_step_id and deal_id = new.deal_id for no key update;
			new.step_seen_at := held_step.changed_at;
			if not exists (select from proposal where kind = new.kind and activity_id = new.activity_id
					and deal_id = new.deal_id and next_step_id = new.next_step_id)
				and (acting_user is null or held_step.owner_party_id is distinct from acting_user
					or held_step.status <> 'open' or held_step.item_title is not null
					or held_step.due_on is null or held_step.due_on >= (select
						(happened_at at time zone 'America/Chicago')::date from activity where id = new.activity_id)) then
				raise exception 'a hold names the sponsoring partner''s overdue open step'
					using errcode = 'check_violation', constraint = 'proposal_step_overdue';
			end if;
		end if;
		return new;
	end if;
	if old.status <> 'pending' or new.status not in ('accepted', 'dismissed') then
		raise exception 'a pending proposal is decided once' using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if acting_job is not null or acting_user is null then
		raise exception 'only a direct user decides a proposal' using errcode = 'check_violation', constraint = 'proposal_user_decides';
	end if;
	new.decided_by_user_id := acting_user;
	new.decided_at := clock_timestamp();
	if new.kind = 'next_step_done' then
		perform from deal where id = new.deal_id for no key update;
		perform from next_step where deal_id = new.deal_id and (status = 'open' or id = new.next_step_id)
			order by id for no key update;
		select * into held_step from next_step where id = new.next_step_id;
		if held_step.owner_party_id is distinct from acting_user then
			raise exception 'the step owner decides the hold'
				using errcode = 'check_violation', constraint = 'proposal_step_owner_decides';
		end if;
		if new.status = 'dismissed' then return new; end if;
		if held_step.status <> 'open' or held_step.changed_at is distinct from new.step_seen_at then
			raise exception 'the held step has changed'
				using errcode = 'check_violation', constraint = 'proposal_step_changed';
		end if;
		new.keeps_deal_date := new.activity_kind in ('call', 'meeting') and new.next_step_id = (
			select id from next_step where deal_id = new.deal_id and status = 'open' and item_title is null
				and (call_activity_id is not null) = (held_step.call_activity_id is not null)
			order by created_at desc, id desc limit 1);
		perform complete_next_step(new.next_step_id, new.decided_at, null);
		return new;
	end if;
	if new.kind = 'email_lead' then
		if acting_user is distinct from old.changed_for_user_id then
			raise exception 'the mailbox owner decides the email lead'
				using errcode = 'check_violation', constraint = 'email_lead_owner_decides';
		end if;
		select name, source_row->>'address' into sender_name, sender_address from candidate
			where id = new.candidate_id and status = 'unreviewed' for update;
		if not found then
			raise exception 'the email lead candidate is already reviewed'
				using errcode = 'check_violation', constraint = 'email_lead_candidate_pending';
		end if;
		if new.status = 'dismissed' then
			update candidate set status = 'declined', reason = coalesce(new.dismiss_reason, 'Dismissed by mailbox owner')
			where id = new.candidate_id;
		else
			perform pg_advisory_xact_lock(hashtextextended(sender_address, 0));
			if exists (select from party_email where address = sender_address) then
				raise exception 'a contact already has the sender address'
					using errcode = 'check_violation', constraint = 'email_lead_sender_known';
			end if;
			insert into party (kind, name, how_found) values ('person', sender_name, 'inbound') returning id into lead_party_id;
			insert into party_email (party_id, address, label, is_primary) values (lead_party_id, sender_address, 'work', true);
			insert into party_role (party_id, role, stage, owner_user_id) values (lead_party_id, 'lead', 'new', acting_user);
			update candidate set status = 'promoted', promoted_party_id = lead_party_id where id = new.candidate_id;
		end if;
		return new;
	end if;
	if new.status = 'dismissed' then return new; end if;
	case new.kind
	when 'log_call' then
		if exists (select from activity where id = new.activity_id and changed_by_job = 'old_system'
			and changed_by_user_id is null and changed_for_user_id is null) then
			insert into activity (id, kind, happened_at, summary)
			select new.id, 'note', happened_at, new.what from activity where id = new.activity_id;
			insert into activity_about (activity_id, deal_id, party_id)
			values (new.id, new.deal_id, new.party_id);
		else
			update activity set summary = case when summary is null or summary = '' then new.what
				else summary || E'\n\n' || new.what end
			where id = new.activity_id;
		end if;
	when 'next_step', 'workflow_step' then
		new.merged_step_id := nullif(current_setting('engine.proposal_merged_step', true), '')::uuid;
		if new.merged_step_id is not null then return new; end if;
		perform from deal where id = new.deal_id for no key update;
		-- The decision can override the step owner without changing the suggestion.
		insert into next_step (id, what, owner_party_id, due_on, deal_id, party_id, property_id,
			call_activity_id, call_evidence_quote, purpose)
		values (new.id, new.what, coalesce(nullif(current_setting('engine.proposal_step_owner', true), '')::uuid, new.owner_party_id),
			new.due_on, new.deal_id, new.party_id, new.property_id,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.activity_id end,
			case when new.activity_kind = 'call' and new.deal_id is not null then new.evidence end,
			case new.mail_event when 'inbound_request' then 'fulfill' when 'sent_promise' then 'fulfill'
				when 'inbound_promise' then 'follow_up' when 'sent_request' then 'follow_up' end);
	when 'phase_move' then
		-- Two acceptances cannot both pass the stale-phase check.
		perform from deal where id = new.deal_id for update;
		select phase, happened_at into current_phase, phase_started_at
			from deal_phase_change where deal_id = new.deal_id order by happened_at desc limit 1;
		if current_phase is distinct from new.from_phase then
			raise exception 'the deal has moved' using errcode = 'check_violation', constraint = 'proposal_current_phase';
		end if;
		move_at := new.decided_at;
		if new.phase_on is not null then
			today := (move_at at time zone 'America/Chicago')::date;
			if new.phase_on > today or new.phase_on < (phase_started_at at time zone 'America/Chicago')::date then
				raise exception 'phase date falls outside the current phase'
					using errcode = 'check_violation', constraint = 'proposal_phase_date';
			end if;
			move_at := greatest(phase_started_at + interval '1 microsecond',
				case when new.phase_on = today then move_at
					else new.phase_on::timestamp at time zone 'America/Chicago' end);
		end if;
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values (new.deal_id, move_at, new.to_phase, new.reason);
	when 'file_to_deal', 'possible_new_deal' then
		new.filed_deal_id := coalesce(new.filed_deal_id, new.deal_id);
		perform from deal where id = new.filed_deal_id for update;
		select phase into current_phase from deal_phase_change where deal_id = new.filed_deal_id order by happened_at desc limit 1;
		if new.filed_deal_id is null or current_phase in ('closed', 'dead') then
			raise exception 'filing needs an open deal' using errcode = 'check_violation', constraint = 'proposal_filing_open_deal';
		end if;
		if new.filing_reason is null and deal_filing_reason(new.activity_id, new.filed_deal_id) is not null then
			raise exception 'a corrected filing needs a reason' using errcode = 'check_violation', constraint = 'proposal_filing_reason';
		end if;
		delete from activity_about where activity_id = new.activity_id and deal_id <> new.filed_deal_id;
		insert into activity_about (activity_id, deal_id) values (new.activity_id, new.filed_deal_id) on conflict do nothing;
	when 'new_lead' then
		update party set how_found = new.how_found, how_found_detail = null where id = new.party_id
			and (how_found is null or (how_found = 'not_recorded' and new.how_found <> 'not_recorded'));
		insert into party_role (party_id, role, stage) values (new.party_id, 'lead', new.to_stage);
	when 'lead_stage_move' then
		insert into lead_stage_move (id, party_id, from_stage, to_stage, activity_id, evidence_ref, strength, reason)
		values (new.id, new.party_id, new.from_stage, new.to_stage, new.activity_id, new.evidence, new.strength, new.reason);
	end case;
	return new;
end $$;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text, outcome text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason,
		completion_outcome = outcome
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id, purpose)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id, completed.purpose)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

create or replace function settle_next_step_by_email(step_id uuid, email_id uuid, outcome text, quote text, reason text)
returns void
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	acting uuid := nullif(current_setting('engine.user_id', true), '')::uuid;
	began timestamptz;
	sent_at timestamptz;
	settled next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	select created_at into began from next_step
	where id = step_id and owner_party_id = acting and status = 'open' for update;
	if not found then
		raise exception 'only the partner''s own open step is settled by email'
			using errcode = 'check_violation', constraint = 'next_step_settled_open';
	end if;
	select a.happened_at into sent_at from email e
	join activity a on a.id = e.activity_id
	join email_mailbox m on m.activity_id = e.activity_id and m.user_id = acting
	where e.activity_id = email_id
		and char_length(btrim(quote)) >= 10 and (strpos(e.subject, quote) > 0 or strpos(e.body, quote) > 0);
	if not found then
		raise exception 'the settling email is in the partner''s mailbox and quotes its proof'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_quoted';
	end if;
	if sent_at < began - interval '1 hour' then
		raise exception 'the settling email comes after the step began'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_after_step';
	end if;
	if outcome not in ('done', 'cancelled') then
		raise exception 'an email marks a step done or cancelled'
			using errcode = 'check_violation', constraint = 'next_step_settled_outcome';
	end if;
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	-- One update keeps the email on the same change Home reads to offer an undo.
	update next_step set resolution = outcome, resolution_event_id = email_id, resolution_reason = reason,
		done_at = case when outcome = 'done' then sent_at end,
		resolved_at = case when outcome = 'cancelled' then now() end
	where id = step_id
	returning * into settled;
	if outcome = 'cancelled' or settled.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(settled.repeat_anchor_on,
		greatest(settled.due_on, (sent_at at time zone 'America/Chicago')::date), settled.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id, purpose)
	values (clock_timestamp(), settled.what, settled.owner_party_id, next_due,
		settled.deal_id, settled.party_id, settled.property_id,
		settled.repeat_cadence, settled.repeat_anchor_on, settled.id, settled.purpose)
	returning id into successor_id;
	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', sent_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || settled.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, settled.deal_id, settled.party_id, settled.property_id);
end $$;

-- Keep this section in sync with add-doc-handled-mail.sql.
create table if not exists doc_handled_mail (
	change_id bigint primary key references change (id),
	owner_user_id uuid not null,
	activity_id uuid not null,
	reason text not null check (reason in ('conversation', 'compound', 'client', 'studio', 'judgment')),
	foreign key (activity_id, owner_user_id) references email_mailbox (activity_id, user_id) on delete cascade
);
create index if not exists doc_handled_mail_owner on doc_handled_mail (owner_user_id, change_id desc);

alter table doc_handled_mail enable row level security;
drop policy if exists doc_handled_mail_owner on doc_handled_mail;
create policy doc_handled_mail_owner on doc_handled_mail for select to engine
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_mail_capture on doc_handled_mail;
create policy doc_handled_mail_capture on doc_handled_mail for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture'
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and exists (
		select from change c join activity_about a on a.activity_id = doc_handled_mail.activity_id
			and a.deal_id = (c.new_value->>'deal_id')::uuid
		where c.id = doc_handled_mail.change_id and c.table_name = 'activity_about'
			and c.saved_in = pg_current_xact_id() and c.action = 'insert'
			and c.changed_by_job = 'mail_capture' and c.changed_for_user_id = doc_handled_mail.owner_user_id
			and c.new_value @> jsonb_build_object('activity_id', a.activity_id, 'created_at', a.created_at)
	)
);
revoke all on doc_handled_mail from public, engine_reader;
grant insert, select on doc_handled_mail to engine;

create table if not exists doc_draft_rewrite (
	id uuid primary key,
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	target jsonb not null,
	input jsonb not null,
	state text not null check (state in ('queued', 'working', 'answered', 'failed')),
	claim_id uuid unique,
	claim_until timestamptz,
	result jsonb,
	writing jsonb,
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint doc_draft_rewrite_target check ((
		case target->>'kind'
		when 'daily' then
			jsonb_typeof(target->'enrollment_id') = 'string'
			and (target->>'enrollment_id')::uuid is not null
			and jsonb_typeof(target->'preview_fingerprint') = 'string'
			and target->>'preview_fingerprint' ~ '\S'
			and target - array['kind', 'enrollment_id', 'preview_fingerprint'] = '{}'
		when 'local' then
			jsonb_typeof(target->'editor_id') = 'string'
			and (target->>'editor_id')::uuid is not null
			and target - array['kind', 'editor_id'] = '{}'
		else
			target->>'kind' in ('reply', 'doc_email')
			and jsonb_typeof(target->'draft_id') = 'string'
			and (target->>'draft_id')::uuid is not null
			and jsonb_typeof(target->'version') = 'number'
			and (target->>'version')::integer > 0
			and target - array['kind', 'draft_id', 'version'] = '{}'
		end
	) is true),
	constraint doc_draft_rewrite_input check ((
		jsonb_typeof(input->'subject') = 'string' and jsonb_typeof(input->'body') = 'string'
		and jsonb_typeof(input->'instruction') = 'string'
		and input - array['subject', 'body', 'instruction'] = '{}'
	) is true),
	constraint doc_draft_rewrite_lease check (
		(state = 'working') = (claim_id is not null) and (state = 'working') = (claim_until is not null)
	),
	constraint doc_writing_shape check (writing is null or (
		jsonb_typeof(writing) = 'object' and jsonb_typeof(writing->'basis') = 'string'
		and writing->>'basis' ~ '^[0-9a-f]{64}$'
		and writing - array['basis','scope'] = '{}'::jsonb
		and case writing->>'scope'
			when 'saved' then target->>'kind' in ('reply','doc_email')
			when 'proposal' then target->>'kind' = 'local'
			when 'local' then target->>'kind' = 'local'
			else false end
	) is true),
	constraint doc_draft_rewrite_result check (
		(state = 'answered') = (result is not null) and (result is null or (
			(jsonb_typeof(result->'subject') = 'string' and jsonb_typeof(result->'body') = 'string'
			and result - array['subject','body'] = '{}'::jsonb)
			or (writing is not null and result - 'need' = '{}'::jsonb
					and result->>'need' in ('time','amount','recipient','commitment','context'))
		) is true)
	)
);
create index if not exists doc_draft_rewrite_active on doc_draft_rewrite (owner_user_id, created_at desc)
	where state in ('queued', 'working');

alter table doc_draft_rewrite enable row level security;
drop policy if exists doc_draft_rewrite_owner on doc_draft_rewrite;
create policy doc_draft_rewrite_owner on doc_draft_rewrite to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_draft_rewrite from public, engine_reader;
grant select, insert, delete on doc_draft_rewrite to engine;
grant update (state, claim_id, claim_until, result) on doc_draft_rewrite to engine;

create or replace function keep_doc_email_release() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_op = 'UPDATE' then
		if old.outcome <> 'pending' and old.doc_refusal_reason is distinct from new.doc_refusal_reason then
			raise check_violation using constraint = 'doc_email_release_refusal',
				message = 'A recorded dispatch refusal cannot be replaced';
		end if;
		return new;
	end if;
	if nullif(current_setting('engine.job', true), '') is not null
		or new.mailbox_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		or not exists (
			select from doc_email_draft d
			where d.id = new.doc_email_draft_id and d.owner_user_id = new.mailbox_user_id
				and (new.manifest ->> 'approval_id', new.manifest ->> 'subject', new.manifest ->> 'body',
					new.manifest ->> 'target_kind', new.manifest ->> 'target_id')
					= (d.approval_id::text, d.subject, d.body, d.target_kind, d.target_id::text)
				and new.manifest ->> 'to' = any(d.recipients::text[])
				and new.manifest ->> 'kind' = 'doc_new_email' and new.manifest ->> 'doc_email_draft_id' = d.id::text
				and new.manifest ->> 'cc' = (
					select min(e.address::text)
					from app_user u join party_email e on e.party_id = u.id
					where u.is_account_partner and u.id <> d.owner_user_id and e.is_primary and e.label = 'work'
					having count(*) = 1
				)
				and jsonb_array_length(new.manifest -> 'attachments') = cardinality(d.document_ids)
				and jsonb_path_query_array(new.manifest -> 'attachments', '$[*].document_id') = to_jsonb(d.document_ids)
				and (case when new.previous_attempt_id is null then
					new.approved_revision = d.version and new.attempt_id is null
				else new.attempt_id is not null and exists (
					select from reply_draft_release previous
					where previous.draft_id = new.draft_id and previous.doc_email_draft_id = d.id
						and previous.approved_revision = new.approved_revision - 1
						and previous.attempt_id = new.previous_attempt_id and previous.outcome = 'failed'
						and previous.manifest ->> 'to' = new.manifest ->> 'to'
						and previous.manifest ->> 'cc' = new.manifest ->> 'cc'
				) end)
		) then
		raise check_violation using constraint = 'doc_email_release_approval', message = 'A copy needs the exact approval or a failed predecessor';
	end if;
	return new;
end $$;

create or replace function matches_doc_email_sent_copy(manifest jsonb, wanted uuid) returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from email e where e.activity_id = wanted and e.subject = manifest ->> 'subject'
			and jsonb_typeof(manifest -> 'cc') = 'string'
			and (select array_agg(array[r.kind::text, r.address::text] order by r.kind::text desc)
				from email_recipient r where r.activity_id = wanted)
				= case when manifest ->> 'cc' = '' then array[array['to', manifest ->> 'to']]
					else array[array['to', manifest ->> 'to'], array['cc', manifest ->> 'cc']] end
	)
$$;

revoke execute on function matches_doc_email_sent_copy(jsonb, uuid) from public;

create or replace function file_doc_email_copy() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	draft doc_email_draft;
	filed_deal uuid;
	filed_party uuid;
begin
	select * into strict draft from doc_email_draft where id = new.doc_email_draft_id;
	filed_deal := case when draft.target_kind = 'deal' then draft.target_id end;
	filed_party := case when draft.target_kind <> 'deal' then draft.target_id end;
	if new.outcome = 'confirmed_sent' and not matches_doc_email_sent_copy(new.manifest, new.email_activity_id) then
		new.outcome := 'pending';
		new.sent_item_id := null;
		new.sent_at := null;
		new.confirmed_at := null;
		new.email_activity_id := null;
		return new;
	end if;
	if new.outcome = 'confirmed_sent' and doc_email_destination(draft) then
		insert into activity_about (activity_id, deal_id, party_id)
			values (new.email_activity_id, filed_deal, filed_party)
			on conflict do nothing;
		new.doc_filing_added := found;
	elsif old.doc_filing_added and new.outcome = 'pending' then
		delete from activity_about a where a.activity_id = old.email_activity_id
			and (a.deal_id, a.party_id, a.property_id) is not distinct from (filed_deal, filed_party, null::uuid);
		new.doc_filing_added := false;
	end if;
	return new;
end $$;

create or replace function email_about_a_record() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted)
		and not exists (
			select from email e where e.activity_id = wanted
				and (exists (select from invoice_mailbox im where im.address = e.sender)
					or exists (select from payment_receipt_mailbox pm where pm.address = e.sender))
		)
		and not exists (
			select from email_mailbox m join activity a on a.id = m.activity_id
			where m.activity_id = wanted and a.changed_by_job = 'mail_capture'
		)
		and not exists (
			select from reply_draft_sent_capture c
			join reply_draft_release r using (mailbox_user_id)
			where c.email_activity_id = wanted
				and r.doc_email_draft_id is not null and r.dispatched_at is not null
				and matches_doc_email_sent_copy(r.manifest, wanted)
		) then
		raise check_violation using message = 'an email needs a record, a mail capture mailbox binding, a trusted accounting sender, or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

update reply_draft_release
set review_required_at = clock_timestamp(), claim_token = null, claim_expires_at = null
where doc_email_draft_id is not null and manifest ->> 'cc' = ''
	and outcome = 'pending' and dispatched_at is null and review_required_at is null;

create table if not exists doc_preference_signal (
	user_id uuid not null default next.knowledge_partner() references app_user(id),
	signal text not null,
	source_action_id text not null,
	observed_at timestamptz not null default clock_timestamp() check (isfinite(observed_at)),
	primary key (user_id, source_action_id, signal),
	constraint doc_preference_signal_source check (
		case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end
	)
);
create index if not exists doc_preference_signal_recent on doc_preference_signal (user_id, signal, observed_at desc);

create table if not exists doc_preference_learning (
	user_id uuid primary key default next.knowledge_partner() references app_user(id),
	preference_revision uuid not null default gen_random_uuid(),
	decision text check (decision in ('used', 'dismissed', 'undone')),
	prior_value text check (prior_value in ('standard', 'short', 'detailed')),
	applied_revision uuid,
	constraint doc_preference_learning_receipt check (
		case when decision in ('used', 'undone') then applied_revision is not null
			else applied_revision is null and prior_value is null end
	)
);

alter table doc_preference_signal enable row level security;
alter table doc_preference_learning enable row level security;
drop policy if exists signal_read on doc_preference_signal;
create policy signal_read on doc_preference_signal for select to engine using (user_id = next.knowledge_partner());
drop policy if exists signal_add on doc_preference_signal;
create policy signal_add on doc_preference_signal for insert to engine with check (user_id = next.knowledge_partner());
drop policy if exists learning_read on doc_preference_learning;
create policy learning_read on doc_preference_learning for select to engine using (user_id = next.knowledge_partner());
drop policy if exists learning_add on doc_preference_learning;
create policy learning_add on doc_preference_learning for insert to engine with check (user_id = next.knowledge_partner());
drop policy if exists learning_change on doc_preference_learning;
create policy learning_change on doc_preference_learning for update to engine
	using (user_id = next.knowledge_partner()) with check (user_id = next.knowledge_partner());

revoke all on doc_preference_signal, doc_preference_learning from public, engine_reader;
grant select on doc_preference_signal, doc_preference_learning to engine;
grant insert (signal, source_action_id) on doc_preference_signal to engine;
grant insert (preference_revision, decision, prior_value, applied_revision),
	update (preference_revision, decision, prior_value, applied_revision) on doc_preference_learning to engine;

-- Private deal decisions.
create or replace function supersede_filing() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	answered boolean := new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at >= new.created_at);
begin
	if new.kind not in ('file_to_deal', 'possible_new_deal')
		or (tg_op = 'UPDATE' and old.status <> 'pending') or (tg_op = 'INSERT' and not answered) then
		raise exception 'only a pending filing can be superseded'
			using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and acting_job in ('doc_work', 'mail_capture')
		and new.kind = 'file_to_deal' and exists (select from activity_about f
			where f.activity_id = new.activity_id and f.deal_id is not null) then
		new.superseded_reason := 'Filed to deal';
	elsif tg_op = 'UPDATE' and pg_trigger_depth() = 2 and acting_job is null
		and current_setting('engine.attention_holder_settlement', true) is distinct from 'on'
		and new.kind = 'file_to_deal' and not answered and old.proposed_by_job = 'mail_capture'
		and old.ball_user_id = knowledge_partner() and proposal_partner_can_route(old, acting_user)
		and exists (
			select from activity_about f join change c on c.table_name = 'activity_about' and c.action = 'insert'
				and c.record = jsonb_build_object('activity_id', f.activity_id, 'deal_id', f.deal_id,
					'party_id', null, 'property_id', null, 'created_at', f.created_at)
			where f.activity_id = new.activity_id and f.deal_id <> new.deal_id
				and c.changed_by_user_id = acting_user and c.saved_in = pg_current_xact_id()
		) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filed to deal';
	elsif tg_op = 'UPDATE' and acting_job is null and acting_user is not null and exists (
		select from proposal p where p.activity_id = new.activity_id
			and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed')
			and p.decided_by_user_id = acting_user
	) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filing decided';
	elsif tg_op = 'UPDATE' and acting_job = 'mail_capture'
		and exists (select from lead_email_source where activity_id = new.activity_id) then
		new.superseded_reason := 'Moved to Leads';
	elsif answered then
		new.decided_by_user_id := case when acting_job is null then acting_user end;
		new.superseded_reason := 'Filed to deal';
	else
		raise exception 'the email needs a filing decision or a lead link'
			using errcode = 'check_violation', constraint = 'proposal_filing_supersede';
	end if;
	new.decided_at := clock_timestamp();
	return new;
end $$;

create or replace function settle_filed_requests() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := knowledge_partner();
begin
	if pg_trigger_depth() > 1 and nullif(current_setting('engine.job', true), '') is null then return null; end if;
	if current_setting('engine.job', true) in ('mail_capture', 'doc_work') then
		actor := coalesce(nullif(current_setting('engine.user_id', true), '')::uuid,
			(select owner_user_id from deal where id = new.deal_id));
	end if;
	if actor is not null and exists (
		select from email e where e.activity_id = new.activity_id
			and not exists (select from party_email pe join app_user u on u.id = pe.party_id
				where pe.address = e.sender and u.is_account_partner)
			and not exists (select from activity_about a where a.activity_id = e.activity_id and a.deal_id <> new.deal_id)
	) then
		update proposal p set status = 'superseded'
		where p.activity_id = new.activity_id and p.status = 'pending' and p.kind = 'file_to_deal'
			and p.deal_id <> new.deal_id and p.proposed_by_job = 'mail_capture'
			and p.ball_user_id = actor and proposal_partner_can_route(p, actor);
	end if;
	update proposal p set status = 'superseded'
	where p.activity_id = new.activity_id and p.status = 'pending'
		and (p.kind = 'file_to_deal' and p.deal_id = new.deal_id
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal'
				and p.created_at <= new.created_at);
	return null;
end $$;

create table if not exists doc_deal_decision (
	owner_user_id uuid not null references app_user,
	activity_id uuid not null references activity,
	deal_id uuid not null references deal,
	source_session_id uuid,
	basis_hash text check (basis_hash ~ '^[0-9a-f]{64}$'),
	note_change_id bigint references change,
	reply_id uuid unique,
	client_turn_id uuid unique,
	primary key (owner_user_id, activity_id, deal_id),
	unique (activity_id, deal_id),
	foreign key (reply_id, owner_user_id) references reply_draft (id, owner_user_id),
	foreign key (client_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id),
	check (basis_hash is not null or num_nonnulls(reply_id, client_turn_id) = 0),
	check (source_session_id is null or num_nonnulls(reply_id, note_change_id) = 0)
);

alter table doc_deal_decision add unique (source_session_id, deal_id);

create table if not exists doc_debrief_draft (
	owner_user_id uuid not null,
	debrief_id uuid not null,
	line_id text not null check (line_id ~ '\S'),
	stop_ids text[] not null check (cardinality(stop_ids) > 0 and array_position(stop_ids, null) is null),
	recipient_party_id uuid not null references party,
	recipient email_address not null,
	subject text not null check (subject ~ '\S' and char_length(subject) <= 998),
	body text not null check (body ~ '\S'),
	draft_turn_id uuid unique,
	primary key (debrief_id, line_id),
	foreign key (debrief_id, owner_user_id) references doc_turn (id, owner_user_id),
	foreign key (draft_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id)
);

create table if not exists doc_nudge_draft (
	owner_user_id uuid not null references app_user,
	deal_id uuid not null references deal,
	target text not null check (target = 'stalled:' || deal_id or
		target ~ ('^deadline:' || deal_id || ':[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')),
	basis_hash text not null check (basis_hash ~ '^[0-9a-f]{64}$'),
	draft_turn_id uuid not null unique,
	primary key (owner_user_id, deal_id, target, basis_hash),
	foreign key (draft_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id)
);

alter table doc_deal_decision enable row level security;
alter table doc_debrief_draft enable row level security;
alter table doc_nudge_draft enable row level security;
drop policy if exists doc_deal_decision_owner on doc_deal_decision;
create policy doc_deal_decision_owner on doc_deal_decision to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());
drop policy if exists doc_deal_decision_capture on doc_deal_decision;
create policy doc_deal_decision_capture on doc_deal_decision for insert to engine
	with check (current_setting('engine.job', true) in ('mail_capture', 'call_capture'));
drop policy if exists doc_debrief_draft_owner on doc_debrief_draft;
create policy doc_debrief_draft_owner on doc_debrief_draft to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());
drop policy if exists doc_nudge_draft_owner on doc_nudge_draft;
create policy doc_nudge_draft_owner on doc_nudge_draft to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());

revoke all on doc_deal_decision, doc_debrief_draft, doc_nudge_draft from public, engine_reader;
grant select on doc_deal_decision, doc_debrief_draft, doc_nudge_draft to engine;
grant insert (owner_user_id, activity_id, deal_id, source_session_id),
	update (basis_hash, client_turn_id, note_change_id, reply_id) on doc_deal_decision to engine;
grant insert (owner_user_id, debrief_id, line_id, stop_ids, recipient_party_id, recipient, subject, body),
	update (draft_turn_id) on doc_debrief_draft to engine;
grant insert (owner_user_id, deal_id, target, basis_hash, draft_turn_id) on doc_nudge_draft to engine;

create or replace function check_doc_decision_source() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	job text := nullif(current_setting('engine.job', true), '');
	eligible boolean;
begin
	if not exists (select from next.activity_about a join next.deal d on d.id = a.deal_id
		join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		where a.activity_id = new.activity_id and a.deal_id = new.deal_id and u.id = new.owner_user_id)
		or (job is null and next.knowledge_partner() is distinct from new.owner_user_id) then
		raise check_violation using constraint = 'doc_decision_owner';
	end if;
	if new.source_session_id is null and (job is null or job = 'mail_capture') then
		select exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.activity_id = new.activity_id and m.user_id = new.owner_user_id
				and not exists (select from next.party_email pe join next.app_user u on u.id = pe.party_id
					where pe.address = e.sender and u.is_account_partner)
				and (job = 'mail_capture' or exists (
					select from next.deal_mail_change c where c.activity_id = e.activity_id
						and c.deal_id = new.deal_id and c.kind = 'offer' and c.decision <> 'dismiss'
				) or exists (
					select from next.email_document ed join next.document_extraction x on x.document_id = ed.document_id
					join next.document_extraction_projection p on p.extraction_id = x.id
					where ed.email_activity_id = e.activity_id and x.deal_id = new.deal_id
						and not exists (select from next.document d where d.supersedes_id = x.document_id)
				))
		) into eligible;
	elsif new.source_session_id is not null and (job is null or job = 'call_capture'
		and nullif(current_setting('engine.user_id', true), '')::uuid = new.owner_user_id)
		and to_regclass('next.call_capture_session') is not null then
		execute 'select exists (
			select from next.call_capture_session s join next.call_capture_deal d using (source_session_id)
			join next.activity a on a.id = s.activity_id and a.kind = ''call'' and a.call_owner_user_id = s.owner_user_id
			where s.source_session_id = $1 and s.owner_user_id = $2 and s.activity_id = $3
				and d.deal_id = $4 and $4 = any(s.filed_deal_ids) and s.report_hash is not null
		)' into eligible using new.source_session_id, new.owner_user_id, new.activity_id, new.deal_id;
	end if;
	if eligible is not true then raise check_violation using constraint = 'doc_decision_source'; end if;
	return new;
end $$;

create or replace trigger check_doc_decision_source before insert on doc_deal_decision
	for each row execute function check_doc_decision_source();

create or replace function keep_doc_decision_links() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_table_name = 'doc_deal_decision' then
		if (old.reply_id is not null and new.reply_id is distinct from old.reply_id)
			or (old.client_turn_id is not null and new.client_turn_id is distinct from old.client_turn_id)
			or (old.note_change_id is not null and new.note_change_id is distinct from old.note_change_id) then
			raise check_violation using constraint = 'doc_decision_origin';
		end if;
		if old.reply_id is null and new.reply_id is not null and not exists (
			select from next.reply_draft r where r.id = new.reply_id and r.owner_user_id = new.owner_user_id
				and r.email_activity_id = new.activity_id
		) then raise check_violation using constraint = 'doc_decision_reply'; end if;
		if old.client_turn_id is null and new.client_turn_id is not null and not exists (
			select from next.doc_email_draft d where d.id = new.client_turn_id and d.owner_user_id = new.owner_user_id
				and d.target_kind = 'deal' and d.target_id = new.deal_id
		) then raise check_violation using constraint = 'doc_decision_client'; end if;
		if old.note_change_id is null and new.note_change_id is not null and not exists (
			select from next.change c join next.activity_about a on a.activity_id = (c.record->>'id')::uuid
			join next.change l on l.table_name = 'activity_about' and l.action = 'insert'
				and l.new_value @> jsonb_build_object('activity_id', a.activity_id, 'deal_id', a.deal_id, 'created_at', a.created_at)
			where c.id = new.note_change_id and c.table_name = 'activity' and c.action = 'insert'
				and c.new_value->>'kind' = 'note' and a.deal_id = new.deal_id
				and c.saved_in = pg_current_xact_id() and l.saved_in = c.saved_in
				and c.changed_by_job = 'mail_capture' and c.changed_for_user_id = new.owner_user_id
				and l.changed_by_job = c.changed_by_job and l.changed_for_user_id = c.changed_for_user_id
		) then raise check_violation using constraint = 'doc_decision_note'; end if;
	elsif tg_table_name = 'doc_debrief_draft' then
		if old.draft_turn_id is not null and old.draft_turn_id is distinct from new.draft_turn_id then
			raise check_violation using constraint = 'doc_debrief_origin';
		end if;
		if old.draft_turn_id is null and new.draft_turn_id is not null and not exists (
			select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
			join next.doc_email_draft d on d.id = new.draft_turn_id and d.owner_user_id = t.owner_user_id
			where t.id = new.debrief_id and t.owner_user_id = new.owner_user_id and t.state = 'answered'
				and t.answer #>> '{proposal,kind}' = 'debrief'
				and r.knowledge_user_id = t.owner_user_id and r.answer #>> '{result,kind}' = 'debrief'
				and r.answer #> '{result,draft_line_ids}' ? new.line_id
				and d.target_kind = 'deal' and d.target_id::text = r.answer #>> '{result,deal_id}'
				and d.recipients = array[new.recipient] and d.subject = new.subject and d.body = new.body
		) then raise check_violation using constraint = 'doc_debrief_draft_origin'; end if;
	elsif tg_table_name = 'doc_nudge_draft' then
		if not exists (
			select from next.doc_email_draft d join next.deal a on a.id = d.target_id and a.owner_user_id = d.owner_user_id
			where d.id = new.draft_turn_id and d.owner_user_id = new.owner_user_id
				and d.target_kind = 'deal' and d.target_id = new.deal_id
				and (new.target = 'stalled:' || a.id or exists (
					select from next.critical_date c where c.deal_id = a.id and new.target = 'deadline:' || a.id || ':' || c.id))
		) then raise check_violation using constraint = 'doc_nudge_origin'; end if;
	end if;
	return new;
end $$;

create or replace trigger keep_doc_decision_links before update on doc_deal_decision
	for each row execute function keep_doc_decision_links();
create or replace trigger keep_doc_decision_links before update on doc_debrief_draft
	for each row execute function keep_doc_decision_links();
create or replace trigger keep_doc_decision_links before insert on doc_nudge_draft
	for each row execute function keep_doc_decision_links();
revoke execute on function check_doc_decision_source(), keep_doc_decision_links(),
	settle_filed_requests(), supersede_filing() from public;

create or replace function lock_debrief_ask(turn uuid) returns boolean
language sql security definer set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
		join next.partner_ask a on a.id::text = r.answer #>> '{result,ask_id}'
		where t.id = turn and t.owner_user_id = next.knowledge_partner() and t.state = 'answered'
			and t.answer #>> '{proposal,kind}' = 'debrief'
			and r.knowledge_user_id = t.owner_user_id and r.answer #>> '{result,kind}' = 'debrief'
			and a.author_id = t.owner_user_id and a.recipient_id::text = r.answer #>> '{result,recipient_id}'
			and a.note_id::text = r.answer #>> '{result,note_id}' and a.deal_id::text = r.answer #>> '{result,deal_id}'
			and a.resolved_at is null and a.reply_id is null and a.result_step_id is null
		for update of a
	)
$$;

create or replace function doc_note_has_other_ask(note uuid, expected uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select not (
		exists (select from next.doc_deal_decision d join next.change c on c.id = d.note_change_id
			where d.owner_user_id = next.knowledge_partner() and c.record->>'id' = note::text and expected is null)
		or exists (select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
			where t.owner_user_id = next.knowledge_partner() and r.knowledge_user_id = t.owner_user_id
				and r.answer #>> '{result,kind}' = 'debrief' and r.answer #>> '{result,note_id}' = note::text
				and (expected is null or r.answer #>> '{result,ask_id}' = expected::text))
	) or exists (select from next.partner_ask a where a.note_id = note and a.id is distinct from expected)
$$;

create or replace function lock_doc_deal_sources(deal uuid, activity uuid, properties uuid[], parties uuid[]) returns void
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := next.knowledge_partner();
begin
	if not exists (select from next.deal d where d.id = $1 and d.owner_user_id = actor) then
		raise check_violation using constraint = 'doc_source_owner';
	end if;
	if activity is not null then
		perform from next.activity_about a where a.deal_id = $1 and a.activity_id = $2 for share;
		if not found then raise check_violation using constraint = 'doc_source_link'; end if;
		perform from next.email_mailbox m where m.activity_id = $2 and m.user_id = actor for share;
		if not found then raise check_violation using constraint = 'doc_source_mailbox'; end if;
	end if;
	perform from next.deal_property p where p.deal_id = $1 and p.property_id = any(properties)
		order by p.deal_id, p.property_id for share;
	perform from next.deal_party p where p.deal_id = $1 and p.party_id = any(parties)
		order by p.deal_id, p.party_id, p.role for share;
	if exists (select unnest(properties) except select property_id from next.deal_property where deal_id = $1)
		or exists (select unnest(parties) except select party_id from next.deal_party where deal_id = $1) then
		raise check_violation using constraint = 'doc_source_relationship';
	end if;
end $$;

create or replace function doc_nudge_controls(deal uuid, target text, instant timestamptz, draft uuid, digest text, recipient text)
returns table(paused boolean, ended boolean, snoozed boolean, doc_only boolean, disposition text, matches boolean)
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with source as (
		select d.owner_user_id as owner, m.activity_id, e.conversation_id
		from next.deal d join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		left join next.email_mailbox m on m.user_id = u.id and $2 = 'thread:' || m.activity_id
			and exists (select from next.activity_about a where a.deal_id = d.id and a.activity_id = m.activity_id)
		left join next.email e on e.activity_id = m.activity_id
		where d.id = $1 and (u.id = next.knowledge_partner()
			or current_setting('engine.job', true) in ('attention_alerts', 'follow_up_draft')
			or current_setting('engine.job', true) = 'mail_capture'
				and u.id = nullif(current_setting('engine.user_id', true), '')::uuid)
			and (m.activity_id is not null or $2 = 'stalled:' || d.id or exists (
				select from next.critical_date c where c.deal_id = d.id and $2 = 'deadline:' || d.id || ':' || c.id))
	), bound as (
		select j.id from next.reply_draft r join next.doc_judgment_job j
			on j.owner_user_id = r.owner_user_id and j.activity_id = r.email_activity_id
		where r.id = draft and digest is null and recipient is null
			and j.kind = 'follow_up_draft' and j.state = 'answered' and j.result->>'draft_id' = draft::text
			and j.follow_up_deal_id = $1 and $2 = 'thread:' || j.activity_id
			and (j.result ? 'digest' or j.result ? 'recipient')
			and (j.owner_user_id = next.knowledge_partner() or exists (select from source where owner = j.owner_user_id)
				or current_setting('engine.job', true) = 'mail_capture'
					and j.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
	), watches as (
		select distinct on (w.target) w.target, w.paused, w.ended, w.snoozed_until, w.doc_only, w.settings
		from source s join next.doc_watch w on w.owner_user_id = s.owner
		where w.target = $2 or exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.conversation_id = s.conversation_id and m.user_id = s.owner and w.target = 'thread:' || e.activity_id)
		order by w.target, w.ended, w.checked_at desc nulls last, w.id desc
	)
	select coalesce(bool_or(w.paused), false), coalesce(bool_or(w.ended), false),
		coalesce(bool_or(w.snoozed_until > instant or (w.target like 'thread:%' and (w.settings->>'due')::timestamptz > instant)), false),
		coalesce(bool_or(w.doc_only), false),
		case when j.id is null then 'absent' when j.state <> 'answered' then j.state
			when j.result->>'draft_id' is not null then 'drafted'
			when j.result->>'merged_step_id' is not null then 'merged'
			when j.result->>'hold_until' is not null then 'held' else 'none' end,
		(j.state = 'answered' and j.result->>'draft_id' = draft::text and j.result->>'digest' = digest
			and j.result->>'recipient' = recipient) is true or exists (select from bound where id = j.id)
	from source s left join watches w on true
	left join next.doc_judgment_job j on j.owner_user_id = s.owner and j.activity_id = s.activity_id
		and j.follow_up_deal_id = $1 and j.kind = 'follow_up_draft'
	group by j.id
	union all
	select false, false, false, false, 'drafted', true from bound where not exists (select from source)
$$;

-- The producer and release predicate share the same ordered, nullable text tuples.
-- array_to_json emits compact JSON. jsonb::text would change the bytes sortedHash sees.
create or replace function doc_deal_evidence(deal uuid, activity uuid, target text, recipient text) returns json
language plpgsql stable security invoker set search_path = pg_catalog, next, pg_temp as $$
declare
	facts json[];
	calls json[];
begin
	select array[
		array_to_json(array['deal', d.id::text, d.owner_user_id::text, $3, $4]),
		array_to_json(array['version', (select max(id)::text from next.change where table_name = 'deal'
			and record = jsonb_build_object('id', d.id))])
	] into facts from next.deal d where d.id = $1;
	if facts is null then return null; end if;
	if $2 is not null then
		select facts || array_to_json(array['source', a.activity_id::text, c.id::text, e.sender::text,
			encode(sha256(convert_to(coalesce(e.authored, e.body), 'UTF8')), 'hex')])
		into facts from next.activity_about a join next.change c on c.table_name = 'activity_about'
			and c.action = 'insert' and c.record = jsonb_build_object('activity_id', a.activity_id,
				'deal_id', a.deal_id, 'party_id', null, 'property_id', null, 'created_at', a.created_at)
		left join next.email e on e.activity_id = a.activity_id
		where a.deal_id = $1 and a.activity_id = $2 order by c.id desc limit 1;
		if facts is null then return null; end if;
	end if;
	if $3 is null then
		facts := facts || array(
			select array_to_json(array['file', d.id::text, d.version::text, d.sha256, pdf.id::text, p.extraction_id::text])
			from next.email_document m join next.document d on d.id = m.document_id
			left join lateral (
				select x.id from next.document_extraction x where x.document_id = d.id and x.method = 'pdf_text'
				order by x.extracted_at desc, x.id desc limit 1
			) pdf on true
			left join next.document_extraction_projection p on p.source_id = pdf.id
			where m.email_activity_id = $2 and d.deal_id = $1
				and not exists (select from next.document n where n.supersedes_id = d.id)
			order by d.id, p.extraction_id
		) || array(
			select array_to_json(array['report', m.id::text, m.report_hash, m.decision, m.offer_id::text])
			from next.deal_mail_change m where m.deal_id = $1 and m.activity_id = $2 and m.kind = 'offer'
			order by m.id
		) || array(
			select array_to_json(array['offer', o.property_id::text, o.id::text, o.round::text, o.answers_round::text,
				(select max(id)::text from next.change where table_name = 'offer' and record = jsonb_build_object('id', o.id))])
			from next.offer o where o.deal_id = $1 order by o.property_id, o.round, o.id
		) || array_to_json(array['lease'] || coalesce((
			select array[l.id::text, v.id::text, v.version::text, l.property_id::text]
			from next.lease l left join next.current_lease v on v.lease_id = l.id where l.deal_id = $1
		), array[null, null, null, null]::text[]));
		if exists (select from next.activity a where a.id = $2 and a.kind = 'call') then
			if to_regclass('next.call_capture_session') is null then return null; end if;
			execute $call$
				select array_agg(array_to_json(array['call', s.source_session_id::text, s.report_hash,
					e.effect_key, e.kind, e.draft_decision, e.content_hash, e.refusal, e.proposal_id::text,
					p.status, (e.applied is not null)::text, (e.undone_at is not null)::text]) order by e.effect_key collate "C")
				from next.call_capture_session s join next.call_capture_deal d using (source_session_id)
				left join next.call_capture_effect e using (source_session_id, deal_id)
				left join next.proposal p on p.id = e.proposal_id
				where s.activity_id = $2 and d.deal_id = $1 and d.deal_id = any(s.filed_deal_ids)
			$call$ into calls using $1, $2;
			if calls is null then return null; end if;
			facts := facts || calls;
		end if;
	elsif $3 like 'debrief:%' then
		facts := facts || array(
			select array_to_json(array['tour', t.id::text, t.revision::text, s.position::text, s.property_id::text,
				b.party_id::text, b.kind, pe.address::text, dp.role,
				(select max(id)::text from next.change where table_name = 'property' and record = jsonb_build_object('id', s.property_id))])
			from next.tour_plan t join next.tour_stop s on s.tour_plan_id = t.id
			left join next.building_ownership b on b.property_id = s.property_id and b.kind in ('listing_agent','landlord_rep')
				and (b.started_on is null or b.started_on <= t.planned_on) and (b.ended_on is null or b.ended_on >= t.planned_on)
			left join next.party_email pe on pe.party_id = b.party_id and pe.label = 'work'
			left join next.deal_party dp on dp.deal_id = t.deal_id and dp.party_id = b.party_id
			where t.deal_id = $1 and $3 = 'debrief:' || t.id and t.cancelled_at is null and t.completed_activity_id is null
			order by s.position, b.id, pe.is_primary desc, pe.address, dp.role
		);
	else
		facts := facts || array(
			select array_to_json(array['recipient', dp.party_id::text, dp.role, pe.address::text, pe.is_primary::text])
			from next.deal_party dp join next.party_email pe on pe.party_id = dp.party_id
			where dp.deal_id = $1 and dp.role in ('listing_agent','landlord_rep')
			order by dp.party_id, dp.role, pe.address
		) || array(
			select array_to_json(array['date', c.id::text, c.status, to_char(c.due_on, 'YYYY-MM-DD'),
				(select max(id)::text from next.change where table_name = 'critical_date' and record = jsonb_build_object('id', c.id))])
			from next.critical_date c where c.deal_id = $1 and c.status in ('open','proposed')
				and ($3 not like 'deadline:%' or $3 = 'deadline:' || $1 || ':' || c.id)
			order by c.id
		) || array(
			select array_to_json(array['file', d.id::text, d.sha256]) from next.document d
			where d.deal_id = $1 order by d.created_at desc, d.id desc limit 1
		) || array(
			select array_to_json(array['thread', a.id::text]) from next.email e
			join next.email_mailbox m using (activity_id) join next.deal d on d.id = $1 and d.owner_user_id = m.user_id
			join next.activity a on a.id = e.activity_id
			where e.conversation_id = (select conversation_id from next.email where activity_id = $2)
				and e.subject !~* '^\s*(automatic reply|auto[- ]?(reply|response)|autoreply|out of (the )?office|ooo\M|away from (the |my )?office)'
				and left(coalesce(e.authored, e.body), 2000) !~* '\m(i am|i''m|i’m) currently (out of (the )?office|away from (the |my )?(office|desk)|on (vacation|leave|pto))|this is an auto(mated|matic)[- ]?(reply|response|message)'
			order by a.happened_at desc, a.id desc limit 1
		);
		if $3 = 'stalled:' || $1 then
			facts := facts || array_to_json(array['stalled',
				(select max(c.id)::text from next.change c where c.table_name in ('next_step','activity_about','deal_phase_change')
					and (c.record->>'deal_id' = $1::text or c.new_value->>'deal_id' = $1::text
						or c.old_value->>'deal_id' = $1::text)),
				(select a.id::text from next.activity a join next.activity_about l on l.activity_id = a.id
					where l.deal_id = $1 order by a.happened_at desc, a.id desc limit 1),
				(select extract(epoch from max(greatest(created_at, done_at)))::text from next.next_step where deal_id = $1),
				(select extract(epoch from max(happened_at))::text from next.deal_phase_change where deal_id = $1)]);
		end if;
	end if;
	return array_to_json(facts);
end $$;

create or replace function doc_release_matches(copy_id uuid, revision integer, manifest_hash text, claim uuid) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	r next.reply_draft_release;
	frozen_to text;
	wanted uuid;
	source_id uuid;
	basis text;
	target text;
	facts json;
	mail_nudge boolean := false;
begin
	select * into r from next.reply_draft_release x where x.draft_id = copy_id and x.approved_revision = revision
		and x.manifest_sha256 = manifest_hash and x.claim_token = claim and x.outcome = 'pending'
		and x.cancelled_at is null and x.dispatched_at is null and x.review_required_at is null
		and current_setting('engine.job', true) = 'mail_capture'
		and x.mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
	if not found then return false; end if;
	frozen_to := r.manifest->>'to';
	select d.deal_id, d.activity_id, d.basis_hash into wanted, source_id, basis
	from next.doc_deal_decision d where d.owner_user_id = r.mailbox_user_id
		and (d.reply_id = r.home_draft_id or d.client_turn_id = r.doc_email_draft_id);
	if found then
		if not exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.activity_id = source_id and m.user_id = r.mailbox_user_id
				and (r.home_draft_id is null or e.sender = frozen_to)
				and not exists (select from next.party_email p join next.app_user u on u.id = p.party_id
					where p.address = e.sender and u.is_account_partner)
		) or exists (select from next.activity_about a where a.activity_id = source_id and a.deal_id <> wanted)
			or exists (select from next.proposal p where p.activity_id = source_id and p.status = 'pending'
				and (p.kind = 'file_to_deal' or p.kind = 'possible_new_deal' and coalesce(p.filing_scope,'deal') <> 'vendor'))
			or exists (select from next.deal_mail_change c where c.activity_id = source_id and c.deal_id = wanted
				and c.kind = 'offer' and c.decision = 'pending')
			or not exists (
				select from next.deal_party p join next.party_email e on e.party_id = p.party_id
				where p.deal_id = wanted and e.address = frozen_to and case when r.home_draft_id is null
					then p.role in ('client','client_contact') else p.role in ('listing_agent','landlord_rep') end
			) then return false; end if;
	elsif r.doc_email_draft_id is not null then
		select n.deal_id, n.target, n.basis_hash into wanted, target, basis from next.doc_nudge_draft n
		where n.owner_user_id = r.mailbox_user_id and n.draft_turn_id = r.doc_email_draft_id;
		if not found then
			if not exists (select from next.doc_debrief_draft b where b.owner_user_id = r.mailbox_user_id
				and b.draft_turn_id = r.doc_email_draft_id) then return true; end if;
			select t.deal_id, 'debrief:' || t.id, s.answer #>> '{undo,post_hash}' into wanted, target, basis
			from next.doc_debrief_draft b join next.doc_turn d on d.id = b.debrief_id and d.owner_user_id = b.owner_user_id
			join next.save_receipt s on s.idempotency_key = d.confirmation_key and s.knowledge_user_id = b.owner_user_id
			join next.tour_plan t on t.id::text = s.answer #>> '{result,tour_id}'
				and t.revision::text = s.answer #>> '{result,tour_revision}' and t.deal_id::text = s.answer #>> '{result,deal_id}'
			where b.owner_user_id = r.mailbox_user_id and b.draft_turn_id = r.doc_email_draft_id
				and b.recipient = frozen_to and t.cancelled_at is null and t.completed_activity_id is null
				and s.answer #>> '{result,kind}' = 'debrief' and s.answer #> '{result,draft_line_ids}' ? b.line_id
				and b.recipient = (select pe.address from next.party_email pe where pe.party_id = b.recipient_party_id
					and pe.label = 'work' order by pe.is_primary desc, pe.address limit 1)
				and exists (select from next.deal_party dp where dp.deal_id = t.deal_id and dp.party_id = b.recipient_party_id)
				and exists (select from next.tour_stop stop join next.building_ownership bo using (property_id)
					where stop.tour_plan_id = t.id and bo.party_id = b.recipient_party_id
						and bo.kind in ('listing_agent','landlord_rep')
						and (bo.started_on is null or bo.started_on <= t.planned_on)
						and (bo.ended_on is null or bo.ended_on >= t.planned_on));
			if not found then return false; end if;
		end if;
	else
		select j.follow_up_deal_id, j.activity_id, j.result->>'digest' into wanted, source_id, basis
		from next.doc_judgment_job j join next.reply_draft d on d.email_activity_id = j.activity_id
			and d.owner_user_id = j.owner_user_id
		where j.kind = 'follow_up_draft' and j.owner_user_id = r.mailbox_user_id and d.id = copy_id
			and (j.result ? 'digest' or j.result ? 'recipient');
		-- Older jobs and independent replies have no decision evidence.
		if not found then return true; end if;
		target := 'thread:' || source_id;
		mail_nudge := true;
	end if;
	if not exists (
		select from next.deal d join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		join next.deal_state s on s.deal_id = d.id where d.id = wanted and u.id = r.mailbox_user_id
			and s.cohort = 'open' and not s.parked
	) then return false; end if;
	if mail_nudge or target like 'stalled:%' or target like 'deadline:%' then
		if not exists (
			select from next.doc_nudge_controls(wanted, target, statement_timestamp(), copy_id, basis, frozen_to) c
			where not c.paused and not c.ended and not c.snoozed and (not mail_nudge or c.matches)
		) or exists (
			select from next.user_preference p
			cross join lateral (select statement_timestamp() at time zone p.time_zone as local_now) clock
			where p.user_id = r.mailbox_user_id and case
				when p.quiet_from < p.quiet_until and local_now::time >= p.quiet_from and local_now::time < p.quiet_until
					then (local_now::date + p.quiet_until) at time zone p.time_zone
				when p.quiet_from > p.quiet_until and local_now::time >= p.quiet_from
					then (local_now::date + 1 + p.quiet_until) at time zone p.time_zone
				when p.quiet_from > p.quiet_until and local_now::time < p.quiet_until
					then (local_now::date + p.quiet_until) at time zone p.time_zone
			end > statement_timestamp()
		) then return false; end if;
		if mail_nudge then
			if not exists (
				select from next.email e join next.party_email sender on sender.address = e.sender
				where e.activity_id = source_id and sender.party_id = r.mailbox_user_id and e.conversation_id is not null
					and not exists (select from next.email other join next.reply_draft d on d.email_activity_id = other.activity_id
						where other.conversation_id = e.conversation_id and d.owner_user_id = r.mailbox_user_id
							and d.id <> copy_id and d.status in ('pending','approved','failed'))
			) or not exists (
				select from next.email_recipient a left join next.party_email pe on pe.address = a.address
				left join next.deal_party dp on dp.deal_id = wanted and dp.party_id = pe.party_id
				where a.activity_id = source_id and a.kind = 'to'
					and not exists (select from next.app_user u where u.id = pe.party_id and u.is_account_partner)
				having count(*) = 1 and min(a.address::text) = frozen_to and min(dp.role) in ('listing_agent','landlord_rep')
			) then return false; end if;
		elsif not exists (
			select from next.deal_party dp join next.party_email pe on pe.party_id = dp.party_id and pe.label = 'work'
			where dp.deal_id = wanted and dp.role in ('listing_agent','landlord_rep')
			having count(distinct dp.party_id) = 1 and count(distinct pe.address) = 1 and min(pe.address::text) = frozen_to
		) or exists (
			select from next.doc_email_draft other
			where other.owner_user_id = r.mailbox_user_id and other.id <> r.doc_email_draft_id
				and other.target_kind = 'deal' and other.target_id = wanted and other.approval_id is null
				and frozen_to = any(other.recipients)
				and not exists (select from next.doc_nudge_draft b where b.draft_turn_id = other.id)
		) or (target like 'deadline:%' and not exists (select from next.critical_date c where c.deal_id = wanted
			and c.status = 'open' and target = 'deadline:' || wanted || ':' || c.id)) then return false;
		end if;
	end if;
	facts := next.doc_deal_evidence(wanted, source_id, target,
		case when target like 'debrief:%' or target is null then null else frozen_to end);
	return (basis = encode(sha256(convert_to('{"facts":' || facts::text || '}', 'UTF8')), 'hex')) is true;
end $$;

revoke execute on function lock_debrief_ask(uuid), doc_note_has_other_ask(uuid,uuid),
	doc_nudge_controls(uuid,text,timestamptz,uuid,text,text), lock_doc_deal_sources(uuid,uuid,uuid[],uuid[]),
	doc_deal_evidence(uuid,uuid,text,text), doc_release_matches(uuid,integer,text,uuid) from public;
grant execute on function lock_debrief_ask(uuid), doc_note_has_other_ask(uuid,uuid),
	doc_nudge_controls(uuid,text,timestamptz,uuid,text,text), lock_doc_deal_sources(uuid,uuid,uuid[],uuid[]),
	doc_deal_evidence(uuid,uuid,text,text), doc_release_matches(uuid,integer,text,uuid) to engine;

create table lead_opportunity_review (
	activity_id uuid not null,
	review_kind text not null check (review_kind in ('qualification', 'trial')),
	party_id uuid not null references party,
	reviewer_id uuid not null,
	reviewer_is_partner boolean generated always as (true) stored,
	reviewed_at timestamptz not null default statement_timestamp(),
	evidence_on date not null check (isfinite(evidence_on)),
	reason text check (reason ~ '\S'),
	arm text check (arm in ('Consultation', 'Startup budget', 'Own-versus-lease model',
		'Lease timeline audit', 'Second-location comparison', 'Handoff checklist',
		'Relocation market brief', 'Opening timeline and budget', 'Lease math review')),
	timing text check (timing in ('confirmed', 'possible', 'unknown')),
	qualification_activity_id uuid generated always as (
		case when review_kind = 'qualification' then activity_id end
	) stored references activity,
	delivered_send_id uuid generated always as (
		case when review_kind = 'trial' then activity_id end
	) stored references lead_outreach_send,
	primary key (activity_id, review_kind),
	foreign key (reviewer_id, reviewer_is_partner) references app_user (id, is_account_partner),
	constraint lead_opportunity_review_classification check (
		(review_kind = 'qualification' and reason is not null and arm is null and timing is null)
		or (review_kind = 'trial' and reason is null and arm is not null and timing is not null))
);

create function check_opportunity_review_source() returns trigger
language plpgsql security definer set search_path = next, pg_temp as $$
begin
	if new.review_kind = 'trial' and not exists (
		select from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		where s.id = new.activity_id and s.status = 'sent' and s.sent_item_id is not null
			and coalesce(c.promoted_party_id, e.party_id) = new.party_id
	) or new.review_kind = 'qualification' and not exists (
		select from activity a join activity_about link on link.activity_id = a.id
		where a.id = new.activity_id and link.party_id = new.party_id
			and (a.kind = 'meeting' or (a.kind = 'call' and a.reached)
				or (a.kind = 'email' and a.from_party_id = link.party_id and not exists (
					select from app_user u where u.is_account_partner and not exists (
						select from email_mailbox box where box.activity_id = a.id and box.user_id = u.id))))
	) then
		raise exception 'ineligible opportunity review source'
			using errcode = 'check_violation', constraint = 'opportunity_review_source';
	end if;
	return new;
end $$;

revoke all on function check_opportunity_review_source() from public;
create trigger opportunity_review_source before insert or update on lead_opportunity_review
	for each row execute function check_opportunity_review_source();

create index lead_opportunity_review_party on lead_opportunity_review (party_id);
comment on table lead_opportunity_review is 'A partner-reviewed qualification or trial classification of one recorded activity.';

create function opportunity_review_source_accessible(source_id uuid) returns boolean
language sql stable security definer set search_path = next, pg_temp as $$
	select exists (
		select from activity a where a.id = source_id and
			(a.kind <> 'email' or exists (
				select from email_mailbox box where box.activity_id = a.id
					and box.user_id = next.knowledge_partner()
			))
	)
$$;

revoke all on function opportunity_review_source_accessible(uuid) from public;
grant execute on function opportunity_review_source_accessible(uuid) to engine, engine_reader;

alter table lead_opportunity_review enable row level security;
create policy opportunity_review_read on lead_opportunity_review for select to engine, engine_reader
	using (next.knowledge_partner() is not null and
		(review_kind = 'trial' or next.opportunity_review_source_accessible(qualification_activity_id)));
create policy opportunity_review_add on lead_opportunity_review for insert to engine
	with check (reviewer_id = next.knowledge_partner());
grant select on lead_opportunity_review to engine, engine_reader;
grant insert (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason, arm, timing)
	on lead_opportunity_review to engine;

alter table proposal
	add column filed_party_id uuid references party,
	add column filed_party_role text,
	add constraint proposal_filed_party check (
		(filed_party_id is null and filed_party_role is null) or
		(filed_party_id is not null and filed_party_role is not null and filed_party_role in ('client', 'lead')
			and status = 'accepted' and activity_kind = 'email' and kind in ('file_to_deal', 'possible_new_deal')
			and coalesce(filing_scope, 'deal') in ('deal', 'both')
			and filed_deal_id is null and filed_vendor_id is null and filing_reason is null)
	);

grant update (filed_party_id, filed_party_role) on proposal to engine;

create function decide_party_filing() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := knowledge_partner();
begin
	if tg_op = 'UPDATE' and old.status = 'accepted'
		and (new.status, new.filed_party_role, new.filing_reason, new.dismiss_reason, new.filed_deal_id, new.filed_vendor_id)
			is not distinct from (old.status, old.filed_party_role, old.filing_reason, old.dismiss_reason, old.filed_deal_id, old.filed_vendor_id)
		and exists (select from merged_party where id = old.filed_party_id and survivor_id = new.filed_party_id
			and id = nullif(current_setting('engine.merge', true), '')::uuid and created_at = now()) then
		return new;
	end if;
	if tg_op <> 'UPDATE' or old.status <> 'pending' or new.status <> 'accepted' then
		raise check_violation using constraint = 'proposal_final';
	end if;
	if actor is null or actor is distinct from old.ball_user_id or not exists (
		select from email_mailbox where activity_id = old.activity_id and user_id = actor
	) then
		raise check_violation using constraint = 'proposal_user_decides';
	end if;
	if new.filed_party_role = 'client' then
		perform from party_role r join client c using (party_id)
		where r.party_id = new.filed_party_id and r.role = 'client' for share;
	else
		perform from party_role r where r.party_id = new.filed_party_id and r.role = 'lead'
			and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
			and not exists (select from client where party_id = r.party_id)
			and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))
		for share;
	end if;
	if not found then
		raise check_violation using constraint = 'proposal_filing_party';
	end if;
	new.decided_by_user_id := actor;
	new.decided_at := clock_timestamp();
	insert into activity_about (activity_id, party_id) values (new.activity_id, new.filed_party_id) on conflict do nothing;
	return new;
end $$;
revoke execute on function decide_party_filing() from public;

create or replace trigger decide_proposal before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.status not in ('superseded', 'withdrawn') and new.filed_vendor_id is null
		and new.filed_party_id is null and new.filed_party_role is null) execute function decide_proposal();

create or replace trigger decide_vendor_filing before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.filed_vendor_id is not null and new.filed_party_id is null and new.filed_party_role is null)
	execute function decide_vendor_filing();

create trigger decide_party_filing before insert or update of status, filed_deal_id, filed_vendor_id,
	filed_party_id, filed_party_role, filing_reason, dismiss_reason on proposal
	for each row when (new.filed_party_id is not null or new.filed_party_role is not null)
	execute function decide_party_filing();
create table home_vendor_focus (
	user_id uuid not null references app_user(id),
	day date not null check (isfinite(day)),
	kind text not null,
	first_id uuid,
	second_id uuid,
	choice text not null,
	unique nulls not distinct (user_id, day, kind, first_id, second_id),
	constraint home_vendor_focus_choice_shape check (
		(kind = 'day' and first_id is null and second_id is null and choice in ('exit', 'wrap'))
		or (kind = 'meeting' and first_id is not null and second_id is null and choice in ('skip', 'invited'))
		or (kind = 'intro' and first_id is not null and second_id is not null and first_id < second_id
			and choice in ('skip', 'not_fit', 'introduced'))
		or (kind = 'quiet' and first_id is not null and second_id is null and choice = 'followed_up')
	)
);

create unique index home_vendor_focus_permanent_intro
	on home_vendor_focus (user_id, first_id, second_id)
	where kind = 'intro' and choice in ('not_fit', 'introduced');

alter table home_vendor_focus enable row level security;
alter table home_vendor_focus force row level security;

create policy home_vendor_focus_read on home_vendor_focus for select to engine
	using (user_id = knowledge_partner());
create policy home_vendor_focus_add on home_vendor_focus for insert to engine
	with check (user_id = knowledge_partner());
create policy home_vendor_focus_wrap on home_vendor_focus for update to engine
	using (user_id = knowledge_partner() and kind = 'day' and choice = 'exit')
	with check (user_id = knowledge_partner() and kind = 'day' and choice = 'wrap');

grant select, insert, update (choice) on home_vendor_focus to engine;

create table doc_voice_curator (
	singleton boolean primary key default true check (singleton),
	user_id uuid not null,
	partner boolean generated always as (true) stored,
	foreign key (user_id, partner) references app_user (id, is_account_partner)
);
create table doc_voice_private (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default knowledge_partner(),
	activity_id uuid not null,
	audience text not null check (audience in ('client','vendor','lead','internal','other')),
	purpose text not null check (purpose in ('first','reply','follow_up','correction')),
	sample text not null check (sample ~ '\S' and char_length(sample) <= 1200),
	unique (owner_user_id, activity_id),
	foreign key (activity_id, owner_user_id) references email_mailbox (activity_id, user_id)
	  on delete cascade
);
create table doc_voice_house (
	id uuid primary key default gen_random_uuid(),
	kind text not null check (kind in ('example','profile')),
	audience text check (audience in ('client','vendor','lead','internal','other')),
	purpose text check (purpose in ('first','reply','follow_up','correction')),
	sample text not null check (sample ~ '\S' and char_length(sample) <= 1200),
	check ((kind = 'example' and audience is not null and purpose is not null)
	    or (kind = 'profile' and audience is null and purpose is null))
);
create unique index doc_voice_one_profile on doc_voice_house (kind) where kind = 'profile';

alter table doc_voice_curator enable row level security;
alter table doc_voice_private enable row level security;
alter table doc_voice_house enable row level security;
revoke all on doc_voice_curator, doc_voice_private, doc_voice_house from public, engine_reader, engine;
grant select on doc_voice_curator to engine;
grant select, delete on doc_voice_private, doc_voice_house to engine;
grant insert (activity_id, audience, purpose, sample) on doc_voice_private to engine;
grant insert (kind, audience, purpose, sample) on doc_voice_house to engine;

create policy curator_self on doc_voice_curator for select to engine
	using (user_id = knowledge_partner());
create policy own_examples on doc_voice_private to engine
	using (owner_user_id = knowledge_partner())
	with check (owner_user_id = knowledge_partner());
create policy partner_style on doc_voice_house for select to engine
	using (knowledge_partner() is not null);
create policy publish_style on doc_voice_house for insert to engine
	with check (exists (select from doc_voice_curator where user_id = knowledge_partner()));
create policy withdraw_style on doc_voice_house for delete to engine
	using (exists (select from doc_voice_curator where user_id = knowledge_partner()));

-- Doc background work and private daily briefs.
insert into job (slug, label) values ('doc_work', 'Doc background work')
on conflict (slug) do nothing;

create table doc_event (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	occurrence_key text not null unique check (occurrence_key ~ '\S'),
	kind text not null check (kind in (
		'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered', 'email_filed',
		'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
		'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
		'outreach_followup_draft'
	)),
	owner_user_id uuid not null references app_user,
	record_kind text not null check (record_kind ~ '\S'),
	record_id uuid not null,
	source_version text not null check (source_version ~ '\S'),
	detected_at timestamptz not null default now() check (isfinite(detected_at)),
	expires_at timestamptz check (isfinite(expires_at)),
	job_id uuid
);
create index doc_event_owner_recent on doc_event (owner_user_id, detected_at desc);
create index doc_event_owner_record on doc_event (owner_user_id, kind, record_kind, record_id);

create table doc_work (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	event_id uuid not null unique references doc_event(id),
	owner_user_id uuid not null references app_user,
	lane text not null default 'background' check (lane = 'background'),
	state text not null default 'queued' check (
		state in ('queued', 'working', 'ready', 'approved', 'rejected', 'nothing_to_do', 'expired', 'failed')
	),
	attempts smallint not null default 0 check (attempts >= 0),
	run_ceiling_seconds integer not null check (run_ceiling_seconds > 0),
	spend_ceiling_cents integer not null check (spend_ceiling_cents >= 0),
	expires_at timestamptz check (isfinite(expires_at)),
	claim_id uuid,
	claim_until timestamptz check (isfinite(claim_until)),
	renewed_at timestamptz check (isfinite(renewed_at)),
	runner text check (runner in ('mac', 'backup')),
	spent_cents integer not null default 0 check (spent_cents >= 0),
	title text check (title ~ '\S'),
	why_now text check (why_now ~ '\S'),
	finished_at timestamptz check (isfinite(finished_at)),
	decided_at timestamptz check (isfinite(decided_at)),
	decided_by_user_id uuid references app_user,
	reject_reason text check (reject_reason in ('already_handled', 'not_needed', 'wrong_record', 'too_early', 'other')),
	reject_note text check (reject_note ~ '\S'),
	failure text,
	failure_detail text check (failure_detail ~ '\S'),
	constraint doc_work_claim check (
		(state = 'working' and claim_id is not null and claim_until is not null and runner is not null)
		or (state <> 'working' and claim_id is null and claim_until is null)
	),
	constraint doc_work_result check (
		state not in ('ready', 'approved', 'rejected')
		or (title is not null and why_now is not null and finished_at is not null)
	),
	constraint doc_work_decision check (
		case when state in ('approved', 'rejected') then decided_at is not null and decided_by_user_id is not null
			else decided_at is null and decided_by_user_id is null end
		and (state = 'rejected') = (reject_reason is not null)
	),
	constraint doc_work_reject_note_reason check (reject_note is null or reject_reason is not null),
	constraint doc_work_failed_reason check (state <> 'failed' or failure is not null),
	-- Home and the scoreboard count reasons, so record names and model prose stay in failure_detail.
	constraint doc_work_failure_code check (failure ~ '^[a-z][a-z0-9_]{0,63}$'),
	constraint doc_work_failure_detail_state check (failure_detail is null or state = 'failed')
);
create index doc_work_owner_state on doc_work (owner_user_id, state, created_at);
create index doc_work_owner_lane_working on doc_work (owner_user_id, lane) where state = 'working';

alter table doc_event add constraint doc_event_job_id_fkey foreign key (job_id) references doc_work(id)
	deferrable initially deferred;

create table doc_brief (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null references app_user,
	on_date date not null,
	body jsonb not null check (jsonb_typeof(body) = 'object' and octet_length(body::text) <= 6144),
	sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
	built_at timestamptz not null default now() check (isfinite(built_at)),
	unique (owner_user_id, on_date)
);

alter table proposal add column doc_work_id uuid references doc_work(id);
alter table reply_draft add column doc_work_id uuid references doc_work(id);
create index proposal_doc_work on proposal (doc_work_id) where doc_work_id is not null;
create index reply_draft_doc_work on reply_draft (doc_work_id) where doc_work_id is not null;

alter table doc_preference_signal add column job_kind text check (job_kind in (
	'date_ahead', 'development_match', 'deal_no_next_step', 'deal_quiet', 'email_unanswered', 'email_filed',
	'signed_document_filed', 'call_finished', 'portal_upload', 'website_inquiry', 'collector_failed',
	'weekly_practice_list', 'weekly_call', 'weekly_update', 'deal_note_added',
	'outreach_followup_draft'
));
alter table doc_preference_signal drop constraint doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	);
grant insert (job_kind) on doc_preference_signal to engine;

alter table doc_event enable row level security;
alter table doc_work enable row level security;
alter table doc_brief enable row level security;

create policy doc_event_owner on doc_event for select to engine using (owner_user_id = knowledge_partner());
create policy doc_event_job on doc_event to engine using (current_setting('engine.job', true) = 'doc_work');

create policy doc_work_owner on doc_work for select to engine using (owner_user_id = knowledge_partner());
create policy doc_work_decide on doc_work for update to engine
	using (owner_user_id = knowledge_partner() and state = 'ready')
	with check (owner_user_id = knowledge_partner() and decided_by_user_id = owner_user_id
		and state in ('approved', 'rejected'));
create policy doc_work_job_read on doc_work for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
create policy doc_work_job_add on doc_work for insert to engine
	with check (current_setting('engine.job', true) = 'doc_work' and state = 'queued');
create policy doc_work_job_change on doc_work for update to engine
	using (current_setting('engine.job', true) = 'doc_work' and state not in ('approved', 'rejected'))
	with check (current_setting('engine.job', true) = 'doc_work' and state not in ('approved', 'rejected'));

create policy doc_brief_owner on doc_brief for select to engine using (owner_user_id = knowledge_partner());
create policy doc_brief_job on doc_brief to engine using (current_setting('engine.job', true) = 'doc_work');

revoke all on doc_event, doc_work, doc_brief from public, engine_reader;
grant select, insert on doc_event, doc_work, doc_brief to engine;
grant update (job_id) on doc_event to engine;
grant update (state, attempts, claim_id, claim_until, renewed_at, runner, spent_cents, title, why_now,
	finished_at, decided_at, decided_by_user_id, reject_reason, reject_note, failure, failure_detail) on doc_work to engine;
grant update (body, sources, built_at) on doc_brief to engine;

create function doc_brief_work()
returns table (id uuid, state text, decided_at timestamptz, reject_reason text)
language sql stable security invoker
begin atomic
	select w.id, w.state, w.decided_at, w.reject_reason from doc_work w
	where w.owner_user_id = knowledge_partner() and w.state in ('ready', 'rejected');
end;
revoke all on function doc_brief_work() from public, engine_reader;
grant execute on function doc_brief_work() to engine;

-- Confirmed personal Doc memory notes.
create table if not exists doc_memory_note (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default next.knowledge_partner() references app_user(id),
	key text not null default 'memory_note' check (key = 'memory_note'),
	scope text not null default 'personal' check (scope = 'personal'),
	note text not null constraint doc_memory_note_text check (
		char_length(note) between 1 and 500 and note ~ '^\S' and note ~ '\S$'),
	created_at timestamptz not null default now()
);

create index if not exists doc_memory_note_owner_recent on doc_memory_note (owner_user_id, created_at desc, id desc);

alter table doc_memory_note enable row level security;
drop policy if exists doc_memory_note_read on doc_memory_note;
create policy doc_memory_note_read on doc_memory_note for select to engine
	using (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);
drop policy if exists doc_memory_note_add on doc_memory_note;
create policy doc_memory_note_add on doc_memory_note for insert to engine
	with check (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);
drop policy if exists doc_memory_note_remove on doc_memory_note;
create policy doc_memory_note_remove on doc_memory_note for delete to engine
	using (owner_user_id = next.knowledge_partner() and nullif(current_setting('engine.job', true), '') is null);

revoke all on doc_memory_note from public, engine_reader;
grant select, delete on doc_memory_note to engine;
grant insert (note) on doc_memory_note to engine;

create table presentation_approved_brand (
	id uuid primary key default gen_random_uuid(),
	profile jsonb not null check (jsonb_typeof(profile) = 'object'),
	approved_by uuid not null references app_user
);
revoke all on presentation_approved_brand from public, engine_reader;
grant select on presentation_approved_brand to engine;

create table deal_presentation_revision (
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

create table deal_presentation_crop (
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

-- Keep this section in sync with add-first-time-senders.sql.
-- Mail from a sender no record knows stays private to its mailbox and files nothing (decision 2026-12-20).
create table if not exists first_time_sender_email (
	mailbox_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	message_id text not null check (message_id ~ '\S'),
	sender text not null check (sender = lower(btrim(sender)) and sender like '%_@_%'),
	sender_name text,
	subject text not null,
	preview text not null check (char_length(preview) <= 280),
	received_at timestamptz not null,
	recorded_at timestamptz not null default now(),
	state text not null default 'new' check (state in ('new', 'kept', 'not_ours')),
	primary key (mailbox_user_id, message_id),
	foreign key (mailbox_user_id, is_account_partner) references app_user (id, is_account_partner)
);
create index if not exists first_time_sender_email_sender on first_time_sender_email (mailbox_user_id, sender);
create index if not exists first_time_sender_email_recorded on first_time_sender_email (mailbox_user_id, recorded_at);

alter table first_time_sender_email enable row level security;
drop policy if exists first_time_sender_email_owner on first_time_sender_email;
create policy first_time_sender_email_owner on first_time_sender_email for select to engine
	using (mailbox_user_id = knowledge_partner());
drop policy if exists first_time_sender_email_decide on first_time_sender_email;
create policy first_time_sender_email_decide on first_time_sender_email for update to engine
	using (mailbox_user_id = knowledge_partner()) with check (mailbox_user_id = knowledge_partner());
drop policy if exists first_time_sender_email_capture on first_time_sender_email;
create policy first_time_sender_email_capture on first_time_sender_email for select to engine
	using (current_setting('engine.job', true) = 'mail_capture'
		and mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid);
drop policy if exists first_time_sender_email_record on first_time_sender_email;
create policy first_time_sender_email_record on first_time_sender_email for insert to engine
	with check (current_setting('engine.job', true) = 'mail_capture'
		and mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid and state <> 'kept');
revoke all on first_time_sender_email from public, engine_reader;
grant select, insert on first_time_sender_email to engine;
grant update (state) on first_time_sender_email to engine;

-- Keep this section in sync with add-doc-acts-playbook.sql.
-- Decision 5 / 03-P1: completing accepted workflow_step steps ticks deal_todo_progress,
-- and background doc_work can mark unambiguous playbook steps done under Doc handled with Undo.
alter table proposal drop constraint if exists proposal_merged_step_decided;
alter table proposal add constraint proposal_merged_step_decided check (merged_step_id is null or
	(kind in ('next_step', 'workflow_step') and status = 'accepted'));

create or replace function tick_workflow_step_progress(p_step_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	completed next_step%rowtype;
begin
	select * into completed from next_step
	where id = p_step_id and resolution = 'done' and done_at is not null;
	if not found or completed.deal_id is null then return; end if;
	perform from deal where id = completed.deal_id for no key update;
	insert into deal_todo_progress (deal_id, todo_key, completed_at)
	select distinct completed.deal_id, p.todo_key, completed.done_at
	from proposal p
	where p.deal_id = completed.deal_id
		and p.kind = 'workflow_step'
		and p.status = 'accepted'
		and p.todo_key is not null
		and (p.id = p_step_id or p.merged_step_id = p_step_id)
	order by p.todo_key
	on conflict (deal_id, todo_key) do update
		set completed_at = coalesce(deal_todo_progress.completed_at, excluded.completed_at)
		where deal_todo_progress.completed_at is null
			and deal_todo_progress.skip_reason is null;
end $$;
revoke all on function tick_workflow_step_progress(uuid) from public;
grant execute on function tick_workflow_step_progress(uuid) to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text, outcome text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason,
		completion_outcome = outcome
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.deal_id is not null then
		perform tick_workflow_step_progress(step_id);
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id, purpose)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id, completed.purpose)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

create or replace function write_auto_deal_todo_result(p_deal_id uuid, p_todo_key text, p_result_summary text,
	p_result_detail text, p_completed_at timestamptz)
returns table (deal_id uuid, todo_key text, status text, completed boolean)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	applicable boolean;
	progress deal_todo_progress;
begin
	if acting_job not in ('mail_capture', 'doc_work') or acting_job is null
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended mail capture or doc work can record an automatic to-do result';
	end if;
	if (p_result_summary ~ '\S' and char_length(p_result_summary) <= 300
		and p_result_detail ~ '\S' and char_length(p_result_detail) <= 2000) is not true then
		raise check_violation using message = 'automatic to-do results require a summary and detail within their length limits';
	end if;

	perform from deal where id = p_deal_id for update;
	if not found then
		raise no_data_found using message = 'deal not found';
	end if;

	perform set_config('engine.job', 'workflow_suggestions', true);
	select exists (select from workflow_steps_for_deal(p_deal_id) s where s.todo_key = p_todo_key) into applicable;
	perform set_config('engine.job', acting_job, true);
	if not applicable then
		raise check_violation using message = 'automatic results require an applicable to-do',
			constraint = 'deal_todo_progress_applicable';
	end if;

	select p.* into progress from deal_todo_progress p
	where (p.deal_id, p.todo_key) = (p_deal_id, p_todo_key);
	if progress.skip_reason is not null then
		return query select p_deal_id, p_todo_key, 'skipped_preserved'::text, progress.completed_at is not null;
	elsif progress.changed_by_user_id is not null then
		return query select p_deal_id, p_todo_key, 'partner_preserved'::text, progress.completed_at is not null;
	elsif progress.completed_at is not null then
		return query select p_deal_id, p_todo_key, 'completion_preserved'::text, true;
	else
		insert into deal_todo_progress as p (deal_id, todo_key, completed_at, result_summary, result_detail)
		values (p_deal_id, p_todo_key, p_completed_at, p_result_summary, p_result_detail)
		on conflict on constraint deal_todo_progress_pkey do update set
			result_summary = excluded.result_summary, result_detail = excluded.result_detail,
			completed_at = coalesce(p.completed_at, excluded.completed_at)
		where p.skip_reason is null and p.changed_by_user_id is null
		returning p.* into progress;
		return query select p_deal_id, p_todo_key, 'saved'::text, progress.completed_at is not null;
	end if;
end $$;
revoke execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) from public;
grant execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) to engine;

create table if not exists doc_handled_playbook_step (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	todo_key text not null references todo (key),
	completed_at timestamptz not null check (isfinite(completed_at)),
	result_summary text not null check (result_summary ~ '\S' and char_length(result_summary) <= 300),
	result_detail text not null check (result_detail ~ '\S' and char_length(result_detail) <= 2000),
	source_activity_id uuid references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (deal_id, todo_key) references deal_todo_progress (deal_id, todo_key),
	unique (doc_work_id, deal_id, todo_key),
	constraint doc_handled_playbook_step_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_playbook_step_owner on doc_handled_playbook_step (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_playbook_step_progress on doc_handled_playbook_step (deal_id, todo_key);

alter table doc_handled_playbook_step enable row level security;
drop policy if exists doc_handled_playbook_step_owner on doc_handled_playbook_step;
create policy doc_handled_playbook_step_owner on doc_handled_playbook_step
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_playbook_step_job_read on doc_handled_playbook_step;
create policy doc_handled_playbook_step_job_read on doc_handled_playbook_step
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_playbook_step_job on doc_handled_playbook_step;
create policy doc_handled_playbook_step_job on doc_handled_playbook_step
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_playbook_step.doc_work_id
				and w.owner_user_id = doc_handled_playbook_step.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_playbook_step from public, engine_reader;
grant select on doc_handled_playbook_step to engine, engine_reader;
grant insert on doc_handled_playbook_step to engine;

create or replace function undo_doc_handled_playbook_step(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_playbook_step;
	progress deal_todo_progress;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a handled playbook step';
	end if;
	select * into handled from doc_handled_playbook_step
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	select * into handled from doc_handled_playbook_step
	where id = p_id and owner_user_id = partner for update;
	if not found then
		return 'not_found';
	end if;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	select * into progress from deal_todo_progress
	where (deal_id, todo_key) = (handled.deal_id, handled.todo_key) for update;
	if not found
		or progress.completed_at is distinct from handled.completed_at
		or progress.skip_reason is not null
		or progress.result_summary is distinct from handled.result_summary
		or progress.result_detail is distinct from handled.result_detail
		or progress.changed_by_user_id is not null
		or progress.changed_by_job is distinct from 'doc_work' then
		return 'version_conflict';
	end if;
	update deal_todo_progress
	set completed_at = null, result_summary = null, result_detail = null
	where (deal_id, todo_key) = (handled.deal_id, handled.todo_key);
	update doc_handled_playbook_step
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_playbook_step(uuid) from public;
grant execute on function undo_doc_handled_playbook_step(uuid) to engine;

alter table doc_preference_signal drop constraint if exists doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip', 'undo_playbook_step') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	);

-- 01-P1 / 13-F1 / 13-F6: each Engine scheduled job and Mac job's latest run, with recent runs, for System health and Joe's stopped-job email.
insert into job (slug, label) values ('job_health', 'Job health') on conflict (slug) do nothing;

create table if not exists job_health (
	id uuid primary key default gen_random_uuid(),
	job_name text not null check (job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
	source text not null check (source in ('engine_cron', 'mac_job')),
	owner_user_id uuid references app_user (id),
	last_started_at timestamptz not null check (isfinite(last_started_at)),
	last_finished_at timestamptz not null check (isfinite(last_finished_at) and last_finished_at >= last_started_at),
	last_ok_at timestamptz check (last_ok_at is null or isfinite(last_ok_at)),
	last_outcome text not null check (last_outcome in ('ok', 'failed')),
	-- failureKind() tokens only: a SQLSTATE or an error class name, never a message.
	last_failure_kind text check (last_failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'),
	consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
	commit_sha text check (commit_sha ~ '^[0-9a-f]{7,40}$'),
	expected_interval_minutes integer check (expected_interval_minutes > 0 and expected_interval_minutes <= 43200),
	alert_open boolean not null default false,
	last_alerted_at timestamptz check (last_alerted_at is null or isfinite(last_alerted_at)),
	updated_at timestamptz not null default now() check (isfinite(updated_at)),
	unique nulls not distinct (job_name, owner_user_id),
	constraint job_health_failure_evidence check ((last_outcome = 'failed') = (last_failure_kind is not null)),
	constraint job_health_failure_count check ((last_outcome = 'failed') = (consecutive_failures > 0))
);

create table if not exists job_run (
	id uuid primary key default gen_random_uuid(),
	job_name text not null check (job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
	source text not null check (source in ('engine_cron', 'mac_job')),
	owner_user_id uuid references app_user (id),
	started_at timestamptz not null check (isfinite(started_at)),
	finished_at timestamptz not null check (isfinite(finished_at) and finished_at >= started_at),
	outcome text not null check (outcome in ('ok', 'failed')),
	failure_kind text check (failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'),
	commit_sha text check (commit_sha ~ '^[0-9a-f]{7,40}$'),
	unique nulls not distinct (job_name, owner_user_id, started_at),
	constraint job_run_failure_evidence check ((outcome = 'failed') = (failure_kind is not null))
);
create index if not exists job_run_recent on job_run (job_name, started_at desc);

alter table job_health enable row level security;
alter table job_run enable row level security;
drop policy if exists job_health_read on job_health;
create policy job_health_read on job_health for select to engine, engine_reader using (true);
drop policy if exists job_health_job_insert on job_health;
create policy job_health_job_insert on job_health for insert to engine
	with check (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_health_job_update on job_health;
create policy job_health_job_update on job_health for update to engine
	using (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_run_read on job_run;
create policy job_run_read on job_run for select to engine, engine_reader using (true);
drop policy if exists job_run_job_insert on job_run;
create policy job_run_job_insert on job_run for insert to engine
	with check (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_run_job_prune on job_run;
create policy job_run_job_prune on job_run for delete to engine
	using (nullif(current_setting('engine.job', true), '') is not null);
revoke all on job_health, job_run from public;
grant select on job_health, job_run to engine, engine_reader;
grant insert on job_health, job_run to engine;
grant update (source, last_started_at, last_finished_at, last_ok_at, last_outcome,
	last_failure_kind, consecutive_failures, commit_sha, expected_interval_minutes, alert_open,
	last_alerted_at, updated_at) on job_health to engine;
grant delete on job_run to engine;

-- Call capture sessions file one call report to each deal it names.
create table if not exists call_capture_session (
	source_session_id uuid primary key,
	owner_user_id uuid not null references app_user,
	claim_hash text not null check (claim_hash ~ '^[a-f0-9]{64}$'),
	scope_hash text not null check (scope_hash ~ '^[a-f0-9]{64}$'),
	started_at timestamptz not null check (isfinite(started_at)),
	transfer_hash text check (transfer_hash ~ '^[a-f0-9]{64}$'),
	candidates_hash text check (candidates_hash ~ '^[a-f0-9]{64}$'),
	report_hash text check (report_hash ~ '^[a-f0-9]{64}$'),
	activity_id uuid unique references activity,
	filed_deal_ids uuid[],
	check ((transfer_hash is null) = (candidates_hash is null)),
	check ((report_hash is null) = (activity_id is null)),
	check ((report_hash is null) = (filed_deal_ids is null)),
	check (report_hash is null or transfer_hash is not null)
);

create table if not exists call_capture_deal (
	source_session_id uuid not null references call_capture_session,
	deal_id uuid not null,
	primary key (source_session_id, deal_id)
);

create table if not exists call_capture_recipient (
	source_session_id uuid not null,
	deal_id uuid not null,
	party_id uuid not null,
	email text not null,
	primary key (source_session_id, deal_id, party_id),
	foreign key (source_session_id, deal_id) references call_capture_deal
);

create table if not exists call_capture_effect (
	source_session_id uuid not null,
	effect_key text not null check (effect_key ~ '^[a-zA-Z0-9_:-]{1,100}$'),
	deal_id uuid not null,
	kind text not null check (kind in ('log_call', 'next_step', 'phase_move', 'email_draft')),
	payload jsonb not null check (jsonb_typeof(payload) = 'object'),
	recipient_party_id uuid,
	content_hash text check (content_hash ~ '^[a-f0-9]{64}$'),
	draft_decision text check (draft_decision in ('approved', 'dismissed')),
	proposal_id uuid references proposal,
	applied jsonb check (jsonb_typeof(applied) = 'object'),
	refusal text,
	undone_at timestamptz,
	check (undone_at is null or applied is not null),
	primary key (source_session_id, effect_key),
	foreign key (source_session_id, deal_id) references call_capture_deal,
	foreign key (source_session_id, deal_id, recipient_party_id) references call_capture_recipient,
	check ((kind = 'email_draft') = (recipient_party_id is not null)),
	check ((kind = 'email_draft') = (content_hash is not null)),
	check (kind = 'email_draft' or draft_decision is null),
	check (kind <> 'email_draft' or num_nonnulls(proposal_id, applied) = 0),
	check (num_nonnulls(proposal_id, applied, refusal) <= 1)
);

create or replace function keep_call_capture_batch_hashes() returns trigger
language plpgsql as $$
begin
	if old.transfer_hash is not null and
		(new.transfer_hash, new.candidates_hash) is distinct from (old.transfer_hash, old.candidates_hash) then
		raise check_violation using constraint = 'call_capture_batch_hashes_immutable',
			message = 'a call capture batch can only be set once';
	end if;
	return new;
end $$;

create or replace trigger call_capture_batch_hashes_immutable
	before update of transfer_hash, candidates_hash on call_capture_session
	for each row execute function keep_call_capture_batch_hashes();

grant select, insert on call_capture_session, call_capture_deal, call_capture_recipient, call_capture_effect to engine;
grant update (transfer_hash, candidates_hash, report_hash, activity_id, filed_deal_ids) on call_capture_session to engine;
grant update (proposal_id, applied, refusal, draft_decision, undone_at) on call_capture_effect to engine;

-- Doc asks a partner before writing files, running commands or changing outside systems.
create table if not exists doc_approval_request (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	turn_id uuid not null,
	claim_id uuid not null,
	capability text not null check (capability in ('file_write', 'command_execution', 'external_change')),
	target text not null check (length(btrim(target)) between 1 and 2048),
	limits text not null check (length(btrim(limits)) between 1 and 2048),
	decision text check (decision in ('approve', 'deny')),
	file_binding jsonb,
	unique (id, owner_user_id, decision),
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade
);

create unique index if not exists doc_approval_one_pending
	on doc_approval_request (turn_id, claim_id) where decision is null;

create table if not exists doc_grant (
	id uuid primary key,
	owner_user_id uuid not null,
	decision text not null generated always as ('approve') stored,
	revoked_at timestamptz,
	foreign key (id, owner_user_id, decision)
		references doc_approval_request (id, owner_user_id, decision) on delete cascade
);

alter table doc_approval_request enable row level security;
alter table doc_grant enable row level security;
drop policy if exists doc_approval_owner on doc_approval_request;
drop policy if exists doc_grant_owner on doc_grant;
create policy doc_approval_owner on doc_approval_request to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
create policy doc_grant_owner on doc_grant to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
revoke all on doc_approval_request, doc_grant from public, engine_reader;
grant select, insert on doc_approval_request to engine;
grant select on doc_grant to engine;
grant update (decision) on doc_approval_request to engine;
grant insert on doc_grant to engine;
grant update (revoked_at) on doc_grant to engine;

-- Doc preferences a partner sets for themselves or the team.
create table if not exists doc_preference_key (
	key text primary key check (key ~ '^[a-z][a-z_]{0,63}$'),
	label text not null check (label ~ '\S'),
	scope text not null check (scope in ('personal', 'team')),
	default_value text not null,
	unique (key, scope)
);

create table if not exists doc_preference_option (
	key text not null references doc_preference_key,
	value text not null check (value ~ '^[a-z][a-z_]{0,63}$'),
	label text not null check (label ~ '\S'),
	position integer not null check (position > 0),
	primary key (key, value),
	unique (key, position)
);

create table if not exists doc_preference (
	id uuid primary key default gen_random_uuid(),
	key text not null,
	scope text not null,
	owner_user_id uuid,
	is_account_partner boolean not null generated always as (true) stored,
	value text not null,
	changed_by_user_id uuid not null default nullif(current_setting('engine.user_id', true), '')::uuid,
	updated_at timestamptz not null default statement_timestamp(),
	unique nulls not distinct (key, owner_user_id),
	foreign key (key, scope) references doc_preference_key (key, scope),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (changed_by_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (key, value) references doc_preference_option (key, value),
	check ((owner_user_id is null) = (scope = 'team'))
);

alter table doc_preference enable row level security;
drop policy if exists doc_preference_partner on doc_preference;
create policy doc_preference_partner on doc_preference to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (
		select from app_user actor
		where actor.id = nullif(current_setting('engine.user_id', true), '')::uuid
			and actor.is_account_partner
			and (owner_user_id is null or actor.id = owner_user_id)
	)
)
with check (
	nullif(current_setting('engine.job', true), '') is null
	and changed_by_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and (owner_user_id is null or owner_user_id = changed_by_user_id)
);
revoke all on doc_preference_key, doc_preference_option, doc_preference from public, engine_reader;
grant select on doc_preference_key, doc_preference_option to engine;
grant select, insert, delete on doc_preference to engine;
grant update (value, updated_at, changed_by_user_id) on doc_preference to engine;

insert into doc_preference_key (key, label, scope, default_value) values
	('draft_length', 'Draft length', 'personal', 'standard'),
	('deal_comparison_format', 'Deal comparison format', 'team', 'side_by_side_table')
on conflict do nothing;

insert into doc_preference_option (key, value, label, position) values
	('draft_length', 'standard', 'Standard', 1),
	('draft_length', 'short', 'Short', 2),
	('draft_length', 'detailed', 'Detailed', 3),
	('deal_comparison_format', 'side_by_side_table', 'Side-by-side table', 1),
	('deal_comparison_format', 'one_section_per_deal', 'One section per deal', 2)
on conflict do nothing;

alter table doc_preference_key add constraint doc_preference_key_default_option
	foreign key (key, default_value) references doc_preference_option
	deferrable initially deferred;

-- Phone push events and deal watches. Devices, commands and deliveries stay in
-- add-partner-push-devices.sql because they reference partner-auth.sql's doctorcre_auth tables.
create table if not exists partner_push_event (
	id uuid not null,
	user_id uuid not null references app_user,
	target_ref text check (target_ref ~ '^al1_[A-Za-z0-9_-]{1,120}$'),
	update_id uuid,
	foreign key (update_id, user_id) references home_update (id, user_id) on delete cascade,
	primary key (id, user_id)
);

create table if not exists deal_watch_cursor (
	user_id uuid primary key references app_user on delete cascade,
	snapshot pg_snapshot not null,
	material_floor timestamptz not null,
	catch_up_after timestamptz
);
create table if not exists deal_watch_subscription (
	user_id uuid not null references app_user on delete cascade,
	deal_id uuid not null references deal on delete cascade,
	state text not null check (state in ('watching', 'paused', 'removed')),
	include_self boolean not null default true,
	material_floor timestamptz not null,
	floor_snapshot pg_snapshot,
	primary key (user_id, deal_id)
);
create table if not exists deal_watch_delivery (
	user_id uuid not null references app_user on delete cascade,
	deal_id uuid not null references deal on delete cascade,
	source_key text not null check (source_key ~ '\S'),
	update_id uuid,
	foreign key (update_id, user_id) references home_update (id, user_id) on delete cascade,
	primary key (user_id, deal_id, source_key)
);

revoke all on partner_push_event, deal_watch_cursor, deal_watch_subscription, deal_watch_delivery from public, engine_reader;
grant select, insert, update on deal_watch_cursor, deal_watch_subscription, deal_watch_delivery to engine;
grant select, insert on partner_push_event to engine;

-- A partner's "Not mine" choice keeps matching background Doc work out of their own queue until they undo it.
create table if not exists doc_exclusion_rule (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default next.knowledge_partner() references app_user(id),
	scope text not null check (scope in ('sender_email', 'sender_domain', 'deal', 'work_kind')),
	match_value text not null,
	label text not null check (label ~ '\S' and char_length(label) <= 200),
	reason text not null check (reason ~ '\S' and char_length(reason) <= 500),
	source_card_id text check (source_card_id ~ '\S' and char_length(source_card_id) <= 200),
	hit_count integer not null default 0 check (hit_count >= 0),
	last_matched_at timestamptz check (isfinite(last_matched_at)),
	created_at timestamptz not null default now(),
	revoked_at timestamptz check (isfinite(revoked_at)),
	constraint doc_exclusion_rule_match check (
		match_value = lower(btrim(match_value)) and char_length(match_value) <= 320 and case scope
			when 'sender_email' then match_value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
			when 'sender_domain' then match_value ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'
			when 'deal' then match_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
			else match_value ~ '^[a-z][a-z_]{0,63}$' end)
);
create unique index if not exists doc_exclusion_rule_active_uidx on doc_exclusion_rule (owner_user_id, scope, match_value)
	where revoked_at is null;

alter table doc_exclusion_rule enable row level security;
drop policy if exists doc_exclusion_rule_owner on doc_exclusion_rule;
create policy doc_exclusion_rule_owner on doc_exclusion_rule for all to engine
	using (owner_user_id = next.knowledge_partner())
	with check (owner_user_id = next.knowledge_partner());
drop policy if exists doc_exclusion_rule_job_read on doc_exclusion_rule;
create policy doc_exclusion_rule_job_read on doc_exclusion_rule for select to engine
	using (current_setting('engine.job', true) = 'doc_work' and revoked_at is null);
drop policy if exists doc_exclusion_rule_job_hit on doc_exclusion_rule;
create policy doc_exclusion_rule_job_hit on doc_exclusion_rule for update to engine
	using (current_setting('engine.job', true) = 'doc_work' and revoked_at is null)
	with check (current_setting('engine.job', true) = 'doc_work' and revoked_at is null);

revoke all on doc_exclusion_rule from public, engine_reader;
grant select on doc_exclusion_rule to engine;
grant insert (scope, match_value, label, reason, source_card_id) on doc_exclusion_rule to engine;
grant update (hit_count, last_matched_at, revoked_at) on doc_exclusion_rule to engine;

-- Decision 5 / 02-D5: background doc_work fills a deal's empty kind, reason, market or closed value
-- from clear evidence, never over a value already there, under Doc handled with Undo.
create table if not exists doc_handled_deal_fact (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	field_name text not null check (field_name in ('kind', 'reason', 'market_id', 'closed_value')),
	filled_value text not null check (filled_value ~ '\S' and char_length(filled_value) <= 200),
	display_value text not null check (display_value ~ '\S' and char_length(display_value) <= 300),
	evidence_summary text not null check (evidence_summary ~ '\S' and char_length(evidence_summary) <= 500),
	source_activity_id uuid references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	unique (doc_work_id, deal_id, field_name),
	constraint doc_handled_deal_fact_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_deal_fact_owner on doc_handled_deal_fact (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_deal_fact_deal on doc_handled_deal_fact (deal_id, field_name);

alter table doc_handled_deal_fact enable row level security;
drop policy if exists doc_handled_deal_fact_owner on doc_handled_deal_fact;
create policy doc_handled_deal_fact_owner on doc_handled_deal_fact
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_deal_fact_job_read on doc_handled_deal_fact;
create policy doc_handled_deal_fact_job_read on doc_handled_deal_fact
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_deal_fact_job on doc_handled_deal_fact;
create policy doc_handled_deal_fact_job on doc_handled_deal_fact
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_deal_fact.doc_work_id
				and w.owner_user_id = doc_handled_deal_fact.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_deal_fact from public, engine_reader;
grant select on doc_handled_deal_fact to engine, engine_reader;
grant insert on doc_handled_deal_fact to engine;

-- Applied while the deal still holds the filled value and Doc's fill is that field's latest change.
create or replace function doc_handled_deal_fact_state(handled doc_handled_deal_fact)
returns text
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select case
		when handled.undone_at is not null then 'undone'
		when (
			select case handled.field_name
				when 'kind' then d.kind
				when 'reason' then d.reason
				when 'market_id' then d.market_id::text
				when 'closed_value' then d.closed_value::text
			end
			from deal d where d.id = handled.deal_id
		) is distinct from handled.filled_value then 'changed'
		when (
			select c.changed_by_job = 'doc_work' and c.changed_by_user_id is null and c.changed_at = handled.handled_at
			from change c
			where c.table_name = 'deal' and c.record = jsonb_build_object('id', handled.deal_id)
				-- A target town chosen since in Doc's market keeps that market, even once the town is cleared.
				and (c.new_value ? handled.field_name or handled.field_name = 'market_id' and c.new_value ? 'market_city')
			order by c.id desc limit 1
		) then 'applied'
		else 'changed'
	end
$$;
revoke all on function doc_handled_deal_fact_state(doc_handled_deal_fact) from public;
grant execute on function doc_handled_deal_fact_state(doc_handled_deal_fact) to engine, engine_reader;

create or replace function write_auto_deal_fact(p_deal_id uuid, p_field_name text, p_value text)
returns table (status text, filled_value text, display_value text)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	target deal;
	canonical text;
	label text;
begin
	if nullif(current_setting('engine.job', true), '') is distinct from 'doc_work'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended doc work can fill a missing deal fact';
	end if;
	select * into target from deal where id = p_deal_id for no key update;
	if not found then
		raise no_data_found using message = 'deal not found';
	end if;
	case p_field_name
		when 'kind' then
			select k.slug, k.label into canonical, label from deal_kind k where k.slug = p_value;
		when 'reason' then
			select r.slug, r.label into canonical, label from deal_reason r where r.slug = p_value;
		when 'market_id' then
			select m.id::text, m.name into canonical, label from market m where m.id = p_value::uuid;
		when 'closed_value' then
			select v::text, '$' || to_char(v, case when v = trunc(v) then 'FM999,999,999,990' else 'FM999,999,999,990.00' end)
			into canonical, label
			from (select p_value::numeric(14, 2) as v) amount
			where v > 0 and v <> 'NaN';
		else
			raise check_violation using message = 'Doc fills only a deal kind, reason, market or closed value',
				constraint = 'doc_handled_deal_fact_field_name_check';
	end case;
	if canonical is null then
		raise foreign_key_violation using message = 'a filled deal fact names a known value';
	end if;
	if (case p_field_name
		when 'kind' then target.kind
		when 'reason' then target.reason
		when 'market_id' then target.market_id::text
		else target.closed_value::text
	end) is not null then
		return query select 'preserved'::text, null::text, null::text;
		return;
	end if;
	update deal set
		kind = case when p_field_name = 'kind' then canonical else kind end,
		reason = case when p_field_name = 'reason' then canonical else reason end,
		market_id = case when p_field_name = 'market_id' then canonical::uuid else market_id end,
		closed_value = case when p_field_name = 'closed_value' then canonical::numeric(14, 2) else closed_value end
	where id = p_deal_id;
	return query select 'saved'::text, canonical, label;
end $$;
revoke all on function write_auto_deal_fact(uuid, text, text) from public;
grant execute on function write_auto_deal_fact(uuid, text, text) to engine;

create or replace function undo_doc_handled_deal_fact(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_deal_fact;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a filled deal fact';
	end if;
	select * into handled from doc_handled_deal_fact
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	select * into handled from doc_handled_deal_fact
	where id = p_id and owner_user_id = partner for update;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	if doc_handled_deal_fact_state(handled) <> 'applied' then
		return 'version_conflict';
	end if;
	update deal set
		kind = case when handled.field_name = 'kind' then null else kind end,
		reason = case when handled.field_name = 'reason' then null else reason end,
		market_id = case when handled.field_name = 'market_id' then null else market_id end,
		closed_value = case when handled.field_name = 'closed_value' then null else closed_value end
	where id = handled.deal_id;
	update doc_handled_deal_fact
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_deal_fact(uuid) from public;
grant execute on function undo_doc_handled_deal_fact(uuid) to engine;

-- #4449: background doc_work links an outside participant a filed email proves, and adds the contact when no record
-- holds them, under Doc handled with Undo.
create table if not exists doc_handled_deal_contact (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	-- Emptied when Undo removes the record, so a party still named here is one that remains.
	party_id uuid references party (id) on delete set null,
	party_name text not null check (party_name ~ '\S' and char_length(party_name) <= 120),
	email email_address not null,
	role text not null references role (slug)
		check (role in ('listing_agent', 'attorney', 'lender', 'property_owner', 'landlord_rep', 'developer', 'client_contact')),
	created_contact boolean not null,
	created_company_id uuid references party (id) on delete set null,
	company_name text check (company_name ~ '\S' and char_length(company_name) <= 120),
	identity_quote text not null check (identity_quote ~ '\S' and char_length(identity_quote) <= 500),
	identity_activity_id uuid not null references activity (id),
	role_quote text not null check (role_quote ~ '\S' and char_length(role_quote) <= 500),
	role_activity_id uuid not null references activity (id),
	source_activity_id uuid not null references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	unique (doc_work_id, deal_id, email),
	constraint doc_handled_deal_contact_company_with_contact check (
		(created_company_id is null or company_name is not null) and (company_name is null or created_contact)),
	constraint doc_handled_deal_contact_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_deal_contact_owner on doc_handled_deal_contact (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_deal_contact_deal on doc_handled_deal_contact (deal_id, email);

alter table doc_handled_deal_contact enable row level security;
drop policy if exists doc_handled_deal_contact_owner on doc_handled_deal_contact;
create policy doc_handled_deal_contact_owner on doc_handled_deal_contact
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_deal_contact_job_read on doc_handled_deal_contact;
create policy doc_handled_deal_contact_job_read on doc_handled_deal_contact
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_deal_contact_job on doc_handled_deal_contact;
create policy doc_handled_deal_contact_job on doc_handled_deal_contact
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_deal_contact.doc_work_id
				and w.owner_user_id = doc_handled_deal_contact.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_deal_contact from public, engine_reader;
grant select on doc_handled_deal_contact to engine, engine_reader;
grant insert on doc_handled_deal_contact to engine;

-- A receipt and the rows it covers share one transaction time, so no row needs its own revision kept beside it.
create or replace function doc_work_insert_stands(p_table text, p_record jsonb, p_at timestamptz)
returns boolean
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce((
		select c.action = 'insert' and c.changed_by_job = 'doc_work' and c.changed_by_user_id is null and c.changed_at = p_at
		from change c
		where c.table_name = p_table and c.record = p_record
		order by c.id desc limit 1
	), false)
$$;
revoke all on function doc_work_insert_stands(text, jsonb, timestamptz) from public;
grant execute on function doc_work_insert_stands(text, jsonb, timestamptz) to engine, engine_reader;

create or replace function doc_handled_deal_contact_state(handled doc_handled_deal_contact)
returns text
language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select case
		when handled.undone_at is not null then 'undone'
		when doc_work_insert_stands('deal_party', jsonb_build_object(
			'deal_id', handled.deal_id, 'party_id', handled.party_id, 'role', handled.role), handled.handled_at) then 'applied'
		else 'changed'
	end
$$;
revoke all on function doc_handled_deal_contact_state(doc_handled_deal_contact) from public;
grant execute on function doc_handled_deal_contact_state(doc_handled_deal_contact) to engine, engine_reader;

-- Read from the catalog, so a table added later also keeps a record it points at, whatever its own delete rule.
create or replace function row_is_referenced(p_table regclass, p_row jsonb, p_except regclass[])
returns boolean
language plpgsql stable set search_path = pg_catalog, next, pg_temp as $$
declare
	pointer record;
	found_row boolean;
begin
	for pointer in
		select c.conrelid::regclass as tbl,
			string_agg(format('%I = ($1 ->> %L)::%s', a.attname, target.attname, format_type(target.atttypid, null)), ' and ') as matches
		from pg_constraint c
		cross join lateral unnest(c.conkey, c.confkey) as key (col, target_col)
		join pg_attribute a on a.attrelid = c.conrelid and a.attnum = key.col
		join pg_attribute target on target.attrelid = c.confrelid and target.attnum = key.target_col
		where c.contype = 'f' and c.confrelid = p_table and c.conrelid <> all (p_except)
		group by c.oid, c.conrelid
	loop
		execute format('select exists (select from %s where %s)', pointer.tbl, pointer.matches) into found_row using p_row;
		if found_row then
			return true;
		end if;
	end loop;
	return false;
end $$;
revoke all on function row_is_referenced(regclass, jsonb, regclass[]) from public;

create or replace function undo_doc_handled_deal_contact(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_deal_contact;
	link deal_party;
	contact party;
	company party;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a linked deal contact';
	end if;
	select * into handled from doc_handled_deal_contact
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	-- Held, so until this ends nothing new can point at a record it removes.
	perform from party where id in (handled.party_id, handled.created_company_id) order by id for update;
	select * into handled from doc_handled_deal_contact
	where id = p_id and owner_user_id = partner for update;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	-- Every row is locked before its history is read, so a change saved while this waited counts.
	select * into link from deal_party
	where (deal_id, party_id, role) = (handled.deal_id, handled.party_id, handled.role) for update;
	if not found or doc_handled_deal_contact_state(handled) <> 'applied' then
		return 'version_conflict';
	end if;
	perform from party_email where party_id = handled.party_id for update;
	perform from party_phone where party_id = handled.party_id for update;
	perform from party_company where person_id = handled.party_id for update;
	if row_is_referenced('deal_party', to_jsonb(link), '{}') then
		return 'version_conflict';
	end if;
	delete from deal_party where (deal_id, party_id, role) = (link.deal_id, link.party_id, link.role);
	update doc_handled_deal_contact
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;

	select * into contact from party where id = handled.party_id;
	if handled.created_contact
		and doc_work_insert_stands('party', jsonb_build_object('id', contact.id), handled.handled_at)
		and not exists (
			select from (
				select 'party_email' as tbl, id from party_email where party_id = contact.id
				union all select 'party_phone', id from party_phone where party_id = contact.id
				union all select 'party_company', id from party_company where person_id = contact.id
			) child
			where not doc_work_insert_stands(child.tbl, jsonb_build_object('id', child.id), handled.handled_at)
		)
		-- A fact a partner took off the contact is an edit too, though no row is left to show it.
		and not exists (
			select from change c
			where c.table_name in ('party_email', 'party_phone', 'party_company') and c.action = 'delete'
				and contact.id::text in (c.old_value ->> 'party_id', c.old_value ->> 'person_id')
		)
		and not row_is_referenced('party', to_jsonb(contact),
			array['party_email', 'party_phone', 'party_company', 'doc_handled_deal_contact']::regclass[]) then
		delete from party_email where party_id = contact.id;
		delete from party_phone where party_id = contact.id;
		delete from party_company where person_id = contact.id;
		delete from party where id = contact.id;
	end if;

	select * into company from party where id = handled.created_company_id;
	if found
		and doc_work_insert_stands('party', jsonb_build_object('id', company.id), handled.handled_at)
		and not row_is_referenced('party', to_jsonb(company), array['doc_handled_deal_contact']::regclass[]) then
		delete from party where id = company.id;
	end if;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_deal_contact(uuid) from public;
grant execute on function undo_doc_handled_deal_contact(uuid) to engine;

alter table doc_preference_signal drop constraint if exists doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip', 'undo_playbook_step', 'undo_deal_fact', 'undo_deal_contact') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	);

-- Deal evidence depends on releases. The portal schema adds their access policies.
create table deal_client_website_revision (
	slug text not null references deal_client_website,
	revision integer not null check (revision > 0),
	published_at timestamptz,
	primary key (slug, revision)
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

do $$
begin
	alter table portal_release enable row level security;
	alter table portal_release force row level security;
	execute format('create policy portal_owner on %s to %I using (true) with check (true)',
		'portal_release'::regclass, current_user);
end $$;

create function deal_step_evidence(wanted_deal uuid)
returns table (todo_key text, source_kind text, source_id text, occurred_on date, detail text)
language sql stable security definer
set search_path = pg_catalog, next, pg_temp
begin atomic
	with payments as (
		select id, amount, received_on from commission_payment where deal_id = wanted_deal
	), paid as (
		select p.id, p.received_on, count(*) over () as installment_count
		from payments p
		where exists (
			select from commission c where c.deal_id = wanted_deal and c.gross = (select sum(amount) from payments)
		) and not exists (
			select from payments unpaid where received_on is null or not isfinite(received_on)
		)
	), leases as (
		select l.id, l.lease_id, l.executed_on, l.expiration_on, doc.name
		from current_lease l join document doc on doc.id = l.document_id
		where l.deal_id = wanted_deal
	), tours as (
		select t.id, t.planned_on, t.completed_activity_id from tour_plan t
		where t.deal_id = wanted_deal and t.cancelled_at is null
	)
	select evidence.todo_key, evidence.source_kind, evidence.source_id, evidence.occurred_on, evidence.detail
	from (
		select 'executed_lease', 'current_lease', l.id::text, l.executed_on, l.name
		from leases l where isfinite(l.executed_on)
		union all
		select 'expiration_recorded', 'current_lease', l.id::text,
			(select (min(v.created_at) at time zone 'America/Chicago')::date from lease_version v where v.lease_id = l.lease_id),
			l.name
		from leases l where isfinite(l.expiration_on)
		union all
		select 'invoice_recorded', 'deal_invoice',
			case when i.payment_id is not null then i.payment_id::text else i.source_ref end, i.invoiced_on,
			case i.source_kind when 'imported' then 'Imported invoice date' else 'Installment invoice' end
		from deal_invoice i where i.deal_id = wanted_deal and isfinite(i.invoiced_on)
		union all
		select 'commission_received', 'commission_payment', p.id::text, p.received_on,
			case when p.installment_count = 1 then 'Commission payment received'
				else p.installment_count || ' commission payments received' end
		from paid p
		union all
		select 'plan_tour_route', 'tour_plan', t.id::text, t.planned_on, 'Tour route planned'
		from tours t where exists (select from tour_stop s where s.tour_plan_id = t.id)
		union all
		select 'tour_notes', 'tour_activity', a.id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Tour completed'
		from tours t join activity a on a.id = t.completed_activity_id
		where exists (select from activity_about ab where ab.activity_id = a.id and ab.deal_id = wanted_deal)
		union all
		select case when exists (select from deal_party dp where dp.deal_id = wanted_deal
				and dp.party_id = i.vendor_id and dp.role = 'lender')
			then 'introduce_lenders' else 'vendor_introductions' end,
			'introduction', i.id::text, i.introduced_on, 'Introduction confirmed'
		from introduction i where i.deal_id = wanted_deal and i.confirmed
		union all
		select 'business_terms', 'offer_round', o.id::text,
			(o.offered_at at time zone 'America/Chicago')::date, 'Accepted offer round'
		from offer o where o.deal_id = wanted_deal and o.status = 'accepted'
		union all
		select proof.todo_key, 'offer_round', o.id::text,
			(o.offered_at at time zone 'America/Chicago')::date, proof.detail
		from offer o cross join lateral (values
			('loi_submission', 'Offer submitted', true),
			('loi_grid', 'Offer negotiation recorded', o.round >= 2 or o.answers_round is not null
				or o.status in ('countered', 'accepted'))
		) proof(todo_key, detail, applies)
		where o.deal_id = wanted_deal and o.status <> 'withdrawn' and proof.applies
		union all
		select case d.kind when 'loi' then 'loi_submission' when 'counter' then 'loi_grid' else 'contract_draft' end,
			'document', d.id::text, (d.created_at at time zone 'America/Chicago')::date, d.name
		from document d where d.deal_id = wanted_deal and d.kind in ('loi', 'counter', 'lease', 'amendment')
		union all
		select 'attorney_comments', 'document_comment', c.id::text,
			(c.created_at at time zone 'America/Chicago')::date, 'Document comment recorded'
		from deal_document_comment c where c.deal_id = wanted_deal
		union all
		select 'market_survey', 'portal_release', r.id::text,
			(r.released_at at time zone 'America/Chicago')::date, 'Property released to client'
		from portal_release r
		where r.deal_id = wanted_deal and r.kind = 'property' and r.withdrawn_at is null and r.subject_id is not null
		union all
		select 'market_survey', 'portal_release', r.id::text,
			(r.released_at at time zone 'America/Chicago')::date, 'Website released to client'
		from portal_release r
		join deal_client_website w on (w.slug, w.deal_id) = (r.website_slug, r.deal_id)
		join deal_client_website_revision v on (v.slug, v.revision) = (w.slug, r.website_revision)
		where r.deal_id = wanted_deal and r.kind = 'website_revision' and r.withdrawn_at is null and v.published_at is not null
		union all
		select cp.todo_key, 'call_report', cp.activity_id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Call with consent and a named purpose'
		from call_purpose cp join activity a on a.id = cp.activity_id
		where cp.deal_id = wanted_deal
			and exists (select from activity_about ab where ab.activity_id = cp.activity_id and ab.deal_id = cp.deal_id)
	) evidence(todo_key, source_kind, source_id, occurred_on, detail)
	order by evidence.todo_key, evidence.occurred_on nulls last, evidence.source_kind, evidence.source_id;
end;

revoke all on function deal_step_evidence(uuid) from public;
grant execute on function deal_step_evidence(uuid) to engine, engine_reader;

-- One saved answer to "how did this deal come to us?". Only a referral names a source, and only that source earns credit.
create table deal_origin (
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
create index deal_origin_by_source on deal_origin (source_party_id) where source_party_id is not null;

-- The owner's rights see past the introduction policy, so this reads confirmed itself.
create function check_deal_origin_introduction() returns trigger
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
create trigger check_deal_origin_introduction before insert or update of introduction_id on deal_origin
	for each row execute function check_deal_origin_introduction();
-- An introduction that no longer backs the referral loses its citation, as a deleted one does. A merge has moved both by commit.
create function drop_moved_citation() returns trigger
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
create constraint trigger drop_moved_citation
	after update of deal_id, introduced_party_id, vendor_id, made_by, confirmed on introduction
	deferrable initially deferred for each row execute function drop_moved_citation();
-- Clearing only the citation, when its introduction moves or goes, keeps who answered and when. History names who cleared it.
create trigger stamp_change before insert or update of deal_id, kind, client_party_id, source_party_id,
	changed_by_user_id, changed_by_job, changed_for_user_id, changed_at
	on deal_origin for each row execute function stamp_change();
create trigger record_change after insert or update or delete on deal_origin
	for each row execute function record_change('deal_id');

-- What the client said about one service on one deal. No row, or another client, means nobody has asked.
create table deal_service_answer (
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
create index deal_service_answer_by_provider on deal_service_answer (provider_party_id) where provider_party_id is not null;
create trigger stamp_change before insert or update on deal_service_answer
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on deal_service_answer
	for each row execute function record_change('deal_id', 'service');

-- Each batch of names given to the client stays. An offer is never an introduction.
create table deal_service_offer (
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
create index deal_service_offer_by_seat on deal_service_offer (deal_id, service, offered_on);
create trigger stamp_change before insert or update on deal_service_offer
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on deal_service_offer
	for each row execute function record_change('id');

create table deal_service_offer_name (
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
create index deal_service_offer_name_by_provider on deal_service_offer_name (provider_party_id);
create trigger stamp_change before insert or update on deal_service_offer_name
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on deal_service_offer_name
	for each row execute function record_change('offer_id', 'provider_party_id');

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create function merge_deal_team() returns trigger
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
create trigger merge_deal_team after insert on merged_party
	for each row execute function merge_deal_team();

create view vendor_track_record as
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

grant select, insert on vendor_track_record to engine;
grant select on vendor_track_record to engine_reader;
grant select on deal_origin, deal_service_answer, deal_service_offer, deal_service_offer_name to engine, engine_reader;
grant insert, update, delete on deal_origin, deal_service_answer to engine;
grant insert, delete on deal_service_offer, deal_service_offer_name to engine;

-- Who an offer to introduce was made to. Null when nobody recorded it.
alter table party_link add column recipient_user_id uuid references app_user;
alter table party_link add constraint party_link_recipient_of_an_offer check (recipient_user_id is null or kind = 'can_introduce');
grant update (recipient_user_id) on party_link to engine;

-- One question to a connector about one target. The Home step holds the work, and a connector has one open ask across both partners.
create table connector_ask (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	connector_party_id uuid not null references party,
	target_party_id uuid not null references party,
	requested_by_user_id uuid not null references app_user,
	assigned_to_user_id uuid not null references app_user,
	basis text not null check (basis in ('offer', 'recheck', 'acquaintance', 'roster')),
	party_link_id uuid references party_link on delete set null,
	next_step_id uuid not null unique references next_step,
	response text check (response in ('will_introduce', 'use_my_name', 'not_now', 'doesnt_know', 'step_closed')),
	answered_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint connector_ask_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint connector_ask_two_parties check (connector_party_id <> target_party_id),
	constraint connector_ask_answer_has_a_time check ((response is null) = (answered_at is null))
);
create unique index connector_ask_one_open on connector_ask (connector_party_id) where response is null;
create index connector_ask_by_target on connector_ask (target_party_id);
create trigger stamp_change before insert or update on connector_ask
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on connector_ask
	for each row execute function record_change('id');

-- A step ended anywhere closes its ask. An answer is saved before its step ends, and reopening a step never reopens the ask.
create function close_connector_ask() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	update connector_ask set response = 'step_closed', answered_at = now()
	where next_step_id = new.id and response is null;
	return null;
end $$;
revoke execute on function close_connector_ask() from public;
create trigger close_connector_ask after update on next_step
	for each row when (old.resolution is null and new.resolution is not null) execute function close_connector_ask();

-- A connector's leave to use their name once, with one target, by one partner.
create table name_permission (
	id uuid primary key default gen_random_uuid(),
	ask_id uuid not null references connector_ask on delete cascade,
	connector_party_id uuid not null references party,
	target_party_id uuid not null references party,
	granted_to_user_id uuid not null references app_user,
	channel text not null check (channel in ('call', 'text', 'email', 'in_person')),
	granted_on date not null,
	-- The first day the name can no longer be used.
	expires_on date not null,
	used_at timestamptz,
	revoked_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint name_permission_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint name_permission_two_parties check (connector_party_id <> target_party_id),
	constraint name_permission_lasts_at_most_60_days check (expires_on > granted_on and expires_on <= granted_on + 60),
	constraint name_permission_ends_once check (num_nonnulls(used_at, revoked_at) <= 1)
);
create unique index name_permission_one_live on name_permission
	(connector_party_id, target_party_id, granted_to_user_id) where used_at is null and revoked_at is null;
create trigger stamp_change before insert or update on name_permission
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on name_permission
	for each row execute function record_change('id');

create function name_permission_ends_for_good() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	raise exception 'a used or revoked permission never comes back'
		using errcode = 'check_violation', constraint = 'name_permission_ends_for_good';
end $$;
revoke execute on function name_permission_ends_for_good() from public;
create trigger name_permission_ends_for_good before update on name_permission
	for each row when ((old.used_at is not null and new.used_at is distinct from old.used_at)
		or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at))
	execute function name_permission_ends_for_good();

-- A dismissed introduction stays dismissed when a later job finds the same one in the same email.
create table introduction_dismissal (
	activity_id uuid not null references activity,
	vendor_id uuid not null references party,
	introduced_party_id uuid not null references party,
	made_by text not null check (made_by in ('vendor', 'team', 'client')),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint introduction_dismissal_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	primary key (activity_id, vendor_id, introduced_party_id, made_by),
	constraint introduction_dismissal_two_parties check (vendor_id <> introduced_party_id)
);
create trigger stamp_change before insert or update on introduction_dismissal
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on introduction_dismissal
	for each row execute function record_change('activity_id', 'vendor_id', 'introduced_party_id', 'made_by');

-- Both partners review introductions found in either mailbox (owner ruling, 2026-12-24).
create policy doc_judgment_shared_introduction on doc_judgment_job for select to engine
	using (kind = 'introduction' and state = 'answered' and knowledge_partner() is not null);

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create function merge_connector() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	-- The ask goes or closes before its step ends, so close_connector_ask finds nothing to close.
	with gone as (
		delete from connector_ask
		where (connector_party_id, target_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id))
		returning next_step_id
	)
	update next_step s set resolution = 'cancelled', resolved_at = now(), resolution_reason = 'The two records were merged'
	from gone where s.id = gone.next_step_id and s.status = 'open';
	with closed as (
		update connector_ask d set response = 'step_closed', answered_at = now()
		where d.connector_party_id = new.id and d.response is null
			and exists (select from connector_ask s where s.connector_party_id = new.survivor_id and s.response is null)
		returning next_step_id
	)
	update next_step s set resolution = 'cancelled', resolved_at = now(), resolution_reason = 'The two records were merged'
	from closed where s.id = closed.next_step_id and s.status = 'open';
	-- Of two live permissions that become one, the later to expire stays, so an expired one never ends a usable one.
	update name_permission ended set revoked_at = now()
	from name_permission d join name_permission s on s.granted_to_user_id = d.granted_to_user_id
		and s.connector_party_id = case d.connector_party_id when new.id then new.survivor_id else d.connector_party_id end
		and s.target_party_id = case d.target_party_id when new.id then new.survivor_id else d.target_party_id end
	where new.id in (d.connector_party_id, d.target_party_id) and d.used_at is null and d.revoked_at is null
		and s.used_at is null and s.revoked_at is null
		and ended.id = case when d.expires_on > s.expires_on then s.id else d.id end;
	delete from introduction_dismissal
	where (vendor_id, introduced_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id));
	delete from introduction_dismissal d using introduction_dismissal s
	where new.id in (d.vendor_id, d.introduced_party_id) and s.activity_id = d.activity_id and s.made_by = d.made_by
		and s.vendor_id = case d.vendor_id when new.id then new.survivor_id else d.vendor_id end
		and s.introduced_party_id = case d.introduced_party_id when new.id then new.survivor_id else d.introduced_party_id end;
	return null;
end $$;
revoke execute on function merge_connector() from public;
create trigger merge_connector after insert on merged_party
	for each row execute function merge_connector();

grant select on connector_ask, name_permission, introduction_dismissal to engine, engine_reader;
grant insert, update (response, answered_at) on connector_ask to engine;
grant insert, update (used_at, revoked_at) on name_permission to engine;
grant insert, delete on introduction_dismissal to engine;

-- We know this vendor outside the calls and mail DoctorCRE records, so no contact on record says nothing about them.
alter table party_role add column off_system boolean not null default false;
alter table party_role add constraint party_role_off_system_vendor check (not off_system or role = 'vendor');
grant update (off_system) on party_role to engine;

-- What a partner recorded after a call: thanks for one deal's milestone, or an answer about one person or firm.
create table referral_outcome (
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
create unique index referral_outcome_one_thanks on referral_outcome (deal_id, milestone) where kind = 'thanked';
create unique index referral_outcome_one_reply on referral_outcome (party_id, about_party_id) where kind <> 'thanked';
create trigger stamp_change before insert or update on referral_outcome
	for each row execute function stamp_change();
create trigger record_change after insert or update or delete on referral_outcome
	for each row execute function record_change('id');

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create function merge_referral_outcome() returns trigger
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
create trigger merge_referral_outcome after insert on merged_party
	for each row execute function merge_referral_outcome();

grant select on referral_outcome to engine, engine_reader;
grant insert, update (kind, happened_on), delete on referral_outcome to engine;

create unique index if not exists proposal_one_pending_email_step on proposal (deal_id, activity_id)
	where status = 'pending' and kind = 'next_step' and activity_kind = 'email' and deal_id is not null;

create or replace function replace_pending_step() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	thread text;
	prior uuid;
begin
	select conversation_id into thread from email where activity_id = new.activity_id;
	perform pg_advisory_xact_lock(hashtextextended('step:' || new.deal_id || ':' || coalesce(thread, new.activity_id::text), 0));

	-- A retry conflicts with the original payload even after a decision. Leave its successor alone.
	if exists (select from proposal p where p.kind = new.kind and p.activity_id = new.activity_id
		and p.deal_id = new.deal_id and (p.what, p.owner_party_id, p.due_on)
			is not distinct from (new.what, new.owner_party_id, new.due_on)) then
		return new;
	end if;
	select p.id into prior from proposal p join email e using (activity_id)
	where p.deal_id = new.deal_id and p.status = 'pending' and p.kind = 'next_step' and p.activity_kind = 'email'
		and (p.activity_id = new.activity_id or e.conversation_id = thread)
	for update of p;
	if prior is not null then
		if exists (select from proposal p join activity a on a.id = p.activity_id
			where p.id = prior and a.happened_at > (select happened_at from activity where id = new.activity_id)) then
			return null;
		end if;
		update proposal set status = 'withdrawn' where id = prior;
	end if;
	return new;
end $$;
revoke execute on function replace_pending_step() from public;
create or replace trigger replace_pending_step before insert on proposal
	for each row when (new.kind = 'next_step' and new.activity_kind = 'email' and new.deal_id is not null)
	execute function replace_pending_step();
