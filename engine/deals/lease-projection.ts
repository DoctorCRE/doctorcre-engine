import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../next-database.d.ts";
import {
	type DealLeaseProperty,
	type FieldValue,
	foldLeaseEvidence,
	type GroundedEvidence,
	type LeaseCandidate,
	leaseReading,
	leaseTargetOf,
} from "./lease-candidate.ts";

type Tx = Transaction<DB>;
type DealDocument = { deal_id: string; document_id: string };

export const extractionCoverage = z.enum([
	"complete",
	"partial",
	"no_text",
	"unavailable",
	"unknown",
]);
export type Coverage = z.infer<typeof extractionCoverage>;

const page = z.int().nonnegative();
const groundedReading = leaseReading
	.omit({ confidence: true })
	.extend({ page, start: page, end: page.positive() });
export const groundedEvidence = z.strictObject({
	v: z.literal(1),
	readings: z.array(groundedReading),
	problems: z.array(z.string()),
});

export function storedEvidence({ readings, problems }: GroundedEvidence) {
	return { v: 1 as const, readings, problems };
}

const row = z.object({
	extraction_id: z.string(),
	coverage: extractionCoverage.nullable(),
	pdf_grounded: z.unknown(),
	structured_grounded: z.unknown(),
});
type Selection = {
	extraction_id: string | null;
	coverage: Coverage | null;
	evidence: GroundedEvidence[] | null;
};

function selectionOf(found: unknown): Selection | undefined {
	if (found === undefined) return;
	const { extraction_id, coverage, pdf_grounded, structured_grounded } =
		row.parse(found);
	const pdf = groundedEvidence.safeParse(pdf_grounded);
	const structured = groundedEvidence.safeParse(structured_grounded);
	return {
		extraction_id,
		coverage,
		evidence: pdf.success
			? [pdf.data, ...(structured.success ? [structured.data] : [])]
			: null,
	};
}

// The engine role reads the tables under row security with the view's selection.
export async function engineSelection(tx: Tx, ids: DealDocument) {
	const { rows } = await sql`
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
		where d.id = ${ids.document_id} and d.deal_id = ${ids.deal_id}
			and d.content_type = 'application/pdf'
			and not exists (select from document successor where successor.supersedes_id = d.id)
	`.execute(tx);
	return selectionOf(rows[0]);
}

// Imported page text and fact receipts have no projection, but their file still reads as a neutral review.
export async function partnerSelection(
	tx: Tx,
	ids: DealDocument,
): Promise<Selection | undefined> {
	const { rows } = await sql`
		select extraction_id, coverage, pdf_grounded, structured_grounded
		from next_partner.lease_projection
		where deal_id = ${ids.deal_id} and document_id = ${ids.document_id}
	`.execute(tx);
	const selection = selectionOf(rows[0]);
	if (selection) return selection;
	const { rows: history } = await sql`
		select from document_extraction e
		join document d on d.id = e.document_id and d.deal_id = e.deal_id
		where d.id = ${ids.document_id} and d.deal_id = ${ids.deal_id}
			and d.content_type = 'application/pdf'
		limit 1
	`.execute(tx);
	return history.length
		? { extraction_id: null, coverage: null, evidence: null }
		: undefined;
}

const executable = new Set<Coverage | null>(["complete", "unknown"]);

export function projectedCandidate(
	document: { document_id: string; sha256: string },
	selection: Selection | undefined,
): { candidate: LeaseCandidate; usable: boolean } {
	const evidence = selection?.evidence;
	if (!selection || !evidence || selection.coverage === null)
		return { candidate: foldLeaseEvidence(document, [], false), usable: false };
	return {
		candidate: foldLeaseEvidence(
			document,
			evidence,
			executable.has(selection.coverage),
		),
		usable: true,
	};
}

const savedTerms = [
	"executed_on",
	"commencement_on",
	"expiration_on",
	"rent_starts_on",
	"rent_days_after_delivery",
	"term_months",
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
] as const;
type SavedTerm = (typeof savedTerms)[number];
type SavedLease = {
	version: number;
	document_id: string;
	partner_authored: boolean;
	property_id: string;
	terms: Record<SavedTerm, string | null>;
	suite_ids: string[];
	options: { number: number; kind: string; notice_on: string; terms: string }[];
};

export async function currentLease(
	tx: Tx,
	deal_id: string,
): Promise<SavedLease | undefined> {
	const { rows } = await sql<SavedLease>`
		select v.version, v.document_id, v.changed_by_user_id is not null as partner_authored, c.property_id,
			jsonb_build_object(
				'executed_on', v.executed_on::text, 'commencement_on', v.commencement_on::text,
				'expiration_on', v.expiration_on::text, 'rent_starts_on', v.rent_starts_on::text,
				'rent_days_after_delivery', v.rent_days_after_delivery::text, 'term_months', v.term_months::text,
				'rent_per_sf_yr', v.rent_per_sf_yr::text, 'nnn_per_sf_yr', v.nnn_per_sf_yr::text) as terms,
			array(select s.suite_id from lease_suite s where s.lease_version_id = v.id order by s.suite_id) as suite_ids,
			coalesce((select jsonb_agg(jsonb_build_object('number', o.number, 'kind', o.kind,
				'notice_on', o.notice_on::text, 'terms', o.terms) order by o.number)
				from lease_option o where o.lease_version_id = v.id), '[]') as options
		from current_lease c join lease_version v on v.id = c.id where c.deal_id = ${deal_id}
	`.execute(tx);
	return rows[0];
}

const savedValue = (observed: FieldValue, value: string | null): FieldValue =>
	value === null
		? { status: "missing" }
		: observed.status === "found" && observed.value === value
			? observed
			: { status: "found", value, citations: [] };

type LeaseTarget = ReturnType<typeof leaseTargetOf>;

// A partner's saved version for this file wins over its evidence; the evidence stays beside it.
export function leaseReview(
	{ candidate, usable }: ReturnType<typeof projectedCandidate>,
	deal_properties: readonly DealLeaseProperty[],
	saved: SavedLease | undefined,
) {
	const found = (field: FieldValue) =>
		field.status === "found" ? field.value : null;
	const target: LeaseTarget = usable
		? leaseTargetOf({
				premises_address: found(candidate.terms.premises_address),
				suite_label: found(candidate.terms.suite_label),
				deal_properties,
			})
		: {
				status: "property_unresolved",
				choices: deal_properties.map(({ property_id }) => property_id),
			};
	if (
		!usable ||
		!saved?.partner_authored ||
		saved.document_id !== candidate.document_id
	)
		return { candidate, target };
	const terms = { ...candidate.terms };
	for (const field of savedTerms)
		terms[field] = savedValue(candidate.terms[field], saved.terms[field]);
	const suites = deal_properties.find(
		({ property_id }) => property_id === saved.property_id,
	)?.suites;
	const labels = saved.suite_ids.flatMap(
		(id) => suites?.find(({ suite_id }) => suite_id === id)?.label ?? [],
	);
	terms.suite_label = savedValue(
		candidate.terms.suite_label,
		labels.length ? labels.join(", ") : null,
	);
	const missing = { status: "missing" } as const;
	const options = saved.options.map((option) => {
		const observed = candidate.options.find(
			({ number }) => number === option.number,
		);
		return {
			number: option.number,
			kind: savedValue(observed?.kind ?? missing, option.kind),
			notice_on: savedValue(observed?.notice_on ?? missing, option.notice_on),
			terms: savedValue(observed?.terms ?? missing, option.terms),
		};
	});
	return {
		candidate: { ...candidate, terms, options },
		target: {
			status: "resolved",
			property_id: saved.property_id,
			suite_ids: saved.suite_ids,
		} satisfies LeaseTarget,
		observed: candidate,
	};
}
