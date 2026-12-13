import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DocumentClauseContext,
	DocumentText,
} from "../../shared/documents.ts";
import { recordActivity } from "../activity/next-record.ts";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { createDocEmailDraft, docEmailValues } from "../doc-email-draft.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText } from "../request-shape.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { isUuid } from "../uuid.ts";
import { type RangeFailure, verifyEvidenceSpan } from "./evidence-grounding.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((value) => value.toLowerCase());
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const positiveInt = z.int().positive().max(2_147_483_647);
const nonNegativeInt = z.int().min(0).max(500_000);
const pageNumber = z.int().positive().max(1000);

const quoteText = z
	.string()
	.refine(
		(value) =>
			value.trim().length > 0 &&
			[...value].length <= 4000 &&
			!value.includes("\0") &&
			value.isWellFormed(),
	);

const commentText = z
	.string()
	.transform((value) => value.trim())
	.refine(
		(value) =>
			value.length > 0 &&
			[...value].length <= 4000 &&
			!value.includes("\0") &&
			value.isWellFormed(),
	);

const clauseAnchor = z
	.strictObject({
		document_id: uuid,
		content_hash: sha256Hex,
		extraction_id: uuid,
		page: pageNumber,
		start: nonNegativeInt,
		end: z.int().positive().max(500_000),
		quote: quoteText,
	})
	.refine(({ start, end }) => end > start);

export const documentClauseContext = z.strictObject({
	kind: z.literal("deal"),
	id: uuid,
	clause: clauseAnchor,
}) satisfies z.ZodType<DocumentClauseContext>;
export type { DocumentClauseContext };

const createCommentBody = z
	.strictObject({
		idempotency_key: uuid,
		content_hash: sha256Hex,
		extraction_id: uuid,
		page: pageNumber,
		start: nonNegativeInt,
		end: z.int().positive().max(500_000),
		quote: quoteText,
		comment: commentText,
	})
	.refine(({ start, end }) => end > start);

const editCommentBody = z.strictObject({
	idempotency_key: uuid,
	revision: positiveInt,
	comment: commentText,
});

const deleteCommentBody = z.strictObject({
	idempotency_key: uuid,
	revision: positiveInt,
});

const directNoteBody = z
	.strictObject({
		idempotency_key: uuid,
		content_hash: sha256Hex,
		extraction_id: uuid,
		page: pageNumber,
		start: nonNegativeInt,
		end: z.int().positive().max(500_000),
		quote: quoteText,
		text: commentText.optional(),
	})
	.refine(({ start, end }) => end > start);

const commentNoteBody = z.strictObject({
	idempotency_key: uuid,
	comment_id: uuid,
	revision: positiveInt.optional(),
	text: commentText.optional(),
});

const createNoteBody = z.union([directNoteBody, commentNoteBody]);

const emailDraftCommentSelection = z.strictObject({
	id: uuid,
	revision: positiveInt,
});

const emailSubject = z
	.string()
	.transform((value) => value.trim())
	.refine(
		(value) =>
			isStoredText(value) && value.isWellFormed() && [...value].length <= 998,
	);

const emailBody = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());

const prepareEmailDraftBody = () =>
	z.strictObject({
		idempotency_key: uuid,
		comments: z
			.array(emailDraftCommentSelection)
			.min(1)
			.max(50)
			.refine(
				(items) => new Set(items.map(({ id }) => id)).size === items.length,
			),
		recipients: docEmailValues.shape.recipients.optional(),
		subject: emailSubject.optional(),
		body: emailBody.optional(),
	});

export const storedClauseDraftContext = z.object({
	kind: z.literal("deal"),
	id: uuid,
	skill: z.literal("clause_comments"),
	comments: z.array(
		z.object({
			id: uuid,
			revision: positiveInt,
			document_id: uuid,
			content_hash: sha256Hex,
			extraction_id: uuid,
			page: pageNumber,
			start: nonNegativeInt,
			end: z.int().positive().max(500_000),
			quote: quoteText,
		}),
	),
});
export type StoredClauseDraftContext = z.infer<typeof storedClauseDraftContext>;

export type ProjectedClauseDraftComment =
	| {
			id: string;
			revision: number;
			document_id: string;
			extraction_id: string;
			available: false;
			unavailable: true;
	  }
	| (StoredClauseDraftContext["comments"][number] & {
			open_text_href: string;
			available: true;
	  });

export function isClauseCommentsUnavailable(
	comments: ProjectedClauseDraftComment[],
) {
	return !comments.length || comments.some((comment) => !comment.available);
}

export function documentClauseHref(
	dealId: string,
	documentId: string,
	extractionId: string,
	page: number,
) {
	return `/deals?deal=${dealId}&document=${documentId}&extraction=${extractionId}&page=${page}`;
}

function openTextHref(
	dealId: string,
	documentId: string,
	extractionId: string,
) {
	return `/api/engine/deals/${dealId}/documents/${documentId}/text?extraction_id=${extractionId}`;
}

type ExtractionRecord = DocumentText & {
	deal_id: string;
	document_id: string;
	document_name: string;
	sha256: string | null;
	extraction_id: string;
	status: string;
};

async function loadExtractionRecord(
	db: Transaction<DB>,
	dealId: string,
	documentId: string,
	extractionId: string,
): Promise<ExtractionRecord | undefined> {
	return db
		.selectFrom("document as d")
		.innerJoin("document_extraction as e", (join) =>
			join
				.onRef("e.document_id", "=", "d.id")
				.onRef("e.deal_id", "=", "d.deal_id"),
		)
		.select([
			"d.deal_id",
			"d.id as document_id",
			"d.name as document_name",
			"d.sha256",
			"e.id as extraction_id",
			"e.status",
			"e.pages",
		])
		.where("d.deal_id", "=", dealId)
		.where("d.id", "=", documentId)
		.where("e.id", "=", extractionId)
		.executeTakeFirst() as Promise<ExtractionRecord | undefined>;
}

async function loadExtractionRecords(
	db: Transaction<DB>,
	extractionIds: string[],
): Promise<Map<string, ExtractionRecord>> {
	if (!extractionIds.length) return new Map();
	const rows = (await db
		.selectFrom("document_extraction as e")
		.innerJoin("document as d", (join) =>
			join
				.onRef("d.id", "=", "e.document_id")
				.onRef("d.deal_id", "=", "e.deal_id"),
		)
		.select([
			"d.deal_id",
			"d.id as document_id",
			"d.name as document_name",
			"d.sha256",
			"e.id as extraction_id",
			"e.status",
			"e.pages",
		])
		.where("e.id", "in", extractionIds)
		.execute()) as ExtractionRecord[];
	return new Map(rows.map((row) => [row.extraction_id, row]));
}

function checkExtractionRecord(
	record: ExtractionRecord | undefined,
	selection: {
		deal_id: string;
		document_id: string;
		content_hash: string;
		extraction_id: string;
		page: number;
		start: number;
		end: number;
		quote: string;
	},
): "ok" | "not_found" | "hash_mismatch" | RangeFailure {
	if (
		!record ||
		record.deal_id !== selection.deal_id ||
		record.document_id !== selection.document_id ||
		record.status !== "produced"
	)
		return "not_found";
	if (record.sha256 !== selection.content_hash) return "hash_mismatch";
	const span = verifyEvidenceSpan(
		record.pages[selection.page - 1],
		selection,
		selection.quote,
	);
	return span.status === "extracted" ? "ok" : span.reason;
}

function refuseAnchorFailure(
	result: Exclude<ReturnType<typeof checkExtractionRecord>, "ok">,
	prefix = "",
): never {
	if (result === "not_found")
		throw new SaveRefusal(new Refusal(404, "not_found"));
	const fields =
		result === "hash_mismatch"
			? [`${prefix}content_hash`]
			: result === "page_mismatch"
				? [`${prefix}page`]
				: result === "range_mismatch"
					? prefix
						? [`${prefix}range`]
						: ["start", "end"]
					: [`${prefix}quote`];
	throw new SaveRefusal(new Refusal(422, "invalid_field_value", { fields }));
}

export async function validateDocumentClauseContext(
	db: Transaction<DB>,
	context: DocumentClauseContext,
): Promise<ReturnType<typeof checkExtractionRecord>> {
	const record = await loadExtractionRecord(
		db,
		context.id,
		context.clause.document_id,
		context.clause.extraction_id,
	);
	return checkExtractionRecord(record, {
		deal_id: context.id,
		...context.clause,
	});
}

type ProjectedDocumentClauseContext =
	| (DocumentClauseContext & {
			source: {
				ref: { kind: "document"; id: string };
				label: string;
				href: string;
				deal_id: string;
				document_id: string;
				content_hash: string;
				extraction_id: string;
				page: number;
				open_text_href: string;
			};
	  })
	| {
			kind: "deal";
			id: string;
			clause: { unavailable: true };
	  };

export async function projectDocumentClauseContexts(
	db: Transaction<DB>,
	contexts: DocumentClauseContext[],
): Promise<ProjectedDocumentClauseContext[]> {
	if (!contexts.length) return [];
	const ids = [...new Set(contexts.map(({ clause }) => clause.extraction_id))];
	const records = await loadExtractionRecords(db, ids);
	return contexts.map((context) => {
		const record = records.get(context.clause.extraction_id);
		if (
			checkExtractionRecord(record, {
				deal_id: context.id,
				...context.clause,
			}) !== "ok" ||
			!record
		)
			return {
				kind: "deal",
				id: context.id,
				clause: { unavailable: true },
			};
		return {
			kind: "deal",
			id: context.id,
			clause: context.clause,
			source: {
				ref: { kind: "document", id: context.clause.document_id },
				label: record.document_name,
				href: documentClauseHref(
					context.id,
					context.clause.document_id,
					context.clause.extraction_id,
					context.clause.page,
				),
				deal_id: context.id,
				document_id: context.clause.document_id,
				content_hash: context.clause.content_hash,
				extraction_id: context.clause.extraction_id,
				page: context.clause.page,
				open_text_href: openTextHref(
					context.id,
					context.clause.document_id,
					context.clause.extraction_id,
				),
			},
		};
	});
}

export async function projectDocumentClauseContext(
	db: Transaction<DB>,
	context: DocumentClauseContext,
): Promise<ProjectedDocumentClauseContext> {
	const [projected] = await projectDocumentClauseContexts(db, [context]);
	return (
		projected ?? {
			kind: "deal",
			id: context.id,
			clause: { unavailable: true },
		}
	);
}

export async function projectClauseDraftCommentsList(
	tx: Transaction<DB>,
	contexts: StoredClauseDraftContext[],
): Promise<ProjectedClauseDraftComment[][]> {
	if (!contexts.length) return [];
	const records = await loadExtractionRecords(tx, [
		...new Set(
			contexts.flatMap((context) =>
				context.comments.map((item) => item.extraction_id),
			),
		),
	]);
	return contexts.map((parsed) =>
		parsed.comments.map((item) => {
			const record = records.get(item.extraction_id);
			const valid =
				checkExtractionRecord(record, {
					deal_id: parsed.id,
					document_id: item.document_id,
					content_hash: item.content_hash,
					extraction_id: item.extraction_id,
					page: item.page,
					start: item.start,
					end: item.end,
					quote: item.quote,
				}) === "ok";
			if (!valid) {
				return {
					id: item.id,
					revision: item.revision,
					document_id: item.document_id,
					extraction_id: item.extraction_id,
					available: false as const,
					unavailable: true as const,
				};
			}
			return {
				...item,
				open_text_href: openTextHref(
					parsed.id,
					item.document_id,
					item.extraction_id,
				),
				available: true as const,
			};
		}),
	);
}

export async function projectClauseEmailDraftComments(
	tx: Transaction<DB>,
	turnId: string,
): Promise<ProjectedClauseDraftComment[] | undefined> {
	const turn = await tx
		.selectFrom("doc_turn")
		.select("context")
		.where("id", "=", turnId)
		.where("owner_user_id", "=", ACTING_USER)
		.executeTakeFirst();
	const parsed = storedClauseDraftContext.safeParse(turn?.context).data;
	if (!parsed) return undefined;
	const [comments] = await projectClauseDraftCommentsList(tx, [parsed]);
	return comments;
}

type StoredCommentRow = {
	id: string;
	revision: number;
	deal_id: string;
	document_id: string;
	content_hash: string;
	extraction_id: string;
	page: number;
	utf16_start: number;
	utf16_end: number;
	quote: string;
	comment: string;
	author_user_id: string;
	author_slug: string;
	author_label: string;
	created_at: string;
	updated_at: string;
};

function projectCommentRow(
	row: StoredCommentRow,
	record: ExtractionRecord | undefined,
	viewerId: string,
): JsonObject {
	const common = {
		id: row.id,
		revision: row.revision,
		deal_id: row.deal_id,
		document_id: row.document_id,
		extraction_id: row.extraction_id,
		comment: row.comment,
		author_user_id: row.author_user_id,
		author_slug: row.author_slug,
		author_label: row.author_label,
		can_edit: row.author_user_id === viewerId,
		can_delete: row.author_user_id === viewerId,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
	const valid =
		checkExtractionRecord(record, {
			deal_id: row.deal_id,
			document_id: row.document_id,
			content_hash: row.content_hash,
			extraction_id: row.extraction_id,
			page: row.page,
			start: row.utf16_start,
			end: row.utf16_end,
			quote: row.quote,
		}) === "ok";
	if (!valid) return { ...common, available: false, unavailable: true };
	return {
		...common,
		content_hash: row.content_hash,
		page: row.page,
		start: row.utf16_start,
		end: row.utf16_end,
		quote: row.quote,
		open_text_href: openTextHref(
			row.deal_id,
			row.document_id,
			row.extraction_id,
		),
		available: true,
	};
}

type SuggestedRecipient = {
	party_id: string;
	name: string;
	role: "attorney";
	email: string;
};

async function readSuggestedDealAttorneys(
	db: Transaction<DB>,
	dealId: string,
): Promise<SuggestedRecipient[]> {
	const { rows } = await sql<SuggestedRecipient>`
		with attorneys as (
			select dp.party_id, p.name, p.kind
			from deal_party dp
			join party p on p.id = dp.party_id
			where dp.deal_id = ${dealId}::uuid and dp.role = 'attorney'
		),
		candidates as (
			select a.party_id, a.name, pe.address::text as email, pe.is_primary, null::uuid as company_id
			from attorneys a
			join party_email pe on pe.party_id = a.party_id
			where a.kind = 'person'
			union all
			select contact.id as party_id, contact.name, pe.address::text as email, pe.is_primary, a.party_id as company_id
			from attorneys a
			join party_company pc on pc.company_id = a.party_id
				and (pc.started_on is null or pc.started_on <= current_date)
				and (pc.ended_on is null or pc.ended_on > current_date)
			join party contact on contact.id = pc.person_id
			join party_email pe on pe.party_id = contact.id
			where a.kind = 'company'
		),
		eligible as (
			select distinct on (lower(c.email))
				c.party_id, c.name, 'attorney'::text as role, lower(c.email) as email, c.is_primary
			from candidates c
			where not exists (
				select from active_do_not_contact h
				where h.party_id = c.party_id
					or (c.company_id is not null and h.party_id = c.company_id)
					or h.party_id in (
						select pc.company_id from party_company pc
						where pc.person_id = c.party_id
							and (pc.started_on is null or pc.started_on <= current_date)
							and (pc.ended_on is null or pc.ended_on > current_date)
					)
			)
			order by lower(c.email), c.is_primary desc, c.party_id
		)
		select party_id, name, role, email
		from eligible
		order by is_primary desc, email asc
	`.execute(db);
	return rows;
}

async function checkBlockedRecipients(
	tx: Transaction<DB>,
	recipients: string[],
) {
	const {
		rows: [held],
	} = await sql<{ reason: string }>`
		with parties as (
			select party_id from party_email where address = any(${recipients}::text[])
		)
		select h.reason from active_do_not_contact h where h.party_id in (
			select party_id from parties
			union select company_id from party_company link join parties p on p.party_id = link.person_id
			where (started_on is null or started_on <= current_date) and (ended_on is null or ended_on > current_date)
		) order by h.party_id limit 1
	`.execute(tx);
	return held ?? null;
}

async function selectCommentById(
	db: Transaction<DB>,
	commentId: string,
): Promise<StoredCommentRow | undefined> {
	return db
		.selectFrom("deal_document_comment as c")
		.innerJoin("app_user as u", "u.id", "c.author_user_id")
		.select((eb) => [
			"c.id",
			"c.revision",
			"c.deal_id",
			"c.document_id",
			"c.content_hash",
			"c.extraction_id",
			"c.page",
			"c.utf16_start",
			"c.utf16_end",
			"c.quote",
			"c.comment",
			"c.author_user_id",
			"u.slug as author_slug",
			sql<string>`initcap(u.slug)`.as("author_label"),
			isoMillis(eb.ref("c.created_at")).as("created_at"),
			isoMillis(eb.ref("c.updated_at")).as("updated_at"),
		])
		.where("c.id", "=", commentId)
		.executeTakeFirst();
}

async function actingUserId(tx: Transaction<DB>) {
	const {
		rows: [actor],
	} = await sql<{ id: string }>`select ${ACTING_USER} as id`.execute(tx);
	if (!actor?.id) throw new SaveRefusal(new Refusal(422, "unauthenticated"));
	return actor.id;
}

type CitationRow = {
	activity_id: string;
	deal_id: string;
	document_id: string;
	document_name: string;
	content_hash: string;
	extraction_id: string;
	comment_id: string | null;
	page: number;
	utf16_start: number;
	utf16_end: number;
	quote: string;
	summary: string | null;
	happened_at: string;
};

function projectCitationRow(
	row: CitationRow,
	record: ExtractionRecord | undefined,
): JsonObject {
	const valid =
		checkExtractionRecord(record, {
			deal_id: row.deal_id,
			document_id: row.document_id,
			content_hash: row.content_hash,
			extraction_id: row.extraction_id,
			page: row.page,
			start: row.utf16_start,
			end: row.utf16_end,
			quote: row.quote,
		}) === "ok";
	if (!valid) {
		return {
			activity_id: row.activity_id,
			deal_id: row.deal_id,
			document_id: row.document_id,
			extraction_id: row.extraction_id,
			comment_id: row.comment_id,
			available: false,
			unavailable: true,
		};
	}
	return {
		activity_id: row.activity_id,
		deal_id: row.deal_id,
		document_id: row.document_id,
		document_name: row.document_name,
		content_hash: row.content_hash,
		extraction_id: row.extraction_id,
		comment_id: row.comment_id,
		page: row.page,
		start: row.utf16_start,
		end: row.utf16_end,
		quote: row.quote,
		open_text_href: openTextHref(
			row.deal_id,
			row.document_id,
			row.extraction_id,
		),
		available: true,
	};
}

const receiptAnchor = z.object({
	document_id: z.string(),
	content_hash: z.string(),
	extraction_id: z.string(),
	page: z.number(),
	start: z.number(),
	end: z.number(),
	quote: z.string(),
});

async function loadReceiptWithholder(
	tx: Transaction<DB>,
	dealId: string,
	items: JsonObject[],
) {
	const anchors = new Map(
		items.map((item) => [item, receiptAnchor.safeParse(item).data]),
	);
	const records = await loadExtractionRecords(tx, [
		...new Set(
			[...anchors.values()].flatMap((anchor) =>
				anchor ? [anchor.extraction_id] : [],
			),
		),
	]);
	return (item: JsonObject): JsonObject => {
		const anchor = anchors.get(item);
		if (
			anchor &&
			checkExtractionRecord(records.get(anchor.extraction_id), {
				deal_id: dealId,
				...anchor,
			}) === "ok"
		)
			return item;
		const {
			document_name: _name,
			content_hash: _hash,
			page: _page,
			start: _start,
			end: _end,
			quote: _quote,
			open_text_href: _href,
			...kept
		} = item;
		return { ...kept, available: false, unavailable: true };
	};
}

// A fresh save has just checked its anchors; a replayed receipt shows a quote only while its extraction still holds it.
function onReplay(
	project: (tx: Transaction<DB>, receipt: JsonObject) => Promise<JsonObject>,
) {
	return async (tx: Transaction<DB>, _request: unknown, result: JsonObject) =>
		result.replayed === true ? project(tx, result) : result;
}

const replayComment = (dealId: string) =>
	onReplay(async (tx, receipt) =>
		(await loadReceiptWithholder(tx, dealId, [receipt]))(receipt),
	);

const replayNote = (dealId: string) =>
	onReplay(async (tx, receipt) => {
		const citation = isArguments(receipt.citation) ? receipt.citation : {};
		const withhold = await loadReceiptWithholder(tx, dealId, [citation]);
		return { ...receipt, citation: withhold(citation) };
	});

const replayEmailDraft = (dealId: string) =>
	onReplay(async (tx, receipt) => {
		const comments = Array.isArray(receipt.comments)
			? receipt.comments.filter(isArguments)
			: [];
		const withhold = await loadReceiptWithholder(tx, dealId, comments);
		const projected = comments.map(withhold);
		if (comments.length && !projected.some((item) => item.unavailable))
			return receipt;
		const { subject: _subject, body: _body, ...kept } = receipt;
		return { ...kept, unavailable: true, comments: projected };
	});

function parseBody<T>(
	schema: z.ZodType<T>,
	body: JsonObject,
	pathCheck: boolean,
): T | Refusal {
	if (!pathCheck) return new Refusal(404, "not_found");
	const parsed = schema.safeParse(body);
	if (parsed.success) return parsed.data;
	const fields = [
		...new Set(
			parsed.error.issues.flatMap((issue) =>
				issue.code === "unrecognized_keys"
					? issue.keys
					: issue.path.length
						? [issue.path.join(".")]
						: [],
			),
		),
	];
	return new Refusal(
		400,
		"invalid_field_value",
		fields.length ? { fields } : undefined,
	);
}

function defaultDraftSubject(documentNames: string[]) {
	const joined = `Comments on ${documentNames.join(", ")}`;
	return [...joined].slice(0, 998).join("");
}

function defaultDraftBody(
	items: {
		document_name: string;
		page: number;
		quote: string;
		comment: string;
	}[],
) {
	const sections = items.map(
		(item, index) =>
			`${index + 1}. ${item.document_name} (p. ${item.page})\n"${item.quote}"\nComment: ${item.comment}`,
	);
	return `Please review our comments below:\n\n${sections.join("\n\n")}`;
}

export const dealDocumentComments = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/deals/:deal/documents/:document/comments", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { deal, document } = c.req.param();
		if (!isUuid(deal) || !isUuid(document))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-deal-document-text", async (db, userId) => {
			const doc = await db
				.selectFrom("document")
				.select(["id", "deal_id", "sha256"])
				.where("id", "=", document)
				.where("deal_id", "=", deal)
				.executeTakeFirst();
			if (!doc?.sha256) return new Refusal(404, "not_found");
			const rows = await db
				.selectFrom("deal_document_comment as c")
				.innerJoin("app_user as u", "u.id", "c.author_user_id")
				.select((eb) => [
					"c.id",
					"c.revision",
					"c.deal_id",
					"c.document_id",
					"c.content_hash",
					"c.extraction_id",
					"c.page",
					"c.utf16_start",
					"c.utf16_end",
					"c.quote",
					"c.comment",
					"c.author_user_id",
					"u.slug as author_slug",
					sql<string>`initcap(u.slug)`.as("author_label"),
					isoMillis(eb.ref("c.created_at")).as("created_at"),
					isoMillis(eb.ref("c.updated_at")).as("updated_at"),
				])
				.where("c.deal_id", "=", deal)
				.where("c.document_id", "=", document)
				.orderBy("c.created_at", "asc")
				.orderBy("c.id", "asc")
				.execute();
			const extractions = await loadExtractionRecords(db, [
				...new Set(rows.map((row) => row.extraction_id)),
			]);
			const suggested_recipients = await readSuggestedDealAttorneys(db, deal);
			return {
				deal_id: deal.toLowerCase(),
				document_id: document.toLowerCase(),
				content_hash: doc.sha256,
				comments: rows.map((row) =>
					projectCommentRow(row, extractions.get(row.extraction_id), userId),
				),
				suggested_recipients,
			};
		});
	})
	.post("/deals/:deal/documents/:document/comments", (c) => {
		const { deal, document } = c.req.param();
		const dealId = deal.toLowerCase();
		const docId = document.toLowerCase();
		return answerNextSave(
			c,
			"add-deal-document-comment",
			(body) =>
				parseBody(createCommentBody, body, isUuid(deal) && isUuid(document)),
			async (tx, input) => {
				const record = await loadExtractionRecord(
					tx,
					dealId,
					docId,
					input.extraction_id,
				);
				const check = checkExtractionRecord(record, {
					deal_id: dealId,
					document_id: docId,
					...input,
				});
				if (check !== "ok") refuseAnchorFailure(check);
				if (!record) throw new SaveRefusal(new Refusal(404, "not_found"));
				const actorId = await actingUserId(tx);
				const inserted = await tx
					.insertInto("deal_document_comment")
					.values({
						deal_id: dealId,
						document_id: docId,
						content_hash: input.content_hash,
						extraction_id: input.extraction_id,
						page: input.page,
						utf16_start: input.start,
						utf16_end: input.end,
						quote: input.quote,
						comment: input.comment,
						author_user_id: actorId,
						changed_at: sql<string>`now()`,
					})
					.returning("id")
					.executeTakeFirstOrThrow();
				const row = await selectCommentById(tx, inserted.id);
				if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
				return projectCommentRow(row, record, actorId);
			},
			201,
			(input) => ({ ...input, deal_id: dealId, document_id: docId }),
			{ partnerReceipt: true },
			replayComment(dealId),
		);
	})
	.post("/deals/:deal/documents/:document/comments/:comment/edit", (c) => {
		const { deal, document, comment } = c.req.param();
		const dealId = deal.toLowerCase();
		const docId = document.toLowerCase();
		const commentId = comment.toLowerCase();
		return answerNextSave(
			c,
			"edit-deal-document-comment",
			(body) =>
				parseBody(
					editCommentBody,
					body,
					isUuid(deal) && isUuid(document) && isUuid(comment),
				),
			async (tx, input) => {
				const actorId = await actingUserId(tx);
				const existing = await tx
					.selectFrom("deal_document_comment")
					.select(["id", "author_user_id", "revision", "extraction_id"])
					.where("id", "=", commentId)
					.where("deal_id", "=", dealId)
					.where("document_id", "=", docId)
					.forUpdate()
					.executeTakeFirst();
				if (!existing) throw new SaveRefusal(new Refusal(404, "not_found"));
				if (existing.author_user_id !== actorId)
					throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
				if (existing.revision !== input.revision)
					throw new SaveRefusal(
						new Refusal(409, "version_conflict", {
							revision: existing.revision,
						}),
					);
				await tx
					.updateTable("deal_document_comment")
					.set({ comment: input.comment })
					.where("id", "=", commentId)
					.execute();
				const row = await selectCommentById(tx, commentId);
				if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
				const record = await loadExtractionRecord(
					tx,
					dealId,
					docId,
					existing.extraction_id,
				);
				return projectCommentRow(row, record, actorId);
			},
			200,
			(input) => ({
				...input,
				deal_id: dealId,
				document_id: docId,
				comment_id: commentId,
			}),
			{ partnerReceipt: true },
			replayComment(dealId),
		);
	})
	.post("/deals/:deal/documents/:document/comments/:comment/delete", (c) => {
		const { deal, document, comment } = c.req.param();
		const dealId = deal.toLowerCase();
		const docId = document.toLowerCase();
		const commentId = comment.toLowerCase();
		return answerNextSave(
			c,
			"delete-deal-document-comment",
			(body) =>
				parseBody(
					deleteCommentBody,
					body,
					isUuid(deal) && isUuid(document) && isUuid(comment),
				),
			async (tx, input) => {
				const actorId = await actingUserId(tx);
				const existing = await tx
					.selectFrom("deal_document_comment")
					.select(["id", "author_user_id", "revision"])
					.where("id", "=", commentId)
					.where("deal_id", "=", dealId)
					.where("document_id", "=", docId)
					.forUpdate()
					.executeTakeFirst();
				if (!existing) throw new SaveRefusal(new Refusal(404, "not_found"));
				if (existing.author_user_id !== actorId)
					throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
				if (existing.revision !== input.revision)
					throw new SaveRefusal(
						new Refusal(409, "version_conflict", {
							revision: existing.revision,
						}),
					);
				await tx
					.deleteFrom("deal_document_comment")
					.where("id", "=", commentId)
					.execute();
				return { ok: true, id: commentId, deleted: true };
			},
			200,
			(input) => ({
				...input,
				deal_id: dealId,
				document_id: docId,
				comment_id: commentId,
			}),
			{ partnerReceipt: true },
		);
	})
	.post("/deals/:deal/documents/:document/notes", (c) => {
		const { deal, document } = c.req.param();
		const dealId = deal.toLowerCase();
		const docId = document.toLowerCase();
		return answerNextSave(
			c,
			"add-deal-document-note",
			(body) =>
				parseBody(createNoteBody, body, isUuid(deal) && isUuid(document)),
			async (tx, input) => {
				let anchor: {
					content_hash: string;
					extraction_id: string;
					page: number;
					start: number;
					end: number;
					quote: string;
				};
				let commentId: string | null = null;
				let fallbackSummary: string | undefined;
				if ("comment_id" in input) {
					const stored = await tx
						.selectFrom("deal_document_comment")
						.selectAll()
						.where("id", "=", input.comment_id)
						.where("deal_id", "=", dealId)
						.where("document_id", "=", docId)
						.forKeyShare()
						.executeTakeFirst();
					if (!stored) throw new SaveRefusal(new Refusal(404, "not_found"));
					if (
						input.revision !== undefined &&
						stored.revision !== input.revision
					)
						throw new SaveRefusal(
							new Refusal(409, "version_conflict", {
								revision: stored.revision,
							}),
						);
					commentId = stored.id;
					fallbackSummary = stored.comment;
					anchor = {
						content_hash: stored.content_hash,
						extraction_id: stored.extraction_id,
						page: stored.page,
						start: stored.utf16_start,
						end: stored.utf16_end,
						quote: stored.quote,
					};
				} else {
					anchor = {
						content_hash: input.content_hash,
						extraction_id: input.extraction_id,
						page: input.page,
						start: input.start,
						end: input.end,
						quote: input.quote,
					};
				}
				const record = await loadExtractionRecord(
					tx,
					dealId,
					docId,
					anchor.extraction_id,
				);
				const check = checkExtractionRecord(record, {
					deal_id: dealId,
					document_id: docId,
					...anchor,
				});
				if (check !== "ok") refuseAnchorFailure(check);
				if (!record) throw new SaveRefusal(new Refusal(404, "not_found"));
				const summary =
					input.text ??
					fallbackSummary ??
					`Note on ${record.document_name} (page ${anchor.page})`;
				const { activity_id } = await recordActivity(tx, {
					idempotency_key: input.idempotency_key,
					kind: "note",
					about: [{ deal_id: dealId }],
					summary,
					from_party_id: null,
					reached: null,
					email: null,
				});
				await tx
					.insertInto("activity_document_citation")
					.values({
						activity_id,
						deal_id: dealId,
						document_id: docId,
						content_hash: anchor.content_hash,
						extraction_id: anchor.extraction_id,
						comment_id: commentId,
						page: anchor.page,
						utf16_start: anchor.start,
						utf16_end: anchor.end,
						quote: anchor.quote,
						changed_at: sql<string>`now()`,
					})
					.execute();
				return {
					activity_id,
					deal_id: dealId,
					summary,
					citation: {
						activity_id,
						deal_id: dealId,
						document_id: docId,
						document_name: record.document_name,
						content_hash: anchor.content_hash,
						extraction_id: anchor.extraction_id,
						comment_id: commentId,
						page: anchor.page,
						start: anchor.start,
						end: anchor.end,
						quote: anchor.quote,
						open_text_href: openTextHref(dealId, docId, anchor.extraction_id),
						available: true,
					},
				};
			},
			201,
			(input) => ({ ...input, deal_id: dealId, document_id: docId }),
			{ partnerReceipt: true },
			replayNote(dealId),
		);
	})
	.get("/deals/:deal/document-citations", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "get-deal-room", async (db) => {
			const dealRow = await db
				.selectFrom("deal")
				.select("id")
				.where("id", "=", deal)
				.executeTakeFirst();
			if (!dealRow) return new Refusal(404, "not_found");
			const rows = await db
				.selectFrom("activity_document_citation as c")
				.innerJoin("activity as a", "a.id", "c.activity_id")
				.innerJoin("document as d", "d.id", "c.document_id")
				.select((eb) => [
					"c.activity_id",
					"c.deal_id",
					"c.document_id",
					"d.name as document_name",
					"c.content_hash",
					"c.extraction_id",
					"c.comment_id",
					"c.page",
					"c.utf16_start",
					"c.utf16_end",
					"c.quote",
					"a.summary",
					isoMillis(eb.ref("a.happened_at")).as("happened_at"),
				])
				.where("c.deal_id", "=", deal)
				.orderBy("a.happened_at", "desc")
				.orderBy("c.activity_id", "desc")
				.execute();
			const extractions = await loadExtractionRecords(db, [
				...new Set(rows.map((row) => row.extraction_id)),
			]);
			return {
				deal_id: deal.toLowerCase(),
				citations: rows.map((row) =>
					projectCitationRow(row, extractions.get(row.extraction_id)),
				),
			};
		});
	})
	.get("/deals/:deal/activities/:activity/citation", async (c) => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);
		const { deal, activity } = c.req.param();
		if (!isUuid(deal) || !isUuid(activity))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "get-deal-room", async (db) => {
			const row = await db
				.selectFrom("activity_document_citation as c")
				.innerJoin("activity as a", "a.id", "c.activity_id")
				.innerJoin("document as d", "d.id", "c.document_id")
				.select((eb) => [
					"c.activity_id",
					"c.deal_id",
					"c.document_id",
					"d.name as document_name",
					"c.content_hash",
					"c.extraction_id",
					"c.comment_id",
					"c.page",
					"c.utf16_start",
					"c.utf16_end",
					"c.quote",
					"a.summary",
					isoMillis(eb.ref("a.happened_at")).as("happened_at"),
				])
				.where("c.deal_id", "=", deal)
				.where("c.activity_id", "=", activity)
				.executeTakeFirst();
			if (!row) return new Refusal(404, "not_found");
			const record = await loadExtractionRecord(
				db,
				row.deal_id,
				row.document_id,
				row.extraction_id,
			);
			return projectCitationRow(row, record);
		});
	})
	.post("/deals/:deal/document-comments/email-draft", (c) => {
		const deal = c.req.param("deal");
		const dealId = deal.toLowerCase();
		return answerNextSave(
			c,
			"prepare-deal-document-comments-email",
			(body) => parseBody(prepareEmailDraftBody(), body, isUuid(deal)),
			async (tx, input) => {
				const actorId = await actingUserId(tx);
				const dealRow = await tx
					.selectFrom("deal")
					.select(["id", "name"])
					.where("id", "=", dealId)
					.forKeyShare()
					.executeTakeFirst();
				if (!dealRow) throw new SaveRefusal(new Refusal(404, "not_found"));

				const requestedIds = input.comments.map(({ id }) => id);
				const storedRows = await tx
					.selectFrom("deal_document_comment as c")
					.innerJoin("document as d", "d.id", "c.document_id")
					.select([
						"c.id",
						"c.revision",
						"c.deal_id",
						"c.document_id",
						"d.name as document_name",
						"c.content_hash",
						"c.extraction_id",
						"c.page",
						"c.utf16_start",
						"c.utf16_end",
						"c.quote",
						"c.comment",
					])
					.where("c.deal_id", "=", dealId)
					.where("c.id", "in", requestedIds)
					.forKeyShare("c")
					.execute();
				const byId = new Map(storedRows.map((row) => [row.id, row]));
				const extractions = await loadExtractionRecords(tx, [
					...new Set(storedRows.map((row) => row.extraction_id)),
				]);

				const verified = input.comments.map(({ id, revision }) => {
					const stored = byId.get(id);
					if (!stored) throw new SaveRefusal(new Refusal(404, "not_found"));
					if (stored.revision !== revision)
						throw new SaveRefusal(
							new Refusal(409, "version_conflict", {
								comment_id: stored.id,
								current_revision: stored.revision,
							}),
						);
					const record = extractions.get(stored.extraction_id);
					const valid =
						checkExtractionRecord(record, {
							deal_id: dealId,
							document_id: stored.document_id,
							content_hash: stored.content_hash,
							extraction_id: stored.extraction_id,
							page: stored.page,
							start: stored.utf16_start,
							end: stored.utf16_end,
							quote: stored.quote,
						}) === "ok";
					if (!valid) throw new SaveRefusal(new Refusal(409, "target_changed"));
					return stored;
				});

				const recipients =
					input.recipients ??
					(await readSuggestedDealAttorneys(tx, dealId)).map(
						({ email }) => email,
					);
				if (!recipients.length)
					throw new SaveRefusal(
						new Refusal(400, "missing_required", { fields: ["recipients"] }),
					);
				const held = await checkBlockedRecipients(tx, recipients);
				if (held)
					throw new SaveRefusal(
						new Refusal(409, "draft_changed", {
							reason: "recipient_blocked",
							hold_reason: held.reason,
						}),
					);

				const docNames = [
					...new Set(verified.map((item) => item.document_name)),
				];
				const draftFields = docEmailValues.safeParse({
					recipients,
					subject: input.subject ?? defaultDraftSubject(docNames),
					body: input.body ?? defaultDraftBody(verified),
				});
				if (!draftFields.success)
					throw new SaveRefusal(new Refusal(400, "invalid_field_value"));

				const commentSnapshots = verified.map((item) => ({
					id: item.id,
					revision: item.revision,
					document_id: item.document_id,
					content_hash: item.content_hash,
					extraction_id: item.extraction_id,
					page: item.page,
					start: item.utf16_start,
					end: item.utf16_end,
					quote: item.quote,
				}));

				const conversation = await tx
					.insertInto("doc_conversation")
					.values({ owner_user_id: actorId })
					.returning("id")
					.executeTakeFirstOrThrow();

				const turnContext = {
					kind: "deal",
					id: dealId,
					skill: "clause_comments",
					comments: commentSnapshots,
				};
				const turnAnswer = {
					kind: "answer",
					text: `Prepared email draft from ${commentSnapshots.length} clause ${commentSnapshots.length === 1 ? "comment" : "comments"}.`,
					sources: [
						{
							ref: { kind: "deal", id: dealId },
							label: dealRow.name,
							href: `/deals?deal=${dealId}`,
						},
					],
					proposal: {
						kind: "new_email",
						target: {
							ref: { kind: "deal", id: dealId },
							label: dealRow.name,
							href: `/deals?deal=${dealId}`,
						},
						...draftFields.data,
					},
				};
				const turnKey = crypto.randomUUID();
				const turn = await tx
					.insertInto("doc_turn")
					.values({
						conversation_id: conversation.id,
						owner_user_id: actorId,
						position: 1,
						idempotency_key: turnKey,
						request_hash: sortedHash({
							deal_id: dealId,
							comments: commentSnapshots,
							...draftFields.data,
						}),
						question: `Prepare clause comments email for ${dealRow.name}`,
						context: turnContext,
						state: "answered",
						answer: turnAnswer,
						answered_by: null,
					})
					.returning("id")
					.executeTakeFirstOrThrow();

				await createDocEmailDraft(
					tx,
					{ id: turn.id, conversation_id: conversation.id },
					{ kind: "deal", id: dealId },
					draftFields.data,
				);

				return {
					draft_id: turn.id,
					conversation_id: conversation.id,
					turn_id: turn.id,
					version: 1,
					state: "pending",
					approved: false,
					mailbox_user_id: actorId,
					target: { kind: "deal", id: dealId },
					recipients: draftFields.data.recipients,
					subject: draftFields.data.subject,
					body: draftFields.data.body,
					review_href: `/api/engine/doc/email-drafts/${turn.id}`,
					comments: commentSnapshots,
				};
			},
			201,
			(input) => ({ ...input, deal_id: dealId }),
			{ partnerReceipt: true },
			replayEmailDraft(dealId),
		);
	});
