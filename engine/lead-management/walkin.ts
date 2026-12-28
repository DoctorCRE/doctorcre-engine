import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { RADAR_CORRIDORS } from "../../shared/territory-radar-wire.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import { withoutRepeatedCity } from "../doc-work-decisions.ts";
import type { DB } from "../next-database.d.ts";
import { fieldNotesTitle } from "../opportunities/doc-weekly.ts";
import {
	candidateBlock,
	candidateField,
	candidateIdentity,
	clearedCandidate,
} from "../prospect-eligibility.ts";
import {
	candidateById,
	latestWalkIn,
	markProfileDnc,
	promoteCandidate,
	reservoirRows,
	sourcePractice,
	usableCandidateEmail,
} from "./hub.ts";
import { LeadManagementError } from "./ingest.ts";
import { visitCorridor } from "./profile.ts";

const shortlistSize = 50;
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const verifiedHours = z
	.strictObject({
		candidate_id: z.uuid(),
		opens: localTime,
		closes: localTime,
	})
	.refine(({ opens, closes }) => opens < closes);

export const officeVisitPlanSchema = z.strictObject({
	day: z.iso.date(),
	q: z.string().trim().toLowerCase().max(200).default(""),
	hours: z.array(verifiedHours).max(shortlistSize).default([]),
});

const checklist = [
	"Confirm the address and suite, local time zone, and any lunch closure.",
	"Allow time to travel and park. Check Calendar before you leave.",
	"Bring the lease timing checklist. Ask about the renewal notice deadline, lease end date, and time needed to compare locations.",
];
const questions = [
	"Who handles the office lease?",
	"When is the next lease decision or renewal notice due?",
	"Would a short return visit help? What day and time work for you?",
];

type Office = {
	field_notes?: string;
	id: string;
	name: string;
	address: string;
	corridor: string;
	follow_up: boolean;
};
type Stop = Office & Pick<z.infer<typeof verifiedHours>, "opens" | "closes">;
type Route = { corridor: string; opens: string; closes: string; stops: Stop[] };

function routesFor(
	offices: Office[],
	hours: z.infer<typeof verifiedHours>[],
): Route[] {
	const byId = new Map(hours.map((window) => [window.candidate_id, window]));
	const stops = offices
		.flatMap((office) => {
			const window = byId.get(office.id);
			return window
				? [{ ...office, opens: window.opens, closes: window.closes }]
				: [];
		})
		.sort(
			(a, b) =>
				a.corridor.localeCompare(b.corridor) ||
				a.opens.localeCompare(b.opens) ||
				a.closes.localeCompare(b.closes),
		);
	const routes: Route[] = [];
	for (const stop of stops) {
		const route = routes.at(-1);
		if (route?.corridor === stop.corridor && stop.opens < route.closes) {
			route.opens = stop.opens;
			if (stop.closes < route.closes) route.closes = stop.closes;
			route.stops.push(stop);
		} else {
			routes.push({
				corridor: stop.corridor,
				opens: stop.opens,
				closes: stop.closes,
				stops: [stop],
			});
		}
	}
	for (const route of routes)
		route.stops.sort((a, b) => a.closes.localeCompare(b.closes));
	return routes;
}

const officeStreet = candidateField(sql.ref("c.source_row"), [
	"street_address",
	"practice_address",
	"property_address",
	"address",
]);
const officeAddress = sql`case when ${officeStreet} !~ '^[^[:space:]@]+@[^[:space:]@]+$' then ${officeStreet} end`;
const officeSuite = candidateField(sql.ref("c.source_row"), ["suite", "unit"]);
const officeName = sql`coalesce(${sourcePractice}, c.name)`;
const postalCode = candidateField(sql.ref("c.source_row"), [
	"zip",
	"postal_code",
]);
const officeHeld = sql`exists(select from party_email e where e.party_id = c.promoted_party_id
	and e.address in (select address from (${contactHolds}) h where h.address is not null))`;

export async function officeVisitPlan(
	tx: Transaction<DB>,
	{ day, q, hours }: z.infer<typeof officeVisitPlanSchema>,
) {
	const { rows } = await sql<{
		id: string;
		name: string;
		address: string | null;
		city: string | null;
		county: string | null;
		state: string | null;
		field_notes: string | null;
		outcome: string | null;
		follow_up: boolean;
	}>`
		with planned as (
			select source.id, w.why_now as field_notes, p.city, county.state, control.allow_mx_only
			from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
			left join lead_outreach_control control on control.owner_user_id = w.owner_user_id
			cross join lateral (
				select c.id, c.promoted_party_id from candidate c
				where (c.changed_for_user_id is null or c.changed_for_user_id = w.owner_user_id)
					and ((e.record_kind = 'candidate' and c.id = e.record_id)
						or (e.record_kind = 'party' and c.promoted_party_id = e.record_id))
					and (c.promoted_party_id is null or exists (
						select from party_role r where r.party_id = c.promoted_party_id
							and r.role = 'lead' and r.owner_user_id = w.owner_user_id
					))
				order by c.changed_at desc, c.id limit 1
			) source
			left join party p on p.id = source.promoted_party_id
			left join census_county county on county.county_fips = p.county_fips
			where w.owner_user_id = knowledge_partner() and w.state = 'approved'
				and e.kind = 'weekly_practice_list' and starts_with(w.title, ${fieldNotesTitle})
				and date_trunc('week', e.detected_at at time zone 'America/Chicago') = date_trunc('week', ${day}::timestamp)
		)
		select c.id, planned.field_notes, ${officeName} as name, a.city, c.county, a.state,
			case when a.street is not null then concat_ws(', ', a.street, ${officeSuite},
				a.city, nullif(concat_ws(' ', a.state, ${postalCode}), '')) end as address,
			visit.outcome, coalesce(visit.next_visit_on = ${day}::date, false) as follow_up
		${reservoirRows}
		left join planned on planned.id = c.id
		left join lateral (${latestWalkIn(sql.ref("c.id"), sql.ref("c.promoted_party_id"))}) visit on true
		cross join lateral (select ${officeAddress} as street,
			coalesce(c.city, planned.city) as city, coalesce(c.state, planned.state) as state) a
		where not (${usableCandidateEmail} and (ch.status <> 'mx_ok' or planned.allow_mx_only is not false))
			and (
				(planned.id is not null and c.status in ('unreviewed', 'promoted'))
				or (c.play_category = 'lease_renewal' and (c.status = 'unreviewed'
					or (c.status = 'promoted' and visit.next_visit_on = ${day}::date)))
			)
			and ${clearedCandidate} and not ${officeHeld}
			and not ${refusedPhone(candidateIdentity(sql.ref("c.source_row")).phone)}
			and not exists (select from party_email e join candidate_email_check check_email on check_email.email = e.address
				where e.party_id = c.promoted_party_id and (check_email.status = 'verified'
					or (check_email.status = 'mx_ok' and planned.allow_mx_only is not false)))
			${q ? sql`and strpos(lower(concat_ws(' ', ${officeName}, a.city, c.county, a.state)), ${q}) > 0` : sql``}
		order by (planned.id is not null) desc, (visit.next_visit_on = ${day}::date) desc nulls last, c.id limit ${shortlistSize + 1}
	`.execute(tx);
	const offices: Office[] = [];
	const research: { id: string; name: string; reason: string }[] = [];
	for (const row of rows.slice(0, shortlistSize)) {
		const corridorId = visitCorridor(row);
		const corridor =
			RADAR_CORRIDORS.find(({ corridor }) => corridor === corridorId)?.label ??
			(row.city && row.state ? `${row.city}, ${row.state}` : null);
		if (row.outcome === "wrong_address" || !row.address || !corridor) {
			research.push({
				id: row.id,
				name: row.name,
				reason:
					row.outcome === "wrong_address"
						? "Wrong address"
						: "Verify the office address",
			});
		} else {
			offices.push({
				id: row.id,
				name: row.name,
				address: row.address,
				corridor,
				follow_up: row.follow_up,
				...(row.field_notes && {
					field_notes: withoutRepeatedCity(row.field_notes),
				}),
			});
		}
	}
	return {
		offices,
		research,
		more: rows.length > shortlistSize,
		routes: routesFor(offices, hours),
		checklist,
		questions,
	};
}

export const walkInSchema = z
	.strictObject({
		id: z.guid().optional(),
		candidate_id: z.uuid().optional(),
		party_id: z.guid().optional(),
		visited_at: z.iso.datetime().optional(),
		staff_contact_name: z.string().trim().min(1).nullish(),
		outcome: z.enum([
			"spoke_staff",
			"met_office_mgr",
			"met_doctor",
			"left_materials",
			"not_interested",
			"wrong_address",
		]),
		notes: z.string().trim().min(1).nullish(),
		welcomed: z.boolean().default(false),
		next_visit_on: z.iso.date().nullish(),
		promote: z.boolean().default(false),
	})
	.refine(
		({ id, candidate_id, party_id, promote, welcomed, next_visit_on }) =>
			Boolean(candidate_id) !== Boolean(party_id) &&
			(!promote || Boolean(candidate_id)) &&
			(!welcomed || !next_visit_on || Boolean(id)),
	);

type Visit = z.infer<typeof walkInSchema>;
type SavedVisit = { id: string; party_id: string | null };

async function priorVisit(
	tx: Transaction<DB>,
	id: string,
	owner: string,
	input: Visit,
) {
	await sql`select pg_advisory_xact_lock(hashtextextended(${`office visit ${id}`}, 0))`.execute(
		tx,
	);
	const row = await tx
		.selectFrom("lead_walkin_log")
		.select(["id", "party_id", "candidate_id", "owner_user_id"])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!row) return undefined;
	if (
		row.owner_user_id !== owner ||
		row.candidate_id !== (input.candidate_id ?? null) ||
		(input.party_id && row.party_id !== input.party_id)
	)
		throw new LeadManagementError(409, "visit_conflict");
	return { id: row.id, party_id: row.party_id };
}

export async function logWalkIn(
	tx: Transaction<DB>,
	owner: string,
	input: Visit,
): Promise<SavedVisit | undefined> {
	const { candidate_id, outcome } = input;
	if (input.id) {
		const prior = await priorVisit(tx, input.id, owner, input);
		if (prior) return prior;
	}
	const refusal = outcome === "not_interested";
	const canReturn = !refusal && outcome !== "wrong_address";
	const promote = canReturn && input.promote;
	const candidate = candidate_id
		? await candidateById(tx, candidate_id, promote || refusal)
		: undefined;
	if (candidate_id && !candidate)
		throw new LeadManagementError(404, "not_found");
	let partyId = input.party_id ?? candidate?.promoted_party_id ?? null;
	if (input.party_id) {
		const lead = await tx
			.selectFrom("party_role")
			.select("party_id")
			.where("party_id", "=", input.party_id)
			.where("role", "=", "lead")
			.executeTakeFirst();
		if (!lead) throw new LeadManagementError(404, "not_found");
	}
	if (promote && candidate)
		partyId = (
			await promoteCandidate(tx, { id: candidate.id, owner, stage: "new" })
		).party_id;
	const nextDate =
		canReturn && input.welcomed ? (input.next_visit_on ?? null) : null;
	const saved = await saveVisit(tx, owner, input, partyId, nextDate);
	if (refusal)
		await markProfileDnc(
			tx,
			candidate_id ?? partyId ?? "",
			"Office declined further contact",
		);
	return saved;
}

async function saveVisit(
	tx: Transaction<DB>,
	owner: string,
	input: Visit,
	partyId: string | null,
	nextDate: string | null,
) {
	const { candidate_id, outcome, visited_at, staff_contact_name, notes } =
		input;
	const {
		rows: [saved],
	} = await sql<SavedVisit>`
		insert into lead_walkin_log (id, candidate_id, party_id, owner_user_id, visited_at, staff_contact_name, outcome, notes, next_visit_on)
		values (${input.id ?? crypto.randomUUID()}, ${candidate_id ?? null}, ${partyId}, ${owner},
			coalesce(${visited_at ?? null}::timestamptz, now()), ${staff_contact_name ?? null}, ${outcome}, ${notes ?? null},
			case when ${nextDate}::date is not null
				and not exists (select from candidate c where c.id = ${candidate_id ?? null}
					and (c.reason = 'do_not_contact' or ${candidateBlock} = 'do_not_contact'))
				and not exists (select from (${contactHolds}) h where h.party_id = ${partyId}
					or h.address in (select address from party_email where party_id = ${partyId}))
				then ${nextDate}::date end)
		returning id, party_id
	`.execute(tx);
	return saved;
}
