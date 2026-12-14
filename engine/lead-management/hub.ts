import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type ActionChannel,
	actionChannelSchema,
	emailCheckStatusSchema,
	LEAD_HUB_CATEGORIES_VERSION,
	LEAD_PLAY_CATEGORIES,
	LEAD_VERTICALS,
	type LeadHubCategories,
	type LeadPlayCategory,
	type LeadVertical,
	leadPlayCategorySchema,
	leadVerticalSchema,
	leaseBucketSchema,
} from "../../shared/lead-management.ts";
import {
	type LEAD_HUB_CATEGORIES_V2_VERSION,
	LEASE_RENEWAL_WINDOW,
	type LeadEnrolledBy,
	type LeadHubCategoriesV2,
} from "../../shared/lead-management-wire.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateBlock,
	candidateEmail,
	candidateField,
	candidateIdentity,
	clearedCandidate,
	type ProspectBlock,
	trimmed,
} from "../prospect-eligibility.ts";
import {
	candidateFields,
	classifyCandidate,
	contactPhone,
	leaseDates,
} from "./classify.ts";
import { LeadManagementError } from "./ingest.ts";

export const candidateQuery = z.strictObject({
	play: leadPlayCategorySchema.optional(),
	vertical: leadVerticalSchema.optional(),
	action_channel: actionChannelSchema.optional(),
	email_status: emailCheckStatusSchema.optional(),
	county: z.string().trim().toLowerCase().optional(),
	state: z.string().trim().toUpperCase().optional(),
	lease_window: z
		.union([leaseBucketSchema, z.literal(LEASE_RENEWAL_WINDOW)])
		.optional(),
	q: z.string().trim().toLowerCase().max(200).optional(),
	cursor: z.uuid().optional(),
	limit: z.coerce.number().int().min(1).max(50).default(50),
});

export type StoredClassification = {
	play_category: LeadPlayCategory;
	vertical: LeadVertical;
	action_channel: ActionChannel;
	county: string | null;
	state: string | null;
	city: string | null;
};

export type CandidateRow = StoredClassification & {
	id: string;
	name: string;
	source: string;
	source_row: unknown;
	qualification: string;
	created_at: string;
	status: string;
	reason: string | null;
	promoted_party_id: string | null;
	estimated_lease_on: string | null;
	lease_estimate_source: string | null;
};

export const sourceEmail = candidateEmail(sql.ref("c.source_row"));

const sourceField = (keys: string[]) =>
	candidateField(sql.ref("c.source_row"), keys);

export const sourcePractice = sql`coalesce(
	${sourceField(["practice_name", "org_name", "organization_name"])},
	case when ${sourceField(["occupancy"])} is not null then ${sourceField(["name"])} end
)`;
export const reservoirEmailStatus = sql`coalesce(ch.status, 'unverified')`;
export const reservoirRows = sql`
	from candidate c
	left join candidate_email_check ch on ch.email = ${trimmed(sourceEmail)}
`;
const activeSequence = sql`exists (
	select from lead_sequence_enrollment e where e.candidate_id = c.id and e.status = 'active'
)`;
export const partnerFirstName = sql`split_part(btrim(p.name), ' ', 1)`;

export function heldEnrollment(match: ReturnType<typeof sql>) {
	return sql<LeadEnrolledBy>`
		select ${partnerFirstName} as first_name,
			case when e.status = 'active' then 'active' else 'draft' end as status
		from lead_sequence_enrollment e join party p on p.id = e.owner_user_id
		where e.status in ('draft_batch', 'active') and (${match})
		order by (e.status = 'active') desc, e.changed_at desc, e.id desc limit 1
	`;
}

const classificationColumns = sql`c.play_category, c.vertical, c.action_channel, c.county, c.state, c.city`;

const blankCounts = () => ({
	total: 0,
	email_ready: 0,
	verified_email: 0,
	walk_in: 0,
	in_sequence: 0,
	lease_24m: 0,
});

function leaseFilter(
	window: z.infer<typeof candidateQuery>["lease_window"],
	now: Date,
) {
	const { start, endYearOne, endYearTwo, endYearThree } = leaseDates(now);
	switch (window) {
		case "past_due":
			return sql`c.estimated_lease_on < ${start}::date`;
		case "0_12m":
			return sql`c.estimated_lease_on >= ${start}::date and c.estimated_lease_on < ${endYearOne}::date`;
		case "12_24m":
			return sql`c.estimated_lease_on >= ${endYearOne}::date and c.estimated_lease_on < ${endYearTwo}::date`;
		case "24_36m":
			return sql`c.estimated_lease_on >= ${endYearTwo}::date and c.estimated_lease_on < ${endYearThree}::date`;
		case LEASE_RENEWAL_WINDOW:
			return sql`c.estimated_lease_on >= ${start}::date and c.estimated_lease_on < ${endYearTwo}::date`;
		default:
			return sql`true`;
	}
}

export function categories(tx: Transaction<DB>): Promise<LeadHubCategories>;
export function categories(
	tx: Transaction<DB>,
	contract: typeof LEAD_HUB_CATEGORIES_V2_VERSION,
): Promise<LeadHubCategoriesV2>;
export async function categories(
	tx: Transaction<DB>,
	contract?: typeof LEAD_HUB_CATEGORIES_V2_VERSION,
): Promise<LeadHubCategories | LeadHubCategoriesV2> {
	const withinRenewalWindow = leaseFilter(LEASE_RENEWAL_WINDOW, new Date());
	const { rows } = await sql<
		ReturnType<typeof blankCounts> & {
			play_category: LeadPlayCategory;
			vertical: LeadVertical | null;
			renewal_window: boolean;
		}
	>`
		select c.play_category, c.vertical, scope.renewal_window, count(*)::int as total,
			count(*) filter (where c.action_channel = 'email' and ch.status in ('verified', 'mx_ok'))::int as email_ready,
			count(*) filter (where c.action_channel = 'email' and ch.status = 'verified')::int as verified_email,
			count(*) filter (where c.action_channel = 'walk_in')::int as walk_in,
			count(*) filter (where ${activeSequence})::int as in_sequence,
			count(*) filter (where ${withinRenewalWindow})::int as lease_24m
		${reservoirRows}
		cross join lateral (
			select false as renewal_window
			${contract ? sql`union all select true where c.play_category = 'lease_renewal' and (${withinRenewalWindow})` : sql``}
		) scope
		where c.status = 'unreviewed' and ${clearedCandidate}
		group by scope.renewal_window, grouping sets ((c.play_category), (c.play_category, c.vertical))
		having not scope.renewal_window or grouping(c.vertical) = 1
	`.execute(tx);
	const lookup = new Map<string, ReturnType<typeof blankCounts>>();
	let renewalCounts = blankCounts();
	for (const { play_category, vertical, renewal_window, ...counts } of rows) {
		if (renewal_window) renewalCounts = counts;
		else lookup.set(`${play_category}:${vertical ?? ""}`, counts);
	}
	const tiles = {
		categories: LEAD_PLAY_CATEGORIES.map((play_category) => ({
			play_category,
			...(lookup.get(`${play_category}:`) ?? blankCounts()),
		})),
		associate_verticals: LEAD_VERTICALS.map((vertical) => ({
			vertical,
			...(lookup.get(`associate:${vertical}`) ?? blankCounts()),
		})),
	};
	return contract
		? { ...tiles, schema_version: contract, lease_renewal_24m: renewalCounts }
		: { ...tiles, schema_version: LEAD_HUB_CATEGORIES_VERSION };
}

export async function candidates(
	tx: Transaction<DB>,
	query: z.infer<typeof candidateQuery>,
) {
	const {
		play,
		vertical,
		action_channel,
		email_status,
		county,
		state,
		lease_window,
		q,
		cursor,
		limit,
	} = query;
	const now = new Date();
	const { rows } = await sql<
		CandidateRow & {
			email_status: z.infer<typeof emailCheckStatusSchema>;
			do_not_contact: boolean;
			in_sequence: boolean;
			enrolled_by: LeadEnrolledBy | null;
		}
	>`
		select c.id, c.name, c.source, c.source_row, c.qualification, c.created_at, c.status, c.reason,
			c.promoted_party_id, c.estimated_lease_on::text, c.lease_estimate_source, ${classificationColumns},
			${reservoirEmailStatus} as email_status, ${activeSequence} as in_sequence,
			coalesce(restriction.block = 'do_not_contact', false) as do_not_contact,
			(select row_to_json(h) from (${heldEnrollment(sql`e.candidate_id = c.id or e.recipient_email = ${trimmed(sourceEmail)}`)}) h) as enrolled_by
		${reservoirRows}
		cross join lateral (select ${candidateBlock} as block) restriction
		where c.status = 'unreviewed' and restriction.block is null
			${play ? sql`and c.play_category = ${play}` : sql``}
			${vertical ? sql`and c.vertical = ${vertical}` : sql``}
			${action_channel ? sql`and c.action_channel = ${action_channel}` : sql``}
			${email_status ? sql`and ${reservoirEmailStatus} = ${email_status}` : sql``}
			${county ? sql`and lower(c.county) = ${county.replace(/ county$/, "")}` : sql``}
			${state ? sql`and c.state = ${state}` : sql``}
			and (${leaseFilter(lease_window, now)})
			${
				q
					? sql`and (
				strpos(lower(c.name), ${q}) > 0 or strpos(lower(${sourcePractice}), ${q}) > 0
				or strpos(lower(c.city), ${q}) > 0
				or strpos(lower(c.county), ${q.replace(/ county$/, "")}) > 0
				or (c.action_channel = 'email' and strpos(${sourceEmail}, ${q}) > 0)
			)`
					: sql``
			}
			${cursor ? sql`and c.id > ${cursor}` : sql``}
		order by c.id limit ${limit + 1}
	`.execute(tx);
	const items = rows.slice(0, limit).map(({ source_row, ...row }) => ({
		...row,
		...classifyCandidate({ ...row, source_row }, now),
	}));
	return {
		candidates: items,
		next_cursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
	};
}

export function candidateById(tx: Transaction<DB>, id: string, lock = false) {
	return sql<CandidateRow>`
		select id, name, source, source_row, qualification, created_at, status, reason, promoted_party_id,
			estimated_lease_on::text, lease_estimate_source, play_category, vertical, action_channel, county, state, city
		from candidate where id = ${id} limit 1 ${lock ? sql`for update` : sql``}
	`
		.execute(tx)
		.then(({ rows }) => rows[0]);
}

export async function setCandidateStatus(
	tx: Transaction<DB>,
	{
		id,
		status,
		reason = null,
		promotedPartyId = null,
	}: {
		id: string;
		status: "promoted" | "declined" | "suppressed";
		reason?: string | null;
		promotedPartyId?: string | null;
	},
) {
	await sql`
		update candidate
		set status = ${status},
			reason = coalesce(${reason}, reason),
			promoted_party_id = coalesce(${promotedPartyId}::uuid, promoted_party_id)
		where id = ${id} and (status = 'unreviewed' or (status = 'suppressed' and ${status} = 'suppressed'))
	`.execute(tx);
}

// Email edits and promotions take the same bare address lock.
async function promotionBlock(tx: Transaction<DB>, id: string) {
	const identity = candidateIdentity(sql.ref("c.source_row"));
	await sql`
		select pg_advisory_xact_lock(hashtextextended(key, 0))
		from (
			select distinct key from candidate c
			cross join lateral (values (${identity.email}), ('prospect identity phone ' || ${identity.phone}),
				('prospect identity npi ' || ${identity.npi})) k(key)
			where c.id = ${id} and key is not null order by key
		) keys
	`.execute(tx);
	const {
		rows: [row],
	} = await sql<{ block: ProspectBlock | null }>`
		select ${candidateBlock} as block
		from candidate c where c.id = ${id}
	`.execute(tx);
	return row?.block ?? null;
}

type ClaimInput = { id: string; owner: string; stage: "new" | "engaged" };

export async function promoteCandidate(tx: Transaction<DB>, input: ClaimInput) {
	const claimed = await claimCandidate(tx, input);
	if ("block" in claimed) throw new LeadManagementError(409, claimed.block);
	return claimed;
}

export async function claimCandidate(
	tx: Transaction<DB>,
	{ id, owner, stage }: ClaimInput,
): Promise<{ party_id: string; promoted: boolean } | { block: ProspectBlock }> {
	const candidate = await candidateById(tx, id, true);
	if (!candidate) throw new LeadManagementError(404, "not_found");
	if (candidate.promoted_party_id)
		return { party_id: candidate.promoted_party_id, promoted: false };
	const reviewable =
		candidate.status === "unreviewed" || candidate.status === "suppressed";
	const block = reviewable ? await promotionBlock(tx, id) : null;
	if (block) return { block };
	if (candidate.status !== "unreviewed")
		throw new LeadManagementError(409, "candidate_already_reviewed");

	const facts = classifyCandidate(candidate, new Date());
	const field = candidateFields(candidate.source_row);
	const kind = field("kind", "entity_kind", "entity_type")?.toLowerCase();
	const entity =
		kind === "company" ||
		kind === "organization" ||
		kind === "2" ||
		candidate.source === "costar-lease-csv"
			? "company"
			: "person";
	const npi = field("npi");
	const party = (
		await sql<{ id: string }>`
		insert into party (kind, name, city, npi, how_found)
		select ${entity}, c.name, ${candidate.city},
			case when pg_input_is_valid(${npi}, 'npi') then ${npi}::npi end, 'public_records'
		from candidate c
		where c.id = ${id} and c.status = 'unreviewed'
		returning id
	`.execute(tx)
	).rows[0];
	if (!party) throw new Error("Candidate promotion returned no party");
	const phone = contactPhone(facts.phone);
	await sql`insert into party_email (party_id, address, label, is_primary)
		select ${party.id}, ${facts.email}, 'work', true
		where pg_input_is_valid(${facts.email}, 'email_address')
		on conflict do nothing`.execute(tx);
	await sql`insert into party_phone (party_id, number, label, is_primary)
		select ${party.id}, ${phone}, 'work', true
		where pg_input_is_valid(${phone}, 'phone_number')
		on conflict do nothing`.execute(tx);
	await sql`insert into party_role (party_id, role, stage, owner_user_id, estimated_lease_on, lease_estimate_source)
		values (${party.id}, 'lead', ${stage}, ${owner}, ${candidate.estimated_lease_on}, ${candidate.lease_estimate_source})
		on conflict do nothing`.execute(tx);
	await setCandidateStatus(tx, {
		id,
		status: "promoted",
		promotedPartyId: party.id,
	});
	return { party_id: party.id, promoted: true };
}

export async function declineCandidate(
	tx: Transaction<DB>,
	id: string,
	reason: string,
) {
	const candidate = await candidateById(tx, id, true);
	if (!candidate) throw new LeadManagementError(404, "not_found");
	if (candidate.status === "declined") return { id, status: "declined" };
	if (candidate.status !== "unreviewed")
		throw new LeadManagementError(409, "candidate_already_reviewed");
	await setCandidateStatus(tx, { id, status: "declined", reason });
	return { id, status: "declined" };
}

export const walkInSchema = z
	.strictObject({
		candidate_id: z.uuid().optional(),
		party_id: z.uuid().optional(),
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
		next_visit_on: z.iso.date().nullish(),
		promote: z.boolean().default(false),
	})
	.refine(
		({ candidate_id, party_id, promote }) =>
			Number(Boolean(candidate_id)) + Number(Boolean(party_id)) === 1 &&
			(!promote || Boolean(candidate_id)),
	);

export async function logWalkIn(
	tx: Transaction<DB>,
	owner: string,
	input: z.infer<typeof walkInSchema>,
) {
	const {
		candidate_id,
		visited_at,
		staff_contact_name,
		outcome,
		notes,
		next_visit_on,
		promote,
	} = input;
	const candidate = candidate_id
		? await candidateById(tx, candidate_id, promote)
		: undefined;
	if (candidate_id && !candidate)
		throw new LeadManagementError(404, "not_found");
	let partyId = input.party_id ?? candidate?.promoted_party_id ?? null;
	if (input.party_id) {
		const lead =
			await sql`select party_id from party_role where party_id = ${input.party_id} and role = 'lead'`.execute(
				tx,
			);
		if (!lead.rows.length) throw new LeadManagementError(404, "not_found");
	}
	if (promote && candidate)
		partyId = (
			await promoteCandidate(tx, { id: candidate.id, owner, stage: "new" })
		).party_id;
	return (
		await sql<{ id: string; party_id: string | null }>`
		insert into lead_walkin_log (candidate_id, party_id, owner_user_id, visited_at,
			staff_contact_name, outcome, notes, next_visit_on)
		values (${candidate_id ?? null}, ${partyId}, ${owner}, coalesce(${visited_at ?? null}::timestamptz, now()),
			${staff_contact_name ?? null}, ${outcome}, ${notes ?? null}, ${next_visit_on ?? null})
		returning id, party_id
	`.execute(tx)
	).rows[0];
}

export async function markProfileDnc(
	tx: Transaction<DB>,
	id: string,
	reason: string,
) {
	const candidate = await candidateById(tx, id, true);
	const partyId = candidate?.promoted_party_id ?? (candidate ? null : id);
	if (partyId) {
		const saved = await sql`
			insert into do_not_contact (party_id, reason)
			select party_id, ${reason} from party_role where party_id = ${partyId} and role = 'lead'
			on conflict (party_id) do update set until_date = null
		`.execute(tx);
		if (!saved.numAffectedRows) throw new LeadManagementError(404, "not_found");
	}
	if (
		candidate?.status === "unreviewed" ||
		(candidate?.status === "suppressed" &&
			candidate.reason !== "do_not_contact")
	)
		await setCandidateStatus(tx, {
			id,
			status: "suppressed",
			reason: "do_not_contact",
		});
	if (candidate || partyId) {
		const address = candidate
			? classifyCandidate(candidate, new Date()).email
			: null;
		await sql`
			with stopped as (
				update lead_sequence_enrollment e set status = 'stopped_dnc', stop_reason = ${reason}, stopped_at = now()
				where e.status in ('draft_batch', 'active', 'completed')
					and (e.candidate_id = ${candidate?.id ?? null} or e.party_id = ${partyId}
						or e.recipient_email = ${address}
						or exists (select from party_email p where p.address = e.recipient_email and p.party_id = ${partyId}))
				returning id
			)
			update lead_outreach_send set status = 'cancelled', failure_reason = 'do_not_contact'
			where enrollment_id in (select id from stopped) and status in ('queued', 'dispatched')
		`.execute(tx);
	}
	return { id, do_not_contact: true };
}
