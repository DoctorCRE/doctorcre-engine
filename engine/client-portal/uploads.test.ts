import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { drainPhonePush } from "../phone-push/outbox.ts";
import { FILE_LIMIT } from "./file-check.ts";
import {
	laneCFixture,
	sampleJpeg,
	samplePdf,
	samplePng,
} from "./uploads.test-support.ts";
import { portalUpload } from "./uploads.ts";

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
			[[{ what: "A client uploaded a requested file" }]],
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
	const held = await f.context(
		target,
		(ctx) => portalUpload(ctx, async () => "checking"),
		withBytes(samplePdf(), "application/pdf"),
	);
	assert.ok(held instanceof Response);
	assert.equal(held.status, 202);
	assert.deepEqual(await held.json(), {
		state: "checking",
		message: "Uploaded — checking file",
	});
	assert.equal((await f.db.query("select from portal_upload")).rowCount, 0);
	assert.equal(f.notices.length, 0);
	const ready = await f.context(
		target,
		(ctx) => portalUpload(ctx, async () => "clean"),
		{ method: "POST", headers: { "Content-Type": "application/pdf" } },
	);
	assert.ok(
		ready &&
			typeof ready === "object" &&
			"response" in ready &&
			ready.response instanceof Response &&
			"afterCommit" in ready &&
			typeof ready.afterCommit === "function",
	);
	assert.equal(ready.response.status, 201);
	assert.equal(f.r2.calls.opened, 1);
	await ready.afterCommit();
	assert.equal(f.notices.length, 1);
});

test("DC-5 admits one generic owner push after commit and honors quiet hours", async (t) => {
	const f = await laneCFixture(t);
	const push = await f.enablePush();
	const target = path(f, "pdf");
	const result = await f.client(
		target,
		withBytes(samplePdf(), "application/pdf"),
	);
	assert.equal(result.status, 201);
	assert.equal(
		(await f.client(target, withBytes(samplePdf(), "application/pdf"))).status,
		200,
	);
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
		 join home_update u on u.id = e.update_id`,
	);
	assert.equal(rows.length, 1);
	const [delivery] = rows;
	assert.ok(delivery);
	assert.equal(delivery.event_id, delivery.update_id);
	assert.equal(delivery.what, "A client uploaded a requested file");
	assert.equal(delivery.target_ref, null);
	let sent = 0;
	const quietUntil = await drainPhonePush({
		...push,
		now: delivery.next_due_at,
		async send() {
			sent++;
			return { kind: "accepted" };
		},
	});
	assert.equal(sent, 0);
	assert.ok(quietUntil && quietUntil > delivery.next_due_at.getTime());
	await drainPhonePush({
		...push,
		now: new Date(Math.ceil(quietUntil)),
		async send(job) {
			assert.equal(job.portal_notice, "upload");
			sent++;
			return { kind: "accepted" };
		},
	});
	assert.equal(sent, 1);
});
