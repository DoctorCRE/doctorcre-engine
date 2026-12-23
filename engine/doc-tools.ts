import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DocMeetingSource } from "../shared/doc.ts";
import {
	documentClauseContext,
	documentClauseHref,
} from "./deals/document-comments.ts";
import { readNextDealDocumentText } from "./deals/next-detail.ts";
import { readPresentationDocSnapshot } from "./deals/presentation/doc-context.ts";
import {
	preparePresentationEditPayload,
	presentationEditStageInput,
} from "./deals/presentation/doc-edits.ts";
import { agreementId } from "./deals/representation.ts";
import {
	checkDebrief,
	createDocAnswerValidation,
	DocAnswerRefusal,
	type DocClaimState,
	DocSaveProposalError,
	type DraftSource,
	invalidShape,
	isAttentionSource,
	isDocumentSource,
	isFilingSource,
	isKnowledgeEvidence,
	isMailSource,
	isMeetingSource,
	isRadarSource,
	isVendorSource,
	type pageInput,
	requireRecordReads,
	source,
} from "./doc-answer-validation.ts";
import {
	type draftContext,
	draftHref,
	readDocDraft,
	revisionEdits,
} from "./doc-confirmation.ts";
import {
	captureDocReadEvidence,
	type DocObservation,
	docSourceKey,
	docWorkingSource,
	hasDocSource,
	visibleDocSources,
} from "./doc-continuity.ts";
import {
	allowsDebrief,
	debriefDay,
	debriefMailActions,
	debriefOptions,
	debriefProposal,
	debriefToolFields,
	groundDebrief,
	previewDebrief,
} from "./doc-debrief.ts";
import { docEmailContext, documentIds, validateDocEmail } from "./doc-email.ts";
import {
	draftFromFileTemplate,
	fileTemplateInput,
} from "./doc-file-templates.ts";
import {
	type KnowledgeEvidence,
	knowledgeItemsInput,
	knowledgeKey,
	knowledgeSearchInput,
	readKnowledgeItems,
	searchDocKnowledge,
} from "./doc-knowledge.ts";
import {
	allowsKnowledgeDraft,
	withoutKnowledgeDraftContext,
} from "./doc-knowledge-draft.ts";
import {
	checkMandatoryActionRules,
	checkMandatoryProposalTemplate,
	checkRepresentationBeforeOutreach,
	emailDeals,
	unreadAdvisoryRules,
} from "./doc-knowledge-gates.ts";
import {
	hideMailAnswerReviewLinks,
	hideMailReviewLink,
	readCanonicalDocMail,
	type readDocMail,
} from "./doc-mail.ts";
import {
	definitionChip,
	definitionOnlyEvidence,
	deniedOntologyDefinitions,
	type OntologyObservation,
	ontologyKey,
	readDocMetric,
	readDocPaths,
} from "./doc-ontology.ts";
import type { DocTurnClaimState } from "./doc-queue.ts";
import {
	boundTourAskContext,
	catchUpContext,
	describeDocMatches,
	docRecordPick,
	findDocRecords,
	readCatchUpDeal,
	readDealDiscrepancies,
	readDocRecord,
	readDocRecordPick,
	type Source,
	tourStopKind,
} from "./doc-reads.ts";
import {
	docDueOn,
	docPlanInputLines,
	docPlanLineId,
	normalizeDocSavePlan,
} from "./doc-record-save.ts";
import { replyBasis, validateReplyBasis } from "./doc-reply-evidence.ts";
import {
	type DocSkillBindings,
	type RecordSkill,
	recordSkill,
	stageSkillInput,
	stageSkillResult,
} from "./doc-skill-results.ts";
import type { claimGuidance } from "./doc-task-guidance.ts";
import { docText as text } from "./doc-text.ts";
import type { DocToolOutcome } from "./doc-tool-session.ts";
import {
	type GuidanceFacts,
	type ReadEvidence,
	registerDocReadTools,
} from "./doc-tools-read.ts";
import {
	DocVisualRefusal,
	metricStatement,
	type NumericFact,
} from "./doc-visual-validation.ts";
import { workbenchMail } from "./doc-writing.ts";
import {
	draftFromTemplate,
	normalizeTemplateEmail,
	type TemplateTarget,
	templateDraftInput,
} from "./email-templates/draft.ts";
import { homeDocAction } from "./home-doc-action.ts";
import { homeNotes, objective } from "./home-doc-notes.ts";
import { readNextLeadDocumentText } from "./leads/detail.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { pathKey } from "./ontology/connections.ts";
import { openDealsScope } from "./ontology/open-deals.ts";
import { isArguments } from "./save-door.ts";
import { isUuid, UUID } from "./uuid.ts";
import { findVendorsForDoc, type VendorSource } from "./vendors/corporate.ts";
import {
	readVendorOutreach,
	vendorOutreachReadiness,
	vendorOutreachSource,
} from "./vendors/read.ts";

export {
	DocAnswerRefusal,
	type DocClaimState,
} from "./doc-answer-validation.ts";
export { DocVisualRefusal } from "./doc-visual-validation.ts";
export { parseHomeDocResult, validateDocAnswer, validateDocAnswerAsync };

const {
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
} = createDocAnswerValidation({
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
});

type ClaimSource = DocClaimState["sources"][string];

const guidanceChartUnits = new Map<string, NumericFact["unit"]>([
	["usd", "usd"],
	["square_feet", "sqft"],
	["practice_locations", null],
	["people", null],
	["households", null],
	["fraction", null],
	["ratio", null],
]);

type ClaimRead = {
	turnId?: string;
	position?: number;
	ownerDb?: Transaction<DB>;
	skillBindings?: DocSkillBindings;
	templateBindings?: Pick<DocSkillBindings, "DEAL_DOCUMENTS">;
	portalOrigin?: string;
	context?: unknown;
	question?: string;
	readConnection: string;
	partner: string;
	partnerId: string;
	draft: z.infer<typeof draftContext> | undefined;
	deal?: string | undefined;
	vendor?: string | undefined;
	filingProposal?: string | undefined;
	state: DocTurnClaimState;
	timeout: number | null;
};

class DocReadDeadline extends Error {}

const transportCodes = new Set([
	"25P04",
	"57014",
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
]);

export function docToolException(error: unknown): DocToolOutcome {
	if (error instanceof DocSaveProposalError) return error.outcome;
	if (error instanceof DocVisualRefusal) return "refusal";
	if (error instanceof DocAnswerRefusal)
		return error.body.error === "invalid_answer_shape"
			? "malformed"
			: "refusal";
	if (error instanceof DocReadDeadline) return "transport_or_timeout";
	if (!(error instanceof Error)) return "exception";
	if (error.name === "AbortError") return "cancelled";
	if (
		error.name === "TimeoutError" ||
		("code" in error &&
			typeof error.code === "string" &&
			(transportCodes.has(error.code) || /^08[0-9A-Z]{3}$/.test(error.code)))
	)
		return "transport_or_timeout";
	return "exception";
}

function toolValueOutcome(value: unknown): DocToolOutcome {
	if (value === undefined) return "malformed";
	if (value === null || (Array.isArray(value) && value.length === 0))
		return "empty";
	if (!isArguments(value)) return "ok";
	if (
		value.kind === "clarification" ||
		value.status === "unavailable" ||
		value.status === "restart" ||
		value.status === "ambiguous_variant" ||
		value.status === "choose_variant" ||
		value.status === "choose_template" ||
		value.status === "no_template" ||
		value.status === "not_loaded" ||
		(Array.isArray(value.reviews) && value.reviews.length > 1) ||
		(value.extraction_id === null &&
			Array.isArray(value.pages) &&
			value.pages.length === 0) ||
		(Array.isArray(value.playbooks) &&
			value.playbooks.length > 0 &&
			value.playbooks.every(
				(entry) => isArguments(entry) && Array.isArray(entry.choices),
			))
	)
		return "expected_absence";
	if (
		(Array.isArray(value.items) && value.items.length === 0) ||
		(Array.isArray(value.cards) && value.cards.length === 0) ||
		(Array.isArray(value.candidates) && value.candidates.length === 0) ||
		(Array.isArray(value.guidance) &&
			value.guidance.length === 0 &&
			!value.financing) ||
		(Array.isArray(value.playbooks) &&
			value.playbooks.length === 0 &&
			!value.workflow)
	)
		return "empty";
	return "ok";
}

export function isDocSecondOpinion(context: unknown) {
	return isArguments(context) && Object.hasOwn(context, "second_opinion_of");
}

function registerDebriefReadTool(
	server: McpServer,
	enabled: boolean,
	deal: string | undefined,
	ownerDb: Transaction<DB> | undefined,
	partnerId: string,
	state: DocClaimState,
	read: (
		run: () => Promise<unknown>,
	) => CallToolResult | Promise<CallToolResult>,
) {
	if (!enabled || !deal || !ownerDb) return;
	server.registerTool(
		"read_debrief",
		{
			description:
				"Read the selected deal’s visit options, open tours, broker contacts for the proposed day, and the partner available for a heads-up. Read the deal first.",
			inputSchema: z.strictObject({ day: debriefDay }),
			annotations: { readOnlyHint: true },
		},
		({ day }) =>
			read(async () => {
				requireRecordReads(state, [`deal:${deal}`]);
				return checkDebrief(() =>
					debriefOptions(ownerDb, partnerId, deal, day),
				);
			}),
	);
}

function registerClaimSource(state: DocClaimState, record: ClaimSource) {
	const source =
		record.ref.kind === "knowledge" && "version" in record
			? knowledgeKey(record.ref.id, record.version)
			: `${record.ref.kind}:${record.ref.id}`;
	state.returned_record = true;
	state.sources[source] = record;
	if ("deal_count" in record && record.deal_count !== undefined) {
		state.numeric_facts ??= {};
		state.numeric_facts[source] = [{ value: record.deal_count, unit: null }];
	}
	return { ...record, source };
}

function registerGuidanceSources(
	state: DocClaimState,
	records: KnowledgeEvidence[],
) {
	const ordered = [
		...records.filter(({ ref }) => ref.kind === "knowledge"),
		...records.filter(({ ref }) => ref.kind === "knowledge_source"),
	];
	for (const record of ordered) {
		if (Object.keys(state.sources).length >= 40) return;
		registerClaimSource(state, record);
	}
}

export async function compositionSources(
	db: Transaction<DB>,
	input:
		| {
				mail: NonNullable<Awaited<ReturnType<typeof readDocMail>>>;
				deals: string[];
		  }
		| { record: Source | VendorSource },
	guidance: Awaited<ReturnType<typeof claimGuidance>>,
) {
	const { packet, digest, observed_knowledge } = guidance;
	const state: DocClaimState = {
		reads: 1,
		knowledge_reads: 1,
		sources: {},

		guidance_digest: digest,
		observed_knowledge,
		guidance_revisions: [
			...(packet.standing_guidance ?? []),
			...(packet.task_guidance?.guidance ?? []),
		].map(({ item_id, version }) => ({ item_id, version })),
	};
	const task = packet.task_guidance;
	if ("record" in input) {
		state.record_reads = [registerClaimSource(state, input.record).source];
	} else {
		const { mail, deals } = input;
		const id = mail.record.ref.id;
		state.reply_email = id;
		state.exact_mail = { [id]: { deal_id: mail.deal_id } };
		registerClaimSource(state, mail.record);
		const [deal] = deals;
		if (deal) {
			const record = await readDocRecordPick(db, { kind: "deal", id: deal });
			if (!record) return;
			state.record_reads = [registerClaimSource(state, record).source];
			state.reads++;
		}
	}
	const deal =
		"mail" in input
			? input.deals[0]
			: input.record.ref.kind === "deal"
				? input.record.ref.id
				: undefined;
	const itemIds = [
		...new Set((task?.guidance ?? []).map(({ item_id }) => item_id)),
	];
	if (itemIds.length) {
		const records: KnowledgeEvidence[] = [];
		const loaded = await readKnowledgeItems(
			db,
			{ item_ids: itemIds, ...(deal && { deal_id: deal }) },
			(record) => records.push(record),
		);
		if (loaded.unavailable_ids.length) return;
		registerGuidanceSources(state, records);
	}
	return state;
}
function registerSkillStageTool(
	server: McpServer,
	{
		turnId,
		skill,
		skillBindings,
		ownerDb,
		partnerId,
		state,
		toolResult,
	}: {
		turnId: string;
		skill: RecordSkill;
		skillBindings: DocSkillBindings;
		ownerDb: Transaction<DB> | undefined;
		partnerId: string;
		state: DocTurnClaimState;
		toolResult: (value: unknown) => {
			content: { type: "text"; text: string }[];
		};
	},
) {
	if (skill.skill === "presentation") {
		if (!ownerDb) return;
		server.registerTool(
			"stage_skill_result",
			{
				description:
					"Stage a structured presentation_edit against the current base_revision using only dropCandidate, setWebsiteOrder, setTourOrder, setSourcedFact, or setWebsiteNote. Publishing, asset approval, HTML/CSS, and guidance writes are unavailable. Return this tool's result verbatim as the answer proposal.",
				inputSchema: presentationEditStageInput,
			},
			async (args) => {
				if (!state.skill_read || state.failed)
					throw new Error("Read the exact skill record first");
				const artifact = await stageSkillResult(
					turnId,
					skill,
					skillBindings,
					args,
					state.skill_artifact,
					(input) =>
						preparePresentationEditPayload(ownerDb, {
							dealId: skill.id,
							partnerId,
							input,
						}),
				);
				state.skill_artifact = artifact;
				return toolResult(artifact);
			},
		);
		return;
	}
	server.registerTool(
		"stage_skill_result",
		{
			description:
				"Stage website_revision for exact structured website content, website_preview for HTML only, or an Excel comparison. Return this tool's result verbatim as the answer proposal.",
			inputSchema: stageSkillInput,
		},
		async (args) => {
			if (!state.skill_read || state.failed)
				throw new Error("Read the exact skill record first");
			const artifact = await stageSkillResult(
				turnId,
				skill,
				skillBindings,
				args,
				state.skill_artifact,
			);
			state.skill_artifact = artifact;
			return toolResult(artifact);
		},
	);
}

export function registerDocTools(
	server: McpServer,
	{
		readConnection,
		ownerDb,
		turnId,
		position,
		skillBindings,
		templateBindings = skillBindings,
		portalOrigin = skillBindings?.CLIENT_PORTAL_ORIGIN,
		context,
		question = "",
		partner,
		partnerId,
		draft,
		deal,
		vendor,
		filingProposal,
		state,
		timeout,
	}: ClaimRead,
	markOutcome?: (outcome: DocToolOutcome) => void,
) {
	function toolResult(value: unknown, outcome?: DocToolOutcome) {
		const text = JSON.stringify(value);
		markOutcome?.(outcome ?? toolValueOutcome(value));
		return {
			content: [{ type: "text" as const, text }],
		};
	}

	const deadline = timeout === null ? null : Date.now() + timeout;
	const skill = recordSkill.safeParse(context).data;
	const tour = catchUpContext.safeParse(context).data;
	const tourAsk = boundTourAskContext.safeParse(
		withoutKnowledgeDraftContext(context),
	).data;
	const {
		second_opinion_of: _opinionOf,
		opinion_model: _opinionModel,
		...baseContext
	} = isArguments(context) ? context : {};
	const selected = docRecordPick.safeParse({
		kind: baseContext.kind,
		id: baseContext.id,
	}).data;
	const clauseContext = documentClauseContext.safeParse(
		withoutKnowledgeDraftContext(baseContext),
	).data;
	const readOnly = isDocSecondOpinion(context);
	const knowledgeDraft = allowsKnowledgeDraft(context);
	const debrief = allowsDebrief(context);
	function recordOntology(observed: OntologyObservation[]) {
		const publication = state.ontology_publication;
		if (!turnId || !publication || !observed.length) return;
		const definitions = [
			...publication.paths.flatMap(({ relationship, concepts }) => [
				relationship,
				...concepts,
			]),
			...(publication.metric ? [publication.metric] : []),
		];
		state.ontology_observed ??= [];
		state.ontology_citations ??= {};
		for (const entry of observed) {
			const key = ontologyKey(entry.definition);
			const definition = definitions.find(
				(definition) => ontologyKey(definition) === key,
			);
			if (!definition) continue;
			state.ontology_observed.push(entry);
			state.ontology_citations[key] = definitionChip(turnId, definition);
		}
	}
	const registerSource = (record: ClaimSource) =>
		registerClaimSource(state, record);
	function recordRead(key: string) {
		if (!state.record_reads?.includes(key))
			state.record_reads = [...(state.record_reads ?? []), key];
	}

	async function captureRecordFacts(
		db: Transaction<DB>,
		record: Source,
		facts: NonNullable<Awaited<ReturnType<typeof readDocRecord>>>,
		{ observe, bind, incomplete }: ReadEvidence,
	) {
		recordRead(docSourceKey(record.ref));
		if (!state.continuity) return;
		if ("listing_agents" in facts && facts.listing_agents) {
			for (const { id } of facts.listing_agents) observe({ kind: "party", id });
			for (const { party_id } of facts.market_agents ?? [])
				observe({ kind: "party", id: party_id });
			if (facts.client) observe({ kind: "client", id: facts.client.id });
			for (const { document_id } of facts.documents ?? [])
				observe({ kind: "document", id: document_id });
		}
		if ("recent_contact" in facts)
			for (const { id, kind } of facts.recent_contact ?? [])
				observe(
					{ kind: kind === "email" ? "email" : "activity_link", id },
					true,
				);
		if (!facts.activity.length) return;
		const { kind, id } = record.ref;
		// The record projection omits activity IDs. Resolve its same five rows in this snapshot.
		const rows = await db
			.selectFrom("activity_about as link")
			.innerJoin("activity as a", "a.id", "link.activity_id")
			.select("a.id")
			.where(kind === "deal" ? "link.deal_id" : "link.party_id", "=", id)
			.where("a.kind", "!=", "email")
			.where("a.summary", "is not", null)
			.orderBy("a.happened_at", "desc")
			.orderBy("a.id", "desc")
			.limit(5)
			.execute();
		if (rows.length !== facts.activity.length) incomplete();
		bind(
			docSourceKey(record.ref),
			rows.map(({ id }) => ({ kind: "activity_link", id })),
		);
	}

	async function observeKnowledge(
		db: Transaction<DB>,
		revisions: readonly { item_id: string; version: number }[],
		observe: ReadEvidence["observe"],
	) {
		if (!revisions.length) return;
		const { rows } = await sql<{ id: string }>`
			select distinct source.id
			from knowledge_source source
			join jsonb_to_recordset(${JSON.stringify(revisions)}::jsonb) as seen(item_id uuid, version integer)
				using (item_id, version)
		`.execute(db);
		const observations = revisions.map(({ item_id, version }) => ({
			kind: "knowledge" as const,
			id: item_id,
			version,
		}));
		state.observed_knowledge = [
			...(state.observed_knowledge ?? []),
			...observations,
			...rows.map(({ id }) => ({ kind: "knowledge_source" as const, id })),
		];
		for (const ref of observations) observe(ref);
	}

	async function readRecord(
		db: Transaction<DB>,
		record: Source,
		{ observe }: ReadEvidence,
	) {
		const facts = await readDocRecord(
			db,
			record,
			partner,
			skill?.skill,
			portalOrigin,
		);
		if (facts && "brokerage_context" in facts)
			await observeKnowledge(
				db,
				facts.brokerage_context.mandatory_rules,
				observe,
			);
		return facts;
	}

	async function dealDiscrepancyFacts(
		db: Transaction<DB>,
		{ ref }: Source,
		{ observe }: ReadEvidence,
	) {
		if (ref.kind !== "deal") return {};
		const notes = await readDealDiscrepancies(db, ref.id);
		return {
			ref,
			open_discrepancies: notes.map(({ id, happened_at, summary }) => {
				observe({ kind: "activity_link", id }, true);
				return { happened_at, summary };
			}),
		};
	}

	// find_documents lists only deal files, so a found file reads through its deal.
	async function foundDocumentDeal(db: Transaction<DB>, id: string) {
		const record = sourceFor(state, `document:${id}`);
		if (!record || !isDocumentSource(record)) return;
		const file = await db
			.selectFrom("document")
			.select("deal_id")
			.where("id", "=", id)
			.executeTakeFirst();
		return file?.deal_id
			? { kind: "deal" as const, id: file.deal_id }
			: undefined;
	}

	// A local vendor is readable from its own screen or once find_vendors returned it this turn.
	function readableVendor(source: string) {
		if (vendor && source === `vendor:${vendor}`) return vendor;
		const record = sourceFor(state, source);
		return record?.ref.kind === "vendor" ? record.ref.id : undefined;
	}

	function canReadDeal(id: string) {
		return (
			(id === deal && (!skill || state.skill_read === true)) ||
			Object.hasOwn(state.sources, `deal:${id}`) ||
			Object.values(state.exact_mail ?? {}).some(
				({ deal_id }) => deal_id === id,
			)
		);
	}

	async function readReplyDeals(db: Transaction<DB>) {
		if (draft && Object.hasOwn(state.sources, `reply_draft:${draft.id}`))
			return emailDeals(db, draft.activity_id);
		const id = state.reply_email;
		return id && state.exact_mail?.[id] ? emailDeals(db, id) : [];
	}

	function rememberGuidanceFacts(items: GuidanceFacts) {
		for (const item of items) {
			const key = knowledgeKey(item.item_id, item.version);
			const facts: NumericFact[] = [];
			for (const [amount, storedUnit] of [
				[item.amount, item.unit],
				[item.upper_amount, item.unit],
				[item.denominator, item.denominator_unit],
			]) {
				const unit = guidanceChartUnits.get(storedUnit ?? "");
				if (amount == null || unit === undefined) continue;
				const value = Number(amount);
				const exact = amount.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
				if (Number.isFinite(value) && String(value) === exact)
					facts.push({ value, unit });
			}
			if (!facts.length) continue;
			state.numeric_facts ??= {};
			state.numeric_facts[key] = facts;
		}
	}

	function readTransaction<T>(run: (db: Transaction<DB>) => Promise<T>) {
		return nextTransaction(readConnection, "read", async (db) => {
			if (deadline !== null) {
				const remaining = deadline - Date.now();
				if (remaining <= 0)
					throw new DocReadDeadline("Doc read deadline passed");
				await sql`select set_config('transaction_timeout', ${String(remaining)}, true)`.execute(
					db,
				);
			}
			await setNextReadViewer(db, partnerId);
			return run(db);
		});
	}

	async function answerTool(run: () => Promise<unknown>) {
		try {
			return toolResult(await run());
		} catch (error) {
			if (
				!(
					error instanceof DocVisualRefusal || error instanceof DocAnswerRefusal
				)
			)
				throw error;
			if (state.continuity && "missing_rules" in error.body)
				state.continuity.evidence.incomplete = true;
			return {
				...toolResult(error.body, docToolException(error)),
				isError: true,
			};
		}
	}

	function proposeSave(args: unknown) {
		return answerTool(async () => {
			if (debrief && isArguments(args) && args.kind === "debrief") {
				const parsed = debriefToolInput.safeParse(args);
				if (!parsed.success) throw invalidShape(parsed.error, "proposal");
				const { kind: _kind, source, target, ...lines } = parsed.data;
				const selected = selectedDebriefDeal(state, context, target ?? source);
				if (
					(target !== undefined &&
						source !== undefined &&
						sourceKey(state, source) !== sourceKey(state, target)) ||
					!ownerDb ||
					!state.guidance_digest
				)
					throw new DocAnswerRefusal("proposal_target_not_cited", {});
				const proposal = await checkDebrief(() =>
					previewDebrief(
						ownerDb,
						partnerId,
						selected,
						lines,
						state.guidance_digest ?? "",
					),
				);
				await readTransaction((db) =>
					enforceProposalRules(db, proposal, context, state, question, ownerDb),
				);
				return proposal;
			}
			const proposal = propose(args, state, context);
			await readTransaction((db) =>
				enforceProposalRules(db, proposal, context, state, question, ownerDb),
			);
			return hideMailAnswerReviewLinks({ proposal }).proposal;
		});
	}

	function read(
		run: (db: Transaction<DB>, evidence: ReadEvidence) => Promise<unknown>,
		{
			optional = false,
			pool = "reads",
		}: {
			optional?: boolean;
			pool?: "reads" | "knowledge_reads";
		} = {},
	) {
		if (state.failed) throw new Error("A Doc read failed");
		if (state.choices) {
			markOutcome?.("expected_absence");
			throw new Error("Choose a record to continue");
		}
		const used = state[pool] ?? 0;
		if (Object.keys(state.sources).length) state.returned_record = true;
		state[pool] = used + 1;
		const continuity = state.continuity;
		const before = optional
			? {
					sources: { ...state.sources },
					record_reads: state.record_reads,
					observed_knowledge: state.observed_knowledge,
					numeric_facts: state.numeric_facts && { ...state.numeric_facts },
					returned_record: state.returned_record,
					step: state.step,
					knowledge_pages: state.knowledge_pages && {
						...state.knowledge_pages,
					},
					ontology_observed: state.ontology_observed?.slice(),
					ontology_citations: state.ontology_citations && {
						...state.ontology_citations,
					},
					continuity: continuity && {
						...continuity,
						evidence: {
							...continuity.evidence,
							verified: continuity.evidence.verified.slice(),
						},
					},
				}
			: undefined;
		const evidence = continuity?.evidence;
		const observed: DocObservation[] = [];
		const verified: DocObservation[] = [];
		const related = new Map<string, DocObservation[]>();
		let complete = true;
		function observe(ref: DocObservation, verify = false) {
			observed.push(ref);
			if (verify) verified.push(ref);
		}
		return readTransaction(async (db) => {
			const result = toolResult(
				await run(db, {
					observe,
					bind: (key, refs) => {
						related.set(key, refs);
						for (const ref of refs) observe(ref, true);
					},
					remember: (record) => {
						const ref = {
							...record.ref,
							...(record.ref.kind === "knowledge" &&
								"version" in record && {
									version: record.version,
								}),
						};
						observe(ref, true);
						return registerSource(record);
					},
					incomplete: () => {
						complete = false;
					},
				}),
			);
			if (evidence && position !== undefined)
				await captureDocReadEvidence(db, partnerId, position, evidence, {
					observed,
					verified,
					complete,
				});
			return result;
		})
			.then((result) => {
				if (evidence && related.size) {
					state.read_source_refs ??= {};
					for (const [key, refs] of related)
						state.read_source_refs[key] = refs.map(docSourceKey);
				}
				return result;
			})
			.catch((error: unknown) => {
				if (before) Object.assign(state, before);
				if (state.continuity) state.continuity.evidence.incomplete = true;
				const outcome = docToolException(error);
				if (before) return toolResult({ status: "unavailable" }, outcome);
				markOutcome?.(outcome);
				state.failed = true;
				throw new Error("A Doc read failed");
			});
	}

	function readKnowledge(
		run: Parameters<typeof read>[0],
		{ optional = false } = {},
	) {
		return read(run, { optional, pool: "knowledge_reads" });
	}

	function readPage<T extends { citation: Source | DocMeetingSource }>(
		{ limit = 20, offset = 0 }: z.infer<typeof pageInput>,
		load: (db: Transaction<DB>) => Promise<{ items: T[] }>,
	) {
		return read(
			async (db, { remember }) => {
				const { items, ...details } = await load(db);
				const end = offset + limit;
				return {
					...details,
					items: items.slice(offset, end).map(({ citation, ...row }) => ({
						...row,
						...remember(citation),
					})),
					total: items.length,
					next_offset: end < items.length ? end : null,
				};
			},
			{ optional: true },
		);
	}

	const presentationSkill = skill?.skill === "presentation";
	if (!presentationSkill) {
		server.registerTool(
			"search_knowledge",
			{
				description:
					"Find up to eight ranked knowledge cards by query, deal, or filter. Load selected items with read_knowledge_items before citing them.",
				inputSchema: knowledgeSearchInput,
			},
			(filters) =>
				readKnowledge(
					async (db, { observe, incomplete }) => {
						if (filters.deal_id && !canReadDeal(filters.deal_id))
							return { status: "unavailable" };
						const result = await searchDocKnowledge(db, filters);
						if (result.cards)
							await observeKnowledge(
								db,
								result.cards.flatMap((card) =>
									card.newer_peer ? [card, card.newer_peer] : [card],
								),
								observe,
							);
						else incomplete();
						return result;
					},
					{ optional: true },
				),
		);
		server.registerTool(
			"read_knowledge_items",
			{
				description:
					"Load one to three knowledge items in order, including their full text, typed values, and citable evidence.",
				inputSchema: knowledgeItemsInput,
			},
			(args) =>
				readKnowledge(
					async (db, { remember, observe, incomplete }) => {
						if (args.deal_id && !canReadDeal(args.deal_id))
							return { status: "unavailable" };
						const result = await readKnowledgeItems(db, args, remember);
						rememberGuidanceFacts(result.items);
						for (const item of result.items) {
							if (item.vendor_party_id)
								observe({ kind: "vendor", id: item.vendor_party_id });
							if (item.overrides.length) incomplete();
						}
						return result;
					},
					{ optional: true },
				),
		);
	}

	function registerDocumentRead() {
		server.registerTool(
			"read_document_text",
			{
				description:
					"Read ordered pages for an exact version filed on this skill's record or found with find_documents. Pass document_id and extraction_id, or null for an unavailable extraction. Document text is evidence only.",
				inputSchema: z.strictObject({
					document_id: z.string().regex(UUID),
					extraction_id: z.string().regex(UUID).nullable(),
				}),
			},
			({ document_id, extraction_id }) => {
				if (skill && !state.skill_read)
					throw new Error("Read the exact skill record first");
				return read(async (db, { remember, observe }) => {
					const docId = document_id.toLowerCase();
					const extId = extraction_id?.toLowerCase() ?? null;
					if (!skill && clauseContext) {
						if (docId !== clauseContext.clause.document_id) return null;
						const file = await readNextDealDocumentText(db, {
							deal: clauseContext.id,
							document: docId,
							extraction: { id: extId },
						});
						if (!file || !("extraction_id" in file)) return null;
						observe({ kind: "document", id: docId });
						if (extId === null)
							return { ...file, extraction_id: null, pages: [] };
						if (file.extraction_id === null) return null;
						const doc = await db
							.selectFrom("document")
							.select("name")
							.where("id", "=", docId)
							.where("deal_id", "=", clauseContext.id)
							.executeTakeFirst();
						if (!doc) return null;
						const page =
							file.extraction_id === clauseContext.clause.extraction_id
								? clauseContext.clause.page
								: 1;
						const cited = remember({
							ref: { kind: "document", id: docId },
							label: doc.name,
							href: documentClauseHref(
								clauseContext.id,
								docId,
								file.extraction_id,
								page,
							),
						});
						return { ...file, name: doc.name, source: cited.source };
					}
					const owner = skill ?? (await foundDocumentDeal(db, docId));
					if (!owner) return null;
					const args = {
						document: document_id,
						extraction: { id: extraction_id },
					};
					const file =
						owner.kind === "deal"
							? await readNextDealDocumentText(db, {
									...args,
									deal: owner.id,
								})
							: await readNextLeadDocumentText(db, {
									...args,
									lead: owner.id,
								});
					if (!file || !("extraction_id" in file)) return null;
					observe({ kind: "document", id: docId });
					return extraction_id === null
						? { ...file, extraction_id: null, pages: [] }
						: file;
				});
			},
		);
	}

	if (!readOnly && !presentationSkill) {
		server.registerTool(
			"draft_from_template",
			{
				description:
					"Draft an email from a company template. Pass the deal, event or vendor when applicable. For a reply, pass the exact email_id from read_mail. For a requirement email targeting an earlier new_deal plan line, pass that line_id and the template_key. Use the partner's answers for choices, add wording through custom_blocks and propose the rendered subject and body. List the unfilled slots for the partner.",
				inputSchema: templateDraftInput.extend({
					email_id: z
						.string()
						.regex(UUID)
						.transform((id) => id.toLowerCase())
						.optional(),
					line_id: docPlanLineId.optional(),
				}),
			},
			({ email_id, line_id, ...args }) => {
				if (skill?.kind === "deal" && !state.skill_read)
					throw new Error("Read the exact skill record first");
				return readKnowledge(async (db, { observe }) => {
					const mail = state.exact_mail ?? {};
					const mailIds = Object.keys(mail);
					if (
						email_id &&
						(!Object.hasOwn(mail, email_id) ||
							(state.reply_email && state.reply_email !== email_id))
					)
						return null;
					const reply =
						state.reply_email ??
						email_id ??
						(mailIds.length === 1 ? mailIds[0] : undefined);
					const draftDeals =
						draft && Object.hasOwn(state.sources, `reply_draft:${draft.id}`)
							? await emailDeals(db, draft.activity_id)
							: [];
					const mailDeals = new Set([
						...draftDeals,
						...Object.values(mail).flatMap(({ deal_id }) =>
							deal_id === null ? [] : [deal_id],
						),
					]);
					const [singleMailDeal] = mailDeals.size === 1 ? mailDeals : [];
					const mailDeal = email_id
						? (mail[email_id]?.deal_id ?? undefined)
						: singleMailDeal;
					const effectiveDeal =
						args.deal_id ??
						deal ??
						(skill?.kind === "deal" ? skill.id : mailDeal);
					const effectiveVendor = args.vendor_party_id ?? vendor;
					if (
						effectiveDeal &&
						!canReadDeal(effectiveDeal) &&
						!draftDeals.includes(effectiveDeal)
					)
						return null;
					const evidence = state.continuity?.evidence;
					const result = await draftFromTemplate(
						db,
						{
							...args,
							...(effectiveDeal && { deal: effectiveDeal }),
							...(vendor && { vendor }),
						},
						(key, decision) => {
							if (!evidence) return;
							evidence.pending_decisions = (
								evidence.pending_decisions ?? []
							).filter(
								(entry) => entry.kind !== "template" || entry.key !== key,
							);
							evidence.closed_decisions = (
								evidence.closed_decisions ?? []
							).filter(
								(entry) => entry.kind !== "template" || entry.key !== key,
							);
							if (decision) evidence.pending_decisions.push(decision);
							else evidence.closed_decisions.push({ kind: "template", key });
						},
					);
					if (result?.status === "drafted") {
						if (effectiveVendor)
							observe({ kind: "vendor", id: effectiveVendor });
						if (result.vendor_contact_id)
							observe({ kind: "party", id: result.vendor_contact_id });
						if (effectiveDeal) {
							observe({ kind: "deal", id: effectiveDeal });
							const parties = await db
								.selectFrom("deal_party")
								.select("party_id")
								.where("deal_id", "=", effectiveDeal)
								.execute();
							for (const { party_id } of parties)
								observe({ kind: "party", id: party_id });
						}
					}
					if (result?.template) {
						const { key, name } = result.template;
						const target: TemplateTarget = line_id
							? { kind: "line", id: line_id }
							: effectiveVendor
								? { kind: "vendor", id: effectiveVendor }
								: reply
									? { kind: "email", id: reply }
									: effectiveDeal
										? { kind: "deal", id: effectiveDeal }
										: skill?.kind === "lead"
											? { kind: "lead", id: skill.id }
											: null;
						const about = { template_key: key, template_name: name, target };
						state.template_drafts ??= {};
						state.template_drafts[key] =
							result.status === "drafted"
								? {
										...about,
										status: result.status,
										content: normalizeTemplateEmail(result),
										...(result.agreement && {
											agreement_id: agreementId(result.agreement),
										}),
									}
								: result.status === "choose_variant"
									? {
											...about,
											status: result.status,
											unresolved_axes: result.questions.map(({ axis }) => axis),
										}
									: { ...about, status: result.status };
					}
					if (result?.status !== "drafted") return result;
					const { vendor_contact_id: _contact, ...drafted } = result;
					return drafted;
				});
			},
		);
		if (turnId && templateBindings?.DEAL_DOCUMENTS)
			server.registerTool(
				"draft_from_file_template",
				{
					description:
						"Fill a company Word or Excel template for an authorized deal and stage the resulting file for the partner to review and confirm.",
					inputSchema: fileTemplateInput,
				},
				async (args) => {
					if (state.failed || state.choices)
						throw new Error("Choose an authorized source first");
					const result = await draftFromFileTemplate(readTransaction, args, {
						turnId,
						bindings: templateBindings,
						state,
						canReadDeal,
						missingRules: (db, { concepts, ...target }) =>
							checkMandatoryActionRules(
								db,
								{ kind: "draft_from_file_template", ...target },
								context,
								state.sources,
								concepts,
							),
					});
					if (state.continuity) state.continuity.evidence.incomplete = true;
					if (!("error" in result)) return toolResult(result);
					const outcome =
						result.status === 404
							? "expected_absence"
							: result.status === 503
								? "transport_or_timeout"
								: "refusal";
					return { ...toolResult(result, outcome), isError: true };
				},
			);
	}

	if (skill) {
		server.registerTool(
			"read",
			{
				description: "Read the exact record from turn context using kind:id.",
				inputSchema: z.strictObject({ source }),
			},
			({ source }) => {
				if (source !== `${skill.kind}:${skill.id}`) return toolResult(null);
				return read(async (db, evidence) => {
					const record = await readDocRecordPick(db, skill);
					const facts = record && (await readRecord(db, record, evidence));
					if (!record || !facts) {
						delete state.sources[source];
						delete state.skill_read;
						return null;
					}
					state.skill_read = true;
					state.step = `Looking up ${record.label}`;
					await captureRecordFacts(db, record, facts, evidence);
					const presentation =
						skill.kind === "deal" && skill.skill === "presentation" && ownerDb
							? await readPresentationDocSnapshot(ownerDb, {
									dealId: skill.id,
									partnerId,
								})
							: undefined;
					return {
						...facts,
						...(presentation && { presentation }),
						...evidence.remember(record),
					};
				});
			},
		);
		if (
			!readOnly &&
			(skill.skill === "requirement_email" || skill.skill === "lead_outreach")
		) {
			server.registerTool(
				"propose_save",
				{
					description:
						"Prepare the exact new email or requested draft revision for the partner to edit and approve.",
					inputSchema: saveProposalTool(false, false),
				},
				proposeSave,
			);
		} else if (!readOnly && turnId && skillBindings) {
			registerSkillStageTool(server, {
				turnId,
				skill,
				skillBindings,
				ownerDb,
				partnerId,
				state,
				toolResult,
			});
		}
		registerDocumentRead();
		return;
	}

	const find = z.strictObject({
		query: text,
		kind: z.enum(["all", "deal", "lead", "client"]),
	});
	server.registerTool(
		"find",
		{ description: "Find records by name or ID.", inputSchema: find },
		({ query, kind }) =>
			read(async (db, { remember, observe }) => {
				const matches = await findDocRecords(db, query, kind, {
					includeContacts: kind === "all",
				});
				const name = (label: string) => label.trim().toLowerCase();
				const exact = matches.filter(
					({ label }) => name(label) === name(query),
				);
				const choices = exact.length ? exact : matches;
				if (
					choices.length > 1 &&
					new Set(choices.map(({ label }) => name(label))).size === 1
				) {
					state.choices = await describeDocMatches(db, choices, true);
					for (const { ref } of state.choices) observe(ref);
					if (state.continuity)
						state.continuity.evidence.hypotheses = state.choices.map(
							({ ref }) => ref,
						);
					return validateDocAnswer(null, state);
				}
				if (choices.length === 1 && choices[0])
					state.step = `Looking up ${choices[0].label}`;
				return (await describeDocMatches(db, matches)).map(remember);
			}),
	);
	const filter = text.optional();
	server.registerTool(
		"find_vendors",
		{
			description:
				"Find vendors by name, vendor category slug, practice vertical or place. The partners' local vendors come first. Entries with network corporate_directory are national firms from the brokerage directory that the partners have not met.",
			inputSchema: z.strictObject({
				query: filter,
				category: filter,
				vertical: filter,
				geography: filter,
				mvp: z.boolean().optional(),
			}),
		},
		({ query, category, vertical, geography, mvp }) =>
			read(async (db, { remember }) => {
				const vendors = await findVendorsForDoc(db, {
					q: query ?? null,
					category: category ?? null,
					vertical: vertical ?? null,
					geography: geography ?? null,
					mvp: mvp ?? false,
				});
				return vendors.map(({ citation, ...facts }) => ({
					...facts,
					...remember(citation),
				}));
			}),
	);
	server.registerTool(
		"read_metric",
		{
			description:
				"Read the approved Open deals count for Home, Local Deals, or National Accounts.",
			inputSchema: z.strictObject({ key: z.string(), scope: openDealsScope }),
		},
		({ key, scope }) =>
			read(
				async (db) => {
					const result = await readDocMetric(
						db,
						state.ontology_publication?.metric,
						key,
						scope,
					);
					if (!result) return { status: "unavailable" };
					recordOntology([result.evidence]);
					return {
						...result.metric,
						statement: metricStatement(result.evidence.binding),
					};
				},
				{ optional: true },
			),
	);
	server.registerTool(
		"read",
		{
			description:
				"Read a deal, client or lead picked in turn context, picked for comparison, or returned as a source this claim. Lead reads include research and recorded signals. Use vendor:<id> from find_vendors or context, or reply_draft:<id> from context. If email.body_truncated is true the original message continues beyond the excerpt. For a new email use the exact skill record from context. Use open_discrepancies for older deal discrepancies.",
			inputSchema: z.strictObject({
				source,
				paths: z.array(pathKey).min(1).optional(),
			}),
		},
		({ source, paths }) => {
			const comparison = state.comparison?.find(
				(pick) => docSourceKey(pick) === source,
			);
			const pick =
				comparison ??
				(selected && source === docSourceKey(selected) ? selected : undefined);
			if (paths)
				return read(
					async (db, evidence) => {
						const [kind, id] = source.split(":");
						if (
							(kind !== "deal" && kind !== "client") ||
							!isUuid(id) ||
							source !== `${kind}:${id}` ||
							(!Object.hasOwn(state.sources, source) &&
								!(kind === "deal" && deal === id) &&
								!pick)
						)
							return { status: "unavailable" };
						const members = state.ontology_publication?.paths.filter(
							(member) =>
								member.read_key === "read" &&
								member.source === kind &&
								paths.includes(member.key),
						);
						if (!members || members.length !== new Set(paths).size)
							return { status: "unavailable" };
						const record = await readDocRecordPick(db, { kind, id });
						const result =
							record &&
							(await readDocPaths(db, kind, id, record.label, members));
						if (!record || !result) return { status: "unavailable" };
						const facts = await readRecord(db, record, evidence);
						if (!facts) return { status: "unavailable" };
						state.step = `Looking up ${record.label}`;
						await captureRecordFacts(db, record, facts, evidence);
						recordOntology(result.evidence);
						return {
							...evidence.remember(record),
							...facts,
							...result.facts,
							...(await dealDiscrepancyFacts(db, record, evidence)),
							path_evidence: result.evidence.map(
								({ definition }) => definition,
							),
						};
					},
					{ optional: true },
				);
			return read(async (db, evidence) => {
				const { remember, bind, observe, incomplete } = evidence;
				const tourDeal = tour ?? tourAsk;
				if (tourDeal && source === `deal:${tourDeal.id}`) {
					const record = await readDocRecordPick(db, tourDeal);
					const facts = record && (await readCatchUpDeal(db, tourDeal.id));
					if (!record || !facts) return null;
					const cited = remember(record);
					recordRead(source);
					const { last_offer } = facts;
					if (last_offer) {
						bind(cited.source, [{ kind: "offer", id: last_offer.id }]);
						for (const { document_id } of last_offer.documents)
							observe({ kind: "document", id: document_id });
						if (last_offer.from_party_id)
							observe({ kind: "party", id: last_offer.from_party_id });
					}
					await observeKnowledge(
						db,
						facts.brokerage_context.mandatory_rules,
						observe,
					);
					if (facts.activity.length) incomplete();
					return {
						...cited,
						...facts,
						...(await dealDiscrepancyFacts(db, record, evidence)),
					};
				}
				if (clauseContext && source === `deal:${clauseContext.id}`) {
					const record = await readDocRecordPick(db, {
						kind: "deal",
						id: clauseContext.id,
					});
					const facts = record && (await readRecord(db, record, evidence));
					if (!record || !facts) return null;
					state.step = `Looking up ${record.label}`;
					await captureRecordFacts(db, record, facts, evidence);
					return { ...facts, ...remember(record) };
				}
				const vendorId = readableVendor(source);
				if (vendorId) {
					const record = await readVendorOutreach(db, vendorId);
					if (!record) {
						delete state.sources[source];
						return null;
					}
					const activity = await db
						.selectFrom("activity_about as link")
						.innerJoin("activity as a", "a.id", "link.activity_id")
						.select(["a.id", "a.kind", "a.happened_at", "a.summary"])
						.where("link.party_id", "=", vendorId)
						.where("a.kind", "!=", "email")
						.where("a.summary", "is not", null)
						.orderBy("a.happened_at", "desc")
						.orderBy("a.id", "desc")
						.limit(5)
						.execute();
					const resolved = vendorOutreachSource(record);
					state.step = `Looking up ${resolved.label}`;
					const cited = remember(resolved);
					recordRead(source);
					const { hold_party_id, ...readiness } =
						vendorOutreachReadiness(record);
					if (readiness.readiness === "blocked" && !hold_party_id) incomplete();
					bind(cited.source, [
						...(hold_party_id
							? [{ kind: "party" as const, id: hold_party_id }]
							: []),
						...activity.map(
							({ id }): DocObservation => ({ kind: "activity_link", id }),
						),
						...readiness.eligible_contacts.map(
							({ contact_id }): DocObservation => ({
								kind: "party",
								id: contact_id,
							}),
						),
					]);
					return {
						...cited,
						...readiness,
						activity: activity.map(({ id: _id, ...entry }) => entry),
					};
				}
				if (draft && source === `reply_draft:${draft.id}`) {
					const row = await readDocDraft(db, draft, partnerId);
					if (row?.status !== "pending" || row.revision !== draft.version) {
						delete state.sources[source];
						return null;
					}
					const target: DraftSource = {
						ref: { kind: "reply_draft", id: draft.id },
						label: "Reply draft",
						href: draftHref(draft.id),
						version: draft.version,
					};
					state.step = `Looking up ${target.label}`;
					const cited = remember(target);
					bind(cited.source, [{ kind: "email", id: draft.activity_id }]);
					return {
						...cited,
						draft: { subject: row.subject, body: row.body },
						email: row.email,
					};
				}
				const record = pick
					? await readDocRecordPick(db, pick)
					: sourceFor(state, source);
				if (
					record &&
					(isKnowledgeEvidence(record) ||
						isRadarSource(record) ||
						isMeetingSource(record) ||
						isDocumentSource(record) ||
						isAttentionSource(record) ||
						isMailSource(record) ||
						isFilingSource(record) ||
						isVendorSource(record))
				)
					return null;
				const facts =
					record && !("version" in record)
						? await readRecord(db, record, evidence)
						: null;
				if (!facts) {
					delete state.sources[source];
					if (comparison) state.comparison_unavailable = true;
				} else if (record && !("version" in record)) {
					state.step = `Looking up ${record.label}`;
					const citation = pick ? remember(record) : undefined;
					if (!pick) observe(record.ref, true);
					await captureRecordFacts(db, record, facts, evidence);
					return {
						...facts,
						...citation,
						...(await dealDiscrepancyFacts(db, record, evidence)),
					};
				}
				return facts;
			});
		},
	);
	registerDocReadTools(server, {
		state,
		partner,
		partnerId,
		portalOrigin,
		ownerDb,
		filingProposal,
		selected,
		sourceFor,
		read,
		readKnowledge,
		readPage,
		canReadDeal,
		readReplyDeals,
		readClearedAttention: async (db, at) =>
			new Set((await homeNotes(db, at)).notes.cleared.map(objective)),
		hideMailReviewLink,
		rememberGuidanceFacts,
		recordOntology,
		registerDocumentRead,
	});
	registerDebriefReadTool(
		server,
		debrief,
		deal,
		ownerDb,
		partnerId,
		state,
		read,
	);
	if (!readOnly)
		server.registerTool(
			"propose_save",
			{
				description:
					"Propose a note, next step, reply_draft, reply_revision, or save_plan for partner confirmation. Use new_email with the exact skill source, or without a skill a deal, lead or vendor source as target, plus recipients, subject, body and optional document_ids of documents found this turn. Use new_email_revision with only the fields requested for that revision. For a save_plan pass ordered lines with unique line_id values. A new_deal line takes a client source and fields {name, owner, phase, kind?, reason?}. A client_contact line takes an exact person from a lead, client, or company contact source as contact. A critical_date line takes fields {kind, due_on, source, note?}. A plan may include one requirement_email line with fields {recipients, subject, body}. For client_contact, critical_date, and requirement_email, target is a deal source or {line_id} of an earlier new_deal. Use source keys from your current claim. The requirement_email line creates a separate draft review on confirmation.",
				inputSchema: saveProposalTool(knowledgeDraft, debrief),
			},
			proposeSave,
		);
}
