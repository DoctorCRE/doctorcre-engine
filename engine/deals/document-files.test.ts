import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextTransaction, setNextReadViewer } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import {
	attachOriginalFileAvailability,
	type DocumentBucket,
	MAX_INLINE_DOCUMENT_BYTES,
	queryAuthorizedDocument,
	queryDealDocumentFiles,
	readStoredDocumentBytes,
} from "./document-files.ts";
import { readNextDealDetail } from "./next-detail.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const partnerA = id(1);
const partnerB = id(2);
const dealA = id(10);
const dealB = id(11);
const leadParty = id(12);

const docV1 = id(20);
const docV2 = id(21);
const docScanPng = id(22);
const docUnavailable = id(23);
const docReceipt = id(24);
const docMissingR2 = id(25);
const docOversized = id(26);
const docOtherDeal = id(27);
const docPrivateMail = id(28);
const docLeadOnly = id(29);

const extV1Earlier = id(30);
const extV1Latest = id(31);
const extV1FailedLater = id(32);

const pdfV1Bytes = new TextEncoder().encode("%PDF-1.7\nVersion one\n%%EOF");
const pdfV2Bytes = new TextEncoder().encode("%PDF-1.7\nVersion two\n%%EOF");
const pngBytes = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
	0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const sha = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

const objects = new Map<
	string,
	{ data: Uint8Array; httpMetadata: { contentType: string } }
>();
let getCalls = 0;

const bucket: DocumentBucket = {
	async head(key: string) {
		const entry = objects.get(key);
		return entry
			? { size: entry.data.byteLength, httpMetadata: entry.httpMetadata }
			: null;
	},
	async get(key: string) {
		getCalls++;
		const entry = objects.get(key);
		return entry
			? {
					body: new Blob([entry.data]).stream(),
					httpMetadata: entry.httpMetadata,
				}
			: null;
	},
};

before(async () => {
	await setup();
	objects.set(`sha256/${sha(pdfV1Bytes)}`, {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set(`sha256/${sha(pdfV2Bytes)}`, {
		data: pdfV2Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set(`sha256/${sha(pngBytes)}`, {
		data: pngBytes,
		httpMetadata: { contentType: "image/png" },
	});
	objects.set("example/unavailable", {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set("example/receipt", {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set("example/other-deal", {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set("example/private-mail", {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});
	objects.set("example/oversized", {
		data: pdfV1Bytes,
		httpMetadata: { contentType: "application/pdf" },
	});

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'qualified', 'Qualified');
		insert into party (id, kind, name, how_found) values
			('${partnerA}', 'person', 'Alex Example', null),
			('${partnerB}', 'person', 'Casey Example', null),
			('${leadParty}', 'person', 'Example Lead', 'referral');
		insert into app_user (id, slug, is_account_partner) values
			('${partnerA}', 'alex', true),
			('${partnerB}', 'casey', true);
		insert into party_role (party_id, role, stage) values ('${leadParty}', 'lead', 'qualified');
		insert into deal (id, name, owner_user_id) values
			('${dealA}', 'Example Cedar Lease', '${partnerA}'),
			('${dealB}', 'Example Birch Lease', '${partnerB}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealA}', '2026-01-01', 'research'),
			('${dealB}', '2026-01-01', 'research');
		insert into document_kind (slug, label) values
			('loi', 'LOI'), ('floor_plan', 'Floor plan'), ('other', 'Other');

		insert into document (id, deal_id, name, kind, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at) values
			('${docV1}', '${dealA}', 'Example LOI.pdf', 'loi', 'deal_documents', 'sha256/${sha(pdfV1Bytes)}', 'application/pdf', '${sha(pdfV1Bytes)}', ${pdfV1Bytes.byteLength}, 1, null, '2026-02-01T10:00:00Z'),
			('${docV2}', '${dealA}', 'Example LOI v2.pdf', 'loi', 'deal_documents', 'sha256/${sha(pdfV2Bytes)}', 'application/pdf', '${sha(pdfV2Bytes)}', ${pdfV2Bytes.byteLength}, 2, '${docV1}', '2026-02-02T10:00:00Z'),
			('${docScanPng}', '${dealA}', 'Example floor plan.png', 'floor_plan', 'deal_documents', 'sha256/${sha(pngBytes)}', 'image/png', '${sha(pngBytes)}', ${pngBytes.byteLength}, 1, null, '2026-02-03T10:00:00Z'),
			('${docUnavailable}', '${dealA}', 'Corrupt scan.pdf', 'other', 'deal_documents', 'example/unavailable', 'application/pdf', '${"c".repeat(64)}', 100, 1, null, '2026-02-04T10:00:00Z'),
			('${docReceipt}', '${dealA}', 'Legacy summary.pdf', 'other', 'deal_documents', 'example/receipt', 'application/pdf', '${"d".repeat(64)}', 120, 1, null, '2026-02-05T10:00:00Z'),
			('${docMissingR2}', '${dealA}', 'Missing bytes.pdf', 'other', 'deal_documents', 'example/missing-in-r2', 'application/pdf', '${"e".repeat(64)}', 140, 1, null, '2026-02-06T10:00:00Z'),
			('${docOversized}', '${dealA}', 'Huge survey.pdf', 'other', 'deal_documents', 'example/oversized', 'application/pdf', '${"f".repeat(64)}', ${MAX_INLINE_DOCUMENT_BYTES + 1}, 1, null, '2026-02-07T10:00:00Z'),
			('${docOtherDeal}', '${dealB}', 'Other deal plan.pdf', 'other', 'deal_documents', 'example/other-deal', 'application/pdf', '${sha(pdfV1Bytes)}', ${pdfV1Bytes.byteLength}, 1, null, '2026-02-08T10:00:00Z');

		insert into activity (id, kind, happened_at) values ('${id(40)}', 'email', '2026-02-08T10:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(40)}', '<private@example.test>', 'sender@example.test', 'Private mail', 'Private body');
		insert into email_mailbox (activity_id, user_id) values ('${id(40)}', '${partnerB}');
		insert into activity_about (activity_id, party_id) values ('${id(40)}', '${partnerB}');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${docPrivateMail}', 'Private attachment.pdf', 'deal_documents', 'example/private-mail', 'application/pdf', '${sha(pdfV1Bytes)}', ${pdfV1Bytes.byteLength}),
			('${docLeadOnly}', 'Lead file.pdf', 'deal_documents', 'example/lead-only', 'application/pdf', '${sha(pdfV1Bytes)}', ${pdfV1Bytes.byteLength});
		insert into email_document (email_activity_id, document_id) values ('${id(40)}', '${docPrivateMail}');
		insert into lead_document (document_id, lead_id, kind) values ('${docLeadOnly}', '${leadParty}', 'other');

		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages, receipt)
		values
			('${extV1Earlier}', '${docV1}', '${dealA}', '2026-02-01T11:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Old page'], null),
			('${extV1Latest}', '${docV1}', '${dealA}', '2026-02-01T12:00:00Z', 'text_layer', 'v2', 'page-text.v1', 'produced', array['Latest page'], null),
			('${extV1FailedLater}', '${docV1}', '${dealA}', '2026-02-01T13:00:00Z', 'text_layer', 'v3', 'page-text.v1', 'unavailable', '{}', null),
			('${randomUUID()}', '${docScanPng}', '${dealA}', '2026-02-03T11:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'no_text', array['  '], null),
			('${randomUUID()}', '${docUnavailable}', '${dealA}', '2026-02-04T11:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'unavailable', '{}', null),
			('${randomUUID()}', '${docReceipt}', '${dealA}', '2026-02-05T11:00:00Z', 'legacy_fact_receipt', 'v1', 'fact-receipt.v1', 'receipt_only', '{}', '{"note":"Synthetic"}');
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("listDealDocumentFiles matches App Documents tab parity, text status, and R2 availability", async () => {
	const [appDetail, listed] = await nextTransaction(
		readerUrl,
		"read",
		async (tx) => {
			await setNextReadViewer(tx, partnerA);
			return Promise.all([
				readNextDealDetail(tx, dealA, partnerA),
				queryDealDocumentFiles(tx, dealA),
			]);
		},
	);
	assert.ok(!("error" in appDetail));
	assert.ok(listed);
	const documents = await attachOriginalFileAvailability(listed.rows, {
		DEAL_DOCUMENTS: bucket,
	});
	assert.deepEqual(
		documents.map(({ id }) => id),
		appDetail.documents.map(({ id }) => id),
	);
	assert.deepEqual(
		documents.map(
			({
				id,
				filename,
				document_kind,
				content_type,
				byte_size,
				version,
				supersedes_id,
				text_status,
				extraction_id,
				has_original_file,
			}) => ({
				id,
				filename,
				document_kind,
				content_type,
				byte_size,
				version,
				supersedes_id,
				text_status,
				extraction_id,
				has_original_file,
			}),
		),
		[
			{
				id: docOversized,
				filename: "Huge survey.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: MAX_INLINE_DOCUMENT_BYTES + 1,
				version: 1,
				supersedes_id: null,
				text_status: "none",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docMissingR2,
				filename: "Missing bytes.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: 140,
				version: 1,
				supersedes_id: null,
				text_status: "none",
				extraction_id: null,
				has_original_file: false,
			},
			{
				id: docReceipt,
				filename: "Legacy summary.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: 120,
				version: 1,
				supersedes_id: null,
				text_status: "receipt_only",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docUnavailable,
				filename: "Corrupt scan.pdf",
				document_kind: "other",
				content_type: "application/pdf",
				byte_size: 100,
				version: 1,
				supersedes_id: null,
				text_status: "unavailable",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docScanPng,
				filename: "Example floor plan.png",
				document_kind: "floor_plan",
				content_type: "image/png",
				byte_size: pngBytes.byteLength,
				version: 1,
				supersedes_id: null,
				text_status: "no_text",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docV2,
				filename: "Example LOI v2.pdf",
				document_kind: "loi",
				content_type: "application/pdf",
				byte_size: pdfV2Bytes.byteLength,
				version: 2,
				supersedes_id: docV1,
				text_status: "none",
				extraction_id: null,
				has_original_file: true,
			},
			{
				id: docV1,
				filename: "Example LOI.pdf",
				document_kind: "loi",
				content_type: "application/pdf",
				byte_size: pdfV1Bytes.byteLength,
				version: 1,
				supersedes_id: null,
				text_status: "produced",
				extraction_id: extV1Latest,
				has_original_file: true,
			},
		],
	);
	assert.equal(
		await nextTransaction(readerUrl, "read", (tx) =>
			queryDealDocumentFiles(tx, randomUUID()),
		),
		null,
	);
});

test("queryAuthorizedDocument and readStoredDocumentBytes enforce deal scope, mailbox privacy, missing objects, and size limits", async () => {
	const readDoc = (viewer: string, documentId: string, dealId?: string) =>
		nextTransaction(readerUrl, "read", async (tx) => {
			await setNextReadViewer(tx, viewer);
			return queryAuthorizedDocument(tx, documentId, {
				partner: viewer,
				dealId,
			});
		});

	const v2 = await readDoc(partnerA, docV2, dealA);
	assert.ok(v2);
	const v2Read = await readStoredDocumentBytes({ DEAL_DOCUMENTS: bucket }, v2);
	assert.equal(v2Read.status, "ok");
	assert.equal(v2Read.content_type, "application/pdf");
	assert.deepEqual(v2Read.bytes, pdfV2Bytes);

	const scan = await readDoc(partnerB, docScanPng, dealA);
	assert.ok(scan);
	const scanRead = await readStoredDocumentBytes(
		{ DEAL_DOCUMENTS: bucket },
		scan,
	);
	assert.equal(scanRead.status, "ok");
	assert.equal(scanRead.content_type, "image/png");
	assert.deepEqual(scanRead.bytes, pngBytes);

	// Cross-deal, private other-partner mailbox, and lead-only refusals.
	assert.equal(await readDoc(partnerA, docOtherDeal, dealA), null);
	assert.equal(await readDoc(partnerA, docPrivateMail, dealA), null);
	assert.equal(await readDoc(partnerA, docPrivateMail), null);
	assert.ok(await readDoc(partnerB, docPrivateMail));
	assert.equal(await readDoc(partnerA, docLeadOnly, dealA), null);

	// Missing R2 object and missing bucket refusals.
	const missing = await readDoc(partnerA, docMissingR2, dealA);
	assert.ok(missing);
	assert.deepEqual(
		await readStoredDocumentBytes({ DEAL_DOCUMENTS: bucket }, missing),
		{ status: "missing" },
	);
	assert.deepEqual(await readStoredDocumentBytes({}, missing), {
		status: "storage_unavailable",
	});

	// Oversized DB byte_size refuses before touching R2.
	const oversized = await readDoc(partnerA, docOversized, dealA);
	assert.ok(oversized);
	const getsBefore = getCalls;
	assert.deepEqual(
		await readStoredDocumentBytes({ DEAL_DOCUMENTS: bucket }, oversized),
		{
			status: "too_large",
			byte_size: MAX_INLINE_DOCUMENT_BYTES + 1,
			max_bytes: MAX_INLINE_DOCUMENT_BYTES,
		},
	);
	assert.equal(getCalls, getsBefore);

	// Oversized R2 stream (even when DB byte_size is smaller) cancels and refuses.
	let cancelled = false;
	const streamBucket: DocumentBucket = {
		async get() {
			return {
				httpMetadata: { contentType: "application/pdf" },
				body: new ReadableStream<Uint8Array>({
					pull(controller) {
						controller.enqueue(new Uint8Array(64));
					},
					cancel() {
						cancelled = true;
					},
				}),
			};
		},
	};
	const streamLimit = await readStoredDocumentBytes(
		{ DEAL_DOCUMENTS: streamBucket },
		v2,
		50,
	);
	assert.equal(streamLimit.status, "too_large");
	assert.equal(streamLimit.max_bytes, 50);
	assert.equal(cancelled, true);
});
