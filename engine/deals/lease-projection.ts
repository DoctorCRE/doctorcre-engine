import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { CriticalDateAddRequest } from "../../shared/deals.ts";
import {
	type LeaseValues,
	leaseCalendarChanges,
	savedLeaseTerms,
	versionsExistingLease,
} from "../../shared/lease-review.ts";
import type { DB } from "../next-database.d.ts";
import { ENGINE_READER } from "./document-reading.ts";
import {
	calendarDates,
	type DealLeaseProperty,
	dateOf,
	estimated,
	type FieldValue,
	foldLeaseEvidence,
	type GroundedEvidence,
	type LeaseCandidate,
	leaseDateTerm,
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

export function selectionOf(found: unknown): Selection | undefined {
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
	const { rows } = await sql<{ kind: string }>`
		select d.kind, e.id as extraction_id, p.coverage,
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
	const selection = selectionOf(rows[0]);
	return selection && { ...selection, filedKind: rows[0]?.kind ?? null };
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
			and d.content_type = 'application/pdf' and e.method <> ${ENGINE_READER.method}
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
	const coverage = selection?.coverage;
	const usable = Boolean(evidence && coverage);
	const candidate = foldLeaseEvidence(
		document,
		evidence ?? [],
		executable.has(coverage ?? null),
	);
	if (!usable || !executable.has(coverage ?? null)) {
		candidate.savable = false;
		candidate.problems.push(
			coverage && coverage !== "unknown"
				? `extraction_${coverage}`
				: "extraction_missing",
		);
	}
	return { candidate, usable };
}

type DocumentDate = Pick<CriticalDateAddRequest, "kind" | "due_on" | "source">;

const purchaseTitle =
	/^[ \t]*(?:real estate )?purchase(?: (?:and|&) sale)? (?:agreement|contract)[ \t]*\r?$/im;

function deadlineKind(
	label: string,
	loi: boolean,
): DocumentDate["kind"] | undefined {
	if (
		/^(?:due diligence|inspection)(?: period)? (?:deadline|expiration|end|ends|date|end date|expiration date)$/.test(
			label,
		)
	)
		return "due_diligence";
	if (/^(?:closing|effective|contract effective)(?: date)?$/.test(label))
		return "phase_effective_date";
	if (
		loi &&
		/^(?:(?:loi|offer|letter of intent) )?(?:expires|expiration|expiry)(?: date)?$/.test(
			label,
		)
	)
		return "loi_expiry";
	if (/^lease expiration(?: date)?$/.test(label)) return "lease_end";
	if (label === "lease commencement") return "lease_commencement";
	if (/^option notice(?: date| deadline)?$/.test(label)) return "option_notice";
}

function sentenceKind(
	term: string,
	loi: boolean,
): DocumentDate["kind"] | undefined {
	const label = term.replace(/ (?:is|shall be|will be)(?: on)?$/, "");
	if (label !== term) {
		const kind = deadlineKind(label, loi);
		if (kind) return kind;
	}
	if (
		/^(?:inspection|due diligence)(?: period)? (?:shall |will )?(?:end|expire)s? on$/.test(
			term,
		)
	)
		return "due_diligence";
	if (
		/^(?:closing (?:shall |will )?occurs? on|(?:agreement|contract) is effective (?:on|as of))$/.test(
			term,
		)
	)
		return "phase_effective_date";
	if (
		loi &&
		/^(?:loi|letter of intent|offer) (?:shall |will )?expires? on$/.test(term)
	)
		return "loi_expiry";
	switch (leaseDateTerm(term)) {
		case "rent_starts_on":
			return "rent_start";
		case "commencement_on":
			return "lease_commencement";
		case "expiration_on":
			return "lease_end";
		case "option_notice_on":
			return "option_notice";
	}
}

function documentDeadline(
	clause: string,
	loi: boolean,
): DocumentDate | undefined {
	if (estimated.test(clause)) return;
	const match = clause.matchAll(calendarDates).next().value;
	if (!match || match.index + match[0].length !== clause.length) return;
	const due_on = dateOf(match[0]);
	if (!due_on) return;
	const prefix = clause.slice(0, match.index).trim();
	const source = prefix.replace(/:$/, "").trim();
	const label = source.toLowerCase();
	// The lease projection already resolves conflicting expiration readings.
	if (label === "expiration date") return;
	const kind = prefix.endsWith(":")
		? deadlineKind(label, loi)
		: sentenceKind(label.replace(/^(?:the|this) /, ""), loi);
	if (kind) return { kind, due_on, source };
}

function documentDeadlines(pages: readonly string[], loi: boolean) {
	const dates: DocumentDate[] = [];
	for (const page of pages) {
		for (const clause of page.split(/[.;\r\n]+/)) {
			const date = documentDeadline(clause.trim(), loi);
			if (date) dates.push(date);
		}
	}
	return dates;
}

function deadlineDocument(
	type: LeaseCandidate["document_type"],
	pages: readonly string[],
	filedKind: string | null,
) {
	if (type !== "other") return type;
	if (pages.some((page) => purchaseTitle.test(page)))
		return "purchase_contract";
	if (pages.some((page) => /^[ \t]*LOI[ \t]*\r?$/im.test(page))) return "loi";
	return filedKind;
}

function fixedCitation(field: FieldValue, pages: readonly string[]) {
	if (field.status !== "found") return;
	for (const { page, start, end } of field.citations) {
		const text = pages[page];
		if (!text) continue;
		const after = text.indexOf("\n", end);
		const line = text.slice(
			text.lastIndexOf("\n", start - 1) + 1,
			after < 0 ? undefined : after,
		);
		if (!estimated.test(line)) return field.value;
	}
}

// A lease has one date per term and one notice per numbered option.
// Unnumbered notices and other deal deadlines can occur more than once.
function leaseTermKey({ kind, source }: DocumentDate) {
	switch (kind) {
		case "lease_commencement":
		case "rent_start":
		case "lease_end":
		case "loi_expiry":
			return kind;
		case "option_notice": {
			const number = /\boption (\d+)\b/i.exec(source)?.[1];
			return number ? Number(number) : undefined;
		}
	}
}

function agreedLeaseDates(
	dates: DocumentDate[],
	disputed: Set<DocumentDate["kind"] | number>,
) {
	const groups = Map.groupBy(dates, leaseTermKey);
	const agreed = groups.get(undefined) ?? [];
	for (const [term, group] of groups) {
		if (term === undefined || disputed.has(term)) continue;
		const [first] = group;
		if (first && group.every((date) => date.due_on === first.due_on))
			agreed.push(first);
	}
	return agreed;
}

export function documentDates(
	candidate: LeaseCandidate,
	pages: readonly string[],
	filedKind: string | null,
) {
	const { document_type, terms, options, problems } = candidate;
	if (
		problems.includes("document_draft") ||
		problems.includes("document_type_contradictory") ||
		pages.some((page) => /^[ \t]*(?:unsigned|unexecuted)\b/im.test(page))
	)
		return [];
	const type = deadlineDocument(document_type, pages, filedKind);
	if (
		type === "purchase_contract" ||
		type === "contract" ||
		type === "purchase_agreement"
	)
		return documentDeadlines(pages, false);
	const loi = type === "loi";
	if (!loi && type !== "lease" && !versionsExistingLease(type ?? "")) return [];
	const dates = documentDeadlines(pages, loi);
	const disputed = new Set<DocumentDate["kind"] | number>();
	const add = (
		kind: DocumentDate["kind"],
		field: FieldValue,
		source: string,
		key: DocumentDate["kind"] | number = kind,
	) => {
		if (field.status === "contradictory") disputed.add(key);
		const due_on = fixedCitation(field, pages);
		if (due_on) dates.push({ kind, due_on, source });
	};
	add("lease_commencement", terms.commencement_on, "Lease commencement");
	add("rent_start", terms.rent_starts_on, "Rent start");
	add(
		loi ? "loi_expiry" : "lease_end",
		terms.expiration_on,
		loi ? "LOI expiration" : "Lease expiration",
	);
	for (const option of options)
		add(
			"option_notice",
			option.notice_on,
			`Option ${option.number} notice`,
			option.number,
		);
	return agreedLeaseDates(dates, disputed);
}

type SavedLease = Omit<LeaseValues, "options"> & {
	lease_id: string;
	version: number;
	document_id: string;
	evidence_ref: string;
	partner_authored: boolean;
	property_id: string;
	suite_ids: string[];
	confirmed_commencement: string | null;
	file_evidence: unknown;
	options: { number: number; kind: string; notice_on: string; terms: string }[];
	additional_terms: {
		ti_per_sf: string | null;
		free_rent_months: string | null;
		escalation_pct: string | null;
		expense_structure: string | null;
		other_terms: string | null;
	};
};

export type NegotiatedTerms = {
	id: string;
	round: number;
	terms: Partial<LeaseValues["terms"]> & {
		commencement_days_after_delivery: string | null;
	};
	additional_terms: Pick<
		SavedLease["additional_terms"],
		"ti_per_sf" | "free_rent_months" | "escalation_pct"
	>;
};

export type ReviewProperty = DealLeaseProperty & {
	negotiated: NegotiatedTerms | null;
};

export async function currentLease(
	tx: Tx,
	deal_id: string,
	includeEvidence = false,
): Promise<SavedLease | undefined> {
	const { rows } = await sql<SavedLease>`
		select v.lease_id, v.version, v.document_id, coalesce(d.name, 'Saved lease file') as evidence_ref,
			v.changed_by_user_id is not null as partner_authored, c.property_id,
			coalesce(
				(select cd.due_on::text from critical_date cd
				 left join lease_version source on source.id = cd.lease_version_id
				 where cd.deal_id = c.deal_id and cd.kind = 'lease_commencement'
					and cd.status in ('open', 'done', 'passed')
					and (source.lease_id = c.lease_id or cd.lease_version_id is null)
				 order by cd.confirmed_at desc limit 1),
				(select source.commencement_on::text from lease_version source
				 where source.lease_id = c.lease_id and source.commencement_on is not null
				 order by source.version desc limit 1)
			) as confirmed_commencement,
			${
				includeEvidence
					? sql`(select to_jsonb(e) from next_partner.lease_projection e
				where e.deal_id = c.deal_id and e.document_id = d.id)`
					: sql`null`
			} as file_evidence,
			jsonb_build_object('ti_per_sf', v.ti_per_sf::text, 'free_rent_months', v.free_rent_months::text,
				'escalation_pct', v.escalation_pct::text, 'expense_structure', v.expense_structure,
				'other_terms', v.other_terms) as additional_terms,
			jsonb_build_object(
				'executed_on', v.executed_on::text, 'commencement_on', v.commencement_on::text,
				'expiration_on', v.expiration_on::text, 'rent_starts_on', v.rent_starts_on::text,
				'rent_days_after_delivery', v.rent_days_after_delivery::text, 'term_months', v.term_months::text,
				'rent_per_sf_yr', v.rent_per_sf_yr::text, 'nnn_per_sf_yr', v.nnn_per_sf_yr::text) as terms,
			array(select s.suite_id from lease_suite s where s.lease_version_id = v.id order by s.suite_id) as suite_ids,
			coalesce((select jsonb_agg(jsonb_build_object('number', o.number, 'kind', o.kind,
				'notice_on', o.notice_on::text, 'terms', o.terms) order by o.number)
				from lease_option o where o.lease_version_id = v.id), '[]') as options
		from current_lease c join lease_version v on v.id = c.id
		left join document d on d.id = v.document_id and d.deal_id = c.deal_id
		where c.deal_id = ${deal_id}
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
const found = (field: FieldValue) =>
	field.status === "found" ? field.value : null;
const missing = { status: "missing" } as const;

export function sameSuites(left: readonly string[], right: readonly string[]) {
	return (
		left.length === right.length &&
		new Set(right).size === right.length &&
		left.every((id) => right.includes(id))
	);
}

function picked(field: FieldValue, prior?: string | null) {
	return field.status === "missing" ? (prior ?? null) : found(field);
}

function offsetDate(anchor: string, days: number) {
	const date = new Date(`${anchor}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	if (date.getUTCFullYear() > 0 && date.getUTCFullYear() <= 9999)
		return date.toISOString().slice(0, 10);
	return null;
}

function calculatedDate(
	date: FieldValue,
	offset: FieldValue,
	anchor: FieldValue,
	direction: 1 | -1,
	issues: Set<string>,
	kind: "rent_start" | "option_notice",
) {
	const fixed = found(date);
	const days = found(offset);
	if (offset.status === "missing") return fixed;
	const startingDate = found(anchor);
	const calculated =
		days !== null && startingDate !== null
			? offsetDate(startingDate, direction * Number(days))
			: null;
	if (
		date.status === "contradictory" ||
		offset.status === "contradictory" ||
		(fixed && calculated !== fixed)
	) {
		issues.add(`${kind}_calculation_conflict`);
		return null;
	}
	if (!calculated) issues.add(`${kind}_anchor_missing`);
	return calculated;
}

export function confirmedCommencement(saved: SavedLease | undefined) {
	return saved?.terms.commencement_on ?? saved?.confirmed_commencement ?? null;
}

function lockedCommencement(
	candidate: LeaseCandidate,
	saved: SavedLease | undefined,
) {
	return candidate.executed &&
		candidate.terms.commencement_on.status === "found"
		? null
		: confirmedCommencement(saved);
}

function proposedOption(
	option: LeaseCandidate["options"][number],
	prior: LeaseValues["options"][number] | undefined,
	expiration: string | null,
	issues: Set<string>,
) {
	const {
		number,
		kind,
		terms,
		notice_on,
		notice_days_before_expiration,
		window_opens_on,
		window_closes_on,
	} = option;
	const relative = notice_days_before_expiration.status !== "missing";
	const notice = relative
		? calculatedDate(
				notice_on,
				notice_days_before_expiration,
				expiration
					? { status: "found", value: expiration, citations: [] }
					: missing,
				-1,
				issues,
				"option_notice",
			)
		: picked(notice_on, prior?.notice_on);
	const opens = found(window_opens_on);
	const closes = found(window_closes_on);
	if (
		(opens && closes && opens > closes) ||
		(notice && ((opens && notice < opens) || (closes && notice > closes)))
	)
		issues.add("option_window_conflict");
	return {
		number,
		kind: picked(kind, prior?.kind),
		terms: picked(terms, prior?.terms),
		notice_on: notice,
	};
}

function proposedValues(
	candidate: LeaseCandidate,
	prior: SavedLease | undefined,
	negotiated: NegotiatedTerms | null,
	commencement: string | null,
	issues: Set<string>,
): LeaseValues {
	const defaults = versionsExistingLease(candidate.document_type)
		? prior
		: negotiated && { terms: negotiated.terms, options: [] };
	const term = (key: keyof LeaseValues["terms"]) =>
		picked(candidate.terms[key], defaults?.terms[key]);
	const terms = {
		executed_on: term("executed_on"),
		commencement_on:
			commencement ??
			(candidate.terms.commencement_estimate_on.status === "missing"
				? term("commencement_on")
				: found(candidate.terms.commencement_on)),
		expiration_on: term("expiration_on"),
		rent_starts_on: term("rent_starts_on"),
		rent_days_after_delivery: term("rent_days_after_delivery"),
		term_months: term("term_months"),
		rent_per_sf_yr: term("rent_per_sf_yr"),
		nnn_per_sf_yr: term("nnn_per_sf_yr"),
	};
	const { delivery_on, rent_starts_on, rent_days_after_delivery } =
		candidate.terms;
	if (rent_days_after_delivery.status !== "missing") {
		terms.rent_starts_on = calculatedDate(
			rent_starts_on,
			rent_days_after_delivery,
			delivery_on,
			1,
			issues,
			"rent_start",
		);
		terms.rent_days_after_delivery =
			terms.rent_starts_on || issues.has("rent_start_calculation_conflict")
				? null
				: found(rent_days_after_delivery);
	} else if (rent_starts_on.status !== "missing") {
		terms.rent_days_after_delivery = null;
	}
	const proposedOptions: LeaseValues["options"] = [];
	const options = new Map(
		defaults?.options.map((option) => [option.number, option]),
	);
	for (const option of candidate.options) {
		const row = proposedOption(
			option,
			options.get(option.number),
			terms.expiration_on,
			issues,
		);
		options.delete(option.number);
		// Candidate options may need the partner to fill in a missing field.
		proposedOptions.push(row);
	}
	return {
		terms,
		options: [...options.values(), ...proposedOptions].sort(
			(a, b) => a.number - b.number,
		),
	};
}

function priorEvidence(saved: SavedLease) {
	const evidence =
		saved.file_evidence == null ? undefined : selectionOf(saved.file_evidence);
	if (!evidence?.evidence) return null;
	const { terms, options } = foldLeaseEvidence(
		{ document_id: saved.document_id, sha256: "" },
		evidence.evidence,
	);
	return { terms, options, extraction_id: evidence.extraction_id };
}

function priorTermsChanged(matchingPrior: SavedLease, proposed: LeaseValues) {
	return (
		savedLeaseTerms.some((key) => {
			const value = proposed.terms[key];
			return value !== null && matchingPrior.terms[key] !== value;
		}) ||
		proposed.options.some((option) => {
			const before = matchingPrior.options.find(
				({ number }) => number === option.number,
			);
			return (
				!before ||
				before.kind !== option.kind ||
				before.notice_on !== option.notice_on ||
				before.terms !== option.terms
			);
		})
	);
}

function reconcileLease(
	candidate: LeaseCandidate,
	target: LeaseTarget,
	matchingPrior: SavedLease | undefined,
	negotiated: NegotiatedTerms | null,
) {
	const issues = new Set<string>();
	if (versionsExistingLease(candidate.document_type) && !matchingPrior)
		issues.add("lease_suite_mismatch");
	const commencement_locked = lockedCommencement(candidate, matchingPrior);
	const proposed = proposedValues(
		candidate,
		matchingPrior,
		negotiated,
		commencement_locked,
		issues,
	);
	if (matchingPrior && priorTermsChanged(matchingPrior, proposed))
		issues.add("prior_terms_changed");
	if (
		negotiated &&
		savedLeaseTerms.some((key) => {
			const value = negotiated.terms[key];
			const comparison = found(candidate.terms[key]);
			return value != null && comparison !== null && value !== comparison;
		})
	)
		issues.add("negotiated_terms_changed");
	const prior = matchingPrior
		? {
				version: matchingPrior.version,
				document_id: matchingPrior.document_id,
				evidence_ref: matchingPrior.evidence_ref,
				terms: matchingPrior.terms,
				options: matchingPrior.options,
				evidence: priorEvidence(matchingPrior),
			}
		: null;
	return {
		candidate,
		target,
		prior,
		negotiated: negotiated && {
			id: negotiated.id,
			round: negotiated.round,
			terms: negotiated.terms,
		},
		proposed,
		commencement_locked,
		review_issues: [...issues],
		calendar_changes: leaseCalendarChanges(prior, proposed),
	};
}

// A partner's saved version for this file wins over its evidence; the evidence stays beside it.
export function leaseReview(
	{ candidate, usable }: ReturnType<typeof projectedCandidate>,
	deal_properties: readonly ReviewProperty[],
	saved: SavedLease | undefined,
) {
	const supplemental = versionsExistingLease(candidate.document_type);
	const usesSavedScope = supplemental || candidate.document_type === "estoppel";
	const possibleProperties =
		usesSavedScope &&
		saved &&
		candidate.terms.premises_address.status === "missing"
			? deal_properties.filter(
					({ property_id }) => property_id === saved.property_id,
				)
			: deal_properties;
	const premisesConflict =
		candidate.terms.premises_address.status === "contradictory" ||
		candidate.terms.suite_label.status === "contradictory";
	const extractedTarget: LeaseTarget =
		usable && !premisesConflict
			? leaseTargetOf({
					premises_address: found(candidate.terms.premises_address),
					suite_label: found(candidate.terms.suite_label),
					deal_properties: possibleProperties,
				})
			: {
					status: "property_unresolved",
					choices: deal_properties.map(({ property_id }) => property_id),
				};
	const target =
		extractedTarget.status === "resolved" &&
		usesSavedScope &&
		saved?.property_id === extractedTarget.property_id &&
		!extractedTarget.suite_ids.length &&
		candidate.terms.suite_label.status === "missing" &&
		saved.suite_ids.length === 1
			? { ...extractedTarget, suite_ids: saved.suite_ids }
			: extractedTarget;
	const matchingPrior =
		target.status === "resolved" &&
		saved?.property_id === target.property_id &&
		sameSuites(saved.suite_ids, target.suite_ids)
			? saved
			: undefined;
	const negotiated =
		target.status === "resolved"
			? (deal_properties.find(
					({ property_id }) => property_id === target.property_id,
				)?.negotiated ?? null)
			: null;
	if (
		!usable ||
		!saved?.partner_authored ||
		saved.document_id !== candidate.document_id
	) {
		return reconcileLease(candidate, target, matchingPrior, negotiated);
	}
	const terms = { ...candidate.terms };
	for (const field of savedLeaseTerms)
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
	const options = saved.options.map((option) => {
		const observed = candidate.options.find(
			({ number }) => number === option.number,
		);
		return {
			number: option.number,
			notice_days_before_expiration:
				observed?.notice_days_before_expiration ?? missing,
			window_opens_on: observed?.window_opens_on ?? missing,
			window_closes_on: observed?.window_closes_on ?? missing,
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
