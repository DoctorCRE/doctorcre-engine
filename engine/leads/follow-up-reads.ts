import { type RawBuilder, sql } from "kysely";
import type { QuietFollowUp } from "../../shared/leads.ts";
import { clipWords } from "../home-title.ts";
import { emailTopic } from "../plain-activity.ts";

const SUMMARY_LIMIT = 160;

export const openPartySteps = (partyId?: RawBuilder<unknown>) =>
	sql`select n.id, n.party_id, n.due_on from next_step n
		where n.status = 'open' and n.party_id is not null
		${partyId ? sql`and n.party_id = ${partyId}` : sql``}`;

// Grouped once per read; a per-party subquery rescans activity for every row.
export const recordedContactDates = (partyId?: RawBuilder<unknown>) =>
	sql`select link.party_id, max(a.happened_at) as happened_at
	from activity_about link join activity a on a.id = link.activity_id
	where a.kind in ('email', 'call', 'meeting')
		${partyId ? sql`and link.party_id = ${partyId}` : sql``}
	group by link.party_id`;

export const lastRecordedContacts = recordedContactDates();

const oneLine = (text: RawBuilder<unknown>) =>
	sql`nullif(btrim(regexp_replace(${text}, '[[:space:]]+', ' ', 'g')), '')`;

// An email without a summary shows its subject.
export const lastContactSummary = (partyId: RawBuilder<unknown>) =>
	sql`select a.kind as last_contact_kind,
		left(coalesce(${oneLine(sql.ref("a.summary"))}, ${oneLine(sql.ref("e.subject"))}), ${SUMMARY_LIMIT * 2}) as last_contact_summary
	from activity_about link join activity a on a.id = link.activity_id
	left join email e on e.activity_id = a.id
	where link.party_id = ${partyId} and a.kind in ('email', 'call', 'meeting')
	order by a.happened_at desc, a.id desc
	limit 1`;

export function contactSummary(
	row: Pick<
		Required<QuietFollowUp>,
		"last_contact_kind" | "last_contact_summary"
	>,
) {
	const text =
		row.last_contact_kind === "email"
			? emailTopic(row.last_contact_summary, [])
			: row.last_contact_summary;
	return text ? clipWords(text, SUMMARY_LIMIT) : null;
}

export const chicagoDay = (at: RawBuilder<unknown>) =>
	sql`(${at} at time zone 'America/Chicago')::date`;

// A ruling outranks the level, and no level is not_rated.
export const VENDOR_RELATIONSHIPS = [
	{ word: "core", level: 3 },
	{ word: "established", level: 2 },
	{ word: "building", level: 1 },
	{ word: "prospective", level: 0 },
	{ word: "not_rated", level: null },
	{ word: "parked", ruling: true },
	{ word: "avoid", ruling: true },
] as const;
export type VendorRelationship = (typeof VENDOR_RELATIONSHIPS)[number]["word"];

export const vendorRelationship = (role: string) => {
	const ruling = sql.ref(`${role}.disposition`);
	const level = sql.ref(`${role}.relationship_level`);
	const whens = VENDOR_RELATIONSHIPS.map((r) => {
		const when =
			"ruling" in r
				? sql`${ruling} = ${r.word}`
				: r.level === null
					? sql`${ruling} is null and ${level} is null`
					: sql`${ruling} is null and ${level} = ${r.level}`;
		return sql`when ${when} then ${r.word}::text`;
	});
	return sql`case ${sql.join(whens, sql` `)} end`;
};

// `recorded` is a join on lastRecordedContacts for the same party.
const lastVendorContactDay = (role: string, recorded: string) =>
	sql`coalesce(${chicagoDay(sql.ref(`${recorded}.happened_at`))}, ${chicagoDay(sql.ref(`${role}.created_at`))})`;

export const vendorIsQuiet = (
	role: string,
	recorded: string,
	days: number,
	hasOpenStep = sql`exists (${openPartySteps(sql.ref(`${role}.party_id`))})`,
) => {
	const partyId = sql.ref(`${role}.party_id`);
	return sql`${sql.ref(`${role}.disposition`)} is null
		and not exists (select from active_do_not_contact dnc where dnc.party_id = ${partyId})
		and not (${hasOpenStep})
		and ${lastVendorContactDay(role, recorded)} + ${days}::int <= ${chicagoDay(sql`now()`)}`;
};

export const vendorQuietDays = (role: string, recorded: string, days: number) =>
	sql<number | null>`case when ${vendorIsQuiet(role, recorded, days)}
		then ${chicagoDay(sql`now()`)} - ${lastVendorContactDay(role, recorded)} end`;

const copiedLeadColumns = sql`min(value) filter (where source = 'old_system_lead') as value,
	min(value) filter (where source = 'old_system_ref' and value like 'L-%') as registry_ref
	from outside_id where source in ('old_system_lead', 'old_system_ref')`;

export const copiedLeadIdentity = (partyId: RawBuilder<unknown>) =>
	sql`select ${copiedLeadColumns} and party_id = ${partyId}`;

export const copiedLeadIdentities = sql`select party_id, ${copiedLeadColumns}
	and party_id is not null group by party_id`;
