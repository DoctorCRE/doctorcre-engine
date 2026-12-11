import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	actionChannelSchema,
	emailCheckStatusSchema,
	LEAD_HUB_CATEGORIES_VERSION,
	LEAD_PLAY_CATEGORIES,
	LEAD_RADAR_BATCH_LIMIT,
	LEAD_RADAR_INGEST_VERSION,
	LEAD_VERTICALS,
	type LeadHubCategories,
	type LeadRadarIngest,
	leadPlayCategorySchema,
	leadVerticalSchema,
	leaseBucketSchema,
} from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateFields,
	classifyCandidate,
	contactPhone,
} from "./classify.ts";
import { LeadManagementError } from "./ingest.ts";

export const candidateQuery = z.strictObject({
	play: leadPlayCategorySchema.optional(),
	vertical: leadVerticalSchema.optional(),
	action_channel: actionChannelSchema.optional(),
	email_status: emailCheckStatusSchema.optional(),
	county: z.string().trim().toLowerCase().optional(),
	state: z.string().trim().toUpperCase().optional(),
	lease_window: z.union([leaseBucketSchema, z.literal("24m")]).optional(),
	q: z.string().trim().toLowerCase().max(200).optional(),
	cursor: z.uuid().optional(),
	limit: z.coerce.number().int().min(1).max(50).default(50),
});

export type CandidateRow = {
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

export const sourceEmail = sql`lower(coalesce(c.source_row->>'email', c.source_row#>>'{pool,email}', c.source_row->>'address'))`;

async function reservoir(tx: Transaction<DB>, cursor?: string, limit?: number) {
	const { rows } = await sql<
		CandidateRow & {
			email_status: z.infer<typeof emailCheckStatusSchema>;
			in_sequence: boolean;
		}
	>`
		select c.id, c.name, c.source, c.source_row, c.qualification, c.created_at, c.status, c.reason,
			c.promoted_party_id, c.estimated_lease_on::text, c.lease_estimate_source,
			coalesce(ch.status, 'unverified') as email_status,
			exists (select from lead_sequence_enrollment e where e.candidate_id = c.id and e.status = 'active') as in_sequence
		from candidate c
		left join candidate_email_check ch on ch.email = btrim(${sourceEmail})
		where c.status = 'unreviewed' ${cursor ? sql`and c.id > ${cursor}` : sql``}
		order by c.id ${limit ? sql`limit ${limit}` : sql``}
	`.execute(tx);
	const now = new Date();
	return rows.map(({ source_row, ...row }) => ({
		...row,
		...classifyCandidate({ ...row, source_row }, now),
	}));
}

const blankCounts = () => ({
	total: 0,
	email_ready: 0,
	verified_email: 0,
	walk_in: 0,
	in_sequence: 0,
	lease_24m: 0,
});

const leaseWithin24Months = (bucket: string | null) =>
	bucket === "0_12m" || bucket === "12_24m";

type TileCounts = ReturnType<typeof blankCounts>;
type ReservoirCandidate = Awaited<ReturnType<typeof reservoir>>[number];

function addCandidateToTile(tile: TileCounts, item: ReservoirCandidate) {
	tile.total++;
	if (item.email && item.email_status === "verified") tile.verified_email++;
	if (
		item.email &&
		(item.email_status === "verified" || item.email_status === "mx_ok")
	)
		tile.email_ready++;
	if (item.action_channel === "walk_in") tile.walk_in++;
	if (item.in_sequence) tile.in_sequence++;
	if (leaseWithin24Months(item.lease_bucket)) tile.lease_24m++;
}

function categoryTiles(items: ReservoirCandidate[]): LeadHubCategories {
	const categories = new Map(
		LEAD_PLAY_CATEGORIES.map((play_category) => [
			play_category,
			{ play_category, ...blankCounts() },
		]),
	);
	const associate_verticals = new Map(
		LEAD_VERTICALS.map((vertical) => [
			vertical,
			{ vertical, ...blankCounts() },
		]),
	);
	for (const item of items) {
		const categoryTile = categories.get(item.play_category);
		if (categoryTile) addCandidateToTile(categoryTile, item);
		const verticalTile =
			item.play_category === "associate"
				? associate_verticals.get(item.vertical)
				: undefined;
		if (verticalTile) addCandidateToTile(verticalTile, item);
	}
	return {
		schema_version: LEAD_HUB_CATEGORIES_VERSION,
		categories: [...categories.values()],
		associate_verticals: [...associate_verticals.values()],
	};
}

export async function categories(tx: Transaction<DB>) {
	return categoryTiles(await reservoir(tx));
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
	const matches = (item: Awaited<ReturnType<typeof reservoir>>[number]) =>
		(!play || item.play_category === play) &&
		(!vertical || item.vertical === vertical) &&
		(!action_channel || item.action_channel === action_channel) &&
		(!email_status || item.email_status === email_status) &&
		(!county ||
			item.county?.toLowerCase() === county.replace(/ county$/, "")) &&
		(!state || item.state === state) &&
		(!lease_window ||
			(lease_window === "24m"
				? leaseWithin24Months(item.lease_bucket)
				: item.lease_bucket === lease_window)) &&
		(!q ||
			[item.name, item.practice_name, item.city, item.email].some((value) =>
				value?.toLowerCase().includes(q),
			));
	const matching: Awaited<ReturnType<typeof reservoir>> = [];
	const scanSize = 250;
	let after = cursor;
	while (matching.length <= limit) {
		const rows = await reservoir(tx, after, scanSize);
		matching.push(...rows.filter(matches));
		after = rows.at(-1)?.id;
		if (rows.length < scanSize) break;
	}
	const items = matching.slice(0, limit);
	return {
		candidates: items,
		next_cursor: matching.length > limit ? (items.at(-1)?.id ?? null) : null,
	};
}

export function candidateById(tx: Transaction<DB>, id: string, lock = false) {
	return sql<CandidateRow>`
		select id, name, source, source_row, qualification, created_at, status, reason, promoted_party_id,
			estimated_lease_on::text, lease_estimate_source
		from candidate where id = ${id} ${lock ? sql`for update` : sql``}
	`
		.execute(tx)
		.then(({ rows }) => rows[0]);
}

async function setCandidateStatus(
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
		where id = ${id} and status = 'unreviewed'
	`.execute(tx);
}

export async function promoteCandidate(
	tx: Transaction<DB>,
	{ id, owner, stage }: { id: string; owner: string; stage: "new" | "engaged" },
) {
	const candidate = await candidateById(tx, id, true);
	if (!candidate) throw new LeadManagementError(404, "not_found");
	if (candidate.promoted_party_id)
		return { party_id: candidate.promoted_party_id, promoted: false };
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
		select ${entity}, c.name, ${facts.city},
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

function readQuotedCsvField(csv: string, start: number) {
	let field = "";
	let index = start + 1;
	while (index < csv.length) {
		const quote = csv.indexOf('"', index);
		if (quote < 0) throw new LeadManagementError(400, "invalid_csv");
		field += csv.slice(index, quote);
		if (csv[quote + 1] !== '"') {
			const next = quote + 1;
			const delimiter = csv[next];
			if (
				delimiter !== undefined &&
				delimiter !== "," &&
				delimiter !== "\n" &&
				delimiter !== "\r"
			)
				throw new LeadManagementError(400, "invalid_csv");
			return { field: field.trim(), next };
		}
		field += '"';
		index = quote + 2;
	}
	throw new LeadManagementError(400, "invalid_csv");
}

function readPlainCsvField(csv: string, start: number) {
	let index = start;
	while (index < csv.length) {
		const char = csv[index];
		if (char === "," || char === "\n" || char === "\r") break;
		if (char === '"') throw new LeadManagementError(400, "invalid_csv");
		index++;
	}
	return { field: csv.slice(start, index).trim(), next: index };
}

function csvRecords(csv: string) {
	const records: string[][] = [];
	let fields: string[] = [];
	let index = 0;
	while (index < csv.length) {
		const cell =
			csv[index] === '"'
				? readQuotedCsvField(csv, index)
				: readPlainCsvField(csv, index);
		fields.push(cell.field);
		const sep = csv[cell.next];
		if (sep === ",") {
			index = cell.next + 1;
			if (index === csv.length) fields.push("");
			continue;
		}
		if (fields.some(Boolean)) records.push(fields);
		fields = [];
		index =
			sep === "\r" && csv[cell.next + 1] === "\n"
				? cell.next + 2
				: cell.next + 1;
	}
	if (fields.some(Boolean)) records.push(fields);
	return records;
}

const monthNames = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];

function leaseMonth(value: string) {
	const iso = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(value);
	const us = /^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4}|\d{2})$/.exec(value);
	const named = /^([a-z]{3})[a-z]*\.?[\s,-]+(\d{4})$/i.exec(value);
	const year = iso?.[1] ?? us?.[2] ?? named?.[2];
	const month =
		iso?.[2] ??
		us?.[1] ??
		(named && String(monthNames.indexOf(named[1]?.toLowerCase() ?? "") + 1));
	if (!year || !month) return null;
	const fourDigits = year.length === 2 ? `20${year}` : year;
	return (
		z.iso.date().safeParse(`${fourDigits}-${month.padStart(2, "0")}-01`).data ??
		null
	);
}

const keyPart = (value: string | null) =>
	(value ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
const leaseTier = {
	past_due: "T1",
	"0_12m": "T1",
	"12_24m": "T2",
	"24_36m": "T3",
};

export function parseCoStar(csv: string, asOf: Date): LeadRadarIngest["items"] {
	const [header, ...records] = csvRecords(csv.replace(/^\uFEFF/, ""));
	if (!header || !records.length || records.length > LEAD_RADAR_BATCH_LIMIT)
		throw new LeadManagementError(400, "invalid_csv");
	const columns = header.map((column) =>
		column
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/_$/, ""),
	);
	return records.map((record) => {
		if (record.length !== columns.length)
			throw new LeadManagementError(400, "invalid_csv");
		const row = Object.fromEntries(
			columns.map((column, index) => [column, record[index] ?? ""]),
		);
		const field = candidateFields(row);
		const name = field(
			"tenant_name",
			"tenant",
			"company_name",
			"company",
			"practice_name",
			"business_name",
			"name",
			"occupant",
		);
		if (!name) throw new LeadManagementError(400, "invalid_csv");
		const estimate = field(
			"estimated_lease_on",
			"lease_expiration_date",
			"lease_expiration",
			"lease_expiry",
			"lease_end_date",
			"lease_end",
			"lease_event_date",
			"expiration_date",
			"lease_expires",
			"exp_date",
		);
		const estimated_lease_on = estimate ? leaseMonth(estimate) : null;
		if (estimate && !estimated_lease_on)
			throw new LeadManagementError(400, "invalid_lease_date");
		const address = field(
			"property_address",
			"building_address",
			"street_address",
			"address",
		);
		const city = field("city", "property_city");
		const state = field("state", "property_state");
		const suite = field("suite", "floor_suite", "unit");
		const zip = field("zip", "zip_code", "postal_code");
		const occupancy = field(
			"occupancy_type",
			"occupancy",
			"owner_occupied",
			"owner_tenant",
			"tenant_type",
			"classification",
		);
		const ownerOccupied =
			/^(?:y|yes|true|owner|owner[ _-]occup(?:ied|ier)|owner user)$/i.test(
				occupancy ?? "",
			);
		const kind = ownerOccupied
			? "owner_occupier"
			: /\b(?:hospital|health system|university|institutional)\b/i.test(
						`${name} ${occupancy ?? ""}`,
					)
				? "institutional"
				: "tenant";
		const id = field(
			"tenant_id",
			"lease_id",
			"comp_id",
			"record_id",
			"source_key",
			"external_id",
			"id",
		);
		const source_key = id
			? `costar:${keyPart(id)}`
			: `costar:${[name, address, suite, zip].map(keyPart).join("|")}`;
		const monthStart = new Date(
			Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), 1),
		);
		const { lease_bucket } = classifyCandidate(
			{ source_row: {}, estimated_lease_on },
			monthStart,
		);
		const tier = lease_bucket ? leaseTier[lease_bucket] : null;
		const segment =
			field("segment", "tier") ??
			[tier, "lease event"].filter(Boolean).join(" ");
		return {
			source_key,
			name,
			qualification: segment,
			source_row: {
				segment,
				play_category:
					kind === "owner_occupier" ? "expansion" : "lease_renewal",
				occupancy: kind,
				lease_tier: tier,
				practice_name: name,
				kind: "company",
				address,
				suite,
				zip,
				city,
				state,
				county: field("county", "property_county"),
				vertical: field("vertical", "specialty"),
				email: field("email", "tenant_email", "contact_email"),
				phone: field("phone", "tenant_phone", "contact_phone"),
			},
			estimated_lease_on,
			lease_estimate_source: estimated_lease_on
				? "CoStar lease-event estimate, month precision"
				: null,
			signals: [
				{
					signal_kind: "lease_event",
					signal_date: estimated_lease_on,
					summary: estimated_lease_on
						? `Lease expires about ${estimated_lease_on.slice(0, 7)}`
						: "Lease event without an expiration month",
					source_url: null,
					payload: { occupancy: kind, lease_tier: tier },
				},
			],
		};
	});
}

export function coStarBatch(csv: string): LeadRadarIngest {
	const now = new Date();
	return {
		schema_version: LEAD_RADAR_INGEST_VERSION,
		run_key: crypto.randomUUID(),
		source_id: "costar-lease-csv",
		started_at: now.toISOString(),
		finished_at: now.toISOString(),
		items: parseCoStar(csv, now),
	};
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
	if (candidate?.status === "unreviewed")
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
