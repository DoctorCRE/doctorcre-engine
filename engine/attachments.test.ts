import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, type TestContext, test } from "node:test";
import { URL } from "node:url";
import { Hono } from "hono";
import type { DocumentConverter } from "./deals/document-reading.ts";
import { docRoutes } from "./doc.ts";
import { stageSkillResult } from "./doc-skill-results.ts";
import { openXmlPackage, packOpenXml } from "./doc-workbook.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

Object.assign(globalThis, {
	FixedLengthStream: class extends TransformStream {
		constructor(_length: number) {
			super();
		}
	},
});

const { db, setup, cleanup, request, writerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const json = async (response: Response): Promise<Record<string, unknown>> => {
	const body: Record<string, unknown> = await response.json();
	return body;
};
const files = new Map<
	string,
	{ data: Uint8Array; httpMetadata: { contentType: string } }
>();
let heads = 0;
const bucket = {
	async head(key: string) {
		heads++;
		const file = files.get(key);
		return file
			? { size: file.data.length, httpMetadata: file.httpMetadata }
			: null;
	},
	async get(key: string) {
		const file = files.get(key);
		return file
			? {
					body: new Blob([file.data]).stream(),
					httpMetadata: file.httpMetadata,
				}
			: null;
	},
	async put(
		key: string,
		stream: ReadableStream<Uint8Array>,
		options: { httpMetadata: { contentType: string }; sha256: string },
	) {
		if (files.has(key)) return null;
		const data = new Uint8Array(await new Response(stream).arrayBuffer());
		if (createHash("sha256").update(data).digest("hex") !== options.sha256)
			throw new Error("R2 put failed: (10037) checksum mismatch");
		files.set(key, { data, httpMetadata: options.httpMetadata });
		return {};
	},
	async delete(key: string) {
		files.delete(key);
	},
};
const caller = { job: "mail_capture", for_user: "alex" };
const pdf = new TextEncoder().encode("%PDF-1.7\nExample file\n%%EOF");
const hash = createHash("sha256").update(pdf).digest("hex");
const bindings = { DEAL_DOCUMENTS: bucket, POST_MEDIA: bucket };
const tie = (args: object = {}, storage = bucket) =>
	request(
		caller,
		"attachments",
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				sha256: hash,
				name: "Example's plan.pdf",
				message_id: "Example@example.test",
				deal_id: id(2),
				kind: "other",
				...args,
			}),
		},
		{ ...bindings, DEAL_DOCUMENTS: storage },
	);
const upload = (
	args: {
		data?: Uint8Array;
		hash?: string;
		length?: string;
		user?: boolean;
	} = {},
) =>
	request(
		args.user ? { user: "alex" } : caller,
		`files/${args.hash ?? hash}`,
		{
			method: "PUT",
			headers:
				args.length === "missing"
					? {}
					: {
							"Content-Length":
								args.length ?? String((args.data ?? pdf).length),
						},
			body: args.data ?? pdf,
		},
		bindings,
	);

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
	insert into party (id, kind, name) values ('${id(1)}', 'person', 'Alex Example'), ('${id(6)}', 'person', 'Casey Example');
	insert into app_user (id, slug) values ('${id(1)}', 'alex'), ('${id(6)}', 'casey');
	insert into deal (id, name, owner_user_id) values ('${id(2)}', 'Example Deal', '${id(6)}'), ('${id(3)}', 'Another Deal', '${id(1)}');
	insert into document_kind values ('other', 'Other'), ('lease', 'Lease');
	insert into activity (id, kind, happened_at) values ('${id(4)}', 'email', now()), ('${id(5)}', 'email', now());
	insert into email (activity_id, message_id, sender, subject, body) values ('${id(4)}', 'Example@example.test', 'sender@example.test', 'Example', 'Example body'), ('${id(5)}', 'Second@example.test', 'sender@example.test', 'Second', 'Second body');
	insert into activity_about (activity_id, deal_id) values ('${id(4)}', '${id(2)}'), ('${id(5)}', '${id(2)}'); commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const fileToDeal = (
	sha256: string,
	args: object = {},
	deal = id(2),
	storage = bucket,
) =>
	request(
		{ user: "alex" },
		`deals/${deal}/documents`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				sha256,
				name: "Example lease.pdf",
				kind: "lease",
				...args,
			}),
		},
		{ DEAL_DOCUMENTS: storage },
	);

async function uploadDealFile(t: TestContext, label: string) {
	const data = new TextEncoder().encode(`%PDF-1.7\n${label}\n%%EOF`);
	const sha256 = createHash("sha256").update(data).digest("hex");
	assert.equal((await upload({ data, hash: sha256, user: true })).status, 201);
	t.after(() => {
		files.delete(`sha256/${sha256}`);
	});
	return sha256;
}

async function assertRefusal(response: Response, error: string, status = 409) {
	const answer = await json(response);
	assert.deepEqual([response.status, answer.error], [status, error]);
	return answer;
}

test("attachment routes look up uploads before opening a transaction and replay receipts if storage is missing", async (t) => {
	const writer = new URL(writerUrl).username;
	const openTransactions: number[] = [];
	const storage = {
		...bucket,
		async head(key: string) {
			const {
				rows: [row],
			} = await db.query<{ count: number }>(
				`select count(*)::int as count from pg_stat_activity
				where datname = current_database() and usename = $1 and xact_start is not null`,
				[writer],
			);
			assert.ok(row);
			openTransactions.push(row.count);
			return bucket.head(key);
		},
	};
	for (const [label, file] of [
		[
			"signed-in deal filing",
			(sha256: string, args: object) =>
				fileToDeal(sha256, args, id(2), storage),
		],
		[
			"job attachment",
			(sha256: string, args: object) => tie({ sha256, ...args }, storage),
		],
	] as const) {
		await t.test(label, async (t) => {
			const sha256 = await uploadDealFile(t, label);
			const args = { idempotency_key: randomUUID() };
			const first = await file(sha256, args);
			assert.equal(first.status, 201);
			assert.deepEqual(openTransactions.splice(0), [0]);
			const receipt = await json(first);
			files.delete(`sha256/${sha256}`);
			assert.deepEqual(await json(await file(sha256, args)), {
				...receipt,
				replayed: true,
			});
			await assertRefusal(
				await file("f".repeat(64), { idempotency_key: randomUUID() }),
				"file_not_uploaded",
			);
			assert.ok(openTransactions.splice(0).every((count) => count === 0));
		});
	}
});

test("mail attachments wait for one accepted deal and then file once in their mailbox", async () => {
	const activity = randomUUID();
	const message_id = "waiting-attachment@example.test";
	const data = new TextEncoder().encode("%PDF-1.7\nMailbox attachment");
	const sha256 = createHash("sha256").update(data).digest("hex");
	const key = `sha256/${sha256}`;
	const args = {
		message_id,
		sha256,
		bytes: data.length,
		attachment_key: "example-attachment",
		idempotency_key: randomUUID(),
		kind: "other",
		name: "Example.pdf",
	};
	const post = (body: Partial<typeof args> = {}, for_user = "alex") =>
		request(
			{ ...caller, for_user },
			"attachments",
			{
				method: "POST",
				body: JSON.stringify({ ...args, ...body }),
			},
			bindings,
		);
	const saved = async () =>
		(
			await db.query(
				`select
			(select count(*)::int from document where sha256 = $1) as documents,
			(select count(*)::int from email_document where email_activity_id = $2) as links,
			(select count(*)::int from save_receipt where idempotency_key = $3) as receipts`,
				[sha256, activity, args.idempotency_key],
			)
		).rows;
	await db.query("begin");
	await db.query("set local engine.job = 'old_system'");
	await db.query(
		"insert into activity (id, kind, happened_at) values ($1, 'email', now())",
		[activity],
	);
	await db.query(
		"insert into email (activity_id, message_id, sender, subject, body) values ($1, $2, 'sender@example.test', 'Example', 'Example body')",
		[activity, message_id],
	);
	await db.query(
		"insert into activity_about (activity_id, party_id) values ($1, $2)",
		[activity, id(6)],
	);
	await db.query(
		"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
		[activity, id(1)],
	);
	await db.query("commit");
	await assertRefusal(await post({}, "casey"), "email_not_stored");
	const waiting = await post();
	assert.deepEqual(
		[waiting.status, await json(waiting)],
		[202, { status: "waiting_for_link" }],
	);
	assert.deepEqual(await saved(), [{ documents: 0, links: 0, receipts: 0 }]);
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [id(1)]);
	await db.query(
		"insert into activity_about (activity_id, deal_id) values ($1, $2), ($1, $3)",
		[activity, id(2), id(3)],
	);
	await db.query("commit");
	const ambiguous = await post();
	assert.deepEqual(
		[ambiguous.status, await json(ambiguous)],
		[202, { status: "waiting_for_link" }],
	);
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [id(1)]);
	await db.query(
		"delete from activity_about where activity_id = $1 and deal_id = $2",
		[activity, id(3)],
	);
	await db.query("commit");
	await assertRefusal(await post(), "file_not_uploaded");
	try {
		const pdfType = { contentType: "application/pdf" };
		const altered = data.slice();
		altered[altered.length - 1] = 65;
		for (const object of [
			{ data: altered, httpMetadata: pdfType },
			{ data: data.slice(0, -1), httpMetadata: pdfType },
			{ data, httpMetadata: { contentType: "text/plain" } },
		]) {
			files.set(key, object);
			await assertRefusal(await post(), "object_mismatch", 422);
			assert.deepEqual(await saved(), [
				{ documents: 0, links: 0, receipts: 0 },
			]);
		}
		files.delete(key);
		assert.equal((await upload({ data, hash: sha256 })).status, 201);
		const filed = await post();
		const result = await json(filed);
		assert.equal(filed.status, 201);
		const linked = await db.query(
			"select document_id from email_document where email_activity_id = $1",
			[activity],
		);
		assert.equal(linked.rowCount, 1);
		assert.deepEqual(result, {
			status: "filed",
			deal_id: id(2),
			document_id: linked.rows[0].document_id,
			existing: false,
		});
		const replay = await post();
		assert.deepEqual([replay.status, await json(replay)], [201, result]);
		await assertRefusal(await post({}, "casey"), "email_not_stored");
		await db.query("begin");
		await db.query("set local engine.job = 'old_system'");
		await db.query(
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[activity, id(6)],
		);
		await db.query("commit");
		const reuse = await post({ idempotency_key: randomUUID() }, "casey");
		assert.deepEqual(
			[reuse.status, await json(reuse)],
			[201, { ...result, existing: true }],
		);
		assert.deepEqual(await saved(), [{ documents: 1, links: 1, receipts: 1 }]);
	} finally {
		files.delete(key);
	}
});

test("a signed-in partner files an upload and sees both versions on the deal", async (t) => {
	const sha256 = await uploadDealFile(t, "Original lease");
	const first = await fileToDeal(sha256);
	assert.equal(first.status, 201);
	const { document_id } = await json(first);
	const replacement = await uploadDealFile(t, "Replacement lease");
	const args = { supersedes_id: document_id, idempotency_key: randomUUID() };
	const response = await fileToDeal(replacement, args);
	assert.equal(response.status, 201);
	const filed = await json(response);
	assert.equal(typeof filed.filed_at, "string");
	assert.deepEqual(filed, {
		document_id: filed.document_id,
		deal_id: id(2),
		name: "Example lease.pdf",
		kind: "lease",
		sha256: replacement,
		supersedes_id: document_id,
		filed_at: filed.filed_at,
		filed_by: "alex",
	});
	for (const [retry, expected] of [
		[args, { ...filed, replayed: true }],
		[{ supersedes_id: document_id }, filed],
	] as const) {
		const result = await fileToDeal(replacement, retry);
		assert.equal(result.status, 200);
		assert.deepEqual(await json(result), expected);
	}
	await assertRefusal(
		await fileToDeal(replacement, { ...args, name: "Changed.pdf" }),
		"key_reuse",
	);
	await assertRefusal(
		await fileToDeal("1".repeat(64), { supersedes_id: document_id }),
		"predecessor_replaced",
	);

	for (const user of ["alex", "casey"]) {
		const detail = await request({ user }, `deals/${id(2)}`, {}, {});
		assert.equal(detail.status, 200);
		assert.partialDeepStrictEqual(await json(detail), {
			documents: [
				{
					id: filed.document_id,
					version: 2,
					actor: "alex",
					prepared_at: filed.filed_at,
				},
				{ id: document_id, version: 1, actor: "alex" },
			],
		});
	}
});

test("a skill chat files once on its exact record and leaves the file in Documents", async (t) => {
	const lead = id(70);
	const dealChat = id(71);
	const leadChat = id(72);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${lead}', 'person', 'Example Lead', 'referral'),
			('${id(73)}', 'person', 'Example Partner', null), ('${id(74)}', 'person', 'Other Example Partner', null);
		insert into app_user (id, slug, is_account_partner) values ('${id(73)}', 'joe', true), ('${id(74)}', 'dell', true);
		insert into role values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into doc_conversation (id, owner_user_id) values ('${dealChat}', '${id(73)}'), ('${leadChat}', '${id(73)}');
		insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, lead_id) values
			('${dealChat}', '${id(73)}', 'compare_lois', '${id(2)}', null),
			('${leadChat}', '${id(73)}', 'lead_outreach', null, '${lead}');
		commit;`);
	const sha256 = await uploadDealFile(t, "A file for a Doc skill");
	const name = "Sample skill file.pdf";
	for (const [record, conversation, wrong] of [
		["deals", dealChat, leadChat],
		["leads", leadChat, dealChat],
	] as const) {
		const target = record === "deals" ? id(2) : lead;
		const file = (
			conversation_id: string,
			user = "joe",
			changes: object = {},
		) =>
			request(
				{ user },
				`${record}/${target}/documents`,
				{
					method: "POST",
					body: JSON.stringify({
						idempotency_key: key,
						sha256,
						name,
						kind: "other",
						conversation_id,
						...changes,
					}),
				},
				bindings,
			);
		const key = randomUUID();
		await assertRefusal(await file(wrong), "not_found", 404);
		await assertRefusal(await file(conversation, "dell"), "not_found", 404);
		const first = await file(conversation);
		assert.equal(first.status, 201);
		const receipt = await json(first);
		assert.partialDeepStrictEqual(receipt, {
			name,
			sha256,
			kind: "other",
			supersedes_id: null,
			filed_by: "joe",
		});
		const replay = await file(conversation);
		assert.equal(replay.status, 200);
		assert.deepEqual(await json(replay), { ...receipt, replayed: true });

		assert.equal(typeof receipt.document_id, "string");
		const download = await request(
			{ user: "dell" },
			`documents/${receipt.document_id}`,
			{},
			bindings,
		);
		assert.equal(download.status, 200);
		assert.match(await download.text(), /A file for a Doc skill/);

		const expected = [{ id: receipt.document_id, version: 1 }];
		if (record === "leads") {
			const newHash = await uploadDealFile(t, "A revised lead file");
			const replacement = await file(conversation, "joe", {
				idempotency_key: randomUUID(),
				sha256: newHash,
				supersedes_id: receipt.document_id,
			});
			assert.equal(replacement.status, 201);
			const revised = await json(replacement);
			assert.partialDeepStrictEqual(revised, {
				lead_id: lead,
				supersedes_id: receipt.document_id,
			});
			expected.unshift({ id: revised.document_id, version: 2 });
		}

		// Removing the App chip is local to the composer. The record still serves the same file.
		const detail = await request(
			{ user: "dell" },
			record === "deals"
				? `deals/${target}`
				: `leads?workspace=leads&lead_id=${target}`,
			{},
			{},
		);
		assert.equal(detail.status, 200);
		const body = await json(detail);
		const recordDetail = record === "deals" ? body : body.detail;
		assert.ok(
			recordDetail &&
				typeof recordDetail === "object" &&
				"documents" in recordDetail,
		);
		const documents: unknown = recordDetail.documents;
		assert.ok(Array.isArray(documents));
		assert.deepEqual(
			documents
				.filter((doc) => doc.name === name)
				.map(({ id, version }) => ({ id, version })),
			expected,
		);
	}
	const { rows } = await db.query(
		"select count(*)::int as count from document where sha256 = $1",
		[sha256],
	);
	assert.deepEqual(rows, [{ count: 2 }]);
});

test("signed-in filing checks the existing hash before checking replacement lineage", async (t) => {
	const sha256 = await uploadDealFile(t, "Shared lease");
	const first = await json(await fileToDeal(sha256, {}, id(3)));
	const crossed = await fileToDeal(sha256, {}, id(2));
	assert.equal(crossed.status, 201);
	const { document_id } = await json(crossed);
	assert.notEqual(document_id, first.document_id);
	const alternative = await uploadDealFile(t, "Another lease");
	const other = await json(
		await fileToDeal(alternative, { kind: "other" }, id(3)),
	);
	const missing = "1".repeat(64);
	for (const [deal, hash, args, status, error] of [
		[id(3), sha256, { supersedes_id: id(99) }, 409, "already_filed"],
		[id(3), sha256, { kind: "other" }, 409, "already_filed"],
		[id(3), sha256, { name: "Other.pdf" }, 409, "already_filed"],
		[id(99), sha256, {}, 404, "not_found"],
		[id(3), missing, {}, 409, "file_not_uploaded"],
		[id(3), missing, { supersedes_id: id(99) }, 409, "predecessor_not_found"],
		[
			id(3),
			missing,
			{ supersedes_id: document_id },
			409,
			"predecessor_not_found",
		],
		[
			id(3),
			missing,
			{ supersedes_id: other.document_id },
			409,
			"predecessor_kind_differs",
		],
		[id(3), missing, { kind: "unknown" }, 400, "invalid_field_value"],
		[id(3), missing, { name: " " }, 400, "invalid_field_value"],
		[id(3), "invalid", {}, 400, "invalid_field_value"],
	] as const) {
		const answer = await assertRefusal(
			await fileToDeal(hash, args, deal),
			error,
			status,
		);
		if (error === "already_filed")
			assert.equal(answer.document_id, first.document_id);
	}
	const job = await request(
		caller,
		`deals/${id(3)}/documents`,
		{ method: "POST", body: "{}" },
		bindings,
	);
	assert.equal(job.status, 404);
});

test("copied filings keep a shared first match and accept uppercase predecessor IDs", async (t) => {
	const deal = id(8);
	const sha256 = "a".repeat(64);
	const earliest = "a0000000-0000-4000-8000-000000000001";
	const tied = "b0000000-0000-4000-8000-000000000001";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Imported Example Deal', '${id(1)}');
		insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at) values
		('${id(7)}', '${deal}', 'Example lease.pdf', 'deal_documents', 'legacy/later', 'application/pdf', '${sha256}', 15, 'lease', '2026-01-02'),
		('${tied}', '${deal}', 'Example lease.pdf', 'deal_documents', 'legacy/tied', 'application/pdf', '${sha256}', 15, 'lease', '2026-01-01'),
		('${earliest}', '${deal}', 'Example lease.pdf', 'deal_documents', 'legacy/first', 'application/pdf', '${sha256}', 15, 'lease', '2026-01-01');
		commit;`);
	await t.test(
		"both filing routes select the earliest copied row and break ties by ID",
		async () => {
			const partner = await fileToDeal(sha256, {}, deal);
			assert.equal(partner.status, 200);
			assert.equal((await json(partner)).document_id, earliest);
			const job = await tie({ sha256, deal_id: deal });
			assert.equal(job.status, 201);
			assert.deepEqual(await json(job), {
				document_id: earliest,
				existing: true,
			});
		},
	);
	await t.test(
		"a fresh key with an uppercase predecessor finds the same replacement",
		async (t) => {
			const replacement = await uploadDealFile(
				t,
				"Replacement of a copied lease",
			);
			const first = await fileToDeal(
				replacement,
				{ supersedes_id: earliest },
				deal,
			);
			assert.equal(first.status, 201);
			const retry = await fileToDeal(
				replacement,
				{ supersedes_id: earliest.toUpperCase() },
				deal,
			);
			assert.equal(retry.status, 200);
			assert.deepEqual(await json(retry), await json(first));
		},
	);
});

test("two overlapping replacements of one predecessor leave one new version", async (t) => {
	const original = await uploadDealFile(t, "Original plan");
	const first = await fileToDeal(original);
	assert.equal(first.status, 201);
	const { document_id } = await json(first);
	const candidates = [
		await uploadDealFile(t, "New plan"),
		await uploadDealFile(t, "Alternate plan"),
	];
	const { promise, resolve } = Promise.withResolvers<void>();
	let waiting = 0;
	const storage = {
		...bucket,
		async head(key: string) {
			if (++waiting === 2) resolve();
			await promise;
			return bucket.head(key);
		},
	};
	const responses = await Promise.all(
		candidates.map((sha256) =>
			fileToDeal(
				sha256,
				{ supersedes_id: document_id },
				id(2),
				storage,
			).finally(resolve),
		),
	);
	assert.equal(waiting, 2);
	assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
	const refused = responses.find((response) => response.status === 409);
	assert.ok(refused);
	await assertRefusal(refused, "predecessor_replaced");
});

test("files upload, attach and open through door 20", async (t) => {
	await t.test(
		"an upload checks type, size, length and hash before any file can be opened",
		async () => {
			for (const [args, status, error] of [
				[{ length: "missing" }, 411, "length_required"],
				[{ length: "300000001" }, 422, "too_large"],
				[
					{ data: new TextEncoder().encode("example") },
					422,
					"unsupported_file",
				],
				[{ hash: "0".repeat(64) }, 422, "sha256_mismatch"],
			] as const) {
				const response = await upload(args);
				assert.deepEqual(
					[response.status, (await json(response)).error],
					[status, error],
				);
			}
			assert.equal(files.size, 0);
			for (const marker of [
				"word/document.xml",
				"word/document2.xml",
				"xl/workbook.xml",
				"ppt/presentation.xml",
			]) {
				const data = new TextEncoder().encode(`PK\x03\x04${marker}`);
				const officeHash = createHash("sha256").update(data).digest("hex");
				const response = await upload({ data, hash: officeHash });
				assert.equal(response.status, 201);
				assert.match(
					String((await json(response)).content_type),
					/openxmlformats/,
				);
				files.delete(`sha256/${officeHash}`);
			}
			const metadata = {
				sha256: hash,
				content_type: "application/pdf",
				bytes: pdf.length,
			};
			for (const [user, status] of [
				[false, 201],
				[true, 200],
			] as const) {
				const before = heads;
				const response = await upload({ user });
				assert.deepEqual(
					[response.status, await json(response)],
					[status, metadata],
				);
				assert.equal(heads - before, 1);
			}
			assert.equal(
				(await upload({ data: new TextEncoder().encode("%PDF-different") }))
					.status,
				200,
			);
			assert.equal(files.size, 1);
			assert.equal(
				(await request({ user: "alex" }, `documents/${id(90)}`, {}, bindings))
					.status,
				404,
			);
		},
	);

	await t.test(
		"concurrent first ties with different keys return one document",
		async () => {
			const fresh = new TextEncoder().encode("%PDF-concurrent");
			const sha256 = createHash("sha256").update(fresh).digest("hex");
			assert.equal((await upload({ data: fresh, hash: sha256 })).status, 201);
			await db.query("begin; lock table document in share mode");
			const pending = [tie({ sha256 }), tie({ sha256 })];
			try {
				let waiting = 0;
				for (let attempts = 0; waiting < 2 && attempts < 1000; attempts++) {
					await db.query("select pg_stat_clear_snapshot()");
					const locks = await db.query(
						"select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and usename like 'door_%'",
					);
					waiting = locks.rows[0].n;
				}
				assert.equal(waiting, 2);
			} finally {
				await db.query("rollback");
			}
			const responses = await Promise.all(pending);
			const answers = await Promise.all(responses.map(json));
			assert.ok(responses.every((r) => r.status === 201));
			assert.equal(new Set(answers.map((a) => a.document_id)).size, 1);
			assert.equal(answers.filter((a) => a.existing === false).length, 1);
			files.delete(`sha256/${sha256}`);
		},
	);

	await t.test(
		"attachments converge by email and hash, file once, and open through both entrances",
		async () => {
			const args = { idempotency_key: randomUUID() };
			const first = await tie(args);
			const answer = await json(first);
			assert.equal(first.status, 201);
			assert.equal(answer.existing, false);
			assert.deepEqual(await json(await tie(args)), {
				...answer,
				replayed: true,
			});
			assert.equal((await tie({ ...args, name: "Changed.pdf" })).status, 409);
			const same = await Promise.all([tie(), tie()]);
			for (const response of same)
				assert.deepEqual(await json(response), { ...answer, existing: true });
			const crossed = await json(await tie({ deal_id: id(3) }));
			assert.notEqual(crossed.document_id, answer.document_id);
			const second = await json(
				await tie({ message_id: "Second@example.test" }),
			);
			assert.equal(second.document_id, answer.document_id);
			for (const email of [id(4), id(5)]) {
				const result = await db.query(
					"select activity_entry(a)->'email'->'documents' as documents from activity a where id = $1",
					[email],
				);
				assert.ok(
					result.rows[0].documents.some(
						(d: { id: string }) => d.id === answer.document_id,
					),
				);
			}
			assert.equal(
				(await request(caller, `documents/${answer.document_id}`, {})).status,
				503,
			);
			assert.equal(files.size, 1);
			for (const who of [caller, { user: "alex" }]) {
				const opened = await request(
					who,
					`documents/${answer.document_id}`,
					{},
					bindings,
				);
				assert.equal(opened.status, 200);
				assert.equal(opened.headers.get("Content-Type"), "application/pdf");
				assert.match(
					opened.headers.get("Content-Disposition") ?? "",
					/Example%27s%20plan.pdf/,
				);
				assert.deepEqual(new Uint8Array(await opened.arrayBuffer()), pdf);
			}
			const row = (
				await db.query(
					"select deal_id, changed_by_job, changed_for_user_id from document where id = $1",
					[answer.document_id],
				)
			).rows[0];
			assert.deepEqual(row, {
				deal_id: id(2),
				changed_by_job: "mail_capture",
				changed_for_user_id: id(1),
			});
			await assert.rejects(
				db.query(
					`begin; set local engine.job = 'old_system'; update document set deal_id = '${id(3)}' where id = '${answer.document_id}'`,
				),
				{ constraint: "document_filed_once" },
			);
			await db.query("rollback");
		},
	);

	await t.test(
		"ties refuse missing records, uploads and fields; only jobs reach the attachment door",
		async () => {
			for (const [args, status, error] of [
				[{ message_id: "Missing@example.test" }, 409, "email_not_stored"],
				[{ sha256: "1".repeat(64) }, 409, "file_not_uploaded"],
				[{ deal_id: id(99) }, 404, "not_found"],
				[{ deal_id: undefined }, 400, "missing_required"],
				[{ kind: undefined }, 400, "missing_required"],
			] as const) {
				const response = await tie(args);
				assert.deepEqual(
					[response.status, (await json(response)).error],
					[status, error],
				);
			}
			assert.equal(
				(
					await request(
						{ user: "alex" },
						"attachments",
						{ method: "POST", body: "{}" },
						bindings,
					)
				).status,
				404,
			);
			assert.equal(
				(
					await request(
						{ job: "unknown" },
						`files/${hash}`,
						{ method: "PUT", body: pdf },
						bindings,
					)
				).status,
				403,
			);
			assert.equal(
				(
					await request(caller, `files/${hash}`, {
						method: "PUT",
						headers: { "Content-Length": String(pdf.length) },
						body: pdf,
					})
				).status,
				503,
			);
			assert.equal(
				(
					await request(caller, "attachments", {
						method: "POST",
						body: JSON.stringify({
							idempotency_key: randomUUID(),
							sha256: hash,
							name: "Example.pdf",
							deal_id: id(2),
							kind: "other",
						}),
					})
				).status,
				503,
			);
			const solo = await tie({ message_id: undefined });
			assert.equal(solo.status, 201);
			const document = await json(solo);
			assert.deepEqual(await json(await tie({ message_id: undefined })), {
				...document,
				existing: true,
			});
		},
	);
});

test("downloads of email-only files require the viewer's mailbox", async (t) => {
	const privateFile = id(196);
	const sharedFile = id(197);
	const keys = ["example/private-download", "example/shared-download"];
	for (const key of keys)
		files.set(key, {
			data: pdf,
			httpMetadata: { contentType: "application/pdf" },
		});
	t.after(() => {
		for (const key of keys) files.delete(key);
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${id(195)}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(195)}', '<download@example.test>', 'sender@example.test', 'Example download', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${id(195)}', '${id(1)}');
		insert into activity_about (activity_id, party_id) values ('${id(195)}', '${id(1)}');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${privateFile}', 'Example private download.pdf', 'deal_documents', '${keys[0]}', 'application/pdf', '${hash}', ${pdf.length}),
			('${sharedFile}', 'Example shared download.pdf', 'deal_documents', '${keys[1]}', 'application/pdf', '${hash}', ${pdf.length});
		insert into email_document (email_activity_id, document_id) values
			('${id(195)}', '${privateFile}'), ('${id(195)}', '${sharedFile}');
		insert into party_document (party_id, document_id) values ('${id(1)}', '${sharedFile}');
		commit;`);
	for (const who of [
		{ user: "casey" },
		{ job: caller.job, for_user: "casey" },
		{ job: caller.job },
	]) {
		await t.test(
			`private download denied for ${JSON.stringify(who)}`,
			async () => {
				const foreign = await request(
					who,
					`documents/${privateFile}`,
					{},
					bindings,
				);
				assert.equal(foreign.status, 404);
			},
		);
	}
	for (const [who, file] of [
		[{ user: "alex" }, privateFile],
		[caller, privateFile],
		[{ user: "casey" }, sharedFile],
		[{ job: caller.job }, sharedFile],
	] as const) {
		const response = await request(who, `documents/${file}`, {}, bindings);
		assert.equal(response.status, 200);
		assert.deepEqual(new Uint8Array(await response.arrayBuffer()), pdf);
	}
});

test("a signed-in partner can download a lead file carried into a deal", async (t) => {
	const lead = id(198);
	const file = id(199);
	const later = id(200);
	const keys = ["example/converted-lead", "example/later-lead"];
	for (const key of keys)
		files.set(key, {
			data: pdf,
			httpMetadata: { contentType: "application/pdf" },
		});
	t.after(() => {
		for (const key of keys) files.delete(key);
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values
			('lead', 'Lead'), ('client_contact', 'Client contact') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values ('${lead}', 'person', 'Example Lead Contact', 'referral');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into deal_party (deal_id, party_id, role) values ('${id(2)}', '${lead}', 'client_contact');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes, created_at)
		select row.id, 'Example Lead File.pdf', 'deal_documents', row.key, 'application/pdf', '${hash}', ${pdf.length},
			d.created_at + row.offset_days * interval '1 day'
		from deal d cross join (values
			('${file}'::uuid, '${keys[0]}', -1), ('${later}'::uuid, '${keys[1]}', 1)
		) row(id, key, offset_days) where d.id = '${id(2)}';
		insert into lead_document (document_id, lead_id, kind) values
			('${file}', '${lead}', 'other'), ('${later}', '${lead}', 'other');
		commit;`);
	const opened = await request(
		{ user: "casey" },
		`documents/${file}`,
		{},
		bindings,
	);
	assert.equal(opened.status, 200);
	assert.deepEqual(new Uint8Array(await opened.arrayBuffer()), pdf);
	assert.equal(
		(await request({ user: "casey" }, `documents/${later}`, {}, bindings))
			.status,
		404,
	);
	assert.equal(
		(await request(caller, `documents/${file}`, {}, bindings)).status,
		404,
	);
});

test("the populated lead document migration runs twice and matches fresh storage", async () => {
	const prior = copyTest();
	await prior.setup();
	try {
		const migration = await readSchema("add-lead-documents.sql");
		await prior.db.query(`
			alter table document_extraction drop column lead_document_id, alter column deal_id set not null;
			drop trigger keep_lead_document_scope on document;
			drop table lead_document;
			drop function lead_document_stored(), keep_lead_document_scope();
			begin; set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${id(80)}', 'person', 'Example Partner');
			insert into app_user (id, slug) values ('${id(80)}', 'sample-partner');
			insert into deal (id, name, owner_user_id) values ('${id(81)}', 'Example Deal', '${id(80)}');
			insert into document_kind values ('other', 'Other');
			insert into document (id, deal_id, name, kind, r2_key, content_type, sha256, bytes)
			values ('${id(82)}', '${id(81)}', 'Example.pdf', 'other', 'example/file', 'application/pdf', repeat('a', 64), 20);
			insert into document_extraction
				(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
			values ('${id(83)}', '${id(82)}', '${id(81)}', now(), 'text_layer', 'v1', 'page-text.v1', 'produced', array['Example text']);
			commit;`);
		await prior.db.query(migration);
		await prior.db.query(migration);
		const catalog = (database: typeof db) =>
			database.query(`
				with relations as (
					select oid, relname, relacl from pg_class
					where oid in ('next.lead_document'::regclass, 'next.document'::regclass, 'next.document_extraction'::regclass)
				)
				select relname, 'table' as name, relacl::text as definition from relations
				union all
				select r.relname, a.attname, concat_ws(':', format_type(a.atttypid, a.atttypmod), a.attnotnull,
					a.attgenerated, pg_get_expr(d.adbin, d.adrelid), a.attacl)
				from relations r join pg_attribute a on a.attrelid = r.oid
				left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
				where a.attnum > 0 and not a.attisdropped
				union all
				select r.relname, c.conname, pg_get_constraintdef(c.oid)
				from relations r join pg_constraint c on c.conrelid = r.oid
				union all
				select r.relname, t.tgname, pg_get_triggerdef(t.oid)
				from relations r join pg_trigger t on t.tgrelid = r.oid where not t.tgisinternal
				union all
				select r.relname, c.relname, pg_get_indexdef(i.indexrelid)
				from relations r join pg_index i on i.indrelid = r.oid join pg_class c on c.oid = i.indexrelid
				order by 1, 2, 3`);
		assert.deepEqual((await catalog(prior.db)).rows, (await catalog(db)).rows);
		const { rows } = await prior.db.query(
			"select document_id, deal_id, lead_document_id, pages from document_extraction where id = $1",
			[id(83)],
		);
		assert.deepEqual(rows, [
			{
				document_id: id(82),
				deal_id: id(81),
				lead_document_id: null,
				pages: ["Example text"],
			},
		]);
		const { rows: grants } = await prior.db.query(`
			select has_table_privilege('engine_reader', 'next.lead_document', 'select') as reader_reads,
				has_any_column_privilege('engine_reader', 'next.lead_document', 'insert') as reader_writes,
				has_column_privilege('engine', 'next.lead_document', 'lead_id', 'insert') as writer_inserts,
				has_any_column_privilege('engine', 'next.lead_document', 'update') as writer_updates,
				has_table_privilege('engine', 'next.lead_document', 'delete') as writer_deletes`);
		assert.deepEqual(grants, [
			{
				reader_reads: true,
				reader_writes: false,
				writer_inserts: true,
				writer_updates: false,
				writer_deletes: false,
			},
		]);
	} finally {
		await prior.db.query("rollback");
		await prior.cleanup();
	}
});

async function docSheetFixture(bytes: Buffer, dealName: string) {
	const deal: string = randomUUID();
	const chat = randomUUID();
	const turn = randomUUID();
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const preview_href = `/api/engine/doc/turns/${turn}/skill-artifact/${sha256}`;
	const proposal = {
		kind: "loi_comparison",
		deal_id: deal,
		sha256,
		name: "Comparison.xlsx",
		document_kind: "lease",
		preview_href,
	};
	const actor = { user: "joe" };
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${id(73)}', 'person', 'Example Partner') on conflict do nothing;
		insert into app_user (id, slug, is_account_partner) values ('${id(73)}', 'joe', true) on conflict do nothing;
		insert into deal (id, name, owner_user_id) values ('${deal}', '${dealName}', '${id(73)}');
		commit;`);
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[chat, id(73)],
	);
	await db.query(
		"insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id) values ($1, $2, 'compare_lois', $3)",
		[chat, id(73), deal],
	);
	await db.query(
		`insert into doc_turn
		(id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state, answer)
		values ($1, $2, $3, 1, gen_random_uuid(), 'example', 'Compare these LOIs', $4, 'answered', $5)`,
		[
			turn,
			chat,
			id(73),
			{ kind: "deal", id: deal, skill: "compare_lois" },
			{ kind: "answer", text: "Review the sheet.", sources: [], proposal },
		],
	);
	const stagedKey = `doc-skills/${turn}/${sha256}`;
	files.set(stagedKey, {
		data: bytes,
		httpMetadata: {
			contentType:
				"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		},
	});
	const staged = files.get(stagedKey);
	assert.ok(staged);
	const approval = {
		idempotency_key: randomUUID(),
		edits: { kind: proposal.kind, deal_id: deal, sha256 },
	};
	const routes = docRoutes();
	const doc = new Hono<typeof routes extends Hono<infer Env> ? Env : never>();
	doc.use("*", async (c, next) => {
		const slug = c.req.header("Test-Partner") ?? actor.user;
		c.set("partner", { slug, display: "Example Partner" });
		await next();
	});
	doc.route("/api/engine/doc", routes);
	const call = (
		path: string,
		init?: RequestInit,
		storage = bucket,
		reading?: { AI: DocumentConverter; waits: Promise<unknown>[] },
	) =>
		doc.request(
			path,
			init,
			{
				DATABASE_WRITER: { connectionString: writerUrl },
				DATABASE: { connectionString: writerUrl },
				DEAL_DOCUMENTS: storage,
				...(reading && { AI: reading.AI }),
			},
			reading && {
				waitUntil: (work: Promise<unknown>) => reading.waits.push(work),
				passThroughOnException: () => undefined,
				props: {},
			},
		);
	const confirm = (
		body = approval,
		storage = bucket,
		reading?: Parameters<typeof call>[3],
	) =>
		call(
			`/api/engine/doc/turns/${turn}/confirmation`,
			{
				method: "POST",
				body: JSON.stringify(body),
			},
			storage,
			reading,
		);
	const status = async () =>
		json(
			await call(`/api/engine/doc/skill-sessions/deal/${deal}/compare_lois`),
		);
	const publishedKey = `sha256/${sha256}`;
	return {
		actor,
		deal,
		turn,
		sha256,
		proposal,
		preview_href,
		staged,
		stagedKey,
		approval,
		call,
		confirm,
		status,
		publishedKey,
	};
}

test("a Doc sheet confirmation files the exact private bytes once and opens the signed-in document", async () => {
	const bytes = await readFile(
		new URL(
			"./fixtures/example-loi-comparison-shared-strings.xlsx",
			import.meta.url,
		),
	);
	const {
		turn,
		actor,
		deal,
		sha256,
		proposal,
		preview_href,
		staged,
		approval,
		call,
		confirm,
		status,
		publishedKey,
	} = await docSheetFixture(bytes, "Example LOI Deal");
	const events = () =>
		db
			.query(
				"select kind from home_update join doc_skill_push_event using (user_id, event_key) where doc_turn_id = $1",
				[turn],
			)
			.then(({ rows }) => rows);
	assert.deepEqual(await events(), []);
	assert.equal((await status()).state, "waiting_on_you");
	const deniedPreview = await call(preview_href, {
		headers: { "Test-Partner": "casey" },
	});
	assert.equal(deniedPreview.status, 404);
	const preview = await call(preview_href);
	assert.equal(preview.status, 200);
	assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);
	assert.equal(
		preview.headers.get("Content-Disposition"),
		"attachment; filename*=UTF-8''Comparison.xlsx",
	);
	assert.equal(files.has(publishedKey), false);

	assert.equal(
		(
			await confirm({
				...approval,
				edits: { ...approval.edits, deal_id: id(3) },
			})
		).status,
		409,
	);
	assert.equal(
		(
			await confirm({
				...approval,
				edits: { ...approval.edits, sha256: "f".repeat(64) },
			})
		).status,
		409,
	);
	staged.data = Buffer.from("changed staging bytes");
	assert.equal((await confirm()).status, 409);
	assert.equal(files.has(publishedKey), false);
	assert.equal((await status()).state, "waiting_on_you");
	staged.data = bytes;
	const unavailableFile = {
		...bucket,
		head: (key: string) =>
			key === publishedKey ? Promise.resolve(null) : bucket.head(key),
	};
	await assertRefusal(
		await confirm(approval, unavailableFile),
		"file_not_uploaded",
	);
	assert.equal((await status()).state, "waiting_on_you");
	assert.equal(
		(await db.query("select id from document where sha256 = $1", [sha256]))
			.rowCount,
		0,
	);
	const saved = await confirm();
	assert.equal(saved.status, 200, await saved.clone().text());
	const { result } = await saved.json<{
		result: { document_id: string; href: string };
	}>();
	assert.equal(result.href, `/api/engine/documents/${result.document_id}`);
	assert.deepEqual(await json(await confirm()), { result, replayed: true });
	assert.deepEqual(
		(
			await db.query("select id, deal_id from document where sha256 = $1", [
				sha256,
			])
		).rows,
		[{ id: result.document_id, deal_id: deal }],
	);
	const detail = await request(actor, `deals/${deal}`, {}, { ...bindings });
	assert.equal(detail.status, 200);
	assert.partialDeepStrictEqual(await json(detail), {
		documents: [{ id: result.document_id, name: proposal.name }],
	});
	const opened = await request(actor, result.href, {}, bindings);
	assert.equal(opened.status, 200);
	assert.deepEqual(Buffer.from(await opened.arrayBuffer()), bytes);
	assert.deepEqual(await events(), [{ kind: "doc_skill_result" }]);
	const completed = await status();
	assert.equal(completed.state, "done");
	const session = await db.query(
		"select completed_position, completed_at from doc_skill_session where deal_id = $1",
		[deal],
	);
	assert.deepEqual(session.rows, [
		{
			completed_position: 1,
			completed_at: new Date(String(completed.completed_at)),
		},
	]);
});

test("a confirmed Doc sheet is read after the filing commits, and a failed read still files it", async () => {
	const bytes = await readFile(
		new URL("./fixtures/example-loi-comparison.xlsx", import.meta.url),
	);
	for (const failure of [undefined, new Error("Example outage")]) {
		const { deal, confirm, stagedKey, publishedKey } = await docSheetFixture(
			bytes,
			`Example read LOI Deal ${failure ? "outage" : "ok"}`,
		);
		const sent: string[] = [];
		const waits: Promise<unknown>[] = [];
		const AI: DocumentConverter = {
			async toMarkdown({ name }) {
				sent.push(name);
				if (failure) throw failure;
				return { format: "markdown", data: "# Example comparison" };
			},
		};
		try {
			const saved = await confirm(undefined, bucket, { AI, waits });
			assert.equal(saved.status, 200, await saved.clone().text());
			await Promise.all(waits);
			assert.deepEqual(sent, ["Comparison.xlsx"]);
			const { rows } = await db.query(
				`select e.status from document d
				left join document_extraction e on e.document_id = d.id where d.deal_id = $1`,
				[deal],
			);
			assert.deepEqual(rows, [{ status: failure ? null : "produced" }]);
		} finally {
			files.delete(stagedKey);
			files.delete(publishedKey);
		}
	}
});

for (const [problem, damage] of [
	...(
		[
			"missing-sheet",
			"malformed-sheet",
			"unrelated-xml",
			"missing-shared-strings",
			"malformed-shared-strings",
			"out-of-range-shared-string",
		] as const
	).map(
		(problem) =>
			[
				problem,
				() =>
					readFile(
						new URL(
							`./fixtures/example-loi-comparison-${problem}.xlsx`,
							import.meta.url,
						),
					),
			] as const,
	),
	["truncated archive", (bytes: Buffer) => bytes.subarray(0, 477)],
	[
		"corrupted compressed payload",
		(bytes: Buffer) => {
			// Flip a sheet1.xml payload bit that changes the CRC without breaking inflate.
			bytes.writeUInt8(bytes.readUInt8(939) ^ 1, 939);
			return bytes;
		},
	],
	[
		"NUL byte in workbook XML",
		(bytes: Buffer) => {
			const parts = openXmlPackage(bytes);
			assert.ok(parts);
			// Built here so tracked fixtures stay readable by the private-name scan.
			const workbook = Buffer.from(
				'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Example comparison" sheetId="1" r:id="rId1"/></sheets>\0</workbook>',
			);
			return packOpenXml(
				new Map(
					[...parts].map(
						([name, part]) =>
							[name, name === "xl/workbook.xml" ? workbook : part] as const,
					),
				),
			);
		},
	],
	[
		"mismatched closing tag in content types XML",
		() =>
			readFile(
				new URL(
					"./fixtures/example-loi-comparison-malformed.xlsx",
					import.meta.url,
				),
			),
	],
	[
		"raw < in a workbook XML attribute",
		() =>
			readFile(
				new URL(
					"./fixtures/example-loi-comparison-unescaped-attribute.xlsx",
					import.meta.url,
				),
			),
	],
] as const) {
	test(`an XLSX with ${problem} is rejected at both staging and filing`, async () => {
		const bytes = await damage(
			await readFile(
				new URL("./fixtures/example-loi-comparison.xlsx", import.meta.url),
			),
		);
		const { deal, turn, stagedKey, confirm, publishedKey } =
			await docSheetFixture(bytes, `Example LOI Deal with ${problem}`);
		// The saved proposal and digest represent bytes staged by an older engine.
		const filing = await confirm();
		const writes: string[] = [];
		const staging = stageSkillResult(
			turn,
			{ kind: "deal", id: deal, skill: "compare_lois" },
			{
				DEAL_DOCUMENTS: {
					...bucket,
					async put(key: string) {
						writes.push(key);
						return {};
					},
				},
			},
			{
				kind: "loi_comparison",
				name: "Example invalid.xlsx",
				document_kind: "lease",
				content_base64: bytes.toString("base64"),
			},
			undefined,
		);
		try {
			const checks = await Promise.allSettled([
				assert.rejects(staging, /complete Excel workbook/),
				assertRefusal(filing, "invalid_workbook"),
			]);
			const failures = checks.flatMap((check) =>
				check.status === "rejected" ? [String(check.reason)] : [],
			);
			assert.deepEqual(failures, []);
			assert.deepEqual(writes, []);
			assert.equal(files.has(publishedKey), false);
		} finally {
			files.delete(stagedKey);
			files.delete(publishedKey);
		}
	});
}

test("outbox attachment bytes require the exact mailbox, live claim and manifest member", async () => {
	const activity = id(7);
	const document = id(8);
	files.set(`sha256/${hash}`, {
		data: pdf,
		httpMetadata: { contentType: "application/pdf" },
	});
	await db.query(`begin; set local engine.job = 'old_system';
		update app_user set is_account_partner = true where id = '${id(1)}';
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${activity}', 'Outbox@example.test', 'Outbox sample', 'sender@example.test', 'Example', 'Example body');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${id(2)}');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${id(1)}');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${document}', 'Example.pdf', 'deal_documents', 'sha256/${hash}', 'application/pdf', '${hash}', ${pdf.byteLength});
		insert into email_document (email_activity_id, document_id) values ('${activity}', '${document}');
		commit;`);
	const post = (
		actor: typeof caller | { user: string },
		path: string,
		body: object,
	) =>
		request(
			actor,
			path,
			{
				method: "POST",
				body: JSON.stringify({ idempotency_key: randomUUID(), ...body }),
			},
			bindings,
		);
	const draft = await json(
		await post(caller, "reply-drafts", {
			activity_id: activity,
			subject: "Example",
			body: "Example body",
			evidence: "Example body",
		}),
	);
	await db.query(`begin; set local engine.job = 'old_system';
		update app_user set is_account_partner = true where id in ('${id(1)}', '${id(6)}');
		insert into party_email (party_id, address, label, is_primary)
			values ('${id(6)}', 'copy@example.test', 'work', true);
		commit;`);
	const path = `reply-drafts/${draft.draft_id}`;
	assert.equal(
		(
			await post({ user: "alex" }, `${path}/submission`, {
				version: 1,
				delivery_contract: "managed",
				document_ids: [document],
				to: "sender@example.test",
				cc: "copy@example.test",
				subject: "Example",
				body: "Example reply",
			})
		).status,
		200,
	);
	const lease = await json(await post(caller, `${path}/claim`, { version: 2 }));
	const fetch = (actor: typeof caller, documentId: string, token: unknown) =>
		request(
			actor,
			`${path}/documents/${documentId}?version=2&claim_token=${token}`,
			{},
			bindings,
		);
	assert.equal(
		(await fetch({ ...caller, for_user: "casey" }, document, lease.claim_token))
			.status,
		403,
	);
	assert.equal((await fetch(caller, id(99), lease.claim_token)).status, 404);
	assert.equal((await fetch(caller, document, randomUUID())).status, 409);
	const response = await fetch(caller, document, lease.claim_token);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Content-Length"), String(pdf.byteLength));
	assert.deepEqual(new Uint8Array(await response.arrayBuffer()), pdf);
	await db.query(
		"update reply_draft_release set claim_expires_at = now() - interval '1 second' where draft_id = $1",
		[draft.draft_id],
	);
	assert.equal((await fetch(caller, document, lease.claim_token)).status, 409);
});

test("mail filing keeps one copy of the same bytes and files changed bytes as the next version", async (t) => {
	const deal = id(3);
	const original = await uploadDealFile(t, "Synthetic lease, first draft");
	const fileByMail = async (args: object) => {
		const response = await tie({ deal_id: deal, kind: "lease", ...args });
		assert.equal(response.status, 201);
		return json(response);
	};
	const first = await fileByMail({
		sha256: original,
		name: "Synthetic Lease.pdf",
	});
	const renamed = await fileByMail({
		sha256: original,
		name: "Synthetic Lease (copy).pdf",
		message_id: "Second@example.test",
	});
	assert.deepEqual(renamed, { ...first, existing: true });
	const evidence = await db.query(
		"select email_activity_id from email_document where document_id = $1 order by email_activity_id",
		[first.document_id],
	);
	assert.deepEqual(
		evidence.rows.map((row) => row.email_activity_id),
		[id(4), id(5)],
	);
	assert.equal(
		(
			await db.query(
				"select count(*)::int as n from document where sha256 = $1",
				[original],
			)
		).rows[0].n,
		1,
	);

	const changed = await uploadDealFile(t, "Synthetic lease, second draft");
	const revision = await fileByMail({
		sha256: changed,
		name: "Synthetic Lease v2.pdf",
		message_id: "Second@example.test",
	});
	assert.equal(revision.existing, false);
	assert.equal(revision.supersedes_id, first.document_id);
	assert.deepEqual(
		(
			await db.query(
				"select version, supersedes_id from document where id = $1",
				[revision.document_id],
			)
		).rows,
		[{ version: 2, supersedes_id: first.document_id }],
	);

	const unrelated = await uploadDealFile(t, "Synthetic parking exhibit");
	const separate = await fileByMail({
		sha256: unrelated,
		name: "Parking exhibit.pdf",
	});
	assert.equal(separate.supersedes_id, undefined);
});

test("mail capture files an attachment sent as other under the kind its name says and chains revisions", async (t) => {
	const activity = randomUUID();
	const message_id = "classified-attachment@example.test";
	await db.query("begin");
	await db.query("set local engine.job = 'old_system'");
	await db.query(
		"insert into activity (id, kind, happened_at) values ($1, 'email', now())",
		[activity],
	);
	await db.query(
		"insert into email (activity_id, message_id, sender, subject, body) values ($1, $2, 'sender@example.test', 'Example', 'Example body')",
		[activity, message_id],
	);
	await db.query(
		"insert into activity_about (activity_id, deal_id) values ($1, $2)",
		[activity, id(3)],
	);
	await db.query(
		"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
		[activity, id(1)],
	);
	await db.query("commit");
	const fileByMail = async (label: string, name: string) => {
		const data = new TextEncoder().encode(`%PDF-1.7\n${label}\n%%EOF`);
		const sha256 = createHash("sha256").update(data).digest("hex");
		assert.equal((await upload({ data, hash: sha256 })).status, 201);
		t.after(() => {
			files.delete(`sha256/${sha256}`);
		});
		const response = await request(
			caller,
			"attachments",
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					message_id,
					sha256,
					bytes: data.length,
					attachment_key: label,
					kind: "other",
					name,
				}),
			},
			bindings,
		);
		assert.equal(response.status, 201);
		return json(response);
	};
	const stored = async (documentId: unknown) =>
		(
			await db.query(
				"select kind, version, supersedes_id from document where id = $1",
				[documentId],
			)
		).rows;

	const first = await fileByMail("mail lease one", "Mail Lease.pdf");
	assert.deepEqual(await stored(first.document_id), [
		{ kind: "lease", version: 1, supersedes_id: null },
	]);
	const second = await fileByMail("mail lease two", "Mail Lease v2.pdf");
	assert.equal(second.supersedes_id, first.document_id);
	assert.deepEqual(await stored(second.document_id), [
		{ kind: "lease", version: 2, supersedes_id: first.document_id },
	]);

	const image = await fileByMail("mail image one", "image001.png");
	const sameName = await fileByMail("mail image two", "image001.png");
	assert.equal(sameName.supersedes_id, undefined);
	assert.deepEqual(await stored(sameName.document_id), [
		{ kind: "other", version: 1, supersedes_id: null },
	]);
	assert.notEqual(image.document_id, sameName.document_id);
	await db.query(`begin; set local engine.job = 'old_system';
		update email set subject='Lease documents' where activity_id='${activity}'; commit`);
	for (const name of ["Scan.pdf", "Document.pdf"]) {
		const original = await fileByMail(`first ${name}`, name);
		const unrelated = await fileByMail(`second ${name}`, name);
		assert.notEqual(unrelated.document_id, original.document_id);
		for (const file of [original, unrelated])
			assert.deepEqual(await stored(file.document_id), [
				{ kind: "lease", version: 1, supersedes_id: null },
			]);
	}
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('signed_representation_agreement','Signed representation agreement');
		update email set subject='Executed representation agreement' where activity_id='${activity}'; commit`);
	const signed = await fileByMail("signed scan", "Scan.pdf");
	assert.equal(
		(await stored(signed.document_id))[0].kind,
		"signed_representation_agreement",
	);
	const missing = await fileByMail("no catalog entry", "Floor_plan.pdf");
	assert.equal((await stored(missing.document_id))[0].kind, "other");
	const unavailable = await fileByMail("missing base kind", "Invoice.pdf");
	assert.equal((await stored(unavailable.document_id))[0].kind, "other");
});

test("partners can list a deal's documents with App parity and fetch deal-scoped original bytes", async (t) => {
	const deal = randomUUID();
	const otherDeal = randomUUID();
	const png = new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	]);
	const pngHash = createHash("sha256").update(png).digest("hex");
	const pdfDoc = randomUUID();
	const pdfV2Doc = randomUUID();
	const pngDoc = randomUUID();
	const missingDoc = randomUUID();
	const otherDealDoc = randomUUID();
	const privateMailActivity = randomUUID();
	const privateMailDoc = randomUUID();
	const extractionId = randomUUID();
	const [keyPdfV1, keyPdfV2, keyPng, keyOther, keyPrivate] = [
		`example/list-pdf-v1-${pdfDoc}`,
		`example/list-pdf-v2-${pdfV2Doc}`,
		`example/list-png-${pngDoc}`,
		`example/list-other-${otherDealDoc}`,
		`example/list-private-${privateMailDoc}`,
	] as const;
	const keys = [keyPdfV1, keyPdfV2, keyPng, keyOther, keyPrivate];
	files.set(keyPdfV1, {
		data: pdf,
		httpMetadata: { contentType: "application/pdf" },
	});
	files.set(keyPdfV2, {
		data: pdf,
		httpMetadata: { contentType: "application/pdf" },
	});
	files.set(keyPng, {
		data: png,
		httpMetadata: { contentType: "image/png" },
	});
	files.set(keyOther, {
		data: pdf,
		httpMetadata: { contentType: "application/pdf" },
	});
	files.set(keyPrivate, {
		data: pdf,
		httpMetadata: { contentType: "application/pdf" },
	});
	t.after(() => {
		for (const key of keys) files.delete(key);
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Listing Deal', '${id(1)}'),
			('${otherDeal}', 'Example Other Listing Deal', '${id(6)}');
		insert into document (id, deal_id, name, kind, r2_bucket, r2_key, content_type, sha256, bytes, version, supersedes_id, created_at) values
			('${pdfDoc}', '${deal}', 'Lease v1.pdf', 'lease', 'deal_documents', '${keys[0]}', 'application/pdf', '${hash}', ${pdf.length}, 1, null, '2026-04-01T10:00:00Z'),
			('${pdfV2Doc}', '${deal}', 'Lease v2.pdf', 'lease', 'deal_documents', '${keys[1]}', 'application/pdf', '${"a".repeat(64)}', ${pdf.length}, 2, '${pdfDoc}', '2026-04-02T10:00:00Z'),
			('${pngDoc}', '${deal}', 'Site plan.png', 'other', 'deal_documents', '${keys[2]}', 'image/png', '${pngHash}', ${png.length}, 1, null, '2026-04-03T10:00:00Z'),
			('${missingDoc}', '${deal}', 'Missing scan.pdf', 'other', 'deal_documents', 'example/missing-r2-${missingDoc}', 'application/pdf', '${"b".repeat(64)}', 50, 1, null, '2026-04-04T10:00:00Z'),
			('${otherDealDoc}', '${otherDeal}', 'Other lease.pdf', 'lease', 'deal_documents', '${keys[3]}', 'application/pdf', '${hash}', ${pdf.length}, 1, null, '2026-04-05T10:00:00Z');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${extractionId}', '${pdfDoc}', '${deal}', '2026-04-01T12:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Page one']),
			('${randomUUID()}', '${pngDoc}', '${deal}', '2026-04-03T12:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'no_text', array[' ']);
		insert into activity (id, kind, happened_at) values ('${privateMailActivity}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body) values
			('${privateMailActivity}', '<private-list@example.test>', 'sender@example.test', 'Private', 'Body');
		insert into email_mailbox (activity_id, user_id) values ('${privateMailActivity}', '${id(1)}');
		insert into activity_about (activity_id, party_id) values ('${privateMailActivity}', '${id(1)}');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${privateMailDoc}', 'Private mail file.pdf', 'deal_documents', '${keys[4]}', 'application/pdf', '${hash}', ${pdf.length});
		insert into email_document (email_activity_id, document_id) values ('${privateMailActivity}', '${privateMailDoc}');
		commit;`);

	// Check R2 head calls happen outside any open DB transaction.
	const writer = new URL(writerUrl).username;
	const openTxCounts: number[] = [];
	const trackedBucket = {
		...bucket,
		async head(key: string) {
			const {
				rows: [row],
			} = await db.query<{ count: number }>(
				`select count(*)::int as count from pg_stat_activity
				where datname = current_database() and usename = $1 and xact_start is not null`,
				[writer],
			);
			assert.ok(row);
			openTxCounts.push(row.count);
			return bucket.head(key);
		},
	};
	for (const partner of [{ user: "alex" }, { user: "casey" }]) {
		const listed = await request(
			partner,
			`documents?deal_id=${deal}`,
			{},
			{ DEAL_DOCUMENTS: trackedBucket, POST_MEDIA: trackedBucket },
		);
		assert.equal(listed.status, 200);
		assert.equal(listed.headers.get("Cache-Control"), "private, no-store");
		const body = await json(listed);
		assert.equal(body.deal_id, deal);
		assert.deepEqual(
			(body.documents as Record<string, unknown>[]).map((doc) => ({
				id: doc.id,
				filename: doc.filename,
				document_kind: doc.document_kind,
				content_type: doc.content_type,
				byte_size: doc.byte_size,
				version: doc.version,
				supersedes_id: doc.supersedes_id,
				text_status: doc.text_status,
				extraction_id: doc.extraction_id,
				has_original_file: doc.has_original_file,
			})),
			[
				{
					id: missingDoc,
					filename: "Missing scan.pdf",
					document_kind: "other",
					content_type: "application/pdf",
					byte_size: 50,
					version: 1,
					supersedes_id: null,
					text_status: "none",
					extraction_id: null,
					has_original_file: false,
				},
				{
					id: pngDoc,
					filename: "Site plan.png",
					document_kind: "other",
					content_type: "image/png",
					byte_size: png.length,
					version: 1,
					supersedes_id: null,
					text_status: "no_text",
					extraction_id: null,
					has_original_file: true,
				},
				{
					id: pdfV2Doc,
					filename: "Lease v2.pdf",
					document_kind: "lease",
					content_type: "application/pdf",
					byte_size: pdf.length,
					version: 2,
					supersedes_id: pdfDoc,
					text_status: "none",
					extraction_id: null,
					has_original_file: true,
				},
				{
					id: pdfDoc,
					filename: "Lease v1.pdf",
					document_kind: "lease",
					content_type: "application/pdf",
					byte_size: pdf.length,
					version: 1,
					supersedes_id: null,
					text_status: "produced",
					extraction_id: extractionId,
					has_original_file: true,
				},
			],
		);
	}
	assert.ok(openTxCounts.length > 0 && openTxCounts.every((n) => n === 0));

	// Validation and not-found handling on GET /documents.
	await assertRefusal(
		await request({ user: "alex" }, "documents", {}, bindings),
		"missing_required",
		400,
	);
	await assertRefusal(
		await request(
			{ user: "alex" },
			`documents?deal_id=${deal}&extra=1`,
			{},
			bindings,
		),
		"unregistered_operation_fields",
		400,
	);
	await assertRefusal(
		await request(
			{ user: "alex" },
			"documents?deal_id=not-a-uuid",
			{},
			bindings,
		),
		"not_found",
		404,
	);
	await assertRefusal(
		await request(
			{ user: "alex" },
			`documents?deal_id=${randomUUID()}`,
			{},
			bindings,
		),
		"not_found",
		404,
	);

	// Deal-scoped original byte download (PDF + PNG) and refusals.
	for (const who of [{ user: "casey" }, { job: caller.job }]) {
		const pdfResponse = await request(
			who,
			`documents/${pdfDoc}?deal_id=${deal}`,
			{},
			bindings,
		);
		assert.equal(pdfResponse.status, 200);
		assert.equal(pdfResponse.headers.get("Content-Type"), "application/pdf");
		assert.deepEqual(new Uint8Array(await pdfResponse.arrayBuffer()), pdf);
	}

	const pngResponse = await request(
		{ user: "casey" },
		`documents/${pngDoc}?deal_id=${deal}&max_bytes=1024`,
		{},
		bindings,
	);
	assert.equal(pngResponse.status, 200);
	assert.equal(pngResponse.headers.get("Content-Type"), "image/png");
	assert.deepEqual(new Uint8Array(await pngResponse.arrayBuffer()), png);

	// Cross-deal refusal, private mailbox refusal, missing R2 object refusal.
	assert.equal(
		(
			await request(
				{ user: "casey" },
				`documents/${otherDealDoc}?deal_id=${deal}`,
				{},
				bindings,
			)
		).status,
		404,
	);
	assert.equal(
		(
			await request(
				{ user: "casey" },
				`documents/${privateMailDoc}?deal_id=${deal}`,
				{},
				bindings,
			)
		).status,
		404,
	);
	assert.equal(
		(
			await request(
				{ user: "casey" },
				`documents/${privateMailDoc}`,
				{},
				bindings,
			)
		).status,
		404,
	);
	assert.equal(
		(
			await request(
				{ user: "casey" },
				`documents/${missingDoc}?deal_id=${deal}`,
				{},
				bindings,
			)
		).status,
		404,
	);

	// Size limit handling via max_bytes.
	const tooLarge = await request(
		{ user: "casey" },
		`documents/${pdfDoc}?deal_id=${deal}&max_bytes=5`,
		{},
		bindings,
	);
	assert.equal(tooLarge.status, 422);
	assert.partialDeepStrictEqual(await json(tooLarge), {
		error: "too_large",
		byte_size: pdf.length,
		max_bytes: 5,
	});
	await assertRefusal(
		await request(
			{ user: "casey" },
			`documents/${pdfDoc}?max_bytes=0`,
			{},
			bindings,
		),
		"invalid_field_value",
		400,
	);
});
