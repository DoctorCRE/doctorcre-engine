import { sql, type Transaction } from "kysely";
import { isoMillis } from "../answer.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { searchableLead } from "../search/records.ts";

export const MAX_INLINE_DOCUMENT_BYTES = 5_000_000;
const HEAD_BATCH_SIZE = 16;

export type DocumentBucket = {
	head?: (key: string) => Promise<{
		size: number;
		httpMetadata?: { contentType?: string };
	} | null>;
	get(key: string): Promise<{
		body: ReadableStream<Uint8Array>;
		httpMetadata?: { contentType?: string };
	} | null>;
};

type DocumentBuckets = {
	DEAL_DOCUMENTS?: DocumentBucket | undefined;
	POST_MEDIA?: DocumentBucket | undefined;
};

type DealDocumentTextStatus =
	| "produced"
	| "no_text"
	| "unavailable"
	| "receipt_only"
	| "none";

type DealDocumentFileSummary = {
	id: string;
	deal_id: string;
	filename: string;
	document_kind: string | null;
	content_type: string | null;
	byte_size: number | null;
	version: number;
	supersedes_id: string | null;
	uploaded_at: string;
	text_status: DealDocumentTextStatus;
	extraction_id: string | null;
	has_original_file: boolean;
};

type StoredDealDocumentRow = Omit<
	DealDocumentFileSummary,
	"has_original_file"
> & {
	r2_bucket: string;
	r2_key: string;
};

type AuthorizedDocumentRecord = {
	id: string;
	deal_id: string | null;
	name: string;
	kind: string | null;
	content_type: string | null;
	byte_size: number | null;
	version: number;
	sha256: string | null;
	r2_bucket: string;
	r2_key: string;
};

type ReadStoredDocumentResult =
	| {
			status: "ok";
			bytes: Uint8Array;
			content_type: string;
			object_type: string | undefined;
	  }
	| { status: "missing" }
	| { status: "storage_unavailable" }
	| { status: "too_large"; byte_size: number; max_bytes: number };

export function documentBucketFor(
	buckets: DocumentBuckets,
	bucketName: string,
): DocumentBucket | undefined {
	return bucketName === "deal_documents"
		? buckets.DEAL_DOCUMENTS
		: buckets.POST_MEDIA;
}

const extractionExists = (status: Exclude<DealDocumentTextStatus, "none">) =>
	sql<boolean>`exists (
		select from document_extraction e
		where e.document_id = doc.id and e.deal_id = doc.deal_id and e.status = ${status}
	)`;

const dealDocumentTextStatus = sql<DealDocumentTextStatus>`case
	when ${extractionExists("produced")} then 'produced'
	when ${extractionExists("no_text")} then 'no_text'
	when ${extractionExists("unavailable")} then 'unavailable'
	when ${extractionExists("receipt_only")} then 'receipt_only'
	else 'none'
end`;

// Matches engine/deals/next-detail.ts documentsOf (all versions on the deal, newest first, tie-broken by id).
export async function queryDealDocumentFiles(
	db: Transaction<DB>,
	dealId: string,
): Promise<{ deal_id: string; rows: StoredDealDocumentRow[] } | null> {
	const deal = await db
		.selectFrom("deal")
		.select("id")
		.where("id", "=", dealId)
		.executeTakeFirst();
	if (!deal) return null;
	const rows = await db
		.selectFrom("document as doc")
		.select((eb) => [
			"doc.id",
			eb.ref("doc.deal_id").$notNull().as("deal_id"),
			"doc.name as filename",
			"doc.kind as document_kind",
			"doc.content_type",
			sql<number | null>`doc.bytes::float8`.as("byte_size"),
			"doc.version",
			"doc.supersedes_id",
			isoMillis(eb.ref("doc.created_at")).as("uploaded_at"),
			dealDocumentTextStatus.as("text_status"),
			eb
				.selectFrom("document_extraction as e")
				.select("e.id")
				.whereRef("e.document_id", "=", "doc.id")
				.whereRef("e.deal_id", "=", "doc.deal_id")
				.where("e.status", "=", "produced")
				.orderBy("e.extracted_at", "desc")
				.orderBy("e.id", "desc")
				.limit(1)
				.as("extraction_id"),
			"doc.r2_bucket",
			"doc.r2_key",
		])
		.where("doc.deal_id", "=", deal.id)
		.orderBy("doc.created_at", "desc")
		.orderBy("doc.id")
		.execute();
	return { deal_id: deal.id, rows };
}

export async function attachOriginalFileAvailability(
	rows: readonly StoredDealDocumentRow[],
	buckets: DocumentBuckets,
): Promise<DealDocumentFileSummary[]> {
	const uniqueTargets = new Map<
		string,
		{ r2_bucket: string; r2_key: string }
	>();
	for (const row of rows) {
		const cacheKey = `${row.r2_bucket}\0${row.r2_key}`;
		if (!uniqueTargets.has(cacheKey)) {
			uniqueTargets.set(cacheKey, {
				r2_bucket: row.r2_bucket,
				r2_key: row.r2_key,
			});
		}
	}
	const exists = new Map<string, boolean>();
	const entries = [...uniqueTargets.entries()];
	for (let offset = 0; offset < entries.length; offset += HEAD_BATCH_SIZE) {
		const batch = entries.slice(offset, offset + HEAD_BATCH_SIZE);
		await Promise.all(
			batch.map(async ([cacheKey, target]) => {
				const bucket = documentBucketFor(buckets, target.r2_bucket);
				if (typeof bucket?.head !== "function") {
					exists.set(cacheKey, false);
					return;
				}
				const object = await bucket.head(target.r2_key);
				exists.set(cacheKey, object !== null);
			}),
		);
	}
	return rows.map(({ r2_bucket, r2_key, ...summary }) => ({
		...summary,
		has_original_file: exists.get(`${r2_bucket}\0${r2_key}`) ?? false,
	}));
}

export async function queryAuthorizedDocument(
	db: Transaction<DB>,
	id: string,
	options: {
		partner?: string | undefined;
		dealId?: string | undefined;
		asJob?: boolean;
	} = {},
): Promise<AuthorizedDocumentRecord | null> {
	const { partner, dealId, asJob = false } = options;
	let query = db
		.selectFrom("document as doc")
		.leftJoin("lead_document as filed", "filed.document_id", "doc.id")
		.select([
			"doc.id",
			"doc.deal_id",
			"doc.name",
			"doc.kind",
			"doc.content_type",
			sql<number | null>`doc.bytes::float8`.as("byte_size"),
			"doc.version",
			"doc.sha256",
			"doc.r2_bucket",
			"doc.r2_key",
		])
		.where("doc.id", "=", id);
	if (dealId !== undefined) query = query.where("doc.deal_id", "=", dealId);
	const document = await query
		.where((eb) =>
			eb.or([
				eb("filed.document_id", "is", null),
				eb.exists(
					eb
						.selectFrom("party_role as r")
						.select("r.party_id")
						.whereRef("r.party_id", "=", "filed.lead_id")
						.where(searchableLead),
				),
				...(asJob || partner === undefined
					? []
					: [
							sql<boolean>`exists (
								select from deal_party client join deal d on d.id = client.deal_id
								where client.role in ('client', 'client_contact') and doc.created_at < d.created_at
									and (client.party_id = filed.lead_id or exists (
										select from party_role r where r.role = 'lead' and r.party_id = filed.lead_id
											and r.lead_client_id = client.party_id
									))
							)`,
						]),
			]),
		)
		.$if(asJob || partner !== undefined, (query) =>
			query.where(sql<boolean>`(
				doc.deal_id is not null or filed.document_id is not null
				or exists (select from party_document pd where pd.document_id = doc.id)
				or not exists (select from email_document ed where ed.document_id = doc.id)
				or exists (select from email_document ed where ed.document_id = doc.id
					and ${sourceInMailbox(sql.ref("ed.email_activity_id"), ACTING_USER, { requireMailbox: true })})
			)`),
		)
		.executeTakeFirst();
	return document ?? null;
}

export async function readStoredDocumentBytes(
	buckets: DocumentBuckets,
	document: Pick<
		AuthorizedDocumentRecord,
		"r2_bucket" | "r2_key" | "content_type" | "byte_size"
	>,
	maxBytes = MAX_INLINE_DOCUMENT_BYTES,
): Promise<ReadStoredDocumentResult> {
	const bucket = documentBucketFor(buckets, document.r2_bucket);
	if (!bucket) return { status: "storage_unavailable" };
	if (document.byte_size !== null && document.byte_size > maxBytes) {
		return {
			status: "too_large",
			byte_size: document.byte_size,
			max_bytes: maxBytes,
		};
	}
	const object = await bucket.get(document.r2_key);
	if (!object) return { status: "missing" };
	const reader = object.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				return {
					status: "too_large",
					byte_size: Math.max(document.byte_size ?? 0, total),
					max_bytes: maxBytes,
				};
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return {
		status: "ok",
		bytes,
		content_type:
			document.content_type ??
			object.httpMetadata?.contentType ??
			"application/octet-stream",
		object_type: object.httpMetadata?.contentType,
	};
}
