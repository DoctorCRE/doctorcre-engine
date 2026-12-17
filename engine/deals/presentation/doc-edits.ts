import type { Transaction } from "kysely";
import { z } from "zod";
import type {
	DocPresentationEditChange,
	DocPresentationEditProposal,
	DocPresentationFactChange,
	DocPresentationGuidanceRef,
} from "../../../shared/doc.ts";
import {
	type Candidate,
	type EvidenceRef,
	type ListingFacts,
	listingFacts,
	type Presentation,
	type PresentationEdit,
	presentationDigestSchema,
	presentationPageSchema,
} from "../../../shared/presentation.ts";
import type { PresentationGuidanceReader } from "../../../shared/presentation-guidance.ts";
import { Refusal } from "../../answer.ts";
import type { DB } from "../../next-database.d.ts";
import { isStoredText } from "../../request-shape.ts";
import { SaveRefusal, sortedHash } from "../../save.ts";
import { applyEdits } from "./contract.ts";
import {
	currentCentralDate,
	readPresentationGuidance,
	resolvePresentationGuidanceReader,
} from "./doc-context.ts";
import { requireCurrentGuidance } from "./doc-guidance.ts";
import { projectPresentationTour } from "./route/projection.ts";
import { readPresentation, validatePresentation } from "./store.ts";

const id = z.uuid().transform((value) => value.toLowerCase());
const baseRevision = z.int().min(0).max(2_147_483_646);
const order = z
	.array(id)
	.max(100)
	.refine((ids) => ids.length === new Set(ids).size);
const plainText = (max: number) =>
	z
		.string()
		.trim()
		.min(1)
		.max(max)
		.refine(
			(value) =>
				isStoredText(value) &&
				value.isWellFormed() &&
				isSafePresentationPlainText(value),
			{ message: "Use plain text without HTML, scripts, or control markup" },
		);

const label = z.string().trim().min(1).max(300);
const box = z.strictObject({
	x: z.number().nonnegative().max(20_000),
	y: z.number().nonnegative().max(20_000),
	width: z.number().positive().max(20_000),
	height: z.number().positive().max(20_000),
});
type DocFactEvidenceRef = Exclude<EvidenceRef, { kind: "partner" }>;
const docFactEvidenceSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("listing"),
		documentId: id,
		digest: presentationDigestSchema,
		page: presentationPageSchema,
		anchor: label,
		bounds: box.optional(),
		provider: label,
		reportDate: z.iso.date().optional(),
	}),
	z.strictObject({
		kind: z.literal("research"),
		provider: label,
		recordKey: label,
		field: label,
		asOf: z.iso.date().optional(),
		retrievedOn: z.iso.date(),
		dataset: label,
		sourceUrl: z.httpUrl().max(2048).optional(),
	}),
]) satisfies z.ZodType<DocFactEvidenceRef>;
const docListingFactsSchema = listingFacts(docFactEvidenceSchema);

const instructionInjectionPattern =
	/\b(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|system\s+prompt|override\s+policy|bypass\s+review)\b/i;
const numericTokenPattern = /\d+(?:,\d+)*(?:\.\d+)?|\.\d+/g;

function containsMarkupOrScript(text: string): boolean {
	if (text.includes("<") || text.includes(">")) return true;
	const lower = text.toLowerCase();
	return (
		lower.includes("javascript:") ||
		/data\s*:\s*text\/html/.test(lower) ||
		/\bon[a-z]+\s*=/.test(lower)
	);
}

function isSafePresentationPlainText(text: string): boolean {
	return (
		!containsMarkupOrScript(text) && !instructionInjectionPattern.test(text)
	);
}

export const DOC_PRESENTATION_ALLOWED_OPS = [
	"dropCandidate",
	"setWebsiteOrder",
	"setTourOrder",
	"setSourcedFact",
	"setWebsiteNote",
] as const;

const docPresentationEditSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("dropCandidate"), candidateId: id }),
	z.strictObject({ op: z.literal("setWebsiteOrder"), candidateIds: order }),
	z.strictObject({ op: z.literal("setTourOrder"), stopIds: order }),
	z.strictObject({
		op: z.literal("setSourcedFact"),
		candidateId: id,
		facts: docListingFactsSchema.refine(
			(facts) => Object.keys(facts).length > 0,
			{
				message: "Supply at least one fact field",
			},
		),
	}),
	z.strictObject({
		op: z.literal("setWebsiteNote"),
		candidateId: id,
		note: plainText(2400).nullable(),
	}),
]);
export type DocPresentationEdit = z.infer<typeof docPresentationEditSchema>;

const guidanceRefSchema = z.strictObject({
	itemId: id,
	version: z.int().positive(),
});

export const presentationEditStageInput = z.strictObject({
	kind: z.literal("presentation_edit"),
	base_revision: baseRevision,
	summary: plainText(300),
	operations: z.array(docPresentationEditSchema).min(1).max(20),
	guidance_refs: z.array(guidanceRefSchema).max(20).optional(),
});
export type PresentationEditStageInput = z.infer<
	typeof presentationEditStageInput
>;

const presentationFactChangeSchema = z.strictObject({
	field: z.string().min(1).max(80),
	value: z.string().min(1).max(400),
	sources: z.array(z.string().min(1).max(400)).max(24),
}) satisfies z.ZodType<DocPresentationFactChange>;

const presentationEditChangeSchema = z.discriminatedUnion("op", [
	z.strictObject({
		op: z.literal("dropCandidate"),
		candidateId: id,
		label: z.string().min(1).max(400),
		displayNumber: z.int().positive(),
		removedStopIds: z.array(id),
	}),
	z.strictObject({
		op: z.literal("setWebsiteOrder"),
		candidateIds: order,
		labels: z.array(z.string().min(1).max(400)),
		movedCandidateIds: z.array(id),
	}),
	z.strictObject({
		op: z.literal("setTourOrder"),
		stopIds: order,
		labels: z.array(z.string().min(1).max(400)),
		infeasibleWarnings: z.array(z.string().min(1).max(400)),
	}),
	z.strictObject({
		op: z.literal("setSourcedFact"),
		candidateId: id,
		label: z.string().min(1).max(400),
		fields: z.array(z.string().min(1).max(80)).min(1),
		details: z.array(presentationFactChangeSchema).min(1),
	}),
	z.strictObject({
		op: z.literal("setWebsiteNote"),
		candidateId: id,
		label: z.string().min(1).max(400),
		fields: z.tuple([z.literal("websiteNote")]),
		note: z.string().max(2400).nullable(),
	}),
]) satisfies z.ZodType<DocPresentationEditChange>;

export const presentationEditArtifactSchema = z.strictObject({
	kind: z.literal("presentation_edit"),
	deal_id: id,
	sha256: presentationDigestSchema,
	preview_href: z.string().min(1),
	base_revision: baseRevision,
	summary: plainText(300),
	changes: z.array(presentationEditChangeSchema).min(1).max(20),
	guidance_refs: z.array(guidanceRefSchema).max(20),
}) satisfies z.ZodType<DocPresentationEditProposal>;

export const presentationEditPayloadSchema = z.strictObject({
	schema_version: z.literal(1),
	deal_id: id,
	base_revision: baseRevision,
	summary: plainText(300),
	operations: z.array(docPresentationEditSchema).min(1).max(20),
	changes: z.array(presentationEditChangeSchema).min(1).max(20),
	guidance_refs: z.array(guidanceRefSchema).max(20),
});

export const presentationEditConfirmSchema = z.strictObject({
	kind: z.literal("presentation_edit"),
	deal_id: id,
	sha256: presentationDigestSchema,
	base_revision: baseRevision,
});

export function candidateLabel(candidate: Candidate): string {
	const { street } = candidate.identity.address;
	return candidate.identity.suite
		? `${street}, Suite ${candidate.identity.suite}`
		: street;
}

export function resolveDisplayNumberCandidate(
	presentation: Presentation,
	displayNumber: number,
) {
	if (!Number.isInteger(displayNumber) || displayNumber < 1) return null;
	const candidateId = presentation.websiteOrder[displayNumber - 1];
	if (!candidateId) return null;
	const candidate = presentation.candidates[candidateId];
	if (!candidate) return null;
	const removedStopIds = (presentation.tour?.stops ?? [])
		.filter((stop) => stop.candidateId === candidateId)
		.map(({ id: stopId }) => stopId);
	return {
		candidateId,
		displayNumber,
		label: candidateLabel(candidate),
		removedStopIds,
	};
}

export function resolveCandidateReference(
	presentation: Presentation,
	query: string,
):
	| { status: "matched"; candidate: Candidate; displayNumber: number }
	| {
			status: "ambiguous";
			matches: { candidateId: string; displayNumber: number; label: string }[];
	  }
	| { status: "none" } {
	const needle = query.trim().toLowerCase();
	if (!needle) return { status: "none" };
	const hits = presentation.websiteOrder.flatMap((candidateId, index) => {
		const candidate = presentation.candidates[candidateId];
		if (!candidate) return [];
		const haystack = [
			candidate.identity.address.street,
			candidate.identity.suite,
			candidate.identity.address.city,
			candidate.identity.listingKey,
		]
			.filter(Boolean)
			.join(" ")
			.toLowerCase();
		return haystack.includes(needle)
			? [{ candidate, displayNumber: index + 1 }]
			: [];
	});
	if (hits.length === 0) return { status: "none" };
	if (hits.length === 1 && hits[0]) {
		return {
			status: "matched",
			candidate: hits[0].candidate,
			displayNumber: hits[0].displayNumber,
		};
	}
	return {
		status: "ambiguous",
		matches: hits.map(({ candidate, displayNumber }) => ({
			candidateId: candidate.id,
			displayNumber,
			label: candidateLabel(candidate),
		})),
	};
}

function evaluateTourOrderWarnings(
	presentation: Presentation,
	stopIds: readonly string[],
): string[] {
	const tour = presentation.tour;
	if (!tour) return [];
	const byId = new Map(tour.stops.map((stop) => [stop.id, stop]));
	const orderedStops = stopIds.flatMap((stopId) => {
		const stop = byId.get(stopId);
		return stop ? [stop] : [];
	});
	if (orderedStops.length !== tour.stops.length) return [];
	const reordered: Presentation = {
		...presentation,
		tour: { ...tour, stops: orderedStops },
	};
	const resolvedTarget =
		"date" in tour.target
			? {
					date: tour.target.date,
					timeZone: tour.target.timeZone,
					sourcePlan: null,
				}
			: {
					date: currentCentralDate(),
					timeZone: "America/Chicago",
					sourcePlan: tour.target,
				};
	const projection = projectPresentationTour({
		presentation: reordered,
		resolvedTarget,
		routeOutcome: { status: "reordered" },
	});
	return projection.issues.map(({ message }) => message);
}

export function planSouthToNorthTourOrder(presentation: Presentation):
	| { status: "no_tour" }
	| { status: "missing_pins"; missingStopIds: string[]; labels: string[] }
	| {
			status: "ready";
			stopIds: string[];
			labels: string[];
			infeasibleWarnings: string[];
	  } {
	const stops = presentation.tour?.stops;
	if (!stops || stops.length === 0) return { status: "no_tour" };
	const missing = stops.filter((stop) => stop.destination.state !== "reviewed");
	if (missing.length > 0) {
		return {
			status: "missing_pins",
			missingStopIds: missing.map(({ id: stopId }) => stopId),
			labels: missing.map(({ candidateId, id: stopId }) => {
				const candidate = presentation.candidates[candidateId];
				return candidate ? candidateLabel(candidate) : stopId;
			}),
		};
	}
	const indexed = stops.map((stop, index) => ({
		stop,
		index,
		latitude:
			stop.destination.state === "reviewed" ? stop.destination.point[1] : 0,
	}));
	indexed.sort((a, b) => a.latitude - b.latitude || a.index - b.index);
	const stopIds = indexed.map(({ stop }) => stop.id);
	const labels = indexed.map(({ stop }) => {
		const candidate = presentation.candidates[stop.candidateId];
		return candidate ? candidateLabel(candidate) : stop.id;
	});
	return {
		status: "ready",
		stopIds,
		labels,
		infeasibleWarnings: evaluateTourOrderWarnings(presentation, stopIds),
	};
}

export function planTenantAllowanceEdit(
	presentation: Presentation,
	candidateId: string,
	supported?: {
		amount: number;
		unit: "USD" | "USD_per_sq_ft";
		evidence: DocFactEvidenceRef;
	},
): DocPresentationEdit {
	if (!presentation.candidates[candidateId]) {
		throw new Error("Unknown presentation candidate");
	}
	if (supported) {
		return {
			op: "setSourcedFact",
			candidateId,
			facts: {
				tenantAllowance: {
					state: "sourced",
					value: { amount: supported.amount, unit: supported.unit },
					evidence: [supported.evidence],
				},
			},
		};
	}
	return {
		op: "setWebsiteNote",
		candidateId,
		note: "Tenant improvement (TI) allowance is unconfirmed in the supplied listing materials.",
	};
}

function extractNumericClaims(text: string): number[] {
	const claims: number[] = [];
	for (const match of text.matchAll(numericTokenPattern)) {
		const parsed = Number(match[0].replaceAll(",", ""));
		if (Number.isFinite(parsed)) claims.push(parsed);
	}
	return claims;
}

function collectSourcedNumbers(facts: ListingFacts): Set<number> {
	const numbers = new Set<number>();
	const recordValue = (value: unknown) => {
		if (typeof value === "number" && Number.isFinite(value)) {
			numbers.add(value);
		} else if (typeof value === "string") {
			for (const parsed of extractNumericClaims(value)) numbers.add(parsed);
		} else if (Array.isArray(value)) {
			for (const entry of value) recordValue(entry);
		} else if (value && typeof value === "object") {
			for (const entry of Object.values(value)) recordValue(entry);
		}
	};
	for (const fact of Object.values(facts)) {
		if (fact?.state === "sourced") recordValue(fact.value);
	}
	return numbers;
}

function formatNumber(amount: number): string {
	return amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function formatUsd(amount: number): string {
	const hasCents = !Number.isInteger(amount);
	return `$${amount.toLocaleString("en-US", {
		minimumFractionDigits: hasCents ? 2 : 0,
		maximumFractionDigits: 2,
	})}`;
}

const rateBasisLabels: Record<string, string> = {
	base: "base",
	all_in: "all-in",
	nnn: "NNN",
	cam: "CAM",
};

function formatRateValue(record: Record<string, unknown>): string {
	const rawAmount = record.amount;
	const amountText = Array.isArray(rawAmount)
		? `${formatUsd(Number(rawAmount[0]))}–${formatUsd(Number(rawAmount[1]))}`
		: formatUsd(Number(rawAmount));
	const unitText = record.unit === "USD_per_sq_ft" ? "/SF" : "";
	const periodText = record.period === "month" ? "/mo" : "/yr";
	const basis = rateBasisLabels[String(record.basis)] ?? String(record.basis);
	return `${amountText}${unitText}${periodText} (${basis})`;
}

function formatObjectFactValue(record: Record<string, unknown>): string {
	if ("period" in record && "basis" in record && "unit" in record) {
		return formatRateValue(record);
	}
	if ("taxYear" in record && "amount" in record) {
		return `${formatUsd(Number(record.amount))} (${String(record.taxYear)})`;
	}
	const amount = Number(record.amount);
	switch (record.unit) {
		case "sq_ft":
			return `${formatNumber(amount)} SF`;
		case "acre":
			return `${formatNumber(amount)} ${amount === 1 ? "acre" : "acres"}`;
		case "USD_per_sq_ft":
			return `${formatUsd(amount)}/SF`;
		case "USD":
			return formatUsd(amount);
		default:
			return String(record);
	}
}

function formatFactValue(field: string, value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number") {
		return field === "yearBuilt" ? String(value) : formatNumber(value);
	}
	if (Array.isArray(value)) return value.map(String).join(", ");
	if (value && typeof value === "object") {
		return formatObjectFactValue(value as Record<string, unknown>);
	}
	return String(value);
}

function formatEvidenceLabel(ref: EvidenceRef): string {
	switch (ref.kind) {
		case "listing":
			return `${ref.provider} · p. ${ref.page} · ${ref.anchor}${ref.reportDate ? ` (${ref.reportDate})` : ""}`;
		case "research":
			return `${ref.provider} (${ref.dataset}) · ${ref.recordKey} · ${ref.field}${ref.asOf ? ` (as of ${ref.asOf})` : ` (retrieved ${ref.retrievedOn})`}`;
		case "partner":
			return `Partner · ${ref.rowKey}`;
	}
}

type ExistingFactChoice = { valueHash: string; evidenceHashes: Set<string> };

function existingFieldChoices(
	candidate: Candidate,
	field: keyof ListingFacts,
): ExistingFactChoice[] {
	const existing = candidate.facts[field];
	if (!existing || existing.state === "unknown") return [];
	const entries =
		existing.state === "sourced" ? [existing] : [...existing.choices];
	return entries.map((entry) => ({
		valueHash: sortedHash({ value: entry.value }),
		evidenceHashes: new Set(entry.evidence.map((ref) => sortedHash(ref))),
	}));
}

function assertVerifiedEvidenceRef(
	ref: EvidenceRef,
	valueHash: string,
	existing: readonly ExistingFactChoice[],
) {
	if (ref.kind === "partner") {
		throw new Error(
			"Doc cannot attach partner-attested evidence; cite a deal listing PDF or existing candidate research",
		);
	}
	if (ref.kind !== "research") return;
	const refHash = sortedHash(ref);
	const matched = existing.some(
		(choice) =>
			choice.valueHash === valueHash && choice.evidenceHashes.has(refHash),
	);
	if (!matched) {
		throw new Error(
			"Research evidence must match an existing staged fact on this candidate; cite a deal listing PDF for new facts",
		);
	}
}

function assertVerifiedDocFactEvidence(
	candidate: Candidate,
	facts: ListingFacts,
) {
	for (const [fieldName, fact] of Object.entries(facts)) {
		if (!fact || fact.state === "unknown") continue;
		const existing = existingFieldChoices(
			candidate,
			fieldName as keyof ListingFacts,
		);
		const entries = fact.state === "sourced" ? [fact] : [...fact.choices];
		for (const entry of entries) {
			const valueHash = sortedHash({ value: entry.value });
			for (const ref of entry.evidence) {
				assertVerifiedEvidenceRef(ref, valueHash, existing);
			}
		}
	}
}

function describeSourcedFactDetails(
	facts: ListingFacts,
): DocPresentationFactChange[] {
	return Object.keys(facts)
		.sort()
		.flatMap((field) => {
			const fact = facts[field as keyof ListingFacts];
			if (!fact) return [];
			if (fact.state === "sourced") {
				return [
					{
						field,
						value: formatFactValue(field, fact.value),
						sources: fact.evidence.map(formatEvidenceLabel),
					},
				];
			}
			if (fact.state === "conflict") {
				return [
					{
						field,
						value: `Conflict: ${fact.choices.map((choice) => formatFactValue(field, choice.value)).join(" vs ")}`,
						sources: fact.choices.flatMap((choice) =>
							choice.evidence.map(formatEvidenceLabel),
						),
					},
				];
			}
			return [
				{
					field,
					value: `Unknown (${fact.reason.replaceAll("_", " ")})`,
					sources: [],
				},
			];
		});
}

function assertSupportedNoteNumbers(note: string, candidate: Candidate) {
	const claims = extractNumericClaims(note);
	if (claims.length === 0) return;
	const supported = collectSourcedNumbers(candidate.facts);
	for (const claim of claims) {
		if (!supported.has(claim)) {
			throw new Error(
				"Unsupported numeric claim in website note requires sourced fact evidence",
			);
		}
	}
}

function normalizeGuidanceRefs(
	refs: readonly DocPresentationGuidanceRef[] | undefined,
): DocPresentationGuidanceRef[] {
	if (!refs?.length) return [];
	const seen = new Map<string, DocPresentationGuidanceRef>();
	for (const ref of refs) {
		const key = `${ref.itemId}:${ref.version}`;
		if (!seen.has(key)) seen.set(key, ref);
	}
	return [...seen.values()].sort(
		(a, b) => a.itemId.localeCompare(b.itemId) || a.version - b.version,
	);
}

// Refuses with 409 when a bound guidance revision is no longer current.
export async function verifyPresentationGuidanceRefs(
	scope: {
		dealId: string;
		partnerId: string;
		effectiveOn?: string | undefined;
		database?: string | undefined;
	},
	refs: readonly DocPresentationGuidanceRef[],
	reader?: PresentationGuidanceReader,
): Promise<true> {
	if (refs.length === 0) return true;
	const resolved = resolvePresentationGuidanceReader(scope.database, reader);
	const current: PresentationGuidanceReader = async (wanted) =>
		(await readPresentationGuidance(wanted, resolved)).map((rule) => ({
			...rule,
			itemId: rule.itemId.toLowerCase(),
		}));
	try {
		await requireCurrentGuidance(
			current,
			{
				dealId: scope.dealId,
				partnerId: scope.partnerId,
				effectiveOn: scope.effectiveOn ?? currentCentralDate(),
			},
			refs.map(({ itemId, version }) => ({
				itemId: itemId.toLowerCase(),
				version,
			})),
		);
	} catch (error) {
		if (!(error instanceof SaveRefusal)) throw error;
		throw new SaveRefusal(
			new Refusal(409, "guidance_changed", error.refusal.extra),
		);
	}
	return true;
}

function describeOperation(
	working: Presentation,
	operation: DocPresentationEdit,
): DocPresentationEditChange {
	switch (operation.op) {
		case "dropCandidate": {
			const index = working.websiteOrder.indexOf(operation.candidateId);
			const candidate = working.candidates[operation.candidateId];
			if (index < 0 || !candidate) {
				throw new Error("Unknown presentation candidate");
			}
			const removedStopIds = (working.tour?.stops ?? [])
				.filter((stop) => stop.candidateId === operation.candidateId)
				.map(({ id: stopId }) => stopId);
			return {
				op: "dropCandidate",
				candidateId: operation.candidateId,
				label: candidateLabel(candidate),
				displayNumber: index + 1,
				removedStopIds,
			};
		}
		case "setWebsiteOrder": {
			const movedCandidateIds = operation.candidateIds.filter(
				(candidateId, index) => working.websiteOrder[index] !== candidateId,
			);
			const labels = operation.candidateIds.map((candidateId) => {
				const candidate = working.candidates[candidateId];
				if (!candidate) throw new Error("Unknown presentation candidate");
				return candidateLabel(candidate);
			});
			return {
				op: "setWebsiteOrder",
				candidateIds: [...operation.candidateIds],
				labels,
				movedCandidateIds,
			};
		}
		case "setTourOrder": {
			const tour = working.tour;
			if (!tour) throw new Error("Presentation has no staged tour stops");
			const byId = new Map(tour.stops.map((stop) => [stop.id, stop]));
			const labels = operation.stopIds.map((stopId) => {
				const stop = byId.get(stopId);
				if (!stop) throw new Error("Unknown presentation tour stop");
				const candidate = working.candidates[stop.candidateId];
				return candidate ? candidateLabel(candidate) : stopId;
			});
			const infeasibleWarnings = evaluateTourOrderWarnings(
				working,
				operation.stopIds,
			);
			return {
				op: "setTourOrder",
				stopIds: [...operation.stopIds],
				labels,
				infeasibleWarnings,
			};
		}
		case "setSourcedFact": {
			const candidate = working.candidates[operation.candidateId];
			if (!candidate) throw new Error("Unknown presentation candidate");
			const fields = Object.keys(operation.facts).sort();
			if (fields.length === 0)
				throw new Error("Supply at least one fact field");
			assertVerifiedDocFactEvidence(candidate, operation.facts);
			return {
				op: "setSourcedFact",
				candidateId: operation.candidateId,
				label: candidateLabel(candidate),
				fields,
				details: describeSourcedFactDetails(operation.facts),
			};
		}
		case "setWebsiteNote": {
			const candidate = working.candidates[operation.candidateId];
			if (!candidate) throw new Error("Unknown presentation candidate");
			if (operation.note !== null) {
				assertSupportedNoteNumbers(operation.note, candidate);
			}
			return {
				op: "setWebsiteNote",
				candidateId: operation.candidateId,
				label: candidateLabel(candidate),
				fields: ["websiteNote"],
				note: operation.note,
			};
		}
	}
}

export async function preparePresentationEditPayload(
	tx: Transaction<DB>,
	{
		dealId,
		partnerId,
		effectiveOn,
		input,
	}: {
		dealId: string;
		partnerId: string;
		effectiveOn?: string;
		input: PresentationEditStageInput;
	},
	reader?: PresentationGuidanceReader,
) {
	const parsed = presentationEditStageInput.parse(input);
	const draft = await readPresentation(tx, dealId);
	if (draft.revision !== parsed.base_revision) {
		throw new Error(
			"Presentation draft changed; read the current revision first",
		);
	}
	const guidance_refs = normalizeGuidanceRefs(parsed.guidance_refs);
	await verifyPresentationGuidanceRefs(
		{ dealId, partnerId, effectiveOn },
		guidance_refs,
		resolvePresentationGuidanceReader(tx, reader),
	).catch((error: unknown) => {
		if (!(error instanceof SaveRefusal)) throw error;
		throw new Error(
			"Presentation guidance changed or is not approved for this turn",
		);
	});
	const working = structuredClone(draft.presentation);
	const changes: DocPresentationEditChange[] = [];
	for (const operation of parsed.operations) {
		changes.push(describeOperation(working, operation));
		applyEdits(working, [operation as PresentationEdit]);
	}
	await validatePresentation(tx, dealId, working);
	return presentationEditPayloadSchema.parse({
		schema_version: 1,
		deal_id: dealId,
		base_revision: parsed.base_revision,
		summary: parsed.summary,
		operations: parsed.operations,
		changes,
		guidance_refs,
	});
}
