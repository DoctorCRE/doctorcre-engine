import assert from "node:assert/strict";
import { createECDH, randomUUID } from "node:crypto";
import test from "node:test";
import { readHomeUpdates } from "../home-inbox-reviews-updates.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { drainPhonePush, type PhoneDelivery } from "../phone-push/outbox.ts";
import { phonePushConfig } from "../phone-push/web-push.ts";
import { FILE_LIMIT } from "./file-check.ts";
import { portalNotFound } from "./session.ts";
import {
	laneCFixture,
	padVapidPrivateKey,
	sampleJpeg,
	samplePdf,
	samplePng,
} from "./uploads.test-support.ts";
import { portalUpload } from "./uploads.ts";

test("pads a short VAPID private key for push configuration", async () => {
	const raw = Buffer.alloc(31, 1);
	const pair = createECDH("prime256v1");
	pair.setPrivateKey(raw);
	const privateKey = padVapidPrivateKey(raw);
	assert.equal(privateKey.length, 43);
	assert.deepEqual(
		Buffer.from(privateKey, "base64url"),
		Buffer.concat([Buffer.from([0]), raw]),
	);
	assert.ok(
		await phonePushConfig({
			PARTNER_APP_ORIGIN: "https://app.example.test",
			PHONE_PUSH_VAPID_PUBLIC_KEY: pair.getPublicKey().toString("base64url"),
			PHONE_PUSH_VAPID_PRIVATE_KEY: privateKey,
			PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
		}),
	);
});

const path = (
	f: { deal: string; request: string },
	extension: string,
	attempt = randomUUID(),
) =>
	`/deals/${f.deal}/requests/${f.request}/upload?attempt=${attempt}&extension=${extension}`;
const withBytes = (bytes: Buffer, mime: string) => ({
	method: "POST",
	headers: { "Content-Type": mime },
	body: Uint8Array.from(bytes),
});

async function openTransactions({
	db,
}: Awaited<ReturnType<typeof laneCFixture>>) {
	const { rows } = await db.query<{ count: number }>(
		`select count(*)::int as count from pg_stat_activity
		 where datname = current_database() and pid <> pg_backend_pid()
		 and xact_start is not null and backend_type = 'client backend'`,
	);
	return rows[0]?.count;
}

test("uploads and cleans up in R2 without an open portal transaction", async (t) => {
	const f = await laneCFixture(t);
	const { bucket } = f.r2;
	const observed: Record<string, number | undefined> = {};
	const create = bucket.createMultipartUpload.bind(bucket);
	const get = bucket.get.bind(bucket);
	const del = bucket.delete.bind(bucket);
	t.mock.method(
		bucket,
		"createMultipartUpload",
		async (...args: Parameters<typeof create>) => {
			observed.create = await openTransactions(f);
			return create(...args);
		},
	);
	t.mock.method(bucket, "get", async (key: string) => {
		observed.get = await openTransactions(f);
		const object = await get(key);
		if (object) {
			const read = object.arrayBuffer.bind(object);
			t.mock.method(object, "arrayBuffer", async () => {
				observed.read = await openTransactions(f);
				return read();
			});
		}
		return object;
	});
	t.mock.method(bucket, "delete", async (...args: Parameters<typeof del>) => {
		observed.delete = await openTransactions(f);
		return del(...args);
	});
	const result = await f.client(
		path(f, "pdf"),
		withBytes(Buffer.from("Not a PDF"), "application/pdf"),
	);
	assert.equal(result.status, 415);
	assert.deepEqual(observed, { create: 0, get: 0, read: 0, delete: 0 });
});

test("partner upload downloads read R2 after the database transaction closes", async (t) => {
	const f = await laneCFixture(t);
	const bytes = samplePdf();
	const uploaded = await f.client(
		path(f, "pdf"),
		withBytes(bytes, "application/pdf"),
	);
	assert.equal(uploaded.status, 201);
	const { upload_id } = await uploaded.json<{ upload_id: string }>();
	await f.pending();

	const { bucket } = f.r2;
	const head = bucket.head.bind(bucket);
	const get = bucket.get.bind(bucket);
	const checked: [string, number | undefined][] = [];
	t.mock.method(bucket, "head", async (key: string) => {
		checked.push(["head", await openTransactions(f)]);
		return head(key);
	});
	t.mock.method(bucket, "get", async (key: string, options?: R2GetOptions) => {
		checked.push(["get", await openTransactions(f)]);
		return get(key, options);
	});

	const target = `requests/${upload_id}/file`;
	const full = await f.partner(target);
	assert.equal(full.status, 200);
	assert.equal(full.headers.get("content-type"), "application/pdf");
	assert.match(
		full.headers.get("content-disposition") ?? "",
		/attachment; filename="Requested example file"/,
	);
	assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);

	const partial = await f.partner(target, { headers: { Range: "bytes=1-3" } });
	assert.equal(partial.status, 206);
	assert.equal(
		partial.headers.get("content-range"),
		`bytes 1-3/${bytes.length}`,
	);
	assert.deepEqual(
		Buffer.from(await partial.arrayBuffer()),
		bytes.subarray(1, 4),
	);

	const metadata = await f.partner(target, { method: "HEAD" });
	assert.equal(metadata.status, 200);
	assert.equal(metadata.headers.get("content-length"), String(bytes.length));
	assert.equal(metadata.body, null);

	const invalidRange = await f.partner(target, {
		headers: { Range: `bytes=${bytes.length}-` },
	});
	assert.equal(invalidRange.status, 416);
	assert.equal(
		invalidRange.headers.get("content-range"),
		`bytes */${bytes.length}`,
	);
	assert.equal((await f.partner(target, {}, f.siblingDeal)).status, 404);
	assert.deepEqual(checked, [
		["get", 0],
		["head", 0],
		["get", 0],
		["head", 0],
		["head", 0],
	]);
});

for (const duplicate of ["valid", "invalid"]) {
	test(`a concurrent ${duplicate} retry preserves the first file for the same attempt`, async (t) => {
		const f = await laneCFixture(t);
		const target = path(f, "pdf");
		const { bucket } = f.r2;
		const put = bucket.put.bind(bucket);
		const placed = Promise.withResolvers<string>();
		const finish = Promise.withResolvers<void>();
		let paused = false;
		t.mock.method(bucket, "put", async (...args: Parameters<typeof put>) => {
			const object = await put(...args);
			if (object && !paused) {
				paused = true;
				placed.resolve(object.key);
				await finish.promise;
			}
			return object;
		});
		const original = samplePdf();
		const first = f.client(target, withBytes(original, "application/pdf"));
		const key = await Promise.race([
			placed.promise,
			first.then(({ status }) =>
				assert.fail(`Upload finished before placement: ${status}`),
			),
		]);
		let second: Response;
		try {
			const retry =
				duplicate === "valid"
					? samplePdf("/Example true")
					: Buffer.from("Not a PDF");
			second = await f.client(target, withBytes(retry, "application/pdf"));
		} finally {
			finish.resolve();
		}
		const result = await first;
		assert.equal(result.status, duplicate === "valid" ? 200 : 201);
		assert.equal(second.status, duplicate === "valid" ? 201 : 415);
		if (duplicate === "valid")
			assert.deepEqual(await second.json(), await result.json());
		assert.deepEqual(f.r2.objects.get(key)?.data, original);
		assert.equal(
			[...f.r2.objects.keys()].filter((object) =>
				object.startsWith("portal-quarantine/"),
			).length,
			1,
		);
		await f.pending();
		assert.equal(f.notices.length, 1);
	});
}

for (const { bytes, mime, extension } of [
	{ bytes: samplePdf(), mime: "application/pdf", extension: "pdf" },
	{ bytes: sampleJpeg, mime: "image/jpeg", extension: "jpg" },
	{ bytes: samplePng, mime: "image/png", extension: "png" },
]) {
	test(`DC-3 to DC-5 records a verified ${extension} once and notifies after commit`, async (t) => {
		const f = await laneCFixture(t);
		const target = path(f, extension);
		assert.equal(
			(await f.client(target, withBytes(bytes, mime), "other")).status,
			404,
		);
		const result = await f.client(target, withBytes(bytes, mime));
		assert.equal(result.status, 201);
		const saved = await result.json<{ upload_id: string; state: string }>();
		assert.equal(saved.state, "in_review");
		assert.equal((await f.client(target, withBytes(bytes, mime))).status, 200);
		await f.pending();
		assert.equal(
			[...f.r2.objects.keys()].filter((key) =>
				key.startsWith("portal-quarantine/"),
			).length,
			1,
		);
		assert.equal(f.r2.calls.opened, 1);
		assert.equal(f.notices.length, 1);
		assert.deepEqual(
			f.notices.map((event) =>
				event && typeof event === "object" && "rows" in event
					? event.rows
					: null,
			),
			[[{ what: "Example client uploaded Requested example file" }]],
		);
		assert.equal(
			(await f.client(`/files/${saved.upload_id}`, {}, "other")).status,
			404,
		);
		assert.equal((await f.client(`/files/${saved.upload_id}`)).status, 200);
	});
}

test("DC-3 refuses declared and undeclared oversize and aborts unfinished parts", async (t) => {
	const f = await laneCFixture(t);
	const declared = await f.client(path(f, "pdf"), {
		method: "POST",
		headers: {
			"content-type": "application/pdf",
			"content-length": String(FILE_LIMIT + 1),
		},
		body: new Uint8Array(1),
	});
	assert.equal(declared.status, 413);
	assert.deepEqual(await declared.json(), { error: "file_too_large" });
	assert.equal(f.r2.calls.opened, 0);
	const part = new Uint8Array(FILE_LIMIT / 5);
	let pulls = 0;
	const stream = new ReadableStream({
		pull(controller) {
			controller.enqueue(++pulls <= 5 ? part : new Uint8Array(1));
			if (pulls === 6) controller.close();
		},
	});
	const init = {
		method: "POST",
		headers: { "content-type": "application/pdf" },
		body: stream,
		duplex: "half",
	};
	const undeclared = await f.client(path(f, "pdf"), init);
	assert.equal(undeclared.status, 413);
	assert.deepEqual(await undeclared.json(), { error: "file_too_large" });
	assert.equal(f.r2.calls.aborted, 1);
	assert.equal(f.r2.calls.deleted, 1);
	assert.equal(
		[...f.r2.objects.keys()].some((key) =>
			key.startsWith("portal-quarantine/"),
		),
		false,
	);
});

test("DC-4 refuses and deletes quarantined renamed HTML and type mismatches", async (t) => {
	const f = await laneCFixture(t);
	for (const { bytes, mime, extension } of [
		{
			bytes: Buffer.from("<html>Example</html>"),
			mime: "application/pdf",
			extension: "pdf",
		},
		{
			bytes: samplePdf("/Encrypt 2 0 R"),
			mime: "application/pdf",
			extension: "pdf",
		},
		{ bytes: samplePng, mime: "image/jpeg", extension: "jpg" },
		{ bytes: samplePng, mime: "image/png", extension: "jpg" },
	]) {
		const result = await f.client(path(f, extension), withBytes(bytes, mime));
		assert.equal(result.status, 415);
		assert.deepEqual(await result.json(), {
			error: "file_type_refused",
			message: "Please upload a PDF, JPEG or PNG",
		});
	}
	assert.equal(f.r2.calls.opened, 3);
	assert.equal(f.r2.calls.deleted, 3);
	assert.equal(
		[...f.r2.objects.keys()].some((key) =>
			key.startsWith("portal-quarantine/"),
		),
		false,
	);
});

for (const scope of ["enrollment", "session"]) {
	test(`DC-5 refuses finalization after ${scope} is revoked in flight`, async (t) => {
		const f = await laneCFixture(t);
		const revoked = Promise.withResolvers<void>();
		const reading = Promise.withResolvers<void>();
		const stream = new ReadableStream(
			{
				async pull(controller) {
					reading.resolve();
					await revoked.promise;
					controller.enqueue(Uint8Array.from(samplePdf()));
					controller.close();
				},
			},
			{ highWaterMark: 0 },
		);
		const result = f.client(path(f, "pdf"), {
			method: "POST",
			headers: { "content-type": "application/pdf" },
			body: stream,
			...{ duplex: "half" },
		});
		await reading.promise;
		try {
			await f.db.query("begin; set local lock_timeout = '1s'");
			try {
				const revokedRow =
					scope === "session"
						? await f.db.query(
								"update portal_session set revoked_at = now() where party_id = $1 and kind = 'client'",
								[f.member],
							)
						: await f.db.query(
								"update portal_enrollment set revoked_at = now() where deal_id = $1 and party_id = $2",
								[f.deal, f.member],
							);
				assert.equal(revokedRow.rowCount, 1);
				await f.db.query("commit");
			} catch (error) {
				await f.db.query("rollback");
				throw error;
			}
		} finally {
			revoked.resolve();
			await result;
		}
		assert.equal((await result).status, 404);
		assert.equal(f.r2.calls.deleted, 1);
		assert.equal((await f.db.query("select from portal_upload")).rowCount, 0);
		assert.equal((await f.db.query("select from home_update")).rowCount, 0);
	});
}

test("Q09 holds a quarantined file until the optional clean verdict without storing or exposing it early", async (t) => {
	const f = await laneCFixture(t);
	const target = path(f, "pdf");
	const scans: (number | undefined)[] = [];
	const held = await portalUpload(
		await f.context(target, withBytes(samplePdf(), "application/pdf")),
		portalNotFound,
		async () => {
			scans.push(await openTransactions(f));
			return "checking";
		},
	);
	assert.equal(held.status, 202);
	assert.deepEqual(await held.json(), {
		state: "checking",
		message: "Uploaded — checking file",
	});
	assert.equal((await f.db.query("select from portal_upload")).rowCount, 0);
	assert.equal(f.notices.length, 0);
	const ready = await portalUpload(
		await f.context(target, {
			method: "POST",
			headers: { "Content-Type": "application/pdf" },
		}),
		portalNotFound,
		async () => {
			scans.push(await openTransactions(f));
			return "clean";
		},
	);
	assert.equal(ready.status, 201);
	assert.deepEqual(scans, [0, 0]);
	assert.equal(f.r2.calls.opened, 1);
	await f.pending();
	assert.equal(f.notices.length, 1);
});

test("DC-5 notifies both partners of the requested file and keeps phone push generic", async (t) => {
	const f = await laneCFixture(t);
	const secondPartner = randomUUID();
	const label = `Requested file ${"a".repeat(170)}`;
	await f.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${secondPartner}', 'person', 'Example fellow partner');
		insert into app_user (id, slug, is_account_partner) values ('${secondPartner}', 'partner_b', true);
		update portal_document_request set label = '${label}' where id = '${f.request}';
		commit;`);
	const summary = `Example client uploaded ${label.slice(0, 159)}…`;
	const push = await f.enablePush();
	const target = path(f, "pdf");
	const result = await f.client(
		target,
		withBytes(samplePdf(), "application/pdf"),
	);
	assert.equal(result.status, 201);
	const { upload_id } = await result.json<{ upload_id: string }>();
	assert.equal(
		(await f.client(target, withBytes(samplePdf(), "application/pdf"))).status,
		200,
	);
	await f.pending();
	for (const [slug, userId] of [
		["partner_a", f.owner],
		["partner_b", secondPartner],
	] as const) {
		const cards = await nextPartnerRead(f.connectionString, slug, (tx) =>
			readHomeUpdates(tx, userId, 20, "dashboard"),
		);
		assert.equal(cards.length, 1);
		assert.partialDeepStrictEqual(cards[0], {
			title: summary,
			tile: "inbox",
			kind_label: "Client portal",
			open_url: `/deals?deal=${f.deal}&tab=client-portal`,
			checklist_item_ref: `client-portal:upload:${upload_id}`,
			due_on: null,
			late_target: false,
		});
	}
	await f.db.query(`begin;
		set local engine.job = 'old_system';
		update party set name = '' where id = '${f.member}';
		commit;`);
	const replied = await f.client(`/deals/${f.deal}/messages`, {
		method: "POST",
		body: new URLSearchParams({
			body: "Example private reply\nExample second line",
			idempotency_key: randomUUID(),
		}),
	});
	assert.equal(replied.status, 303);
	await f.pending();

	const { rows } = await f.db.query<{
		event_id: string;
		target_ref: string | null;
		next_due_at: Date;
		update_id: string;
		what: string;
	}>(
		`select event_id, target_ref, next_due_at, update_id, what
		 from partner_push_delivery q join partner_push_event e on e.id = q.event_id
		 join home_update u on u.id = e.update_id order by next_due_at`,
	);
	assert.equal(rows.length, 2);
	const [delivery, messageDelivery] = rows;
	assert.ok(delivery && messageDelivery);
	assert.equal(
		messageDelivery.what,
		'A client sent a portal message: "Example private reply"',
	);
	assert.equal(messageDelivery.target_ref, null);
	assert.equal(delivery.event_id, delivery.update_id);
	assert.equal(delivery.what, summary);
	assert.equal(delivery.target_ref, null);
	let sent = 0;
	const quietUntil = await drainPhonePush({
		...push,
		now: messageDelivery.next_due_at,
		async send() {
			sent++;
			return { kind: "accepted" };
		},
	});
	assert.equal(sent, 0);
	assert.ok(quietUntil && quietUntil > messageDelivery.next_due_at.getTime());
	const pushes: PhoneDelivery[] = [];
	await drainPhonePush({
		...push,
		now: new Date(Math.ceil(quietUntil)),
		async send(job) {
			pushes.push(job);
			return { kind: "accepted" };
		},
	});
	assert.deepEqual(pushes.map(({ portal_notice }) => portal_notice).sort(), [
		"message",
		"upload",
	]);
	assert.ok(pushes.every(({ target_ref }) => target_ref === null));
});

const reviewBody = (decision: "needs_reupload") => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ decision, note: "Example page 2 is missing" }),
});
const uploadRows = async (f: Awaited<ReturnType<typeof laneCFixture>>) =>
	(
		await f.db.query<{ state: string }>(
			"select state from portal_upload order by created_at, id",
		)
	).rows.map(({ state }) => state);

test("S03 a file returned while a slow upload of the same bytes is in flight leaves the request open", async (t) => {
	const f = await laneCFixture(t);
	const release = Promise.withResolvers<void>();
	const reading = Promise.withResolvers<void>();
	const stream = new ReadableStream(
		{
			async pull(controller) {
				reading.resolve();
				await release.promise;
				controller.enqueue(Uint8Array.from(samplePdf()));
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	const slow = f.client(path(f, "pdf"), {
		method: "POST",
		headers: { "content-type": "application/pdf" },
		body: stream,
		...{ duplex: "half" },
	});
	await reading.promise;
	let fast: Response;
	try {
		fast = await f.client(
			path(f, "pdf"),
			withBytes(samplePdf(), "application/pdf"),
		);
		assert.equal(fast.status, 201);
		const { upload_id } = await fast.json<{ upload_id: string }>();
		assert.equal(
			(
				await f.partner(
					`requests/${upload_id}/review`,
					reviewBody("needs_reupload"),
				)
			).status,
			200,
		);
	} finally {
		release.resolve();
	}
	assert.equal((await slow).status, 503);
	await f.pending();
	assert.deepEqual(await uploadRows(f), ["needs_reupload"]);
	assert.equal(
		(await f.client(path(f, "pdf"), withBytes(samplePdf(), "application/pdf")))
			.status,
		409,
	);
	assert.deepEqual(await uploadRows(f), ["needs_reupload"]);
});

test("S03 a returned file missing from storage cannot be compared, so the same size is refused and the request stays open", async (t) => {
	const f = await laneCFixture(t);
	const first = await f.client(
		path(f, "pdf"),
		withBytes(samplePdf(), "application/pdf"),
	);
	const { upload_id } = await first.json<{ upload_id: string }>();
	await f.pending();
	await f.partner(`requests/${upload_id}/review`, reviewBody("needs_reupload"));
	const {
		rows: [returned],
	} = await f.db.query<{ quarantine_key: string }>(
		"select quarantine_key from portal_upload where id = $1",
		[upload_id],
	);
	assert.ok(returned);
	f.r2.objects.delete(returned.quarantine_key);
	const again = await f.client(
		path(f, "pdf"),
		withBytes(samplePdf(), "application/pdf"),
	);
	assert.equal(again.status, 503);
	assert.deepEqual(await uploadRows(f), ["needs_reupload"]);
	assert.equal(
		(
			await f.client(
				path(f, "pdf"),
				withBytes(samplePdf("/Example true"), "application/pdf"),
			)
		).status,
		201,
	);
});

test("S03 a retried staged attempt is compared as the file it records, not the retry body", async (t) => {
	const f = await laneCFixture(t);
	const staged = randomUUID();
	const held = await portalUpload(
		await f.context(
			path(f, "pdf", staged),
			withBytes(samplePdf(), "application/pdf"),
		),
		portalNotFound,
		async () => "checking",
	);
	assert.equal(held.status, 202);
	const copy = await f.client(
		path(f, "pdf"),
		withBytes(samplePdf(), "application/pdf"),
	);
	assert.equal(copy.status, 201);
	const { upload_id } = await copy.json<{ upload_id: string }>();
	await f.pending();
	await f.partner(`requests/${upload_id}/review`, reviewBody("needs_reupload"));
	const retry = await portalUpload(
		await f.context(
			path(f, "pdf", staged),
			withBytes(samplePdf("/Example true"), "application/pdf"),
		),
		portalNotFound,
		async () => "clean",
	);
	assert.equal(retry.status, 409);
	assert.deepEqual(await uploadRows(f), ["needs_reupload"]);
});

type Fixture = Awaited<ReturnType<typeof laneCFixture>>;
const fileA = samplePdf("/Example a");
const fileB = samplePdf("/Example b");

async function quarantineKey(f: Fixture, upload: string) {
	const { rows } = await f.db.query<{ quarantine_key: string }>(
		"select quarantine_key from portal_upload where id = $1",
		[upload],
	);
	assert.ok(rows[0]);
	return rows[0].quarantine_key;
}

async function uploadAndReturn(f: Fixture, bytes: Buffer) {
	const result = await f.client(
		path(f, "pdf"),
		withBytes(bytes, "application/pdf"),
	);
	assert.equal(result.status, 201);
	const { upload_id } = await result.json<{ upload_id: string }>();
	await f.pending();
	assert.equal(
		(
			await f.partner(
				`requests/${upload_id}/review`,
				reviewBody("needs_reupload"),
			)
		).status,
		200,
	);
	return quarantineKey(f, upload_id);
}

async function downloadsB(f: Fixture, retry: Response) {
	assert.equal(retry.status, 201);
	const { upload_id } = await retry.json<{ upload_id: string }>();
	await f.pending();
	for (const download of [
		await f.partner(`requests/${upload_id}/file`),
		await f.client(`/files/${upload_id}`),
	]) {
		assert.equal(download.status, 200);
		assert.deepEqual(Buffer.from(await download.arrayBuffer()), fileB);
	}
}

test("S03 a same-attempt retry keeps the file it records when the first try is rolled back by a later return", async (t) => {
	const f = await laneCFixture(t);
	const attempt = randomUUID();
	const { bucket } = f.r2;
	const put = bucket.put.bind(bucket);
	const get = bucket.get.bind(bucket);
	const placed = Promise.withResolvers<void>();
	const resumeFirst = Promise.withResolvers<void>();
	let pausePut = true;
	t.mock.method(bucket, "put", async (...args: Parameters<typeof put>) => {
		const object = await put(...args);
		if (object && pausePut) {
			pausePut = false;
			placed.resolve();
			await resumeFirst.promise;
		}
		return object;
	});
	let heldKey: string | null = null;
	const readingA = Promise.withResolvers<void>();
	const resumeRetry = Promise.withResolvers<void>();
	t.mock.method(bucket, "get", async (key: string, options?: R2GetOptions) => {
		if (key === heldKey) {
			heldKey = null;
			readingA.resolve();
			await resumeRetry.promise;
		}
		return get(key, options);
	});
	const first = f.client(
		path(f, "pdf", attempt),
		withBytes(fileB, "application/pdf"),
	);
	await placed.promise;
	heldKey = await uploadAndReturn(f, fileA);
	const retry = f.client(
		path(f, "pdf", attempt),
		withBytes(fileB, "application/pdf"),
	);
	await readingA.promise;
	resumeFirst.resolve();
	assert.equal((await first).status, 503);
	resumeRetry.resolve();
	await downloadsB(f, await retry);
});

test("S03 a failed read of a returned file never deletes the file a same-attempt retry recorded", async (t) => {
	const f = await laneCFixture(t);
	const attempt = randomUUID();
	const keyA = await uploadAndReturn(f, fileA);
	const { bucket } = f.r2;
	const get = bucket.get.bind(bucket);
	const readingA = Promise.withResolvers<void>();
	const failRead = Promise.withResolvers<void>();
	let holdA = true;
	t.mock.method(bucket, "get", async (key: string, options?: R2GetOptions) => {
		if (key === keyA && holdA) {
			holdA = false;
			readingA.resolve();
			await failRead.promise;
			throw new Error("Example R2 read failure");
		}
		return get(key, options);
	});
	const first = f.client(
		path(f, "pdf", attempt),
		withBytes(fileB, "application/pdf"),
	);
	await readingA.promise;
	let retry: Response;
	try {
		retry = await f.client(
			path(f, "pdf", attempt),
			withBytes(fileB, "application/pdf"),
		);
	} finally {
		failRead.resolve();
	}
	assert.equal((await first).status, 503);
	await downloadsB(f, retry);
});
