import { type RawBuilder, sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";

const jsonArray = (value: RawBuilder<unknown>) =>
	sql`case when jsonb_typeof(${value}) = 'array' then ${value} else '[]'::jsonb end`;

const instant = (field: "start" | "end") => {
	const text = sql`(item ->> ${field}::text)`;
	return sql`case when ${text} ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:?\\d{2})$'
		and pg_input_is_valid(${text}, 'timestamp with time zone') then ${text}::timestamptz end`;
};

export const agendaReader = sql`nullif(current_setting('engine.user_id', true), '')::uuid`;

export const affiliationOn = (day: RawBuilder<unknown>) =>
	sql`daterange(pc.started_on, pc.ended_on) @> ${day}`;

export const uniqueAddressOwner = (
	address: RawBuilder<unknown>,
	party: RawBuilder<unknown>,
) => sql`not exists (
	select from party_email other where other.address = ${address} and other.party_id <> ${party}
)`;

const cancelled = sql`item ->> 'title' ~* '^\\s*cancell?ed\\s*:'`;
const recordedTimes = sql`coalesce(o.starts_at, times.starts_at) = times.starts_at
	and coalesce(o.ends_at, times.ends_at) = times.ends_at`;
const times = sql`cross join lateral (select ${instant("start")} as starts_at, ${instant("end")} as ends_at) times`;

const participants = sql`jsonb_array_elements(
	${jsonArray(sql`item -> 'attendees'`)} || jsonb_build_array(item -> 'organizer')
)`;

// Calendar titles and attendee names do not establish the vendor's identity.
function vendorVisits(
	owners: RawBuilder<unknown>,
	now: RawBuilder<unknown>,
	day: RawBuilder<unknown>,
	viewer?: string,
) {
	const company = viewer
		? sql`and not exists (select from affiliations other
			where other.person_id = pc.person_id and other.company_id <> pc.company_id)`
		: sql``;
	const joint = viewer
		? sql`exists (
			select from ${participants} participant
			join party_email viewer_email on viewer_email.address = lower(btrim(participant ->> 'email'))
			where viewer_email.party_id = ${viewer}::uuid
				and ${uniqueAddressOwner(sql.ref("viewer_email.address"), sql.ref("viewer_email.party_id"))}
		)`
		: sql`false`;
	return sql`
	with visits as (
		select a.user_id, item, times.starts_at, times.ends_at, o.revision
		from calendar_agenda a
		cross join lateral jsonb_array_elements(${jsonArray(sql`a.snapshot::jsonb -> 'items'`)}) item
		${times}
		left join calendar_occurrence o on o.user_id = a.user_id and o.key = item ->> 'key'
		where ${owners}
			and a.observed_at <= ${now}
			and a.snapshot ->> 'schema' = 'carr-calendar-agenda.v1'
			and times.ends_at > ${now} and times.ends_at >= times.starts_at
			and jsonb_typeof(item -> 'title') = 'string'
			and item ->> 'title' ~ '\\S' and not (${cancelled})
			and o.status is distinct from 'cancelled' and ${recordedTimes}
	), named as (
		select distinct peer.party_id, user_id, starts_at, ends_at, revision,
			nullif(item ->> 'key', '') as occurrence,
			btrim(item ->> 'title') as title,
			nullif(btrim(item ->> 'location'), '') as location, ${joint} as joint
		from visits
		cross join lateral ${participants} participant
		join party_email peer on peer.address = lower(btrim(participant ->> 'email'))
		${viewer ? sql`where ${uniqueAddressOwner(sql.ref("peer.address"), sql.ref("peer.party_id"))}` : sql``}
	), affiliations as (
		select pc.person_id, pc.company_id from party_company pc
		join (select distinct party_id from named) person on person.party_id = pc.person_id
		where ${affiliationOn(day)}
	), vendors as (
		select party_id as vendor_id, user_id, starts_at, ends_at, occurrence, revision, title, location, joint from named
		union
		select pc.company_id, named.user_id, named.starts_at, named.ends_at,
			named.occurrence, named.revision, named.title, named.location, named.joint from named
		join affiliations pc on pc.person_id = named.party_id ${company}
	)
	select distinct on (user_id, vendor_id, coalesce(occurrence, jsonb_build_array(starts_at, ends_at, title, location)::text))
		user_id, vendor_id, starts_at, ends_at, occurrence, revision, title, location, joint
	from vendors
	order by user_id, vendor_id, coalesce(occurrence, jsonb_build_array(starts_at, ends_at, title, location)::text),
		starts_at, title, ends_at, location, joint desc`;
}

export const bookedVendorVisits = (user: RawBuilder<unknown>) =>
	vendorVisits(
		sql`a.user_id = ${user}`,
		sql`statement_timestamp()`,
		sql`current_date`,
	);

export const focusVendorVisits = (
	users: string[],
	now: Date,
	day: string,
	viewer: string,
) =>
	vendorVisits(
		sql`a.user_id = any(${users}::uuid[])`,
		sql`${now}::timestamptz`,
		sql`${day}::date`,
		viewer,
	);

export function readFocusAgendas(
	db: Transaction<DB>,
	owner: string,
	now: Date,
) {
	return sql<{
		user_id: string;
		snapshot: unknown;
		observed_at: string | null;
		moved: boolean;
	}>`
		select u.id as user_id, a.observed_at, a.snapshot, exists (
			select from calendar_occurrence o
			where o.user_id = u.id and o.status = 'moved'
				and o.observed_at <= ${now}::timestamptz and o.ends_at > ${now}::timestamptz
				and not exists (
					select from jsonb_array_elements(${jsonArray(sql`a.snapshot::jsonb -> 'items'`)}) item
					${times}
					where o.key = item ->> 'key' and ${recordedTimes}
				)
		) as moved
		from app_user u left join calendar_agenda a on a.user_id = u.id
		where u.is_account_partner and exists (
			select from app_user viewer where viewer.id = ${owner}::uuid
				and viewer.is_account_partner and viewer.id = ${agendaReader}
		)
		order by u.id`.execute(db);
}
