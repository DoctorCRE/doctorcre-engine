\set ON_ERROR_STOP on
set search_path = next, pg_temp;
begin;
set local engine.job = 'lead_outreach';
set local engine.user_id = '';

create or replace function candidate_field(source jsonb, keys text[]) returns text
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

create or replace function candidate_county(source jsonb) returns text
language sql immutable
return regexp_replace(candidate_field(source, array['county']) collate "C", ' county$', '', 'i');

create or replace function candidate_state(source jsonb) returns text
language sql immutable
return case upper(candidate_field(source, array['state', 'practice_state']) collate pg_unicode_fast)
	when 'FLORIDA' then 'FL' when 'ALABAMA' then 'AL'
	else upper(candidate_field(source, array['state', 'practice_state']) collate pg_unicode_fast)
end;

create or replace function candidate_city(source jsonb) returns text
language sql immutable
return candidate_field(source, array['city']);

create or replace function candidate_play(source jsonb, estimated date) returns text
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

create or replace function candidate_vertical(source jsonb) returns text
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

create or replace function candidate_action_channel(source jsonb, estimated date) returns text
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

grant execute on function candidate_field(jsonb, text[]), candidate_play(jsonb, date),
	candidate_vertical(jsonb), candidate_action_channel(jsonb, date),
	candidate_county(jsonb), candidate_state(jsonb), candidate_city(jsonb) to engine;

alter table candidate
	add column if not exists play_category text generated always as (candidate_play(source_row, estimated_lease_on)) stored
		check (play_category in ('lease_renewal', 'associate', 'startup', 'expansion', 'relocating', 'transition', 'unclassified')),
	add column if not exists vertical text generated always as (candidate_vertical(source_row)) stored
		check (vertical in ('dental', 'medical', 'aprn', 'optometry', 'chiropractic', 'therapy', 'behavioral', 'podiatry', 'veterinary', 'other')),
	add column if not exists action_channel text generated always as (candidate_action_channel(source_row, estimated_lease_on)) stored
		check (action_channel in ('email', 'walk_in', 'research')),
	add column if not exists county text generated always as (candidate_county(source_row)) stored,
	add column if not exists state text generated always as (candidate_state(source_row)) stored,
	add column if not exists city text generated always as (candidate_city(source_row)) stored;

alter table lead_radar_source drop constraint if exists lead_radar_source_cadence_check,
	add constraint lead_radar_source_cadence_check check (cadence in ('daily', 'weekly', 'quarterly', 'manual')) not valid;
alter table lead_radar_source validate constraint lead_radar_source_cadence_check;

update lead_radar_source set enabled = true
where id in ('pecos-quarterly', 'fl-doh-licensure') and not enabled;

insert into lead_radar_source (id, name, adapter, enabled, cadence) values
	('sunbiz-fl-daily', 'Florida Sunbiz daily filings', 'sunbiz', true, 'daily'),
	('practice-website', 'Practice website contact check', 'enrich-contact', true, 'daily')
on conflict (id) do nothing;

lock table lead_sequence_enrollment, lead_outreach_send in share row exclusive mode;

do $$
declare
	keeper record;
begin
	-- A row retired on one key can no longer displace another hold on its other key.
	for keeper in
		select id, recipient_email, candidate_id
		from (
			select id, recipient_email, candidate_id, status, approved_at, changed_at,
				count(*) over (partition by recipient_email) as email_count,
				count(*) over (partition by candidate_id) as candidate_count
			from lead_sequence_enrollment
			where status in ('draft_batch', 'active')
		) as held
		where email_count > 1 or (candidate_id is not null and candidate_count > 1)
		order by (status = 'active') desc,
			case when status = 'active' then approved_at end asc nulls last, changed_at desc, id
	loop
		if exists (select from lead_sequence_enrollment where id = keeper.id and status in ('draft_batch', 'active')) then
			with retired as (
				update lead_sequence_enrollment
				set status = 'stopped_manual', stopped_at = now(),
					stop_reason = case status when 'active' then 'held_by_partner' else 'draft_superseded' end
				where id <> keeper.id and status in ('draft_batch', 'active')
					and (recipient_email = keeper.recipient_email or candidate_id = keeper.candidate_id)
				returning id, stop_reason
			)
			update lead_outreach_send
			set status = 'cancelled'
			where status = 'queued' and enrollment_id in (
				select id from retired where stop_reason = 'held_by_partner'
			);
		end if;
	end loop;
end $$;

commit;

select format('drop index concurrently %s', indexrelid::regclass)
from pg_index
where not indisvalid and indexrelid in (
	to_regclass('next.candidate_reservoir_play'),
	to_regclass('next.candidate_reservoir_channel'),
	to_regclass('next.candidate_reservoir_place'),
	to_regclass('next.candidate_reservoir_lease'),
	to_regclass('next.candidate_npi'),
	to_regclass('next.lead_sequence_enrollment_held_email'),
	to_regclass('next.lead_sequence_enrollment_held_candidate')
)
\gexec

create index concurrently if not exists candidate_reservoir_play on candidate (status, play_category, vertical);
create index concurrently if not exists candidate_reservoir_channel on candidate (status, action_channel);
create index concurrently if not exists candidate_reservoir_place on candidate (status, state, county);
create index concurrently if not exists candidate_reservoir_lease on candidate (status, estimated_lease_on);
create index concurrently if not exists candidate_npi on candidate ((coalesce(source_row->>'npi', source_row#>>'{pool,npi}')));
drop index concurrently if exists candidate_status_segment;
drop index concurrently if exists candidate_status_vertical;

create unique index concurrently if not exists lead_sequence_enrollment_held_email
	on lead_sequence_enrollment (recipient_email) where status in ('draft_batch', 'active');
create unique index concurrently if not exists lead_sequence_enrollment_held_candidate
	on lead_sequence_enrollment (candidate_id) where candidate_id is not null and status in ('draft_batch', 'active');
drop index concurrently if exists lead_sequence_enrollment_active_email;
