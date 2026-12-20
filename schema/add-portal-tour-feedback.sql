-- Show client property reactions, notes and tour responses as Home tour_feedback cards for both partners (#3808).
-- Run as the owner: psql -X -v ON_ERROR_STOP=1 -f schema/add-portal-tour-feedback.sql
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

drop trigger if exists portal_tour_reschedule_insert on portal_tour_response;
drop trigger if exists portal_tour_reschedule_update on portal_tour_response;
drop function if exists portal_tour_reschedule();

create or replace function portal_clip_text(raw text, max_len integer) returns text
language sql immutable set search_path = next, pg_temp as $$
	select case
		when cleaned = '' then null
		when char_length(cleaned) <= max_len then cleaned
		else coalesce(nullif(rtrim(left(cleaned, max_len - 1), ' ,;:.·–—-'), ''), left(cleaned, max_len - 1)) || '…'
	end
	from (select regexp_replace(btrim(coalesce(raw, '')), '\s+', ' ', 'g') as cleaned) normalized
$$;
revoke execute on function portal_clip_text(text, integer) from public;

create or replace function portal_log_feedback(wanted_deal uuid, contact uuid, summary text, wanted_property uuid default null)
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

create or replace function portal_record_reaction(wanted_session text, wanted_deal uuid, wanted_property uuid,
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

create or replace function portal_record_tour_response(wanted_session text, wanted_tour_revision uuid,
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

revoke execute on function portal_record_reaction(text, uuid, uuid, text, text, boolean, text[], boolean),
	portal_record_tour_response(text, uuid, text, text, jsonb) from public;
grant execute on function portal_record_reaction(text, uuid, uuid, text, text, boolean, text[], boolean),
	portal_record_tour_response(text, uuid, text, text, jsonb) to client_portal;

commit;
