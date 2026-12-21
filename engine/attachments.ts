import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import {
	documentKindFromName,
	revisionCandidate,
} from "../shared/document-intake.ts";
import type {
	DocumentTextRequest,
	FiledDocumentReceipt,
} from "../shared/documents.ts";
import { checkFields, optionalWaitUntil, Refusal, refuse } from "./answer.ts";
import {
	acceptedAttachmentDeal,
	objectDiscrepancy,
} from "./attachment-filing.ts";
import type { JsonObject } from "./database.d.ts";
import {
	attachOriginalFileAvailability,
	documentBucketFor,
	queryAuthorizedDocument,
	queryDealDocumentFiles,
	readStoredDocumentBytes,
} from "./deals/document-files.ts";
import {
	type DocumentConverter,
	readFiledDocument,
} from "./deals/document-reading.ts";
import { failureKind, sqlState } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, saveNextChange, stampNextSave } from "./next-save.ts";
import { judgeFile, storeFile } from "./post-media.ts";
import { asText } from "./reader.ts";
import {
	fit,
	isStoredText,
	isText,
	isUuid,
	optional,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { searchableLead } from "./search/records.ts";

type Bucket = Parameters<typeof storeFile>[0] & {
	get(key: string): Promise<{
		body: ReadableStream<Uint8Array>;
		httpMetadata?: { contentType?: string };
	} | null>;
};
export type AttachmentEnv = NextSaveEnv & {
	Bindings: {
		DEAL_DOCUMENTS?: Bucket;
		POST_MEDIA?: Bucket;
		AI?: DocumentConverter;
	};
};
const isHash = (value: unknown): value is string =>
	typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const ATTACHMENT = {
	idempotency_key: isUuid,
	sha256: isHash,
	name: isText,
	message_id: optional(isText),
	deal_id: isUuid,
	kind: isText,
};
const MAIL_ATTACHMENT = {
	idempotency_key: ATTACHMENT.idempotency_key,
	sha256: ATTACHMENT.sha256,
	name: ATTACHMENT.name,
	kind: ATTACHMENT.kind,
	message_id: isStoredText,
	attachment_key: isStoredText,
	bytes: (value: unknown): value is number =>
		typeof value === "number" && Number.isSafeInteger(value) && value > 0,
};
const FILE_DOCUMENT = {
	idempotency_key: isUuid,
	sha256: isHash,
	name: isStoredText,
	kind: isStoredText,
	supersedes_id: optional(isUuid),
	conversation_id: optional(isUuid),
};

export function documentTextRequest(
	params: URLSearchParams,
): DocumentTextRequest | Refusal {
	const refused = checkFields(params, ["include_extraction", "extraction_id"], {
		vocabularies: { include_extraction: ["true"] },
	});
	if (refused) return refused;
	const [id = null, ...more] = params.getAll("extraction_id");
	if (more.length)
		return new Refusal(400, "invalid_field_value", {
			fields: ["extraction_id"],
		});
	if (id !== null && !isUuid(id)) return new Refusal(404, "not_found");
	return {
		extraction:
			params.has("include_extraction") || id !== null ? { id } : undefined,
	};
}

function lockFilingKey(tx: Transaction<DB>, key: string) {
	return sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
		tx,
	);
}

async function lockedDealFiles(
	tx: Transaction<DB>,
	dealId: string,
	sha256: string,
) {
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", dealId)
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	await lockFilingKey(tx, sha256);
	return tx
		.selectFrom("document")
		.where("deal_id", "=", dealId)
		.where("sha256", "=", sha256)
		.orderBy("created_at")
		.orderBy("id")
		.limit(1);
}

const filingFields = [
	"id as document_id",
	"deal_id",
	"name",
	"kind",
	"sha256",
	"supersedes_id",
	"changed_by_user_id",
	"changed_by_job",
	asText(sql.ref("created_at")).$notNull().as("filed_at"),
] as const;

type StoredFile = { sha256: string; name: string };
type FileMetadata = { bytes: number; content_type: string };
type UploadCheck = { metadata: FileMetadata } | { error: unknown };
type DealVersion = {
	deal_id: string;
	kind: string;
	supersedes_id?: string | null;
	version?: number;
};

async function insertStoredFile(
	tx: Transaction<DB>,
	fields: StoredFile & (DealVersion | { deal_id?: never }),
	verified: FileMetadata,
) {
	const document = await tx
		.insertInto("document")
		.values({
			...fields,
			r2_bucket: "deal_documents",
			r2_key: `sha256/${fields.sha256}`,
			...verified,
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) =>
			conflict.constraint("document_supersedes_id_key").doNothing(),
		)
		.returning(filingFields)
		.executeTakeFirst();
	if (!document)
		throw new SaveRefusal(new Refusal(409, "predecessor_replaced"));
	return document;
}

export async function uploadedMetadata(
	bucket: Bucket,
	sha256: string,
): Promise<UploadCheck> {
	try {
		const file = await bucket.head(`sha256/${sha256}`);
		if (!file?.httpMetadata?.contentType)
			throw new SaveRefusal(new Refusal(409, "file_not_uploaded"));
		return {
			metadata: {
				content_type: file.httpMetadata.contentType,
				bytes: file.size,
			},
		};
	} catch (error) {
		return { error };
	}
}

function requireUploadCheck(upload: UploadCheck | null): UploadCheck {
	if (!upload) throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	return upload;
}

function requireUploadedFile(upload: UploadCheck): FileMetadata {
	if ("error" in upload) throw upload.error;
	return upload.metadata;
}

async function answerAttachmentSave<Request extends JsonObject & StoredFile>(
	c: Context<AttachmentEnv>,
	verb: string,
	parse: (body: JsonObject) => Refusal | Request,
	change: (
		tx: Transaction<DB>,
		request: Request,
		upload: UploadCheck | null,
	) => Promise<JsonObject>,
	status: Parameters<typeof answerNextSave<Request>>[4],
) {
	const body: unknown = await c.req.json().catch(() => undefined);
	const request = isArguments(body)
		? parse(body)
		: new Refusal(400, "invalid_json");
	const bucket = c.env.DEAL_DOCUMENTS;
	// A receipt or existing filing can still resolve a request when storage is missing.
	const upload =
		bucket && c.env.DATABASE_WRITER && !(request instanceof Refusal)
			? await uploadedMetadata(bucket, request.sha256)
			: null;
	return answerNextSave(
		c,
		verb,
		() => request,
		(tx, args) => change(tx, args, upload),
		status,
	);
}

// Reading starts after the response, so a slow or failed conversion never holds up filing.
function readAfterFiling(
	c: Context<AttachmentEnv>,
	response: Response,
	documentId: string | undefined,
) {
	const later = optionalWaitUntil(c);
	const { AI, DEAL_DOCUMENTS, DATABASE_WRITER } = c.env;
	if (
		response.ok &&
		documentId &&
		later &&
		AI &&
		DEAL_DOCUMENTS &&
		DATABASE_WRITER
	)
		later(
			readFiledDocument(
				{ AI, DEAL_DOCUMENTS, writer: DATABASE_WRITER.connectionString },
				documentId,
			).catch((error: unknown) =>
				console.warn("Document reading failed:", failureKind(error)),
			),
		);
	return response;
}

async function replacementVersion(
	tx: Transaction<DB>,
	dealId: string,
	kind: string,
	predecessorId: string,
) {
	const predecessor = await tx
		.selectFrom("document")
		.select(["version", "kind"])
		.where("id", "=", predecessorId)
		.where("deal_id", "=", dealId)
		.forShare()
		.executeTakeFirst();
	if (!predecessor)
		throw new SaveRefusal(new Refusal(409, "predecessor_not_found"));
	if (predecessor.kind !== kind)
		throw new SaveRefusal(new Refusal(409, "predecessor_kind_differs"));
	const replacement = await tx
		.selectFrom("document")
		.select("id")
		.where("supersedes_id", "=", predecessorId)
		.executeTakeFirst();
	if (replacement)
		throw new SaveRefusal(new Refusal(409, "predecessor_replaced"));
	return predecessor.version + 1;
}

async function asCaller<T>(
	c: Context<AttachmentEnv>,
	run: Parameters<typeof nextTransaction<T>>[2],
) {
	const database = c.env.DATABASE_WRITER;
	if (!database)
		throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	return nextTransaction(database.connectionString, "save", async (tx) => {
		await stampNextSave(tx, c.get("stamp"));
		return run(tx);
	});
}

export type ReplyAttachment = {
	document_id: string;
	name: string;
	content_type: string;
	bytes: number;
	sha256: string;
};

const isReplyAttachment = (file: unknown): file is ReplyAttachment =>
	typeof file === "object" &&
	file !== null &&
	"document_id" in file &&
	isUuid(file.document_id) &&
	"name" in file &&
	isStoredText(file.name) &&
	"content_type" in file &&
	isStoredText(file.content_type) &&
	"bytes" in file &&
	typeof file.bytes === "number" &&
	Number.isSafeInteger(file.bytes) &&
	file.bytes > 0 &&
	"sha256" in file &&
	isHash(file.sha256);

export const isReplyAttachments = (
	value: unknown,
): value is ReplyAttachment[] =>
	Array.isArray(value) && value.every(isReplyAttachment);

export function replyAttachmentAccess(mailbox: string) {
	return sql<boolean>`(
		d.deal_id is not null
		or exists (select from party_document pd where pd.document_id = d.id)
		or exists (select from email_document ed join email_mailbox m on m.activity_id = ed.email_activity_id
			where ed.document_id = d.id and m.user_id = ${mailbox}::uuid)
		or exists (select from reply_draft_document dd join reply_draft r on r.id = dd.reply_draft_id
			where dd.document_id = d.id and r.owner_user_id = ${mailbox}::uuid)
	)`;
}

export async function replyAttachment(
	tx: Transaction<DB>,
	documentId: string,
	mailbox: string,
) {
	const document = await tx
		.selectFrom("document as d")
		.select([
			"d.id as document_id",
			"d.name",
			"d.content_type",
			"d.bytes",
			"d.sha256",
			"d.r2_bucket",
			"d.r2_key",
		])
		.where("d.id", "=", documentId)
		.where(replyAttachmentAccess(mailbox))
		.forShare()
		.executeTakeFirst();
	if (!document) return;
	const { r2_bucket, r2_key, ...metadata } = document;
	const entry = { ...metadata, bytes: Number(metadata.bytes) };
	return isReplyAttachment(entry) ? { r2_bucket, r2_key, entry } : undefined;
}

type ReplyDocument = NonNullable<Awaited<ReturnType<typeof replyAttachment>>>;

function documentBucket(env: AttachmentEnv["Bindings"], bucket: string) {
	return documentBucketFor(env, bucket);
}

export async function replyAttachmentBytes(
	env: AttachmentEnv["Bindings"],
	document: ReplyDocument,
) {
	const bucket = documentBucket(env, document.r2_bucket);
	if (!bucket) throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	return (await bucket.get(document.r2_key))?.body;
}

async function verifyReplyAttachment(
	env: AttachmentEnv["Bindings"],
	document: ReplyDocument,
) {
	const body = await replyAttachmentBytes(env, document);
	if (!body) return false;
	const hash = createHash("sha256");
	const reader = body.getReader();
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > document.entry.bytes) {
				await reader.cancel();
				return false;
			}
			hash.update(value);
		}
	} finally {
		reader.releaseLock();
	}
	return (
		length === document.entry.bytes &&
		hash.digest("hex") === document.entry.sha256
	);
}

export async function checkedAttachments(
	tx: Transaction<DB>,
	env: AttachmentEnv["Bindings"],
	mailbox: string,
	ids: string[],
) {
	const entries: ReplyAttachment[] = [];
	for (const id of ids) {
		const document = await replyAttachment(tx, id, mailbox);
		if (!document || !(await verifyReplyAttachment(env, document)))
			throw new SaveRefusal(
				new Refusal(422, "reply_attachment_unavailable", { document_id: id }),
			);
		entries.push(document.entry);
	}
	return entries;
}

export function documentDisposition(name: string) {
	const filename = encodeURIComponent(name).replace(
		/['()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename*=UTF-8''${filename}`;
}

export const attachmentFiles = new Hono<AttachmentEnv>();
attachmentFiles.onError((error, c) =>
	error instanceof SaveRefusal
		? refuse(c, error.refusal)
		: refuse(c, new Refusal(503, "database_unavailable")),
);

attachmentFiles.put("/files/:sha256", async (c) => {
	await asCaller(c, async () => undefined);
	const sha256 = c.req.param("sha256");
	if (!isHash(sha256))
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["sha256"] }),
		);
	const length = Number(c.req.header("Content-Length"));
	const body = c.req.raw.body;
	if (!body || !Number.isSafeInteger(length) || length <= 0)
		return refuse(c, new Refusal(411, "length_required"));
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));
	const stored = await storeFile(bucket, sha256, body, length);
	if ("refused" in stored) return refuse(c, new Refusal(422, stored.refused));
	return c.json(
		{ sha256, content_type: stored.type, bytes: stored.bytes },
		stored.existing ? 200 : 201,
	);
});

function parseOptionalPositiveInt(
	params: URLSearchParams,
	field: string,
): number | undefined | Refusal {
	const values = params.getAll(field);
	if (!values.length) return undefined;
	if (values.length > 1)
		return new Refusal(400, "invalid_field_value", { fields: [field] });
	const raw = values[0] ?? "";
	if (!/^[1-9]\d*$/.test(raw))
		return new Refusal(400, "invalid_field_value", { fields: [field] });
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed) || parsed <= 0)
		return new Refusal(400, "invalid_field_value", { fields: [field] });
	return parsed;
}

attachmentFiles.get("/documents", async (c) => {
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["deal_id"]);
	if (refused) return refuse(c, refused);
	const dealIds = params.getAll("deal_id");
	if (!dealIds.length)
		return refuse(
			c,
			new Refusal(400, "missing_required", { fields: ["deal_id"] }),
		);
	if (dealIds.length > 1)
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["deal_id"] }),
		);
	const dealId = dealIds[0] ?? "";
	if (!isUuid(dealId)) return refuse(c, new Refusal(404, "not_found"));
	const listed = await asCaller(c, (tx) => queryDealDocumentFiles(tx, dealId));
	if (!listed) return refuse(c, new Refusal(404, "not_found"));
	const documents = await attachOriginalFileAvailability(listed.rows, c.env);
	return c.json({ deal_id: listed.deal_id, documents }, 200, {
		"Cache-Control": "private, no-store",
	});
});

attachmentFiles.get("/documents/:id", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["deal_id", "max_bytes"]);
	if (refused) return refuse(c, refused);
	const dealIds = params.getAll("deal_id");
	if (dealIds.length > 1)
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["deal_id"] }),
		);
	const dealId = dealIds[0];
	if (dealId !== undefined && !isUuid(dealId))
		return refuse(c, new Refusal(404, "not_found"));
	const maxBytes = parseOptionalPositiveInt(params, "max_bytes");
	if (maxBytes instanceof Refusal) return refuse(c, maxBytes);

	const stamp = c.get("stamp");
	const partner = stamp.user ?? stamp.for_user;
	const document = await asCaller(c, (tx) =>
		queryAuthorizedDocument(tx, id, {
			partner,
			dealId,
			asJob: stamp.job !== undefined,
		}),
	);
	if (!document) return refuse(c, new Refusal(404, "not_found"));
	const headers = {
		"Content-Type": document.content_type ?? "application/octet-stream",
		"Content-Disposition": documentDisposition(document.name),
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store",
	};
	if (maxBytes !== undefined) {
		const loaded = await readStoredDocumentBytes(c.env, document, maxBytes);
		if (loaded.status === "storage_unavailable")
			return refuse(c, new Refusal(503, "database_unavailable"));
		if (loaded.status === "missing")
			return refuse(c, new Refusal(404, "not_found"));
		if (loaded.status === "too_large")
			return refuse(
				c,
				new Refusal(422, "too_large", {
					byte_size: loaded.byte_size,
					max_bytes: loaded.max_bytes,
				}),
			);
		return new Response(loaded.bytes, {
			headers: { ...headers, "Content-Type": loaded.content_type },
		});
	}
	const bucket = documentBucket(c.env, document.r2_bucket);
	if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));
	const file = await bucket.get(document.r2_key);
	if (!file) return refuse(c, new Refusal(404, "not_found"));
	return new Response(file.body, { headers });
});

async function tieAttachment(
	tx: Transaction<DB>,
	given: StoredFile & DealVersion,
	activityId: string | undefined,
	upload: UploadCheck,
) {
	// Studio sends every mail attachment as "other", so the name decides its kind.
	const fields = {
		...given,
		kind:
			given.kind === "other" ? documentKindFromName(given.name) : given.kind,
	};
	const filed = await lockedDealFiles(tx, fields.deal_id, fields.sha256);
	const prior = await filed
		.select(["id as document_id", "supersedes_id"])
		.executeTakeFirst();
	const { document_id, supersedes_id } =
		prior ??
		(await insertStoredFile(
			tx,
			{ ...fields, ...(await revisionOf(tx, fields)) },
			requireUploadedFile(upload),
		));
	if (activityId)
		await sql`insert into email_document (email_activity_id, document_id)
			values (${activityId}, ${document_id}) on conflict do nothing`.execute(
			tx,
		);
	return {
		document_id,
		existing: prior !== undefined,
		...(!prior && supersedes_id ? { supersedes_id } : {}),
	};
}

// Changed bytes for a filed document's lineage become its next version instead of a second version 1.
async function revisionOf(tx: Transaction<DB>, file: StoredFile & DealVersion) {
	await lockFilingKey(tx, `${file.deal_id}/${file.kind}`);
	const current = await tx
		.selectFrom("document as doc")
		.select(["id", "name", "kind", "version"])
		.where("doc.deal_id", "=", file.deal_id)
		.where("doc.kind", "=", file.kind)
		.where(({ not, exists, selectFrom }) =>
			not(
				exists(
					selectFrom("document as newer").whereRef(
						"newer.supersedes_id",
						"=",
						"doc.id",
					),
				),
			),
		)
		.execute();
	const head = revisionCandidate(file, current);
	return head && { supersedes_id: head.id, version: head.version + 1 };
}

async function tieNamedDeal(c: Context<AttachmentEnv>) {
	let filed: string | undefined;
	const response = await answerAttachmentSave(
		c,
		"attachment",
		(body) =>
			fit(body, ATTACHMENT, [
				"idempotency_key",
				"sha256",
				"name",
				"deal_id",
				"kind",
			]),
		async (tx, { sha256, name, deal_id, kind, message_id }, upload) => {
			const checked = requireUploadCheck(upload);
			const email = message_id
				? await tx
						.selectFrom("email")
						.select("activity_id")
						.where("message_id", "=", message_id)
						.executeTakeFirst()
				: undefined;
			if (message_id && !email)
				throw new SaveRefusal(new Refusal(409, "email_not_stored"));
			const tied = await tieAttachment(
				tx,
				{ sha256, name, deal_id, kind },
				email?.activity_id,
				checked,
			);
			filed = tied.document_id;
			return tied;
		},
		201,
	);
	return readAfterFiling(c, response, filed);
}

async function mailAttachmentSource(tx: Transaction<DB>, messageId: string) {
	const {
		rows: [source],
	} = await sql<{ activity_id: string; deal_ids: string[] }>`
		select e.activity_id, array(select deal_id from activity_about a
			where a.activity_id = e.activity_id and a.deal_id is not null) as deal_ids
		from email e join email_mailbox m using (activity_id)
		where e.message_id = ${messageId} and m.user_id = ${ACTING_USER}
	`.execute(tx);
	if (!source) throw new SaveRefusal(new Refusal(409, "email_not_stored"));
	return {
		activity_id: source.activity_id,
		deal_id: acceptedAttachmentDeal(source.deal_ids),
	};
}

async function verifyMailObject(
	bucket: Bucket,
	sha256: string,
	bytes: number,
): Promise<FileMetadata> {
	const file = await bucket.get(`sha256/${sha256}`);
	if (!file) throw new SaveRefusal(new Refusal(409, "file_not_uploaded"));
	const content_type = file.httpMetadata?.contentType ?? "";
	const mismatch = new SaveRefusal(new Refusal(422, "object_mismatch"));
	const reader = file.body.getReader();
	const hash = createHash("sha256");
	// Match the upload's type detection over the first MiB.
	const head = Buffer.alloc(Math.min(bytes, 1 << 20));
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.byteLength > bytes) {
				await reader.cancel();
				throw mismatch;
			}
			if (length < head.length)
				head.set(value.subarray(0, head.length - length), length);
			length += value.byteLength;
			hash.update(value);
		}
	} finally {
		reader.releaseLock();
	}
	const judged = judgeFile(head.subarray(0, Math.min(head.length, length)));
	if (
		"refused" in judged ||
		objectDiscrepancy(
			{ sha256, bytes, content_type: judged.type },
			{ sha256: hash.digest("hex"), bytes: length, content_type },
		)
	)
		throw mismatch;
	return { bytes, content_type };
}

const WAITING = { status: "waiting_for_link" } as const;

export const attachments = new Hono<AttachmentEnv>().post(
	"/attachments",
	async (c) => {
		const body: unknown = await c.req.json().catch(() => undefined);
		if (!isArguments(body)) return refuse(c, new Refusal(400, "invalid_json"));
		if ("deal_id" in body) return tieNamedDeal(c);

		const request = fit(body, MAIL_ATTACHMENT, [
			"idempotency_key",
			"sha256",
			"name",
			"kind",
			"message_id",
			"attachment_key",
			"bytes",
		]);
		if (request instanceof Refusal) return refuse(c, request);
		const stamp = c.get("stamp");
		if (stamp.job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		if (stamp.for_user === undefined)
			return refuse(c, new Refusal(422, "actor_not_provisioned"));
		const { message_id, sha256, bytes, name, kind } = request;
		try {
			const source = await asCaller(c, (tx) =>
				mailAttachmentSource(tx, message_id),
			);
			if (!source.deal_id) return c.json(WAITING, 202);

			const bucket = requireDealDocumentBucket(c);
			const metadata = await verifyMailObject(bucket, sha256, bytes);
			let documentId: string | undefined;
			const filed = await asCaller(c, async (tx) => {
				const { activity_id, deal_id } = await mailAttachmentSource(
					tx,
					message_id,
				);
				if (!deal_id) return;
				return saveNextChange(
					tx,
					{ stamp, verb: "attachment", args: request },
					async () => {
						const tied = await tieAttachment(
							tx,
							{ name, sha256, deal_id, kind },
							activity_id,
							{ metadata },
						);
						documentId = tied.document_id;
						return { status: "filed", deal_id, ...tied };
					},
				);
			});
			if (!filed) return c.json(WAITING, 202);
			const { replayed: _replayed, ...receipt } = filed;
			return readAfterFiling(c, c.json(receipt, 201), documentId);
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			const correlation = crypto.randomUUID();
			console.warn("save failed:", correlation, failureKind(error));
			return refuse(
				c,
				error instanceof pg.DatabaseError && sqlState(error)?.startsWith("23")
					? new Refusal(422, "database_refused_the_statement", {
							rule: error.constraint ?? null,
						})
					: new Refusal(503, "database_unavailable"),
				correlation,
			);
		}
	},
);

type Filing = StoredFile & { kind: string; supersedes_id?: string };
type RecordFile = { kind: "deal" | "lead"; id: string };

async function verifySkillChat(
	tx: Transaction<DB>,
	record: RecordFile,
	conversationId: string,
) {
	const session = await tx
		.selectFrom("doc_skill_session")
		.select("conversation_id")
		.where("conversation_id", "=", conversationId)
		.where("owner_user_id", "=", ACTING_USER)
		.where(record.kind === "deal" ? "deal_id" : "lead_id", "=", record.id)
		.executeTakeFirst();
	if (!session) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (record.kind === "lead") {
		const available = await tx
			.selectFrom("party_role as r")
			.select("r.party_id")
			.where("r.party_id", "=", record.id)
			.where(searchableLead)
			.executeTakeFirst();
		if (!available) throw new SaveRefusal(new Refusal(404, "not_found"));
	}
}

function matchFiling(
	prior: {
		document_id: string;
		name: string;
		kind: string | null;
		supersedes_id: string | null;
	},
	request: Filing,
) {
	if (
		prior.name !== request.name ||
		prior.kind !== request.kind ||
		prior.supersedes_id !== (request.supersedes_id?.toLowerCase() ?? null)
	)
		throw new SaveRefusal(
			new Refusal(409, "already_filed", { document_id: prior.document_id }),
		);
}

function requireDealDocumentBucket(c: Context<AttachmentEnv>) {
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!bucket) throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	return bucket;
}

async function verifyDocumentKind(tx: Transaction<DB>, kind: string) {
	const knownKind = await tx
		.selectFrom("document_kind")
		.select("slug")
		.where("slug", "=", kind)
		.executeTakeFirst();
	if (!knownKind)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["kind"] }),
		);
}

export async function fileDealVersion(
	tx: Transaction<DB>,
	upload: UploadCheck | null,
	deal_id: string,
	request: Filing,
) {
	const { name, kind, sha256, supersedes_id } = request;
	const filed = await lockedDealFiles(tx, deal_id, sha256);
	await verifyDocumentKind(tx, kind);
	const prior = await filed.select(filingFields).executeTakeFirst();
	if (prior) {
		matchFiling(prior, request);
		return { document: prior, created: false };
	}
	const checked = requireUploadCheck(upload);
	const version = supersedes_id
		? await replacementVersion(tx, deal_id, kind, supersedes_id)
		: 1;
	const document = await insertStoredFile(
		tx,
		{
			name,
			kind,
			sha256,
			deal_id,
			supersedes_id: supersedes_id ?? null,
			version,
		},
		requireUploadedFile(checked),
	);
	return { document, created: true };
}

export async function fileLeadVersion(
	tx: Transaction<DB>,
	upload: UploadCheck | null,
	lead_id: string,
	request: Filing,
) {
	const { name, kind, sha256, supersedes_id } = request;
	await lockFilingKey(tx, sha256);
	await verifyDocumentKind(tx, kind);
	const prior = await tx
		.selectFrom("lead_document as filed")
		.innerJoin("document as doc", "doc.id", "filed.document_id")
		.select([
			"filed.document_id",
			"filed.lead_id",
			"filed.kind",
			"filed.supersedes_id",
			"doc.name",
			"doc.sha256",
			"doc.changed_by_user_id",
			"doc.changed_by_job",
			asText(sql.ref("doc.created_at")).$notNull().as("filed_at"),
		])
		.where("filed.lead_id", "=", lead_id)
		.where("doc.sha256", "=", sha256)
		.orderBy("doc.created_at")
		.orderBy("doc.id")
		.executeTakeFirst();
	if (prior) {
		matchFiling(prior, request);
		return { document: prior, created: false };
	}
	let version = 1;
	if (supersedes_id) {
		const predecessor = await tx
			.selectFrom("lead_document")
			.select(["kind", "version"])
			.where("lead_id", "=", lead_id)
			.where("document_id", "=", supersedes_id)
			.executeTakeFirst();
		if (!predecessor)
			throw new SaveRefusal(new Refusal(409, "predecessor_not_found"));
		if (predecessor.kind !== kind)
			throw new SaveRefusal(new Refusal(409, "predecessor_kind_differs"));
		version = predecessor.version + 1;
	}
	const { deal_id: _deal, ...stored } = await insertStoredFile(
		tx,
		{ name, sha256 },
		requireUploadedFile(requireUploadCheck(upload)),
	);
	const linked = await tx
		.insertInto("lead_document")
		.values({
			document_id: stored.document_id,
			lead_id,
			kind,
			version,
			supersedes_id: supersedes_id ?? null,
		})
		.onConflict((conflict) => conflict.column("supersedes_id").doNothing())
		.returning("supersedes_id")
		.executeTakeFirst();
	if (!linked) throw new SaveRefusal(new Refusal(409, "predecessor_replaced"));
	return { document: { ...stored, lead_id, kind, ...linked }, created: true };
}

async function fileDocument(
	c: Context<AttachmentEnv>,
	record: RecordFile,
): Promise<Response> {
	if (!isUuid(record.id)) return refuse(c, new Refusal(404, "not_found"));
	const required = ["idempotency_key", "sha256", "name", "kind"] as const;
	let status: 200 | 201 = 200;
	let filed: string | undefined;
	const response = await answerAttachmentSave(
		c,
		record.kind === "deal" ? "file_deal_document" : "file_lead_document",
		(body) => {
			const request = fit(
				body,
				FILE_DOCUMENT,
				record.kind === "lead" ? [...required, "conversation_id"] : required,
			);
			return request instanceof Refusal
				? request
				: {
						...request,
						...(record.kind === "deal"
							? { deal_id: record.id }
							: { lead_id: record.id }),
					};
		},
		async (tx, request, upload) => {
			if (request.conversation_id)
				await verifySkillChat(tx, record, request.conversation_id);
			const { document, created } =
				record.kind === "deal"
					? await fileDealVersion(tx, upload, record.id, request)
					: await fileLeadVersion(tx, upload, record.id, request);
			if (created) status = 201;
			if (record.kind === "deal") filed = document.document_id;
			const { changed_by_user_id, changed_by_job, ...receipt } = document;
			const partner = changed_by_user_id
				? await tx
						.selectFrom("app_user")
						.select("slug")
						.where("id", "=", changed_by_user_id)
						.executeTakeFirstOrThrow()
				: undefined;
			return {
				...receipt,
				filed_by: partner?.slug ?? changed_by_job,
			} satisfies (
				| FiledDocumentReceipt<"deal">
				| FiledDocumentReceipt<"lead">
			) & { filed_by: string | null };
		},
		() => status,
	);
	return readAfterFiling(c, response, filed);
}

export const dealDocuments = new Hono<AttachmentEnv>()
	.post("/deals/:id/documents", (c) =>
		fileDocument(c, { kind: "deal", id: c.req.param("id") }),
	)
	.post("/leads/:id/documents", (c) =>
		fileDocument(c, { kind: "lead", id: c.req.param("id") }),
	);
