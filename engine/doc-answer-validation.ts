import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DocMeetingSource } from "../shared/doc.ts";
import { storedSelfNote } from "./activity/filing-evidence.ts";
import type { AttentionSource } from "./doc-attention.ts";
import type { GuidancePage, KnowledgeEvidence } from "./doc-knowledge.ts";
import {
	allowsKnowledgeDraft,
	knowledgeDraftProposal,
	knowledgeDraftSourcesAvailable,
} from "./doc-knowledge-draft.ts";
import type { FilingSource, MailSource } from "./doc-mail.ts";
import type { OntologyObservation } from "./doc-ontology.ts";
import type { DocTurnClaimState } from "./doc-queue.ts";
import type { ComparisonPicks, DocMatch, Source } from "./doc-reads.ts";
import type { SkillArtifact } from "./doc-skill-results.ts";
import { docText as text } from "./doc-text.ts";
import {
	DocVisualRefusal,
	metricReadings,
	metricStatement,
	type NumericFact,
	parseVisuals,
	type VisualSource,
	validateVisuals,
	visualKeys,
} from "./doc-visual-validation.ts";
import type { TemplateDraftRecord } from "./email-templates/draft.ts";
import type { DB } from "./next-database.d.ts";
import {
	type DocPublication,
	definitionIdentity,
} from "./ontology/connections.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";
import type { VendorSource } from "./vendors/corporate.ts";

export const source = z.string().max(64);
const day = z.iso.date();
export const pageInput = z.strictObject({
	limit: z.int().min(1).max(25).optional(),
	offset: z.int().nonnegative().optional(),
});
export const datedPage = pageInput
	.extend({ from: day, to: day })
	.refine(({ from, to }) => from >= "0001-01-01" && from <= to, {
		message: "Use an inclusive date range with from on or before to",
	});
export const meetingPage = datedPage.refine(
	({ from, to }) => Date.parse(to) - Date.parse(from) < 42 * 86_400_000,
	{ message: "Use a date range of up to 42 days" },
);
export const leasePage = pageInput
	.extend({ from: day.optional(), to: day.optional() })
	.refine(({ from, to }) => !from || !to || from <= to, {
		message: "Use from on or before to",
	});

export type DraftSource = Omit<Source, "ref"> & {
	ref: { kind: "reply_draft"; id: string };
	version: number;
};
type DocumentSource = {
	ref: { kind: "document"; id: string };
	label: string;
	href: string;
};
type RadarSource = {
	ref: { kind: "territory_radar_item"; id: string };
	label: string;
	href: string;
};
type ClaimSource =
	| DocMeetingSource
	| RadarSource
	| Source
	| AttentionSource
	| DocMatch
	| VendorSource
	| DraftSource
	| DocumentSource
	| MailSource
	| FilingSource
	| KnowledgeEvidence;
type OntologyChip = ReturnType<
	typeof import("./doc-ontology.ts").definitionChip
>;

type ObservedKnowledge =
	| { kind: "knowledge"; id: string; version: number }
	| { kind: "knowledge_source"; id: string };

export type DocClaimState = {
	reads: number;
	ontology_publication?: DocPublication;
	ontology_observed?: OntologyObservation[];
	ontology_citations?: Record<string, OntologyChip>;
	knowledge_reads?: number;
	mcp_used?: true;
	read_source_refs?: Record<string, string[]>;
	// Search results are citable matches. Only a detail read supplies terms and contacts.
	record_reads?: string[];
	observed_knowledge?: ObservedKnowledge[];
	guidance_digest?: string;
	guidance_revisions?: { item_id: string; version: number }[];
	template_drafts?: Record<string, TemplateDraftRecord>;
	skill_read?: true;
	skill_artifact?: SkillArtifact;
	step?: string;
	sources: Record<string, ClaimSource>;
	numeric_facts?: Record<string, NumericFact[]>;
	returned_record?: true;
	prompt_released?: boolean;
	provider?: import("./doc-models.ts").DocProvider;
	choices?: (Source | FilingSource)[];
	failed?: true;
	knowledge_pages?: Record<string, GuidancePage>;
	reply_email?: string;
	saw_mail_priority_review?: true;
	filing?: true;
	exact_mail?: Record<string, { deal_id: string | null }>;
	searched_mail?: string[];
	comparison?: ComparisonPicks;
	comparison_unavailable?: true;
};

const markdownLink = /\[[^[\]\n]+\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;
const appPath = /^\/(?!\/)[^\\\p{Cc}\s]*$/u;

// Answers can echo untrusted mail and Radar text, so external links must be pages a tool returned this turn.
function assertSourceLinks(texts: (string | null)[], state: DocClaimState) {
	const pages = new Set(
		Object.values(state.sources).flatMap((record) =>
			"href" in record && /^https?:\/\//i.test(record.href)
				? [record.href]
				: [],
		),
	);
	for (const text of texts)
		for (const [, url = ""] of text?.matchAll(markdownLink) ?? [])
			if (!appPath.test(url) && !pages.has(url))
				throw new DocAnswerRefusal("unverified_answer_link", {
					hint: "Link only to app pages or this turn's source pages",
				});
}

export function isRadarSource(record: ClaimSource): record is RadarSource {
	return record.ref.kind === "territory_radar_item";
}

export function isMeetingSource(
	record: ClaimSource,
): record is DocMeetingSource {
	return record.ref.kind === "meeting";
}

export function isMailSource(record: ClaimSource): record is MailSource {
	return record.ref.kind === "email";
}

export function isFilingSource(record: ClaimSource): record is FilingSource {
	return record.ref.kind === "filing_review";
}

export function isVendorSource(record: ClaimSource): record is VendorSource {
	return record.ref.kind === "vendor" || record.ref.kind === "corporate_vendor";
}

export function isKnowledgeEvidence(
	record: ClaimSource,
): record is KnowledgeEvidence {
	return (
		record.ref.kind === "knowledge" || record.ref.kind === "knowledge_source"
	);
}

export function isDocumentSource(
	record: ClaimSource,
): record is DocumentSource {
	return record.ref.kind === "document";
}

export function isAttentionSource(
	record: ClaimSource,
): record is AttentionSource {
	return record.ref.kind === "attention_item";
}

function ontologyFor(state: DocClaimState, key: string | undefined) {
	const citations = state.ontology_citations;
	if (key && citations && Object.hasOwn(citations, key)) return citations[key];
}

function citation(record: ClaimSource) {
	if (isKnowledgeEvidence(record)) {
		const { ref, label, href } = record;
		return {
			ref,
			label,
			href,
			...("version" in record && { version: record.version }),
		};
	}
	if (!("city" in record)) return record;
	const { ref, label, href } = record;
	return { ref, label, href };
}

export class DocAnswerRefusal extends Error {
	readonly body: { status: 422; error: string; [key: string]: unknown };

	constructor(error: string, details: Record<string, unknown>) {
		super(typeof details.hint === "string" ? details.hint : error);
		this.body = { ...details, status: 422, error };
	}
}

export class DocSaveProposalError extends Error {
	readonly outcome;

	constructor(outcome: "refusal" | "malformed") {
		super(
			outcome === "refusal"
				? "Choose an authorized source first"
				: "Invalid save proposal",
		);
		this.outcome = outcome;
	}
}

export function requireRecordReads(state: DocClaimState, keys: string[]) {
	const missing_keys = keys.filter((key) => !state.record_reads?.includes(key));
	if (missing_keys.length)
		throw new DocAnswerRefusal("record_read_required", { missing_keys });
}

export function invalidShape(error: z.ZodError, root?: "proposal") {
	// Return bounded field names, never a failing value or a model-supplied error message.
	const fields = error.issues
		.slice(0, 5)
		.map(
			({ path }) => [...(root ? [root] : []), ...path].join(".") || "answer",
		);
	return new DocAnswerRefusal("invalid_answer_shape", { fields });
}

export async function checkDebrief<T>(read: () => Promise<T>) {
	try {
		return await read();
	} catch (error) {
		if (!(error instanceof SaveRefusal)) throw error;
		throw new DocAnswerRefusal(error.refusal.error, {
			hint: "Check the tour dates, stops, broker addresses and partner before proposing this debrief.",
		});
	}
}

const liveVerification =
	/\b(?:verify|confirm|re-?verify|re-?check|check)\b[^.!?\n]{0,80}\b(?:live|current|latest|lender|today|updated|terms|rates)\b|\bsubject to change\b|\bbefore relying\b/i;

const calendarDates = ["long", "short"].map(
	(month) =>
		new Intl.DateTimeFormat("en-US", {
			month: month === "long" ? "long" : "short",
			day: "numeric",
			year: "numeric",
			timeZone: "UTC",
		}),
);

function mentionsSnapshotDate(text: string, date: string | null) {
	if (!day.safeParse(date).success || date === null) return false;
	const formats = [
		date,
		...calendarDates.map((format) =>
			format.format(new Date(`${date}T00:00:00Z`)),
		),
	];
	return formats.some((value) => new RegExp(`\\b${value}\\b`, "i").test(text));
}

type ValidationDependencies = {
	allowsDebrief: typeof import("./doc-debrief.ts").allowsDebrief;
	checkMandatoryActionRules: typeof import("./doc-knowledge-gates.ts").checkMandatoryActionRules;
	checkMandatoryProposalTemplate: typeof import("./doc-knowledge-gates.ts").checkMandatoryProposalTemplate;
	checkRepresentationBeforeOutreach: typeof import("./doc-knowledge-gates.ts").checkRepresentationBeforeOutreach;
	debriefMailActions: typeof import("./doc-debrief.ts").debriefMailActions;
	debriefProposal: typeof import("./doc-debrief.ts").debriefProposal;
	debriefToolFields: typeof import("./doc-debrief.ts").debriefToolFields;
	definitionChip: typeof import("./doc-ontology.ts").definitionChip;
	definitionOnlyEvidence: typeof import("./doc-ontology.ts").definitionOnlyEvidence;
	deniedOntologyDefinitions: typeof import("./doc-ontology.ts").deniedOntologyDefinitions;
	docDueOn: typeof import("./doc-record-save.ts").docDueOn;
	docEmailContext: typeof import("./doc-email.ts").docEmailContext;
	docPlanInputLines: typeof import("./doc-record-save.ts").docPlanInputLines;
	docSourceKey: typeof import("./doc-continuity.ts").docSourceKey;
	docWorkingSource: typeof import("./doc-continuity.ts").docWorkingSource;
	documentIds: typeof import("./doc-email.ts").documentIds;
	groundDebrief: typeof import("./doc-debrief.ts").groundDebrief;
	hasDocSource: typeof import("./doc-continuity.ts").hasDocSource;
	homeDocAction: typeof import("./home-doc-action.ts").homeDocAction;
	knowledgeKey: typeof import("./doc-knowledge.ts").knowledgeKey;
	normalizeDocSavePlan: typeof import("./doc-record-save.ts").normalizeDocSavePlan;
	ontologyKey: typeof import("./doc-ontology.ts").ontologyKey;
	readCanonicalDocMail: typeof import("./doc-mail.ts").readCanonicalDocMail;
	recordSkill: typeof import("./doc-skill-results.ts").recordSkill;
	replyBasis: typeof import("./doc-reply-evidence.ts").replyBasis;
	revisionEdits: typeof import("./doc-confirmation.ts").revisionEdits;
	tourStopKind: typeof import("./doc-reads.ts").tourStopKind;
	unreadAdvisoryRules: typeof import("./doc-knowledge-gates.ts").unreadAdvisoryRules;
	validateDocEmail: typeof import("./doc-email.ts").validateDocEmail;
	validateReplyBasis: typeof import("./doc-reply-evidence.ts").validateReplyBasis;
	visibleDocSources: typeof import("./doc-continuity.ts").visibleDocSources;
	workbenchMail: typeof import("./doc-writing.ts").workbenchMail;
};

// The tool registry supplies dependencies whose runtime imports lead back to it.
export function createDocAnswerValidation({
	allowsDebrief,
	checkMandatoryActionRules,
	checkMandatoryProposalTemplate,
	checkRepresentationBeforeOutreach,
	debriefMailActions,
	debriefProposal,
	debriefToolFields,
	definitionChip,
	definitionOnlyEvidence,
	deniedOntologyDefinitions,
	docDueOn,
	docEmailContext,
	docPlanInputLines,
	docSourceKey,
	docWorkingSource,
	documentIds,
	groundDebrief,
	hasDocSource,
	homeDocAction,
	knowledgeKey,
	normalizeDocSavePlan,
	ontologyKey,
	readCanonicalDocMail,
	recordSkill,
	replyBasis,
	revisionEdits,
	tourStopKind,
	unreadAdvisoryRules,
	validateDocEmail,
	validateReplyBasis,
	visibleDocSources,
	workbenchMail,
}: ValidationDependencies) {
	const proposal = z.strictObject({
		kind: z.enum([
			"note",
			"next_step",
			"reply_draft",
			"reply_revision",
			"save_plan",
			"new_email",
			"new_email_revision",
		]),
		recipients: z.array(z.string()).optional(),
		basis: replyBasis.optional(),
		...revisionEdits.shape,
		lines: docPlanInputLines.optional(),
		source: source.optional(),
		target: z.unknown().optional(),
		document_ids: documentIds.optional(),
		text: text.optional(),
		what: text.optional(),
		due_on: docDueOn.optional(),
	});
	const knowledgeProposalTool = proposal.extend({
		...z
			.strictObject(knowledgeDraftProposal.shape)
			.omit({ kind: true })
			.partial().shape,
		kind: z.enum([...proposal.shape.kind.options, "knowledge_draft"]),
	});
	const debriefToolInput = debriefToolFields.extend({
		kind: z.literal("debrief"),
		source: source.optional(),
		target: z.unknown().optional(),
	});
	const debriefProposalTool = proposal.extend({
		...debriefToolFields.shape,
		kind: z.enum([...proposal.shape.kind.options, "debrief"]),
	});
	const allProposalTools = knowledgeProposalTool.extend({
		...debriefToolFields.shape,
		kind: z.enum([...knowledgeProposalTool.shape.kind.options, "debrief"]),
	});
	function saveProposalTool(knowledgeDraft: boolean, debrief: boolean) {
		if (debrief) return knowledgeDraft ? allProposalTools : debriefProposalTool;
		return knowledgeDraft ? knowledgeProposalTool : proposal;
	}
	const homeDocResult = z.discriminatedUnion("kind", [
		z.strictObject({ kind: z.literal("answer"), action: homeDocAction }),
		z.strictObject({
			kind: z.literal("clarification"),
			text: text.max(400).regex(/^[^?\r\n]+\?$/),
		}),
		z.strictObject({ kind: z.literal("refusal"), text }),
	]);

	function parseHomeDocResult(value: unknown) {
		const { data } = homeDocResult.safeParse(value);
		if (!data) throw new DocAnswerRefusal("invalid_answer_shape", {});
		return data;
	}

	const answer = z
		.strictObject({
			kind: z.enum(["answer", "clarification", "refusal"]),
			text,
			sources: z.array(z.unknown()).max(40),
			proposal: z.unknown().optional(),
			artifact: z.unknown().optional(),
			stops: z
				.array(
					z.strictObject({
						kind: tourStopKind,
						text,
						sources: z.array(z.unknown()).length(1),
					}),
				)
				.length(tourStopKind.options.length)
				.optional(),
			visuals: z.unknown().optional(),
			caveats: z.unknown().optional(),
			follow_ups: z
				.array(
					z
						.string()
						.refine((question) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(question), {
							message: "Use a single line without control characters",
						})
						.trim()
						.min(1)
						.max(120),
				)
				.max(3)
				.optional(),
		})
		.refine(
			({ kind, follow_ups }) => kind === "answer" || follow_ups === undefined,
			{
				path: ["follow_ups"],
				message: "Only answers may include follow_ups",
			},
		);

	function sourceKey(state: DocClaimState, value: unknown) {
		if (typeof value === "string") return value;
		const definition = definitionIdentity.safeParse(
			isArguments(value) && value.definition ? value.definition : value,
		).data;
		if (definition) return ontologyKey(definition);
		const ref = isArguments(value) && value.ref;
		if (!isArguments(ref) || typeof ref.kind !== "string" || !isUuid(ref.id))
			return;
		const key = `${ref.kind}:${ref.id.toLowerCase()}`;
		if (ref.kind !== "knowledge") return key;
		if (isArguments(value) && typeof value.version === "number")
			return knowledgeKey(ref.id.toLowerCase(), value.version);
		const versions = Object.keys(state.sources).filter((source) =>
			source.startsWith(`${key}:`),
		);
		return versions.length === 1 ? versions[0] : key;
	}

	function sourceFor(state: DocClaimState, value: unknown) {
		const key = sourceKey(state, value);
		if (key && Object.hasOwn(state.sources, key)) return state.sources[key];
	}

	function visualSourceKey(state: DocClaimState, value: VisualSource) {
		if (typeof value === "string" || "ref" in value || "release_key" in value)
			return sourceKey(state, value);
		const matches = [
			...Object.entries(state.sources),
			...Object.entries(state.ontology_citations ?? {}),
		].filter(
			([, candidate]) =>
				candidate.label === value.label && candidate.href === value.href,
		);
		return matches.length === 1 ? matches[0]?.[0] : undefined;
	}

	function requireTargetCitations(
		proposal: ReturnType<typeof propose> | null,
		artifact: SkillArtifact | undefined,
		keys: (string | undefined)[],
	) {
		const targets = new Set<string>();
		if (artifact) targets.add(`deal:${artifact.deal_id}`);
		if (proposal && "target" in proposal)
			targets.add(docSourceKey(proposal.target.ref));
		if (proposal?.kind === "save_plan") {
			for (const line of proposal.lines) {
				if (line.kind === "new_deal")
					targets.add(docSourceKey(line.client.ref));
				else if ("ref" in line.target)
					targets.add(docSourceKey(line.target.ref));
				if (line.kind === "client_contact")
					targets.add(docSourceKey(line.contact.ref));
			}
		}
		const missing_keys = [...targets].filter((key) => !keys.includes(key));
		if (missing_keys.length)
			throw new DocAnswerRefusal("proposal_target_not_cited", { missing_keys });
	}

	function propose(payload: unknown, state: DocClaimState, context: unknown) {
		if (state.failed) throw new Error("A Doc read failed");
		if (state.filing) throw new Error("Open Home to decide this filing");
		if (state.choices) throw new DocSaveProposalError("refusal");
		if (
			isArguments(payload) &&
			payload.source !== undefined &&
			payload.target !== undefined &&
			sourceKey(state, payload.source) !== sourceKey(state, payload.target)
		)
			throw new DocAnswerRefusal("ambiguous_proposal_target", {
				fields: ["proposal.source", "proposal.target"],
			});
		try {
			return parseProposal(payload, state, context);
		} catch (error) {
			if (error instanceof z.ZodError) throw invalidShape(error, "proposal");
			throw error;
		}
	}

	function selectedDebriefDeal(
		state: DocClaimState,
		context: unknown,
		reference: unknown,
	) {
		const record = sourceFor(state, reference);
		if (
			!allowsDebrief(context) ||
			!isArguments(context) ||
			!isUuid(context.id) ||
			record?.ref.kind !== "deal" ||
			record.ref.id !== context.id.toLowerCase()
		)
			throw new DocAnswerRefusal("proposal_target_not_cited", {
				hint: "Read and cite the deal selected for this debrief.",
			});
		requireRecordReads(state, [docSourceKey(record.ref)]);
		return {
			ref: { kind: "deal" as const, id: record.ref.id },
			label: record.label,
		};
	}

	function parseProposal(
		payload: unknown,
		state: DocClaimState,
		context: unknown,
	) {
		if (isArguments(payload) && payload.kind === "debrief") {
			const parsed = debriefProposal.parse(payload);
			return {
				...parsed,
				target: selectedDebriefDeal(state, context, parsed.target),
			};
		}
		if (isArguments(payload) && payload.kind === "knowledge_draft") {
			if (!allowsKnowledgeDraft(context))
				throw new Error("Knowledge draft unavailable");
			const draft = knowledgeDraftProposal.parse(payload);
			if (draft.concept_links?.length)
				throw new DocAnswerRefusal("knowledge_concept_links_unavailable", {});
			return draft;
		}
		if (recordSkill.safeParse(context).success) {
			if (!state.skill_read && !docEmailContext.safeParse(context).success)
				throw new Error("Read the exact skill record first");
			return validateDocEmail(payload, context, (key) => sourceFor(state, key));
		}
		if (isArguments(payload) && payload.kind === "save_plan")
			return normalizeDocSavePlan(payload, (value) => sourceFor(state, value));
		if (
			isArguments(payload) &&
			(payload.kind === "new_email" || payload.kind === "new_email_revision")
		) {
			const email = validateDocEmail(payload, context, (key) =>
				sourceFor(state, key),
			);
			if (email.kind === "new_email")
				requireRecordReads(state, [docSourceKey(email.target.ref)]);
			return email;
		}
		return parseRecordEdit(payload, state);
	}

	function recordEditTarget(state: DocClaimState, source: unknown) {
		const record = sourceFor(state, source);
		if (
			!record ||
			record.ref.kind === "contact" ||
			record.ref.kind === "document" ||
			record.ref.kind === "attention_item" ||
			isRadarSource(record) ||
			isVendorSource(record) ||
			isKnowledgeEvidence(record) ||
			isFilingSource(record)
		)
			throw new DocSaveProposalError("refusal");
		return record;
	}

	function parseRecordEdit(payload: unknown, state: DocClaimState) {
		const {
			kind,
			text,
			what,
			due_on,
			subject,
			body,
			lines,
			recipients,
			source,
			target: ref,
			basis,
			document_ids,
		} = proposal.parse(payload);
		if (
			lines !== undefined ||
			recipients !== undefined ||
			document_ids !== undefined
		)
			throw new DocSaveProposalError("malformed");
		const record = recordEditTarget(state, source ?? ref);
		const replyOnly =
			text === undefined && what === undefined && due_on === undefined;
		if (isMailSource(record)) {
			const target = record;
			if (
				kind === "reply_draft" &&
				basis &&
				target.href !== "" &&
				(!state.reply_email || target.ref.id === state.reply_email) &&
				state.exact_mail &&
				Object.hasOwn(state.exact_mail, target.ref.id) &&
				replyOnly &&
				subject !== undefined &&
				body !== undefined
			)
				return { kind, target, subject, body, basis };
			throw new DocSaveProposalError("malformed");
		}
		const target = citation(record);
		if (
			kind === "reply_revision" &&
			"version" in target &&
			(subject !== undefined || body !== undefined) &&
			replyOnly
		)
			return {
				kind,
				target,
				...(subject !== undefined && { subject }),
				...(body !== undefined && { body }),
			};
		if ("version" in target || subject !== undefined || body !== undefined)
			throw new DocSaveProposalError("malformed");
		if (kind === "note" && text && what === undefined && due_on === undefined)
			return { kind, target, text };
		if (
			kind === "next_step" &&
			what &&
			due_on !== undefined &&
			text === undefined
		)
			return { kind, target, what, due_on };
		throw new DocSaveProposalError("malformed");
	}

	function requiredCaveats(
		text: string,
		keys: (string | undefined)[],
		state: DocClaimState,
	) {
		const revisions = new Set(
			keys.map((key) => {
				const source = sourceFor(state, key);
				return source && "parent_knowledge_key" in source
					? source.parent_knowledge_key
					: key;
			}),
		);
		const items = [...revisions].flatMap((key) => {
			const record = sourceFor(state, key);
			if (
				record?.ref.kind !== "knowledge" ||
				!("evidence_label" in record) ||
				!("version" in record)
			)
				return [];
			if (
				record.evidence_label !== "dated_lender_snapshot" &&
				record.evidence_label !== "stale_approved_knowledge"
			)
				return [];
			return [
				{
					item_id: record.ref.id,
					version: record.version,
					title: record.label,
					evidence_label: record.evidence_label,
					snapshot_date: record.snapshot_date ?? null,
				},
			];
		});
		const live = liveVerification.test(text);
		const missing = items.filter(
			({ snapshot_date }) =>
				!live || !mentionsSnapshotDate(text, snapshot_date),
		);
		if (missing.length)
			throw new DocAnswerRefusal("dated_snapshot_requires_caveat", {
				items: missing,
			});
		return items.map(({ evidence_label: kind, snapshot_date, ...item }) => ({
			...item,
			kind,
			snapshot_date,
			text:
				kind === "dated_lender_snapshot"
					? `Snapshot from ${snapshot_date} — verify live terms with lender`
					: `Last checked ${snapshot_date} — verify current source before relying`,
		}));
	}

	type Answer = z.infer<typeof answer>;

	function answerClarification(
		payload: unknown,
		state: DocClaimState,
		readOnly: boolean,
	) {
		if (
			readOnly &&
			isArguments(payload) &&
			(payload.proposal != null ||
				payload.artifact !== undefined ||
				Object.hasOwn(payload, "action") ||
				Object.hasOwn(payload, "actions"))
		)
			throw new Error("A second opinion is read-only");
		if (state.failed) throw new Error("A Doc read failed");
		if (
			isArguments(payload) &&
			isArguments(payload.proposal) &&
			payload.proposal.kind === "preference"
		)
			throw new Error("Only Ask Doc can propose a preference change");
		if (state.comparison_unavailable)
			return {
				kind: "clarification",
				text: "A picked record is unavailable. Pick a replacement to compare.",
				sources: [],
				proposal: null,
			};
		if (state.choices) {
			if (isArguments(payload) && payload.visuals !== undefined)
				throw new DocVisualRefusal("visuals");
			return {
				kind: "clarification",
				text: state.filing
					? "Which filing review did you mean?"
					: "Which of these records did you mean?",
				sources: state.choices,
				proposal: null,
			};
		}
	}

	function requireContinuitySources(
		sources: unknown[],
		state: DocTurnClaimState,
	) {
		if (!state.continuity) return;
		const { required_refs, stale_refs } = state.continuity;
		const needed = new Set(required_refs.length ? required_refs : stale_refs);
		if (
			needed.size &&
			!sources.some((source) => {
				const key = sourceKey(state, source);
				const record = sourceFor(state, key);
				if (!key || !record) return false;
				return (
					needed.has(docSourceKey(docWorkingSource(record.ref))) ||
					("parent_knowledge_key" in record &&
						needed.has(
							record.parent_knowledge_key.split(":").slice(0, 2).join(":"),
						)) ||
					(state.read_source_refs?.[key] ?? []).some((ref) => needed.has(ref))
				);
			})
		)
			throw new DocAnswerRefusal("follow_up_requires_read", {});
	}

	function answerArtifact(
		{ artifact, proposal, kind }: Answer,
		staged: SkillArtifact | undefined,
		readOnly: boolean,
	) {
		const candidate = artifact ?? proposal;
		const documentTemplate =
			!readOnly && kind === "answer" && staged?.kind === "document_template";
		if (
			documentTemplate &&
			(artifact !== undefined ||
				(proposal !== undefined &&
					(!isArguments(proposal) ||
						sortedHash(proposal) !== sortedHash(staged))))
		)
			throw new Error("Use the exact staged document template");
		const savedArtifact =
			documentTemplate ||
			(kind === "answer" &&
				staged &&
				isArguments(candidate) &&
				!(artifact !== undefined && proposal != null) &&
				sortedHash(candidate) === sortedHash(staged))
				? staged
				: undefined;
		if (artifact !== undefined && savedArtifact?.kind !== "website_preview")
			throw new Error("Use the exact staged website preview");
		return { savedArtifact, documentTemplate };
	}

	function requireArtifactSkill(
		savedArtifact: SkillArtifact | undefined,
		skill: z.infer<typeof recordSkill> | undefined,
	) {
		if (
			savedArtifact &&
			savedArtifact.kind !== "document_template" &&
			(!skill ||
				skill.id !== savedArtifact.deal_id ||
				skill.skill !==
					(savedArtifact.kind === "loi_comparison"
						? "compare_lois"
						: savedArtifact.kind === "presentation_edit"
							? "presentation"
							: "client_website"))
		)
			throw new Error("Use the artifact from this skill");
	}

	function answerStops(
		{ kind, stops, proposal }: Answer,
		state: DocClaimState,
		tourDeal: string | undefined,
		documentTemplate: boolean,
	) {
		const tour = tourDeal !== undefined && kind === "answer";
		if (
			tour !== (stops !== undefined) ||
			(tour && (proposal != null || documentTemplate))
		)
			throw new Error("Invalid deal tour answer");
		return stops?.map((stop, index) => {
			const record = sourceFor(state, stop.sources[0]);
			if (
				stop.kind !== tourStopKind.options[index] ||
				record?.ref.kind !== "deal" ||
				record.ref.id !== tourDeal
			)
				throw new Error("Deal tour stops need the exact deal source in order");
			return { ...stop, sources: [citation(record)] };
		});
	}

	function answerCitations(
		{ kind, sources, text, visuals }: Answer,
		state: DocClaimState,
	) {
		if (visuals !== undefined && kind !== "answer")
			throw new DocVisualRefusal("visuals");
		const parsedVisuals =
			visuals === undefined ? undefined : parseVisuals(visuals);
		const keys =
			kind === "refusal" ? [] : sources.map((value) => sourceKey(state, value));
		const allKeys = [
			...keys,
			...(parsedVisuals
				? visualKeys(parsedVisuals, (value) => visualSourceKey(state, value))
				: []),
		];
		const missing_keys = [...new Set(allKeys)].filter(
			(key): key is string =>
				key !== undefined &&
				/^(?:knowledge|knowledge_source):/.test(key) &&
				!Object.hasOwn(state.sources, key),
		);
		if (missing_keys.length)
			throw new DocAnswerRefusal("unread_knowledge_citation", { missing_keys });
		const validatedVisuals =
			parsedVisuals &&
			validateVisuals(parsedVisuals, state, text, {
				visualSourceKey: (value) => visualSourceKey(state, value),
				resolveRecord: (key) =>
					sourceFor(state, key) ?? ontologyFor(state, key),
				ontologyKey,
			});
		const cited = keys.flatMap((key, index) => {
			if (ontologyFor(state, key)) return [];
			const record = sourceFor(state, key);
			if (!record)
				throw new DocAnswerRefusal("unread_record_citation", {
					fields: [`sources.${index}`],
					hint: "Doc cited an unread record. Read the source this turn or remove the unsupported claim.",
				});
			return [record];
		});
		const ontology = [
			...new Set(allKeys.flatMap((key) => ontologyFor(state, key) ?? [])),
		];
		return { keys, allKeys, cited, ontology, validatedVisuals };
	}

	function requireAnswerCitation(
		{ kind, proposal }: Answer,
		state: DocClaimState,
		citationCount: number,
		savedArtifact: SkillArtifact | undefined,
		requiresSkillRead: boolean,
	) {
		if (
			kind === "answer" &&
			!citationCount &&
			((proposal != null &&
				!(
					isArguments(proposal) &&
					(proposal.kind === "new_email_revision" ||
						proposal.kind === "knowledge_draft")
				)) ||
				savedArtifact ||
				requiresSkillRead ||
				state.returned_record ||
				Object.keys(state.sources).length > 0)
		)
			throw new DocAnswerRefusal("missing_record_citation", {
				fields: ["sources"],
				hint: "Cite the records used for the answer with this turn's source keys.",
			});
	}

	function requireDealCitations(
		state: DocClaimState,
		context: unknown,
		keys: (string | undefined)[],
	) {
		if (
			isArguments(context) &&
			context.kind === "deal" &&
			context.workflow === "deal_follow_up" &&
			isUuid(context.id)
		) {
			const selected = `deal:${context.id.toLowerCase()}`;
			if (!state.record_reads?.includes(selected) || !keys.includes(selected))
				throw new DocAnswerRefusal("follow_up_requires_read", {
					hint: "Read and cite the deal selected for this follow-up.",
				});
		}
		if (state.comparison) {
			const compared = state.comparison.map(docSourceKey);
			// A comparison pick may have been redacted from the runner's context.
			if (compared.some((key) => !keys.includes(key)))
				throw new DocAnswerRefusal("comparison_sources_required", {
					fields: ["sources"],
					hint: "Read and cite both selected records. Ask for a replacement if a record is unavailable.",
				});
			requireRecordReads(state, compared);
		}
	}

	function answerSources(
		kind: Answer["kind"],
		cited: ClaimSource[],
		ontology: OntologyChip[],
	) {
		const unique = [...new Set(cited)];
		return [
			...unique.map((record) =>
				kind === "clarification" && !isKnowledgeEvidence(record)
					? record
					: citation(record),
			),
			...ontology,
		];
	}

	function answerProposal(
		{ kind, proposal }: Answer,
		state: DocClaimState,
		context: unknown,
		savedArtifact: SkillArtifact | undefined,
		delivered: ReturnType<typeof answerSources>,
		keys: (string | undefined)[],
	) {
		const proposed =
			kind === "answer" && proposal != null && !savedArtifact
				? propose(proposal, state, context)
				: null;
		if (proposed?.kind === "reply_draft") {
			const basis = validateReplyBasis(
				proposed.basis,
				proposed.target.ref.id,
				delivered,
			);
			if (!basis) throw new DocAnswerRefusal("invalid_reply_basis", {});
			proposed.basis = basis;
		}
		requireTargetCitations(proposed, savedArtifact, keys);
		return proposed;
	}

	function validateDocAnswer(
		payload: unknown,
		state: DocTurnClaimState,
		tourDeal?: string,
		readOnly = false,
		context?: unknown,
	) {
		const clarification = answerClarification(payload, state, readOnly);
		if (clarification) return clarification;
		const parsed = answer.parse(payload);
		const { kind, text, sources, stops, follow_ups } = parsed;
		assertSourceLinks([text, ...(stops ?? []).map((stop) => stop.text)], state);
		if (kind === "answer") requireContinuitySources(sources, state);
		const skill = recordSkill.safeParse(context).data;
		const revision = docEmailContext.safeParse(context).success;
		if (skill && kind !== "refusal" && !state.skill_read && !revision)
			throw new Error("Read the exact skill record first");
		const { savedArtifact, documentTemplate } = answerArtifact(
			parsed,
			state.skill_artifact,
			readOnly,
		);
		requireArtifactSkill(savedArtifact, skill);
		const savedStops = answerStops(parsed, state, tourDeal, documentTemplate);
		const { keys, allKeys, cited, ontology, validatedVisuals } =
			answerCitations(parsed, state);
		requireAnswerCitation(
			parsed,
			state,
			cited.length + ontology.length,
			savedArtifact,
			!!skill && !revision,
		);
		if (kind === "answer") requireDealCitations(state, context, keys);
		const delivered = answerSources(kind, cited, ontology);
		const proposed = answerProposal(
			parsed,
			state,
			context,
			savedArtifact,
			delivered,
			keys,
		);
		const caveats =
			kind === "answer" ? requiredCaveats(text, allKeys, state) : [];
		const uniqueFollowUps = follow_ups?.filter(
			(question, index, questions) =>
				questions.findIndex(
					(candidate) => candidate.toLowerCase() === question.toLowerCase(),
				) === index,
		);
		return {
			kind,
			text,
			...(caveats.length > 0 && { caveats }),
			sources: delivered,
			proposal: savedArtifact
				? savedArtifact.kind === "website_preview"
					? null
					: savedArtifact
				: proposed,
			...(savedArtifact?.kind === "website_preview" && {
				artifact: savedArtifact,
			}),
			...(savedStops && { stops: savedStops }),
			...(validatedVisuals !== undefined && { visuals: validatedVisuals }),
			...(uniqueFollowUps?.length && { follow_ups: uniqueFollowUps }),
		};
	}

	async function enforceProposalRules(
		db: Transaction<DB>,
		proposal: unknown,
		context: unknown,
		state: DocClaimState,
		question: string,
		sourceDb = db,
	) {
		if (isArguments(proposal) && proposal.kind === "knowledge_draft") {
			const draft = knowledgeDraftProposal.parse(proposal);
			const references = Object.values(state.sources).map(({ ref }) => ref);
			const ids = (kind: string) =>
				references.flatMap((ref) => (ref.kind === kind ? [ref.id] : []));
			if (
				!(await knowledgeDraftSourcesAvailable(sourceDb, draft.sources, {
					deals: ids("deal"),
					emails: Object.keys(state.exact_mail ?? {}),
					documents: ids("document"),
					sources: ids("knowledge_source"),
				}))
			)
				throw new DocAnswerRefusal("knowledge_source_unavailable", {});
		}
		const missing_rules = await checkMandatoryActionRules(
			db,
			proposal,
			context,
			state.sources,
		);
		if (missing_rules.length)
			throw new DocAnswerRefusal("mandatory_rules_unread", { missing_rules });
		const debrief = debriefProposal.safeParse(proposal).data;
		for (const action of debrief ? debriefMailActions(debrief) : [proposal]) {
			const refusal = await checkMandatoryProposalTemplate(
				db,
				action,
				context,
				debrief ? undefined : state.template_drafts,
				question,
			);
			if (refusal) {
				const { error, status: _status, ...details } = refusal;
				throw new DocAnswerRefusal(error, details);
			}
			const unconfirmed = await checkRepresentationBeforeOutreach(
				db,
				action,
				context,
			);
			if (unconfirmed) {
				const { error, ...details } = unconfirmed;
				throw new DocAnswerRefusal(error, details);
			}
		}
	}

	type ValidatedAnswer = ReturnType<typeof validateDocAnswer>;
	type ProposedAnswer = NonNullable<ValidatedAnswer["proposal"]>;

	async function verifyOntologyClaims(
		db: Transaction<DB>,
		state: DocClaimState,
		validated: ValidatedAnswer,
	) {
		const keys = new Set(
			validated.sources.flatMap((source) =>
				"definition" in source ? [ontologyKey(source.definition)] : [],
			),
		);
		const observed = state.ontology_observed ?? [];
		if ((await deniedOntologyDefinitions(db, observed)).size)
			throw new DocAnswerRefusal("ontology_evidence_unavailable", {});
		const readings = [...keys].flatMap((key) =>
			metricReadings(state, key, ontologyKey),
		);
		const observedMetric = observed.some(
			({ binding }) => binding.kind === "metric",
		);
		const prose = validated.text
			.toLowerCase()
			.replace(/^[ \t]*(?:[-*+] |\d+\. )/gm, "")
			.replace(/[*_`]/g, "")
			.replace(/[ \t]+/g, " ");
		if (state.ontology_publication || observedMetric) {
			const supported = new Set(
				readings.map((reading) => metricStatement(reading).toLowerCase()),
			);
			const statements = prose
				.split(/[.!?\n]+/)
				.filter(
					(sentence) =>
						/\b\d[\d,]*\s+(?:open|parked)\s+deals?\b/.test(sentence) &&
						(observedMetric ||
							/\b(?:home|local deals|national accounts)\b/.test(sentence)),
				);
			if (
				(readings.length && !statements.length) ||
				statements.some((claim) => !supported.has(claim.trim()))
			)
				throw new DocAnswerRefusal("unmatched_metric_result", {});
		}

		const citedDeals = new Set(
			validated.sources.flatMap(({ ref }) =>
				ref.kind === "deal" ? [ref.id] : [],
			),
		);
		const rolePaths = observed.flatMap(({ binding, definition }) =>
			binding.kind === "path" &&
			definition.kind === "relationship" &&
			citedDeals.has(binding.start) &&
			keys.has(ontologyKey(definition)) &&
			(binding.path === "deal_client" || binding.path === "deal_listing_agents")
				? [binding]
				: [],
		);
		if (state.ontology_publication || rolePaths.length)
			requireSupportedRoles(prose, rolePaths);
	}

	function requireSupportedRoles(
		prose: string,
		rolePaths: Extract<OntologyObservation["binding"], { kind: "path" }>[],
	) {
		// Keep punctuation inside known names (e.g. "Dr. Smith") out of sentence boundaries.
		const labelText = (label: string) =>
			label
				.toLowerCase()
				.replace(/[*_`]/g, "")
				.replace(/[ \t]+/g, " ")
				.trim();
		const protect = (label: string) =>
			label.replace(/[.!?]/g, (mark) => `%${mark.charCodeAt(0)}`);
		let roleText = prose.replaceAll("%", "%25");
		const labels = rolePaths.flatMap(({ start_label, targets }) => [
			start_label,
			...targets.map(({ label }) => label),
		]);
		for (const name of new Set(labels)) {
			if (!name || !/[.!?]/.test(name)) continue;
			const label = labelText(name).replaceAll("%", "%25");
			roleText = roleText.replaceAll(label, () => protect(label));
		}
		const matchesName = (name: string | undefined, value: string) =>
			!!name &&
			protect(labelText(name).replaceAll("%", "%25")) === value.trim();
		const matchesRole = (role: string, deal: string, target: string) =>
			rolePaths.some(
				({ path, start_label, targets }) =>
					path ===
						(role.toLowerCase().endsWith("client")
							? "deal_client"
							: "deal_listing_agents") &&
					matchesName(start_label, deal) &&
					(targets.length === 0
						? /^(?:unknown|not listed|unrecorded|unassigned|blank|none)$/i.test(
								target.trim(),
							)
						: targets.some(({ label }) => matchesName(label, target))),
			);
		const forward =
			/(?:^|[.!?]\s+|\n)([^.!?\n]+?) (?:is|was) (?:the |a )?(recorded client|client|listing agent) (?:on|for|of) ([^.!?\n]+)/gi;
		const reverse =
			/(?:^|[.!?]\s+|\n)(?:the )?(recorded client|client|listing agent) (?:on|for|of) ([^.!?\n]+?) (?:is|was) ([^.!?\n]+)/gi;
		const possessive =
			/(?:^|[.!?]\s+|\n)([^.!?\n]+?)['’]s (recorded client|client|listing agent) (?:is|was) ([^.!?\n]+)/gi;
		const assertions = [
			...[...roleText.matchAll(forward)].map(([, target, role, deal]) => [
				role,
				deal,
				target,
			]),
			...[...roleText.matchAll(reverse)].map(([, role, deal, target]) => [
				role,
				deal,
				target,
			]),
			...[...roleText.matchAll(possessive)].map(([, deal, role, target]) => [
				role,
				deal,
				target,
			]),
		];
		if (
			assertions.some(
				([role = "", deal = "", target = ""]) =>
					!matchesRole(role, deal, target),
			)
		)
			throw new DocAnswerRefusal("unmatched_path_result", {});
	}

	async function verifyReplyEvidence(
		db: Transaction<DB>,
		sourceDb: Transaction<DB>,
		context: unknown,
		proposal: Extract<ProposedAnswer, { kind: "reply_draft" }>,
	) {
		const target = proposal.target.ref.id;
		const {
			rows: [actor],
		} = await sql<{
			id: string | null;
			self_note: boolean;
		}>`select nullif(current_setting('engine.user_id', true), '') as id,
			${storedSelfNote(sql.val(target))} as self_note`.execute(sourceDb);
		if (
			!actor?.id ||
			actor.self_note ||
			!(await (isArguments(context) && context.email_workbench
				? workbenchMail
				: readCanonicalDocMail)(db, actor.id, target))
		)
			throw new DocAnswerRefusal("reply_evidence_unavailable", {});
		const basisRefs = proposal.basis.evidence.flatMap((item) =>
			item.kind === "ontology" ? [] : [item],
		);
		const visible = await visibleDocSources(sourceDb, actor.id, basisRefs);
		if (!basisRefs.every((ref) => hasDocSource(visible, ref)))
			throw new DocAnswerRefusal("reply_evidence_unavailable", {});
	}

	async function verifyDebrief(
		db: Transaction<DB>,
		state: DocClaimState,
		reviewed: Extract<ProposedAnswer, { kind: "debrief" }>,
	) {
		const actor = await sql<{
			owner: string | null;
		}>`select knowledge_partner() as owner`.execute(db);
		const owner = actor.rows[0]?.owner;
		if (!owner || !state.guidance_digest)
			throw new DocAnswerRefusal("proposal_target_not_cited", {});
		const current = await checkDebrief(() =>
			groundDebrief(
				db,
				owner,
				reviewed.target,
				reviewed.lines,
				state.guidance_digest ?? "",
			),
		);
		if (sortedHash(current) !== sortedHash(reviewed))
			throw new DocAnswerRefusal("target_changed", {
				hint: "Read the current tour and propose the debrief again.",
			});
	}

	async function requireAdvisoryRules(
		db: Transaction<DB>,
		state: DocClaimState,
		context: unknown,
		question: string,
	) {
		const deals = new Set(
			Object.values(state.sources).flatMap(({ ref }) =>
				ref.kind === "deal" ? [ref.id] : [],
			),
		);
		if (isArguments(context) && context.kind === "deal" && isUuid(context.id))
			deals.add(context.id);
		const missing_rules = await unreadAdvisoryRules(
			db,
			question,
			[...deals],
			state.sources,
		);
		if (missing_rules.length)
			throw new DocAnswerRefusal("mandatory_advisory_rules_unread", {
				missing_rules,
			});
	}

	async function validateDocAnswerAsync(
		db: Transaction<DB>,
		payload: unknown,
		state: DocTurnClaimState,
		{
			question,
			context,
			tourDeal,
			readOnly,
			sourceDb,
			turnId,
		}: {
			question: string;
			context: unknown;
			tourDeal: string | undefined;
			readOnly: boolean;
			sourceDb?: Transaction<DB> | undefined;
			turnId?: string | undefined;
		},
	) {
		const metadata =
			turnId && isArguments(payload) && typeof payload.text === "string"
				? definitionOnlyEvidence(state.ontology_publication, payload.text)
				: [];
		const validationState =
			turnId && metadata.length
				? {
						...state,
						ontology_citations: {
							...Object.fromEntries(
								metadata.map(({ definition }) => [
									ontologyKey(definition),
									definitionChip(turnId, definition),
								]),
							),
							...state.ontology_citations,
						},
					}
				: state;
		let validated: ReturnType<typeof validateDocAnswer>;
		try {
			validated = validateDocAnswer(
				payload,
				validationState,
				tourDeal,
				readOnly,
				context,
			);
		} catch (error) {
			if (!(error instanceof z.ZodError)) throw error;
			throw invalidShape(error);
		}
		await verifyOntologyClaims(db, state, validated);
		if (validated.proposal?.kind === "reply_draft")
			await verifyReplyEvidence(
				db,
				sourceDb ?? db,
				context,
				validated.proposal,
			);
		if (validated.proposal?.kind === "debrief")
			await verifyDebrief(sourceDb ?? db, state, validated.proposal);
		if (validated.proposal != null)
			await enforceProposalRules(
				db,
				validated.proposal,
				context,
				state,
				question,
				sourceDb,
			);
		if (validated.kind === "answer")
			await requireAdvisoryRules(db, state, context, question);
		return validated;
	}

	return {
		debriefToolInput,
		enforceProposalRules,
		parseHomeDocResult,
		propose,
		saveProposalTool,
		selectedDebriefDeal,
		sourceFor,
		sourceKey,
		validateDocAnswer,
		validateDocAnswerAsync,
	};
}
