import { type RawBuilder, sql } from "kysely";

const jsonArray = (value: RawBuilder<unknown>) =>
	sql`case when jsonb_typeof(${value}) = 'array' then ${value} else '[]'::jsonb end`;

const instant = (field: "start" | "end") => {
	const text = sql`(item ->> ${field}::text)`;
	return sql`case when ${text} ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:?\\d{2})$'
		and pg_input_is_valid(${text}, 'timestamp with time zone') then ${text}::timestamptz end`;
};

export const agendaReader = sql`nullif(current_setting('engine.user_id', true), '')::uuid`;

// Calendar titles and attendee names do not establish the vendor's identity.
export const bookedVendorVisits = (user: RawBuilder<unknown>) => sql`
	with visits as (
		select item, times.starts_at, times.ends_at
		from calendar_agenda a
		cross join lateral jsonb_array_elements(${jsonArray(sql`a.snapshot::jsonb -> 'items'`)}) item
		cross join lateral (select ${instant("start")} as starts_at, ${instant("end")} as ends_at) times
		left join calendar_occurrence o on o.user_id = a.user_id and o.key = item ->> 'key'
		where a.user_id = ${user}
			and a.observed_at <= statement_timestamp()
			and a.snapshot ->> 'schema' = 'carr-calendar-agenda.v1'
			and times.ends_at > statement_timestamp() and times.ends_at >= times.starts_at
			and jsonb_typeof(item -> 'title') = 'string'
			and item ->> 'title' ~ '\\S' and item ->> 'title' !~* '^\\s*cancell?ed\\s*:'
			and o.status is distinct from 'cancelled'
			and coalesce(o.starts_at, times.starts_at) = times.starts_at
			and coalesce(o.ends_at, times.ends_at) = times.ends_at
	), named as (
		select distinct peer.party_id, starts_at, ends_at,
			nullif(item ->> 'key', '') as occurrence,
			btrim(item ->> 'title') as title,
			nullif(btrim(item ->> 'location'), '') as location
		from visits
		cross join lateral jsonb_array_elements(
			${jsonArray(sql`item -> 'attendees'`)} || jsonb_build_array(item -> 'organizer')
		) participant
		join party_email peer on peer.address = lower(btrim(participant ->> 'email'))
	), vendors as (
		select party_id as vendor_id, starts_at, ends_at, occurrence, title, location from named
		union
		select pc.company_id, named.starts_at, named.ends_at, named.occurrence, named.title, named.location from named
		join party_company pc on pc.person_id = named.party_id
			and daterange(pc.started_on, pc.ended_on) @> current_date
	)
	select distinct on (vendor_id, coalesce(occurrence, jsonb_build_array(starts_at, ends_at, title, location)::text))
		vendor_id, starts_at, ends_at, title, location
	from vendors
	order by vendor_id, coalesce(occurrence, jsonb_build_array(starts_at, ends_at, title, location)::text), starts_at, title, ends_at, location
`;
