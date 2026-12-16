import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, describe, type TestContext, test } from "node:test";
import { readReleasedAttention } from "./attention-sweeps.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import sendLater from "./fixtures/home-mail-send-later.json" with {
	type: "json",
};
import fixture from "./fixtures/home-mail-send-outcomes.json" with {
	type: "json",
};
import { channelTest } from "./live/test-channel.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { storeReplyDraft } from "./reply-drafts.ts";
import { sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { readSchema } from "./test-copy.ts";
import { type Caller, doorTest } from "./test-door.ts";
import {
	followUpBindings,
	followUpQuote,
	openAiReply,
	quietDeal,
	quietEmail,
	seedLegacyFollowUps,
} from "./test-follow-up.ts";

const { db, setup, cleanup, save, writerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const job = { job: "mail_capture", for_user: "alex" };
const mail = {
	to: "doctor@example.com",
	cc: "blair@example.com",
	subject: "Re: Café ☕",
	body: 'Thanks!\n"See you"',
};
const post = (path: string, args: object, caller: Caller = job) =>
	save(caller, path, { idempotency_key: randomUUID(), ...args });
const submit = (draft: unknown, args: object = {}, user = "alex") =>
	save({ user }, `reply-drafts/${draft}/submission`, {
		idempotency_key: randomUUID(),
		version: 1,
		...mail,
		document_ids: [],
		...args,
	});
const list = (query = "", caller: Caller = job) =>
	save(caller, `reply-drafts${query}`, {}, "GET");
const draftArgs = (n: number) => ({
	activity_id: id(n),
	subject: mail.subject,
	body: mail.body,
	evidence: "Please reply",
});
async function draft(n: number, caller = job) {
	const [status, body] = await post("reply-drafts", draftArgs(n), caller);
	assert.equal(status, 201);
	assert.ok(typeof body.draft_id === "string");
	return body.draft_id;
}
async function approved(n: number) {
	const d = await draft(n);
	const [status, a] = await submit(d);
	assert.equal(status, 200);
	return { d, a };
}
before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into party (id, kind, name) values ('${id(1)}', 'person', 'Alex Example'), ('${id(2)}', 'person', 'Blair Example');
 insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'alex', true), ('${id(2)}', 'blair', true);
 insert into party_email (party_id, address, label, is_primary) values
 ('${id(1)}', 'alex@example.test', 'work', true), ('${id(2)}', '${mail.cc}', 'work', true);
 insert into activity (id, kind, happened_at) select v, 'email', '2026-01-02T12:00:00Z' from unnest(array[${Array.from({ length: 27 }, (_, i) => `'${id(i + 10)}'`).join(",")}]::uuid[]) v;
 update activity set happened_at = '2026-01-01T12:00:00Z' where id in ('${id(25)}', '${id(34)}', '${id(35)}');
 insert into document (id, name, r2_key) values ('${id(50)}', 'Example plan', 'example/plan.pdf');
 insert into email (activity_id, message_id, sender, subject, body) select id, '<' || id || '@example.test>', 'doctor@example.com', 'Example', 'Please reply' from activity;
 update email set conversation_id = 'ExampleThread' where activity_id in (${[22, 23, 24, 25, 29].map((n) => `'${id(n)}'`).join(",")});
 update email set conversation_id = 'examplethread' where activity_id = '${id(26)}';
 update email set conversation_id = 'ConcurrentThread' where activity_id in ('${id(30)}', '${id(31)}');
 update email set conversation_id = 'BackfilledThread' where activity_id between '${id(32)}' and '${id(34)}';
 update email set conversation_id = 'RollbackThread' where activity_id in ('${id(35)}', '${id(36)}');
 insert into activity_about (activity_id, party_id) select id, '${id(1)}' from activity;
 insert into email_mailbox (activity_id, user_id) select e.activity_id, u.id from email e cross join app_user u;
 commit;`);
});
after(cleanup);

test("a new store dismisses only its partner's pending draft in the same Outlook conversation", async () => {
	const { d: approvedDraft } = await approved(22);
	const { d: sentDraft, a: sent } = await approved(23);
	assert.equal(
		(
			await post(`reply-drafts/${sentDraft}/delivery`, {
				version: sent.version,
				sha256: sent.sha256,
				status: "sent",
				sent_item_id: "example-sent-23",
				sent_at: "2026-01-01T12:00:00Z",
			})
		)[0],
		200,
	);
	const { d: failedDraft, a: failed } = await approved(24);
	assert.equal(
		(
			await post(`reply-drafts/${failedDraft}/delivery`, {
				version: failed.version,
				sha256: failed.sha256,
				status: "failed",
				reason: "unconfirmed_after_30",
			})
		)[0],
		200,
	);
	const older = await draft(25);
	const otherPartner = await draft(25, { ...job, for_user: "blair" });
	const otherConversation = await draft(26);
	const noConversation = [await draft(27), await draft(28)];

	const newer = await draft(29);
	assert.deepEqual(
		await post("reply-drafts", { ...draftArgs(25), body: "Changed" }),
		[200, { draft_id: older, version: 1, existing: true }],
	);
	const [status, refusal] = await submit(older);
	assert.deepEqual(
		[status, refusal.error, refusal.version],
		[409, "draft_changed", 1],
	);
	const { rows } = await db.query(
		"select id, status from reply_draft where email_activity_id between $1 and $2",
		[id(22), id(29)],
	);
	assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.status])), {
		[older]: "dismissed",
		[approvedDraft]: "approved",
		[sentDraft]: "sent",
		[failedDraft]: "failed",
		...Object.fromEntries(
			[newer, otherPartner, otherConversation, ...noConversation].map((d) => [
				d,
				"pending",
			]),
		),
	});
	const history = await db.query(
		`select old_value ->> 'status' as previous, new_value ->> 'status' as current,
			new_value ->> 'dismiss_reason' as reason, changed_by_job, changed_for_user_id
		from change where table_name = 'reply_draft' and record ->> 'id' = $1 and action = 'update'`,
		[older],
	);
	assert.deepEqual(history.rows, [
		{
			previous: "pending",
			current: "dismissed",
			reason: "Replaced by a newer reply draft in this conversation",
			changed_by_job: "mail_capture",
			changed_for_user_id: id(1),
		},
	]);
});

test("overlapping stores in the same conversation leave the highest activity id pending when times tie", async () => {
	const drafts = await Promise.all([draft(30), draft(31)]);
	const { rows } = await db.query(
		"select status from reply_draft where id = any($1::uuid[]) order by email_activity_id",
		[drafts],
	);
	assert.deepEqual(rows, [{ status: "dismissed" }, { status: "pending" }]);
});

test("an older email or a lower activity id at the same time cannot replace the newest email's draft", async () => {
	const newest = await draft(33);
	const tied = await draft(32);
	const older = await draft(34);
	const { rows } = await db.query(
		"select id, status from reply_draft where id = any($1::uuid[]) order by email_activity_id",
		[[tied, newest, older]],
	);
	assert.deepEqual(rows, [
		{ id: tied, status: "dismissed" },
		{ id: newest, status: "pending" },
		{ id: older, status: "dismissed" },
	]);
});

test("a receipt failure rolls back the new draft, earlier dismissal, and change history", async () => {
	const earlier = await draft(35);
	const key = randomUUID();
	await db.query(`alter table save_receipt add constraint test_reply_receipt_refused
		check (idempotency_key <> '${key}')`);
	const [status, refusal] = await save(job, "reply-drafts", {
		...draftArgs(36),
		idempotency_key: key,
	});
	assert.deepEqual([status, refusal.rule], [422, "test_reply_receipt_refused"]);
	const { rows } = await db.query(
		"select id, status, revision, decided_at, dismiss_reason from reply_draft where email_activity_id in ($1, $2)",
		[id(35), id(36)],
	);
	assert.deepEqual(rows, [
		{
			id: earlier,
			status: "pending",
			revision: 1,
			decided_at: null,
			dismiss_reason: null,
		},
	]);
	const history = await db.query(
		"select action from change where table_name = 'reply_draft' and record ->> 'id' = $1",
		[earlier],
	);
	assert.deepEqual(history.rows, [{ action: "insert" }]);
});

test("a draft is stored once per email and owner, submissions freeze the known UTF-8 digest", async () => {
	const args = {
		idempotency_key: randomUUID(),
		activity_id: id(10),
		subject: mail.subject,
		body: mail.body,
		evidence: "Please reply",
	};
	assert.equal(
		(await post("reply-drafts", { ...args, to: mail.to, cc: mail.cc }))[0],
		400,
	);
	const first = await save(job, "reply-drafts", args);
	assert.equal(first[0], 201);
	assert.deepEqual(await save(job, "reply-drafts", args), [
		201,
		{ ...first[1], replayed: true },
	]);
	const d = first[1].draft_id;
	assert.deepEqual(
		await post("reply-drafts", {
			...args,
			idempotency_key: randomUUID(),
			body: "Changed",
		}),
		[200, { draft_id: d, version: 1, existing: true }],
	);
	assert.equal(
		(await save(job, "reply-drafts", { ...args, body: "Changed" }))[1].error,
		"key_reuse",
	);
	assert.equal((await submit(d, {}, "blair"))[1].error, "not_mailbox_owner");
	const [status, a] = await submit(d);
	assert.equal(status, 200);
	// Python hashlib.sha256(json.dumps(..., separators=(',', ':'), ensure_ascii=False).encode()).hexdigest().
	assert.equal(
		a.sha256,
		"9f665f453cf3e2ac4d37cab25bfdd63100f427151bd8378e3fa42d77af60b17f",
	);
	assert.equal(a.version, 2);
	const [conflict, refusal] = await submit(d);
	assert.deepEqual(
		[conflict, refusal.error, refusal.version],
		[409, "version_conflict", 2],
	);
	const box = (await list())[1];
	assert.equal(box.owner, "alex");
	assert.ok(Array.isArray(box.drafts));
	assert.deepEqual(
		box.drafts.find((r: { draft_id: unknown }) => r.draft_id === d),
		{ draft_id: d, version: 2, ...mail, sha256: a.sha256, document_ids: [] },
	);
	assert.deepEqual(
		(await list("", { ...job, for_user: "blair" }))[1].drafts,
		[],
	);
});

test("delivery checks owner, version and digest; same sent item converges and a different one conflicts", async () => {
	const d = await draft(11);
	const path = `reply-drafts/${d}/delivery`;
	const sha256 = createHash("sha256")
		.update(JSON.stringify({ subject: mail.subject, body: mail.body }))
		.digest("hex");
	const pendingReceipt = {
		version: 1,
		sha256,
		status: "sent",
		sent_item_id: "example-sent-11",
		sent_at: "2026-01-01T12:00:00Z",
	};
	const unapproved = await post(path, pendingReceipt);
	assert.equal(unapproved[0], 409);
	assert.partialDeepStrictEqual(unapproved[1], {
		error: "draft_changed",
		version: 1,
	});
	const [approvedStatus, a] = await submit(d);
	assert.equal(approvedStatus, 200);
	assert.equal(a.sha256, sha256);
	const receipt = { ...pendingReceipt, version: a.version };
	assert.equal(
		(await post(path, receipt, { ...job, for_user: "blair" }))[1].error,
		"not_mailbox_owner",
	);
	for (const changed of [{ version: 1 }, { sha256: "0".repeat(64) }])
		assert.equal(
			(await post(path, { ...receipt, ...changed }))[1].error,
			"draft_changed",
		);
	const args = { idempotency_key: randomUUID(), ...receipt };
	assert.deepEqual(await save(job, path, args), [
		200,
		{ draft_id: d, version: 2, status: "sent" },
	]);
	assert.equal((await save(job, path, args))[1].replayed, true);
	assert.equal((await post(path, receipt))[0], 200);
	const conflict = await post(path, {
		...receipt,
		sent_item_id: "example-other",
	});
	assert.equal(conflict[1].error, "already_sent");
	assert.equal(conflict[1].sent_item_id, receipt.sent_item_id);
	const late = await post(path, {
		version: 2,
		sha256: a.sha256,
		status: "failed",
		reason: "late",
	});
	assert.equal(late[0], 409);
	assert.partialDeepStrictEqual(late[1], {
		error: "draft_changed",
		version: 2,
	});
});

test("database rules allow aborted resubmission and unconfirmed reconciliation, and keep other failures final", async () => {
	for (const [n, reason] of [
		[12, "aborted_before_dispatch"],
		[13, "unconfirmed_after_30"],
		[14, "permanent"],
	] as const) {
		const { d, a } = await approved(n);
		const path = `reply-drafts/${d}/delivery`;
		assert.equal(
			(
				await post(path, {
					version: 2,
					sha256: a.sha256,
					status: "failed",
					reason,
				})
			)[0],
			200,
		);
		const again = await submit(d, { version: 2 });
		assert.equal(again[0], reason === "aborted_before_dispatch" ? 200 : 422);
		if (reason === "aborted_before_dispatch") {
			assert.equal(again[1].version, 3);
			assert.equal(
				(
					await post(path, {
						version: 2,
						sha256: a.sha256,
						status: "failed",
						reason,
					})
				)[1].error,
				"draft_changed",
			);
		}
		if (reason === "unconfirmed_after_30") {
			const box = (await list("?unconfirmed=true"))[1];
			assert.ok(Array.isArray(box.drafts));
			assert.ok(
				box.drafts.some((r: { draft_id: unknown }) => r.draft_id === d),
			);
			assert.equal(
				(
					await post(path, {
						version: 2,
						sha256: a.sha256,
						status: "sent",
						sent_item_id: "example-late-13",
						sent_at: "2026-01-02T12:00:00Z",
					})
				)[0],
				200,
			);
		}
	}
});

test("lists page by draft id, requests validate shape, and entrances stay separate", async () => {
	await approved(15);
	await approved(16);
	const first = (await list("?limit=1"))[1];
	assert.ok(Array.isArray(first.drafts));
	assert.equal(first.drafts.length, 1);
	assert.ok(first.next_cursor);
	const second = (await list(`?limit=1&after=${first.next_cursor}`))[1];
	assert.ok(Array.isArray(second.drafts));
	assert.notDeepEqual(first.drafts, second.drafts);
	for (const query of [
		"?limit=101",
		"?limit=",
		"?after=no",
		"?after=",
		"?unconfirmed=false",
		"?limit=1&limit=2",
	]) {
		const [status, refusal] = await list(query);
		assert.equal(status, 400, query);
		assert.equal(refusal.error, "invalid_field_value");
	}
	assert.equal(
		(await list("", { job: "agent", for_user: "alex" }))[1].error,
		"unknown_job",
	);
	assert.equal(
		(await list("", { job: "mail_capture" }))[1].error,
		"not_mailbox_owner",
	);
	assert.equal((await save({ user: "alex" }, "reply-drafts", {}))[0], 404);
	assert.equal((await post(`reply-drafts/${id(99)}/submission`, {}))[0], 404);
	const { d, a } = await approved(17);
	assert.equal(
		(
			await post(`reply-drafts/${d}/delivery`, {
				version: 2,
				sha256: a.sha256,
				status: "sent",
			})
		)[0],
		400,
	);
	assert.equal((await submit(d, { document_ids: ["invalid"] }))[0], 400);
});

test("attachments freeze with approval and a crossed submission cannot replace them", async () => {
	const d = await draft(18);
	const answers = await Promise.all([
		submit(d, { document_ids: [id(50)] }),
		submit(d, { document_ids: [] }),
	]);
	assert.deepEqual(answers.map((a) => a[0]).sort(), [200, 409]);
	const approved = answers.find((a) => a[0] === 200);
	assert.ok(approved);
	const docs = (
		await db.query(
			"select document_id from reply_draft_document where reply_draft_id = $1",
			[d],
		)
	).rows.map((r) => r.document_id);
	assert.deepEqual(docs, answers[0][0] === 200 ? [id(50)] : []);
	const box = (await list())[1];
	assert.ok(Array.isArray(box.drafts));
	assert.deepEqual(
		box.drafts.find((r: { draft_id: unknown }) => r.draft_id === d)
			.document_ids,
		docs,
	);
});

test("the owner can read, edit and decline a pending reply at its current revision", async () => {
	const d = await draft(36);
	const path = `reply-drafts/${d}`;
	const alex = { user: "alex" };
	const blair = { user: "blair" };
	const get = (caller: Caller = alex) => save(caller, path, {}, "GET");
	const [status, detail] = await get();
	assert.equal(status, 200);
	assert.deepEqual(detail, {
		managed_sender: { state: "ready", sender: "reply@example.test" },
		draft_id: d,
		version: 1,
		status: "pending",
		failure_reason: null,
		...mail,
		attachments: [],
		thread: [35, 36].map((n, i) => ({
			activity_id: id(n),
			sender_name: null,
			happened_at: `2026-01-0${i + 1}T12:00:00.000Z`,
			body: "Please reply",
			folded: null,
		})),
		source_activity: {
			id: id(36),
			kind: "email",
			sender: mail.to,
			sender_name: null,
			subject: "Example",
			body: "Please reply",
			happened_at: "2026-01-02T12:00:00.000Z",
		},
	});
	const otherDraft = await draft(36, { ...job, for_user: "blair" });
	assert.equal(
		(await save(blair, `reply-drafts/${otherDraft}`, {}, "GET"))[1].cc,
		"alex@example.test",
	);
	assert.equal((await get(blair))[0], 403);
	assert.equal((await get(job))[0], 404);

	const edit = {
		idempotency_key: randomUUID(),
		version: 1,
		subject: "Re: Example",
		body: "The plan is attached.",
	};
	const decline = {
		idempotency_key: randomUUID(),
		version: 2,
		reason: "  Ｄraft  Too SHORT! ",
	};
	const edited = { draft_id: d, version: 2, status: "pending" };
	assert.deepEqual(await save(alex, `${path}/edit`, edit), [200, edited]);
	assert.deepEqual(await save(alex, `${path}/edit`, edit), [
		200,
		{ ...edited, replayed: true },
	]);
	assert.partialDeepStrictEqual((await get())[1], {
		...edited,
		body: edit.body,
		subject: edit.subject,
	});
	for (const [action, args] of [
		["edit", edit],
		["dismissal", decline],
	] as const) {
		const route = `${path}/${action}`;
		const attempt = {
			...args,
			idempotency_key: randomUUID(),
			version: 1,
		};
		assert.equal((await save(blair, route, attempt))[0], 403);
		assert.equal((await save(job, route, attempt))[0], 404);
		const [stale, refusal] = await save(alex, route, attempt);
		assert.equal(stale, 409);
		assert.partialDeepStrictEqual(refusal, {
			error: "version_conflict",
			version: 2,
		});
	}
	assert.equal((await post(`${path}/dismissal`, { version: 2 }, alex))[0], 400);
	const dismissed = { draft_id: d, version: 3, status: "dismissed" };
	assert.deepEqual(await save(alex, `${path}/dismissal`, decline), [
		200,
		dismissed,
	]);
	assert.deepEqual(await save(alex, `${path}/dismissal`, decline), [
		200,
		{ ...dismissed, replayed: true },
	]);
	assert.partialDeepStrictEqual((await get())[1], dismissed);
	assert.deepEqual(
		(
			await db.query(
				"select signal from doc_preference_signal where source_action_id=$1",
				[`drop_reply/${d}/3`],
			)
		).rows,
		[{ signal: "drop_reply_too_short" }],
	);
	const [closed, refusal] = await post(
		`${path}/edit`,
		{ version: 3, subject: edit.subject, body: edit.body },
		alex,
	);
	assert.equal(closed, 409);
	assert.partialDeepStrictEqual(refusal, {
		error: "draft_changed",
		version: 3,
	});
});

test("reply approval freezes the other partner's work address and attached documents", async () => {
	const d = await draft(21);
	assert.equal(
		(await submit(d, { cc: "frozen@example.test", document_ids: [id(50)] }))[0],
		409,
	);
	assert.equal((await submit(d, { document_ids: [id(50)] }))[0], 200);
	const [status, detail] = await save(
		{ user: "alex" },
		`reply-drafts/${d}`,
		{},
		"GET",
	);
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(detail, {
		status: "approved",
		version: 2,
		to: mail.to,
		cc: mail.cc,
		attachments: [
			{ document_id: id(50), name: "Example plan", content_type: null },
		],
	});
});

test("an approved draft refuses edits and repeat approval and still records its receipt", async () => {
	const { d, a } = await approved(19);
	assert.partialDeepStrictEqual(
		await post(
			`reply-drafts/${d}/edit`,
			{ version: a.version, subject: "Revised subject", body: "Revised reply" },
			{ user: "alex" },
		),
		[409, { error: "draft_changed", version: a.version }],
	);
	const [status, refusal] = await submit(d, { version: 2 });
	assert.deepEqual(
		[status, refusal.error, refusal.rule],
		[422, "database_refused_the_statement", "reply_draft_sent_once"],
	);
	assert.deepEqual(
		await post(`reply-drafts/${d}/delivery`, {
			version: a.version,
			sha256: a.sha256,
			status: "sent",
			sent_item_id: "example-sent-19",
			sent_at: "2026-01-01T12:00:00Z",
		}),
		[200, { draft_id: d, version: 2, status: "sent" }],
	);
});

test("an invalid-recipient failure can be approved with corrected recipients and sent", async () => {
	const d = await draft(20);
	const [status, a] = await submit(d);
	assert.equal(status, 200);
	const path = `reply-drafts/${d}/delivery`;
	assert.equal(
		(
			await post(path, {
				version: 2,
				sha256: a.sha256,
				status: "failed",
				reason: "submission_recipients_invalid",
			})
		)[0],
		200,
	);
	const [again, corrected] = await submit(d, {
		version: 2,
		document_ids: [id(50)],
	});
	assert.equal(again, 200);
	assert.equal(corrected.version, 3);
	const box = (await list())[1];
	assert.ok(Array.isArray(box.drafts));
	assert.deepEqual(
		box.drafts.find((r: { draft_id: unknown }) => r.draft_id === d),
		{
			draft_id: d,
			version: 3,
			...mail,
			sha256: corrected.sha256,
			document_ids: [id(50)],
		},
	);
	assert.deepEqual(
		await post(path, {
			version: 3,
			sha256: corrected.sha256,
			status: "sent",
			sent_item_id: "example-sent-20",
			sent_at: "2026-01-01T12:00:00Z",
		}),
		[200, { draft_id: d, version: 3, status: "sent" }],
	);
});

describe("managed releases", () => {
	const { db, setup, cleanup, save, request, readerUrl, writerUrl } =
		doorTest();
	before(async () => {
		await setup();
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
 insert into party (id, kind, name) values ('${fixture.attempts.confirmed.mailbox_user_id}', 'person', 'Joe Example'),
 ('${id(3)}', 'person', 'Dell Example'), ('${id(4)}', 'person', 'Former Partner');
 insert into app_user (id, slug, is_account_partner) values ('${fixture.attempts.confirmed.mailbox_user_id}', 'joe', true),
 ('${id(3)}', 'dell', true), ('${id(4)}', 'former_partner', false);
 insert into party_email (party_id, address, label, is_primary) values
 ('${id(3)}', '${mail.cc}', 'work', true), ('${id(3)}', 'dell@example.test', 'work', false),
 ('${id(4)}', 'former@example.test', 'work', true);
commit;`);
	});
	after(cleanup);
	const post = (path: string, args: object, caller: Caller = managedJob) =>
		save(caller, path, { idempotency_key: randomUUID(), ...args });
	const list = (query = "", caller: Caller = managedJob) =>
		save(caller, `reply-drafts${query}`, {}, "GET");
	const submit = (draft: string, args: object = {}) =>
		post(
			`reply-drafts/${draft}/submission`,
			{ version: 1, ...mail, document_ids: [], ...args },
			managedOwner,
		);
	async function draft(n: number) {
		const [status, body] = await post("reply-drafts", draftArgs(n));
		assert.equal(status, 201, JSON.stringify(body));
		assert.ok(typeof body.draft_id === "string");
		return body.draft_id;
	}
	const managedJob = { job: "mail_capture", for_user: "joe" };
	const managedOwner = { user: "joe" };
	const managed = { delivery_contract: "managed" };

	async function managedMail(
		activity: string,
		conversation: string | null,
		sender = "doctor@example.test",
		visible = true,
		happenedAt = "2026-01-02T12:00:00Z",
	) {
		await db.query("begin");
		try {
			await db.query("select set_config('engine.job', 'old_system', true)");
			await db.query(
				"insert into activity (id, kind, happened_at) values ($1, 'email', $2)",
				[activity, happenedAt],
			);
			await db.query(
				"insert into email (activity_id, message_id, conversation_id, sender, subject, body) values ($1, $2, $3, $4, 'Example', 'Exact reply')",
				[activity, `<${activity}@example.test>`, conversation, sender],
			);
			await db.query(
				"insert into activity_about (activity_id, party_id) values ($1, $2)",
				[activity, id(3)],
			);
			if (visible)
				await db.query("insert into email_mailbox values ($1, $2)", [
					activity,
					fixture.attempts.confirmed.mailbox_user_id,
				]);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	}

	async function managedDraft(n: number) {
		await managedMail(id(n), `ManagedThread${n}`);
		return draft(n);
	}

	test("draft detail hides an assigned pending reply after its last mailbox copy is removed", async () => {
		const d = await managedDraft(315);
		const detail = () => save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		const [status, visible] = await detail();
		assert.equal(status, 200);
		assert.partialDeepStrictEqual(visible, {
			status: "pending",
			body: mail.body,
			cc: mail.cc,
			source_activity: { id: id(315), body: "Exact reply" },
		});
		await db.query(`begin; set local engine.job = 'mail_capture';
			delete from email_mailbox where activity_id = '${id(315)}'; commit;`);
		const [hiddenStatus, hidden] = await detail();
		assert.equal(hiddenStatus, 404);
		assert.equal(hidden.error, "not_found");
		assert.ok(!("body" in hidden || "source_activity" in hidden));
	});

	test("an old Worker draft without a sweep assignment disappears after its last mailbox copy is removed", async () => {
		const activity = id(316);
		const draftId = randomUUID();
		await managedMail(activity, "OverlapThread");
		await db.query(`begin; set local engine.job = 'old_system';
			insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, created_at)
			values ('${draftId}', '${activity}', '${fixture.attempts.confirmed.mailbox_user_id}',
				'old_system', 'Example reply', 'Draft text', 'Example evidence', '2026-01-02T13:00:00Z');
			commit;`);
		const tierTwo = () =>
			nextPartnerRead(readerUrl, managedOwner.user, async (tx, userId) => {
				assert.ok(userId);
				const items = await readReleasedAttention(
					tx,
					userId,
					"2026-01-02T14:00:00Z",
					2,
				);
				return items
					.filter((item) => item.source_id === draftId)
					.map((item) => item.unseen);
			});
		const read = (path: string) =>
			request(managedOwner, path, {}, { HOME_INBOX_READ_SCHEMA: "next" });
		const card = `home/cards/reply_draft:${draftId}`;
		const detail = `reply-drafts/${draftId}`;
		assert.deepEqual(await tierTwo(), [false]);
		assert.equal((await read(card)).status, 200);
		assert.equal((await read(detail)).status, 200);

		await db.query(`begin; set local engine.job = 'mail_capture';
			delete from email_mailbox where activity_id = '${activity}'; commit;`);
		assert.deepEqual(await tierTwo(), []);
		const [hiddenCard, hiddenDetail] = await Promise.all([
			read(card),
			read(detail),
		]);
		assert.deepEqual([hiddenCard.status, hiddenDetail.status], [404, 404]);
		for (const response of [hiddenCard, hiddenDetail]) {
			const body: unknown = await response.json();
			assert.ok(isArguments(body));
			assert.equal(body.error, "not_found");
			assert.ok(
				!("body" in body || "source_activity" in body || "thread" in body),
			);
		}
	});

	for (const [n, contract] of [
		[901, managed],
		[902, {}],
	] as const) {
		test(`reply approval blocks unfilled slots for ${n === 901 ? "managed" : "legacy"} delivery`, async () => {
			const draftId = await managedDraft(n);
			const fields = {
				subject: "Re: [[FILL:  Offer ]]",
				body: "Term: [[CHOOSE: 5 years | 10 years]]\nAllowance: [[FILL:",
			};
			const [editStatus] = await post(
				`reply-drafts/${draftId}/edit`,
				{ version: 1, ...fields },
				managedOwner,
			);
			assert.equal(editStatus, 200);
			const state = () =>
				db
					.query(
						"select status, revision, subject, body from reply_draft where id = $1",
						[draftId],
					)
					.then(({ rows: [row] }) => row);
			const before = await state();
			assert.deepEqual(before, { status: "pending", revision: 2, ...fields });
			const release = () =>
				db.query("select 1 from reply_draft_release where draft_id = $1", [
					draftId,
				]);
			const key = randomUUID();
			const [status, refusal] = await submit(draftId, {
				...contract,
				...fields,
				rewrite_id: null,
				version: 2,
				idempotency_key: key,
			});
			assert.equal(status, 409);
			assert.partialDeepStrictEqual(refusal, {
				error: "unfilled_template_slots",
				version: 2,
			});
			assert.deepEqual(refusal.slots, [
				{ field: "subject", marker: "[[FILL:  Offer ]]" },
				{ field: "body", marker: "[[CHOOSE: 5 years | 10 years]]" },
				{ field: "body", marker: "[[FILL:" },
			]);
			assert.deepEqual(await state(), before);
			assert.equal((await release()).rowCount, 0);
			const signals = async () =>
				(
					await db.query(
						"select signal from doc_preference_signal where source_action_id like $1",
						[`reply/${draftId}/%`],
					)
				).rows;
			assert.deepEqual(await signals(), []);
			assert.equal(
				(
					await db.query(
						"select 1 from save_receipt where idempotency_key = $1",
						[key],
					)
				).rowCount,
				0,
			);
			const [approved, result] = await submit(draftId, {
				...contract,
				rewrite_id: null,
				body: "Thanks",
				version: 2,
			});
			assert.equal(approved, 200, JSON.stringify(result));
			assert.equal((await release()).rowCount, n === 901 ? 1 : 0);
			assert.deepEqual(await signals(), [{ signal: "shorter_drafts_for" }]);
		});
	}

	const approveManaged = (draftId: string, args: object = {}) =>
		submit(draftId, { ...managed, ...args });

	async function managedRelease(draftId: string, args: object = {}) {
		const result = await approveManaged(draftId, args);
		assert.equal(result[0], 200, JSON.stringify(result[1]));
		return result[1];
	}

	const releaseJob = (draftId: string, action: string, args: object = {}) =>
		post(`reply-drafts/${draftId}/${action}`, args, managedJob);

	const { scheduled_for } = sendLater;

	test("unavailable Outlook profiles cannot schedule, approve, or reroute a reply", async () => {
		const draftId = await managedDraft(9904);
		const path = `reply-drafts/${draftId}`;
		const profile = {
			mailbox_user_id: fixture.attempts.confirmed.mailbox_user_id,
			sender: "private@example.test",
			saved_item_verified: true,
			sent_copy_verified: true,
			checked_at: new Date().toISOString(),
			valid_until: new Date(Date.now() + 60_000).toISOString(),
		};
		const read = (path: string, source?: unknown) =>
			request(
				managedOwner,
				path,
				{ method: "GET" },
				{ OUTLOOK_REPLY_SENDER: source },
			);
		for (const [state, source] of [
			["unavailable", undefined],
			["unavailable", { profiles: async () => [] }],
			[
				"unavailable",
				{
					profiles: async () => {
						throw Error("private");
					},
				},
			],
			[
				"unavailable",
				{ profiles: async () => [{ ...profile, mailbox_user_id: id(3) }] },
			],
			[
				"unavailable",
				{ profiles: async () => [{ ...profile, sent_copy_verified: false }] },
			],
			[
				"stale",
				{
					profiles: async () => [
						{ ...profile, valid_until: new Date(0).toISOString() },
					],
				},
			],
			["ambiguous", { profiles: async () => [profile, profile] }],
		] as const) {
			const sender = await read("reply-drafts/sender", source);
			assert.equal(sender.status, 200);
			assert.deepEqual(await sender.json(), { state });
			assert.partialDeepStrictEqual(await (await read(path, source)).json(), {
				managed_sender: { state },
				status: "pending",
				version: 1,
				body: mail.body,
			});
			assert.equal(
				(await read(`${path}/schedule-preview?choice=monday`, source)).status,
				422,
			);
			for (const time of [{ scheduled_for }, {}]) {
				const refused = await request(
					managedOwner,
					`${path}/submission`,
					{
						method: "POST",
						body: JSON.stringify({
							idempotency_key: randomUUID(),
							version: 1,
							...mail,
							document_ids: [],
							...managed,
							...time,
						}),
					},
					{ OUTLOOK_REPLY_SENDER: source },
				);
				assert.equal(refused.status, 422);
				assert.partialDeepStrictEqual(await refused.json(), {
					error: "managed_transport_unavailable",
					reason: state,
				});
			}
		}
		assert.equal(
			(
				await db.query(
					"select 1 from reply_draft_release where draft_id = $1",
					[draftId],
				)
			).rowCount,
			0,
		);
		await managedRelease(draftId, { scheduled_for });
		const action = (verb: string) =>
			request(
				managedOwner,
				`${path}/${verb}`,
				{
					method: "POST",
					body: JSON.stringify({ idempotency_key: randomUUID(), version: 2 }),
				},
				{ OUTLOOK_REPLY_SENDER: undefined },
			);
		assert.equal((await action("send-now")).status, 422);
		assert.partialDeepStrictEqual(await (await action("cancel")).json(), {
			status: "pending",
			state: "cancelled",
		});
	});

	test("send later previews both presets in the saved zone and refuses ambiguous, missing and past picks", async (t) => {
		const d = await managedDraft(300);
		const preview = (query: string) =>
			save(
				managedOwner,
				`reply-drafts/${d}/schedule-preview?${query}`,
				{},
				"GET",
			);
		t.mock.timers.enable({
			apis: ["Date"],
			now: Date.parse("2099-07-06T12:00:00Z"),
		});
		assert.partialDeepStrictEqual((await preview("choice=monday"))[1], {
			scheduled_for,
			time_zone: "America/Chicago",
		});
		assert.partialDeepStrictEqual((await preview("choice=tomorrow"))[1], {
			scheduled_for: "2099-07-07T13:00:00.000Z",
		});
		t.mock.timers.setTime(Date.parse("2099-07-06T13:00:00Z"));
		assert.partialDeepStrictEqual((await preview("choice=monday"))[1], {
			scheduled_for: "2099-07-13T13:00:00.000Z",
		});
		t.mock.timers.setTime(Date.parse("2099-01-01T00:00:00Z"));
		for (const local of ["2099-03-08T02:30", "2099-11-01T01:30"]) {
			const [status, refusal] = await preview(
				`choice=pick&local_time=${local}`,
			);
			assert.equal(status, 422);
			assert.equal(refusal.error, "pick_another_send_time");
		}
		assert.equal(
			(await preview("choice=pick&local_time=2098-12-30T10:00"))[0],
			422,
		);
		for (const query of [
			"choice=later",
			"choice=monday&local_time=2099-07-06T08:00",
			"choice=pick&local_time=2099-07-06T24:00",
			"choice=monday&choice=tomorrow",
		]) {
			const [status, refusal] = await preview(query);
			assert.equal(status, 400, query);
			assert.deepEqual(refusal.fields, ["choice", "local_time"]);
		}
		for (const query of [
			"choice=later",
			"choice=monday&local_time=2099-07-06T08:00",
			"choice=pick&local_time=2099-07-06T24:00",
		]) {
			const [status, refusal] = await save(
				managedOwner,
				`reply-drafts/${id(998)}/schedule-preview?${query}`,
				{},
				"GET",
			);
			assert.equal(status, 400, query);
			assert.equal(refusal.error, "invalid_field_value");
		}
		await db.query(
			"begin; set local engine.job = 'old_system'; insert into user_preference (user_id, time_zone) select id, 'Asia/Kathmandu' from app_user where slug = 'joe'; commit",
		);
		try {
			assert.partialDeepStrictEqual(
				(await preview("choice=pick&local_time=2099-07-06T08:00"))[1],
				{
					scheduled_for: "2099-07-06T02:15:00.000Z",
					time_zone: "Asia/Kathmandu",
				},
			);
		} finally {
			await db.query(
				"begin; set local engine.job = 'old_system'; delete from user_preference where user_id in (select id from app_user where slug = 'joe'); commit",
			);
		}
	});

	const ownerAction = (d: string, action: string, version = 2) =>
		post(`reply-drafts/${d}/${action}`, { version }, managedOwner);
	const releaseQueue = () =>
		save(managedJob, "reply-draft-releases", {}, "GET");

	async function replyWorker(t: TestContext) {
		const hooks = registerHooks({
			resolve(specifier, context, nextResolve) {
				if (specifier === "cloudflare:workers")
					return {
						url: "data:text/javascript,export class WorkerEntrypoint { constructor(_ctx, env) { this.env = env } }",
						shortCircuit: true,
					};
				return nextResolve(specifier, context);
			},
		});
		t.after(() => hooks.deregister());
		return import("./worker-entry.ts");
	}

	for (const recovery of ["approval replay", "quarter-hour trigger"] as const) {
		test(`the ${recovery} recovers a scheduled reply after three failed registrations`, async (t) => {
			const { default: worker, LiveDoor } = await replyWorker(t);
			const door = Reflect.construct(LiveDoor, [
				undefined,
				{ DATABASE_WRITER: { connectionString: writerUrl } },
			]);
			assert.ok(door instanceof LiveDoor);
			const h = channelTest(t, {
				LIVE_DOOR: { dueReplies: (from, now) => door.dueReplies(from, now) },
			});
			const start = Date.parse("2090-06-12T16:00:00Z");
			const readyAt = start + 10 * 60_000;
			t.mock.timers.enable({ apis: ["Date"], now: start });
			await h.alarm();
			const midnight = h.alarmAt();
			const opened = await h.fetch(
				new Request("https://live-channel.internal/job", {
					headers: { Upgrade: "websocket", "x-live-job": "outlook-outbox" },
				}),
			);
			assert.equal(opened.status, 101);
			const outbox = h.lastPair()[1];
			assert.ok(outbox);
			const draftId = await managedDraft(
				recovery === "approval replay" ? 18823 : 18824,
			);
			const env = {
				DATABASE_WRITER: { connectionString: writerUrl },
				LIVE_CHANNEL: {
					getByName: () => ({
						async fetch(request: Request) {
							if (unavailable) {
								failed++;
								return new Response(null, { status: 503 });
							}
							return h.fetch(request);
						},
					}),
				},
			};
			let unavailable = true;
			let failed = 0;
			t.mock.method(console, "error", () => {});
			const body = JSON.stringify({
				...managed,
				...mail,
				idempotency_key: randomUUID(),
				version: 1,
				document_ids: [],
				scheduled_for: new Date(readyAt).toISOString(),
			});
			const approve = () =>
				request(
					managedOwner,
					`reply-drafts/${draftId}/submission`,
					{
						method: "POST",
						body,
					},
					env,
				);
			const approved = await approve();
			assert.equal(approved.status, 200);
			t.after(async () => {
				assert.equal(
					(await ownerAction(draftId, "cancel"))[1].state,
					"cancelled",
				);
			});
			assert.equal(failed, 3);
			assert.equal(h.alarmAt(), midnight);
			unavailable = false;
			if (recovery === "approval replay") {
				const replay = await approve();
				assert.equal(replay.status, 200);
				assert.partialDeepStrictEqual(await replay.json(), {
					replayed: true,
					version: 2,
				});
			} else {
				t.mock.timers.setTime(start + 15 * 60_000);
				await worker.scheduled(
					{
						cron: "* * * * *",
						scheduledTime: Date.now(),
						noRetry() {},
					},
					env,
				);
			}
			assert.equal(h.alarmAt(), readyAt);
			if (Date.now() < readyAt) t.mock.timers.setTime(readyAt);
			await h.alarm();
			await h.settleBackground();
			assert.partialDeepStrictEqual(outbox.frames.slice(1), [
				{ type: "notice", topic: "reply_delivery", id: draftId },
			]);
		});
	}

	test("scheduled approvals wake the Outlook outbox in order across midnight and a Doc backup", async (t) => {
		const { LiveDoor } = await replyWorker(t);
		const door = Reflect.construct(LiveDoor, [
			undefined,
			{ DATABASE_WRITER: { connectionString: writerUrl } },
		]);
		assert.ok(door instanceof LiveDoor);
		const midnight = Date.parse("2199-01-02T06:00:00Z");
		const earliest = midnight + 1;
		const later = midnight + 3;
		const start = midnight - 10_000;
		t.mock.timers.enable({ apis: ["Date"], now: start });
		const model = Promise.withResolvers<boolean>();
		t.after(() => model.resolve(false));
		const backup = t.mock.fn(() => model.promise);
		const h = channelTest(t, {
			LIVE_DOOR: {
				due: backup,
				dueReplies: (from, now) => door.dueReplies(from, now),
			},
		});
		const jobSocket = async (job: string) => {
			const response = await h.fetch(
				new Request("https://live-channel.internal/job", {
					headers: { Upgrade: "websocket", "x-live-job": job },
				}),
			);
			assert.equal(response.status, 101);
			const socket = h.lastPair()[1];
			assert.ok(socket);
			return socket;
		};
		const outbox = await jobSocket("outlook-outbox");
		const unrelated = await jobSocket("capture");
		const tabs = await h.fetch(
			new Request("https://live-channel.internal/tab", {
				headers: {
					Upgrade: "websocket",
					"x-live-user": fixture.attempts.confirmed.mailbox_user_id,
					"x-live-session": "b".repeat(64),
					"x-live-expiry": String(midnight + 2 * 86_400_000),
				},
			}),
		);
		assert.equal(tabs.status, 101);
		const tab = h.lastPair()[1];
		assert.ok(tab);

		const approveAt = async (n: number, dueAt: number) => {
			const draftId = await managedDraft(n);
			const bindings = {
				LIVE_CHANNEL: {
					getByName: () => ({
						async fetch(request: Request) {
							const committed = await db.query(
								"select from reply_draft_release where draft_id = $1 and ready_at = $2",
								[draftId, new Date(dueAt).toISOString()],
							);
							assert.equal(committed.rowCount, 1);
							return h.fetch(request);
						},
					}),
				},
			};
			const response = await request(
				managedOwner,
				`reply-drafts/${draftId}/submission`,
				{
					method: "POST",
					body: JSON.stringify({
						...managed,
						...mail,
						idempotency_key: randomUUID(),
						version: 1,
						document_ids: [],
						scheduled_for: new Date(dueAt).toISOString(),
					}),
				},
				bindings,
			);
			assert.equal(response.status, 200, await response.text());
			return draftId;
		};
		const second = await approveAt(18820, later);
		const cancelled = await approveAt(18821, midnight + 2);
		const first = await approveAt(18822, earliest);
		assert.equal(
			(await ownerAction(cancelled, "cancel"))[1].state,
			"cancelled",
		);
		const approvals = outbox.frames.splice(1);
		assert.partialDeepStrictEqual(approvals, [
			{ type: "notice", topic: "reply_delivery", id: second },
			{ type: "notice", topic: "reply_delivery", id: cancelled },
			{ type: "notice", topic: "reply_delivery", id: first },
		]);
		const sameNotice = (frame: unknown, approval: unknown) => {
			assert.ok(frame && typeof frame === "object" && "seq" in frame);
			assert.ok(approval && typeof approval === "object" && "seq" in approval);
			assert.deepEqual(frame, { ...approval, seq: frame.seq });
			assert.ok(Number(frame.seq) > Number(approval.seq));
		};
		const backupTimer = await h.fetch(
			new Request("https://live-channel.internal/timers", {
				method: "POST",
				body: JSON.stringify([{ kind: "sweep", dueAt: midnight }]),
			}),
		);
		assert.equal(backupTimer.status, 204);
		assert.equal(h.alarmAt(), midnight);
		h.wake();
		t.mock.timers.setTime(midnight);
		await h.alarm();
		assert.equal(backup.mock.callCount(), 1);
		assert.partialDeepStrictEqual(tab.frames.at(-1), {
			topic: "day",
			id: "2199-01-02",
		});
		assert.equal(h.alarmAt(), earliest);
		assert.equal(outbox.frames.length, 1);

		t.mock.timers.setTime(earliest);
		await h.alarm();
		model.resolve(false);
		await h.settleBackground();
		assert.equal(outbox.frames.length, 2);
		sameNotice(outbox.frames[1], approvals[2]);
		assert.equal(h.alarmAt(), later);

		t.mock.timers.setTime(later);
		await h.alarm();
		await h.settleBackground();
		assert.equal(outbox.frames.length, 3);
		sameNotice(outbox.frames[2], approvals[0]);
		assert.equal(unrelated.frames.length, 1);
		assert.equal(h.alarmAt(), midnight + 86_400_000);
	});

	test("a future approval is hidden from both queues until Send now and cannot be cancelled after dispatch", async () => {
		const d = await managedDraft(301);
		assert.equal(
			(await approveManaged(d, { scheduled_for: "2000-01-01T00:00:00Z" }))[0],
			422,
		);
		assert.equal((await submit(d, { scheduled_for }))[0], 400);
		const approved = await managedRelease(d, { scheduled_for });
		assert.equal(approved.scheduled_for, scheduled_for);
		assert.equal((await releaseJob(d, "claim", { version: 2 }))[0], 409);
		assert.doesNotMatch(
			JSON.stringify((await releaseQueue())[1]),
			new RegExp(d),
		);
		assert.doesNotMatch(JSON.stringify((await list())[1]), new RegExp(d));
		assert.equal(
			(
				await post(
					`reply-drafts/${d}/send-now`,
					{ version: 2 },
					{ user: "dell" },
				)
			)[0],
			403,
		);
		assert.equal((await ownerAction(d, "send-now"))[0], 200);
		assert.match(JSON.stringify((await releaseQueue())[1]), new RegExp(d));
		const claims = await Promise.all([
			releaseJob(d, "claim", { version: 2 }),
			releaseJob(d, "claim", { version: 2 }),
		]);
		assert.deepEqual(claims.map(([status]) => status).sort(), [200, 409]);
		const lease = claims.find(([status]) => status === 200)?.[1];
		const dispatch = {
			version: 2,
			claim_token: lease?.claim_token,
			manifest_sha256: approved.manifest_sha256,
			attempt_id: id(302),
		};
		const actions = await Promise.all([
			releaseJob(d, "dispatch", dispatch),
			ownerAction(d, "cancel"),
		]);
		const dispatchWon = actions[0]?.[1].granted === true;
		assert.equal(actions[1]?.[1].state, dispatchWon ? "started" : "cancelled");
		assert.equal(
			(await releaseJob(d, "dispatch", dispatch))[1].granted ?? false,
			false,
		);
		assert.equal(
			(await ownerAction(d, "send-now"))[1].state,
			dispatchWon ? "started" : "cancelled",
		);
	});

	test("a missed schedule remains available and rechecks HM12 at its due fence", async () => {
		const d = await managedDraft(306);
		const approved = await managedRelease(d, { scheduled_for });
		await assert.rejects(
			db.query(
				"update reply_draft_release set claim_token = gen_random_uuid(), claim_expires_at = now() + interval '5 minutes' where draft_id = $1",
				[d],
			),
			{ constraint: "reply_draft_release_schedule" },
		);
		// Advance the stored clock for this synthetic release without waiting.
		await db.query(`begin;
			alter table reply_draft_release disable trigger reply_draft_release_schedule;
			update reply_draft_release set ready_at = '2000-01-01T00:00:00Z', scheduled_for = '2000-01-01T00:00:00Z' where draft_id = '${d}';
			alter table reply_draft_release enable trigger reply_draft_release_schedule;
			commit;`);
		assert.match(JSON.stringify((await releaseQueue())[1]), new RegExp(d));
		const [status, lease] = await releaseJob(d, "claim", { version: 2 });
		assert.equal(status, 200);
		await managedMail(id(307), "ManagedThread306", "dell@example.test");
		const [refused, reason] = await releaseJob(d, "dispatch", {
			version: 2,
			attempt_id: id(308),
			claim_token: lease.claim_token,
			manifest_sha256: approved.manifest_sha256,
		});
		assert.equal(refused, 409);
		assert.equal(reason.reason, "newer_partner_reply");
		assert.equal((await ownerAction(d, "cancel"))[1].state, "cancelled");
	});

	test("Cancel returns the exact approved reply to editing and revokes a live claim", async () => {
		const d = await managedDraft(303);
		const approved = await managedRelease(d, { scheduled_for });
		assert.equal((await ownerAction(d, "send-now"))[0], 200);
		const [, lease] = await releaseJob(d, "claim", { version: 2 });
		const cancelled = await ownerAction(d, "cancel");
		assert.partialDeepStrictEqual(cancelled[1], {
			state: "cancelled",
			status: "pending",
			version: 3,
		});
		const [, edit] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.partialDeepStrictEqual(edit, {
			...mail,
			status: "pending",
			version: 3,
		});
		assert.equal(
			(
				await releaseJob(d, "dispatch", {
					version: 2,
					claim_token: lease.claim_token,
					manifest_sha256: approved.manifest_sha256,
					attempt_id: id(304),
				})
			)[0],
			409,
		);
		assert.equal((await submit(d, { version: 3 }))[0], 409);
		assert.equal((await ownerAction(d, "cancel"))[1].version, 3);
		await managedMail(id(305), "ManagedThread303", "dell@example.test");
		assert.equal(
			(await approveManaged(d, { version: 3, scheduled_for }))[1].reason,
			"newer_partner_reply",
		);
		const second = await managedDraft(328);
		const [scheduled] = await approveManaged(second, { scheduled_for });
		assert.equal(scheduled, 200);
		const outcomes = await Promise.all([
			ownerAction(second, "send-now"),
			ownerAction(second, "cancel"),
			releaseJob(second, "claim", { version: 2 }),
		]);
		assert.equal(outcomes[1]?.[1].state, "cancelled");
		assert.equal((await releaseJob(second, "claim", { version: 2 }))[0], 409);
		assert.equal((await ownerAction(second, "send-now"))[1].state, "cancelled");
	});

	test("Send now and scheduled dispatch still close an exact stale reply for review", async () => {
		for (const n of [310, 312]) {
			const d = await managedDraft(n);
			const approved = await managedRelease(d, { scheduled_for });
			if (n === 310) {
				await managedMail(id(n + 1), `ManagedThread${n}`, "dell@example.test");
				assert.equal((await ownerAction(d, "send-now"))[0], 409);
			} else {
				assert.equal((await ownerAction(d, "send-now"))[0], 200);
				const [, lease] = await releaseJob(d, "claim", { version: 2 });
				await managedMail(id(n + 1), `ManagedThread${n}`, "dell@example.test");
				assert.equal(
					(
						await releaseJob(d, "dispatch", {
							version: 2,
							claim_token: lease.claim_token,
							manifest_sha256: approved.manifest_sha256,
							attempt_id: id(314),
						})
					)[1].reason,
					"newer_partner_reply",
				);
			}
		}
	});

	test("Send now replays only the original reply while its mailbox access holds", async () => {
		const d = await managedDraft(330);
		await managedRelease(d, { scheduled_for });
		await managedMail(
			id(331),
			"ManagedThread330",
			"dell@example.test",
			true,
			"2026-01-02T12:00:00.000123Z",
		);
		const path = `reply-drafts/${d}`;
		const action = { idempotency_key: randomUUID(), version: 2 };
		const [status, first] = await save(
			managedOwner,
			`${path}/send-now`,
			action,
		);
		assert.equal(status, 409);
		const original = {
			version: 2,
			reason: "newer_partner_reply",
			review_activity_id: id(331),
			review_body: "Exact reply",
			review_happened_at: "2026-01-02T12:00:00.000Z",
		};
		assert.partialDeepStrictEqual(first, original);

		await managedMail(
			id(339),
			"ManagedThread330",
			"dell@example.test",
			true,
			"2026-01-02T12:00:01Z",
		);
		const [visibleStatus, visible] = await save(
			managedOwner,
			`${path}/send-now`,
			action,
		);
		assert.equal(visibleStatus, 409);
		assert.partialDeepStrictEqual(visible, original);

		await db.query(`begin; set local engine.job = 'old_system';
			delete from email_mailbox where activity_id = '${id(331)}'; commit;`);

		const [, detail] = await save(managedOwner, path, {}, "GET");
		assert.partialDeepStrictEqual(detail, {
			review_block: { review_activity_id: id(339) },
		});
		const [replayed, refusal] = await save(
			managedOwner,
			`${path}/send-now`,
			action,
		);
		assert.equal(replayed, 409);
		assert.partialDeepStrictEqual(refusal, {
			version: 2,
			reason: "newer_partner_reply",
		});
		assert.equal(refusal.review_body, undefined);
		assert.equal(refusal.review_activity_id, undefined);
		assert.equal(refusal.review_happened_at, undefined);
		const { rows } = await db.query(
			"select answer from save_receipt where idempotency_key = $1",
			[action.idempotency_key],
		);
		assert.deepEqual(rows, [
			{
				answer: {
					state: "review_required",
					status: 409,
					error: "draft_changed",
					version: 2,
					reason: "newer_partner_reply",
					blocked_activity_id: id(331),
					blocked_at: "2026-01-02 12:00:00.000123+00",
				},
			},
		]);
	});

	test("Send now and its replay withhold review evidence after a conversation correction", async () => {
		const d = await managedDraft(335);
		await managedRelease(d, { scheduled_for });
		await db.query(`begin; set local engine.job = 'old_system';
			update email set conversation_id = 'ReplacementThread335' where activity_id = '${id(335)}'; commit;`);
		await managedMail(id(336), "ReplacementThread335", "dell@example.test");

		const path = `reply-drafts/${d}/send-now`;
		const action = { idempotency_key: randomUUID(), version: 2 };
		const first = await save(managedOwner, path, action);
		const replay = await save(managedOwner, path, action);
		assert.deepEqual(
			[first, replay].map(([status, refusal]) => [status, refusal.reason]),
			[
				[409, "review_evidence_unavailable"],
				[409, "review_evidence_unavailable"],
			],
		);
		for (const [, refusal] of [first, replay]) {
			assert.equal(refusal.error, "draft_changed");
			assert.equal(refusal.version, 2);
			assert.equal(refusal.review_activity_id, undefined);
			assert.equal(refusal.review_body, undefined);
			assert.equal(refusal.review_happened_at, undefined);
		}
	});

	test("Send now replays the original evidence gap after a later approval", async () => {
		const d = await managedDraft(337);
		assert.equal((await managedRelease(d, { scheduled_for })).version, 2);
		await db.query(`begin; set local engine.job = 'old_system';
			update email set conversation_id = 'ReplacementThread337' where activity_id = '${id(337)}'; commit;`);

		const path = `reply-drafts/${d}/send-now`;
		const action = { idempotency_key: randomUUID(), version: 2 };
		const [firstStatus, first] = await save(managedOwner, path, action);
		assert.equal(firstStatus, 409);
		assert.partialDeepStrictEqual(first, {
			error: "draft_changed",
			reason: "review_evidence_unavailable",
			version: 2,
		});

		const renewed = await managedRelease(d, {
			version: 2,
			review_activity_id: id(337),
			scheduled_for,
		});
		assert.equal(renewed.version, 3);
		await managedMail(id(338), "ReplacementThread337", "dell@example.test");

		const [status, replay] = await save(managedOwner, path, action);
		assert.equal(status, 409);
		assert.partialDeepStrictEqual(replay, {
			error: "draft_changed",
			reason: "review_evidence_unavailable",
			version: 2,
		});
		assert.equal(replay.review_activity_id, undefined);
		assert.equal(replay.review_body, undefined);
		assert.equal(replay.review_happened_at, undefined);
	});

	test("a due reply fails before dispatch when claim finds an inaccessible attachment", async () => {
		const d = await managedDraft(332);
		await managedMail(id(333), "Attachment source");
		const data = "sample attachment";
		const sha256 = createHash("sha256").update(data).digest("hex");
		await db.query(`begin; set local engine.job = 'old_system';
			insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ('${id(334)}', 'Private sample.pdf', 'deal_documents', 'sample/332', 'application/pdf', '${sha256}', ${data.length});
			insert into email_document (email_activity_id, document_id) values ('${id(333)}', '${id(334)}');
			commit;`);
		const path = `reply-drafts/${d}`;
		const approved = await request(
			managedOwner,
			`${path}/submission`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					version: 1,
					...mail,
					...managed,
					scheduled_for,
					document_ids: [id(334)],
				}),
			},
			{
				DEAL_DOCUMENTS: {
					get: async () => ({ body: new Blob([data]).stream() }),
				},
			},
		);
		assert.equal(approved.status, 200, await approved.text());
		assert.equal((await ownerAction(d, "send-now"))[0], 200);
		assert.match(JSON.stringify((await releaseQueue())[1]), new RegExp(d));
		await db.query(`begin; set local engine.job = 'old_system';
			delete from email_mailbox where activity_id = '${id(333)}'; commit;`);

		const key = { idempotency_key: randomUUID(), version: 2 };
		for (let i = 0; i < 2; i++) {
			const [status, refusal] = await save(managedJob, `${path}/claim`, key);
			assert.equal(status, 422);
			assert.equal(refusal.error, "reply_attachment_unavailable");
			assert.equal(refusal.claim_token, undefined);
		}
		const [, detail] = await save(managedOwner, path, {}, "GET");
		assert.partialDeepStrictEqual(detail, {
			release: { outcome: "failed", dispatched_at: null, sent_at: null },
			send_outcome: {
				outcome: "failed",
				failure_reason: "reply_attachment_unavailable",
				retry_eligible: true,
			},
		});
		assert.deepEqual(detail.attachments, []);
		assert.doesNotMatch(JSON.stringify(detail), new RegExp(id(334)));
		assert.doesNotMatch(
			JSON.stringify((await releaseQueue())[1]),
			new RegExp(d),
		);

		const home = await request(
			managedOwner,
			"home/inbox?view=dashboard&contract=home-inbox.v6",
			{ method: "GET" },
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
		assert.equal(home.status, 200);
		const body = await home.text();
		assert.match(body, /An approved attachment is unavailable/);
		assert.doesNotMatch(body, /Private sample.pdf/);
	});

	test("an ordered manifest survives reclaim and Send again while changed bytes and partial staging refuse dispatch", async () => {
		const d = await managedDraft(320);
		await managedMail(id(321), "Another mailbox only", undefined, false);
		await db.query("begin; set local engine.job = 'old_system'");
		const files = new Map<string, string>();
		const manifest = sendLater.manifest.attachments;
		for (const { document_id, utf8: data } of [
			...sendLater.files,
			{ document_id: id(322), utf8: "synthetic 322" },
		]) {
			const n = Number(document_id.slice(-3));
			const name = `example-${n}.pdf`;
			const sha256 = createHash("sha256").update(data).digest("hex");
			const key = `sha256/${sha256}`;
			files.set(key, data);
			await db.query(
				"insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values ($1, $2, 'deal_documents', $3, 'application/pdf', $4, $5)",
				[id(n), name, key, sha256, data.length],
			);
			await db.query(
				"insert into email_document (email_activity_id, document_id) values ($1, $2)",
				[id(n === 322 ? 321 : 320), id(n)],
			);
		}
		await db.query("commit");
		const bucket = {
			async get(key: string) {
				const data = files.get(key);
				return data === undefined ? null : { body: new Blob([data]).stream() };
			},
		};
		const call = async (
			path: string,
			args: object,
			caller: Caller = managedJob,
		) => {
			const response = await request(
				caller,
				`reply-drafts/${d}/${path}`,
				{
					method: "POST",
					body: JSON.stringify({ idempotency_key: randomUUID(), ...args }),
				},
				{ DEAL_DOCUMENTS: bucket },
			);
			const body: unknown = await response.json();
			assert.ok(isArguments(body));
			return [response.status, body] as const;
		};
		const approve = (document_ids: string[]) =>
			call(
				"submission",
				{ ...managed, ...mail, version: 1, document_ids, scheduled_for },
				managedOwner,
			);
		assert.equal((await approve([id(322)]))[0], 422);
		const ids = manifest.map((file) => file.document_id);
		assert.equal((await approve([ids[0] ?? "", id(329)]))[0], 422);
		const firstFile = manifest[0];
		assert.ok(firstFile);
		const missingKey = `sha256/${firstFile.sha256}`;
		const savedBytes = files.get(missingKey);
		assert.ok(savedBytes);
		files.delete(missingKey);
		assert.equal((await approve(ids))[0], 422);
		files.set(missingKey, savedBytes);
		const [accepted, approved] = await approve(ids);
		assert.equal(accepted, 200);
		assert.equal((await ownerAction(d, "send-now"))[0], 200);
		const [claimed, lease] = await call("claim", { version: 2 });
		assert.equal(claimed, 200);
		const attachmentPath = (document: string) =>
			`reply-drafts/${d}/documents/${document}?version=2&claim_token=${lease.claim_token}`;
		const fetchAttachment = (document: string, bindings?: object) =>
			request(
				managedJob,
				attachmentPath(document),
				{ method: "GET" },
				bindings,
			);
		const transactions: number[] = [];
		const downloadBucket = {
			async get(key: string) {
				const { rows } = await db.query<{ count: number }>(
					`select count(*)::int as count from pg_stat_activity
					 where datname = current_database() and pid <> pg_backend_pid()
					 and xact_start is not null and backend_type = 'client backend'`,
				);
				assert.ok(rows[0]);
				transactions.push(rows[0].count);
				return bucket.get(key);
			},
		};
		const download = await fetchAttachment(firstFile.document_id, {
			DEAL_DOCUMENTS: downloadBucket,
		});
		assert.equal(download.status, 200);
		assert.equal(await download.text(), savedBytes);
		assert.equal(download.headers.get("content-type"), firstFile.content_type);
		assert.equal(
			download.headers.get("content-length"),
			String(firstFile.bytes),
		);
		assert.match(
			download.headers.get("content-disposition") ?? "",
			/^attachment;/,
		);
		assert.equal(download.headers.get("x-content-type-options"), "nosniff");
		assert.equal(download.headers.get("cache-control"), "no-store");
		assert.equal(
			(await fetchAttachment(id(322), { DEAL_DOCUMENTS: downloadBucket }))
				.status,
			404,
		);
		for (const path of [
			`${attachmentPath(firstFile.document_id)}&version=3`,
			`${attachmentPath(firstFile.document_id)}&claim_token=${id(323)}`,
			`reply-drafts/${d}/documents/${firstFile.document_id}?version=9007199254740993&claim_token=${lease.claim_token}`,
		])
			assert.equal(
				(
					await request(
						managedJob,
						path,
						{ method: "GET" },
						{
							DEAL_DOCUMENTS: downloadBucket,
						},
					)
				).status,
				400,
				path,
			);
		assert.equal((await fetchAttachment(firstFile.document_id)).status, 503);
		files.delete(missingKey);
		const missing = await fetchAttachment(firstFile.document_id, {
			DEAL_DOCUMENTS: downloadBucket,
		});
		assert.equal(missing.status, 422);
		assert.partialDeepStrictEqual(await missing.json(), {
			error: "reply_attachment_unavailable",
		});
		files.set(missingKey, savedBytes);
		assert.deepEqual(transactions, [0, 0]);
		assert.partialDeepStrictEqual(lease.manifest, { attachments: manifest });
		assert.ok(isArguments(lease.manifest));
		assert.equal(sortedHash(lease.manifest), approved.manifest_sha256);
		assert.equal(
			sortedHash({ ...lease.manifest, draft_id: sendLater.manifest.draft_id }),
			sendLater.manifest_sha256,
		);
		const first = manifest[0];
		assert.ok(first);
		const key = `sha256/${first.sha256}`;
		const original = files.get(key);
		assert.ok(original);
		await db.query(
			"update reply_draft_release set claim_expires_at = now() - interval '1 second' where draft_id = $1",
			[d],
		);
		const [, reclaimed] = await call("claim", { version: 2 });
		assert.notEqual(reclaimed.claim_token, lease.claim_token);
		const dispatch = {
			version: 2,
			attempt_id: id(325),
			claim_token: reclaimed.claim_token,
			manifest_sha256: approved.manifest_sha256,
		};
		assert.equal(
			(
				await call("dispatch", {
					...dispatch,
					staged_attachments: manifest.slice(1),
				})
			)[0],
			409,
		);
		files.set(key, "synthetic bad");
		assert.equal(
			(
				await call("dispatch", { ...dispatch, staged_attachments: manifest })
			)[0],
			422,
		);
		files.set(key, original);
		assert.equal(
			(await call("dispatch", { ...dispatch, staged_attachments: manifest }))[1]
				.granted,
			true,
		);
		assert.equal((await ownerAction(d, "cancel"))[1].state, "started");
		assert.equal((await ownerAction(d, "send-now"))[1].state, "started");
		assert.equal(
			(
				await call("failure", {
					version: 2,
					...sendLater.not_submitted,
				})
			)[0],
			200,
		);
		assert.equal(
			(
				await call(
					"retry",
					{ version: 2, previous_attempt_id: id(325), attempt_id: id(326) },
					managedOwner,
				)
			)[0],
			200,
		);
		const [retried, next] = await call("claim", { version: 3 });
		assert.equal(retried, 200);
		assert.partialDeepStrictEqual(next.manifest, { attachments: manifest });
		assert.equal(next.attempt_id, sendLater.retry_attempt_id);
		assert.equal(
			(
				await call("dispatch", {
					version: 3,
					attempt_id: next.attempt_id,
					claim_token: next.claim_token,
					manifest_sha256: next.manifest_sha256,
					staged_attachments: manifest,
				})
			)[1].granted,
			true,
		);
		assert.partialDeepStrictEqual(await fixtureState(d), {
			outcome: "pending",
		});
		const binding_id = "sample-scheduled-binding";
		const sent_item_id = "sample-scheduled-sent-item";
		await observe({ ...fixture.capture, binding_id, sent_item_id }, false);
		assert.partialDeepStrictEqual(await fixtureState(d), {
			outcome: "pending",
		});
		assert.equal(
			(
				await call("binding", {
					version: 3,
					attempt_id: next.attempt_id,
					binding_id,
				})
			)[0],
			200,
		);
		assert.partialDeepStrictEqual(await fixtureState(d), {
			outcome: "confirmed_sent",
			sent_item_id,
		});
		assert.equal(
			(
				await call("binding", {
					version: 3,
					attempt_id: next.attempt_id,
					binding_id,
				})
			)[0],
			200,
		);
		await observe({ ...fixture.capture, binding_id, sent_item_id }, false);
		assert.partialDeepStrictEqual(await fixtureState(d), {
			outcome: "confirmed_sent",
			sent_item_id,
		});
	});

	test("managed approval freezes the exact manifest and both legacy doors exclude it", async () => {
		const d = await managedDraft(200);
		assert.equal(
			(await submit(d, { ...managed, cc: "wrong@example.test" }))[0],
			409,
		);
		const approved = await managedRelease(d);
		const [ready, queue] = await save(
			managedJob,
			"reply-draft-releases",
			{},
			"GET",
		);
		assert.equal(ready, 200);
		assert.ok(
			Array.isArray(queue.releases) &&
				queue.releases.some((row) => row.draft_id === d),
		);
		assert.equal(
			(
				await post(
					`reply-drafts/${d}/claim`,
					{ version: 2 },
					{ ...managedJob, for_user: "dell" },
				)
			)[0],
			403,
		);
		const [status, claimed] = await releaseJob(d, "claim", { version: 2 });
		assert.equal(status, 200);
		const frozen = {
			draft_id: d,
			approved_revision: 2,
			mailbox_user_id: fixture.attempts.confirmed.mailbox_user_id,
			source_activity_id: id(200),
			conversation_id: "ManagedThread200",
			review_activity_id: null,
			review_happened_at: null,
			...mail,
			attachments: [],
		};
		assert.deepEqual(claimed.manifest, frozen);
		const bytes = JSON.stringify(
			Object.fromEntries(
				Object.entries(frozen).sort(([a], [b]) => a.localeCompare(b, "en-US")),
			),
		);
		assert.equal(
			approved.manifest_sha256,
			createHash("sha256").update(bytes).digest("hex"),
		);
		assert.equal(claimed.manifest_sha256, approved.manifest_sha256);
		const [, afterClaim] = await save(
			managedJob,
			"reply-draft-releases",
			{},
			"GET",
		);
		assert.ok(
			Array.isArray(afterClaim.releases) &&
				afterClaim.releases.every((row) => row.draft_id !== d),
		);
		const [, legacy] = await list("", managedJob);
		assert.ok(
			Array.isArray(legacy.drafts) &&
				legacy.drafts.every((row) => row.draft_id !== d),
		);
		await assert.rejects(
			db.query(
				"update reply_draft_release set outcome = 'confirmed_sent' where draft_id = $1",
				[d],
			),
			{ constraint: "reply_draft_release_outcome" },
		);
		assert.equal(
			(
				await releaseJob(d, "delivery", {
					version: 2,
					sha256: approved.sha256,
					status: "sent",
					sent_item_id: "sample-legacy-sent",
					sent_at: "2026-01-02T12:00:00Z",
				})
			)[0],
			409,
		);
	});

	test("a reply held after a partner Cc change shows the live address for fresh approval", async () => {
		const d = await managedDraft(329);
		const approved = await managedRelease(d);
		const nextCc = "new-partner-copy@example.test";
		const setCc = (address: string) =>
			db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				update party_email set address = $1 from stamp where party_id = $2 and is_primary and label = 'work'`,
				[address, id(3)],
			);
		await setCc(nextCc);
		try {
			const [claimed, refusal] = await releaseJob(d, "claim", {
				version: approved.version,
			});
			assert.equal(claimed, 409);
			assert.equal(refusal.reason, "partner_cc_changed");
			const [status, held] = await save(
				managedOwner,
				`reply-drafts/${d}`,
				{},
				"GET",
			);
			assert.equal(status, 200);
			assert.partialDeepStrictEqual(held, {
				version: approved.version,
				review_required: true,
				review_activity_id: id(329),
				cc: nextCc,
			});
			const refreshed = await managedRelease(d, {
				version: held.version,
				review_activity_id: held.review_activity_id,
				cc: held.cc,
			});
			assert.equal(refreshed.version, 3);
			assert.deepEqual(
				(
					await db.query(
						`select approved_revision, manifest_sha256, manifest ->> 'cc' as cc
						from reply_draft_release where draft_id = $1 order by approved_revision`,
						[d],
					)
				).rows,
				[
					{
						approved_revision: 2,
						manifest_sha256: approved.manifest_sha256,
						cc: mail.cc,
					},
					{
						approved_revision: 3,
						manifest_sha256: refreshed.manifest_sha256,
						cc: nextCc,
					},
				],
			);
		} finally {
			await setCc(mail.cc);
		}
	});

	test("HM12 blocks on exact current reply with access-checked evidence and permits explicit fresh review", async () => {
		const d = await managedDraft(210);
		await managedMail(id(209), "ManagedThread210", "dell@example.test");
		await managedMail(id(211), "managedthread210", "dell@example.test");
		await managedMail(id(212), "ManagedThread210", "dell@example.test");
		const [, read] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.equal(read.release, undefined);
		assert.equal(read.send_outcome, undefined);
		const [status, blocked] = await approveManaged(d, { body: "Unsaved text" });
		assert.deepEqual(
			[status, blocked.review_activity_id, blocked.review_body],
			[409, id(212), "Exact reply"],
		);
		const [, unchanged] = await save(
			managedOwner,
			`reply-drafts/${d}`,
			{},
			"GET",
		);
		assert.deepEqual([unchanged.body, unchanged.version], [mail.body, 1]);
		const approved = await managedRelease(d, { review_activity_id: id(212) });
		await db.query(
			"update reply_draft_release set ready_at = now() - interval '1 second' where draft_id = $1",
			[d],
		);
		const [, lease] = await releaseJob(d, "claim", { version: 2 });
		assert.equal(lease.manifest_sha256, approved.manifest_sha256);
		assert.partialDeepStrictEqual(lease.manifest, {
			review_activity_id: id(212),
		});
		await managedMail(id(213), "ManagedThread210", "dell@example.test", false);
		const [dispatchStatus, refusal] = await releaseJob(d, "dispatch", {
			version: 2,
			manifest_sha256: approved.manifest_sha256,
			claim_token: lease.claim_token,
			attempt_id: id(215),
		});
		assert.equal(dispatchStatus, 409);
		assert.equal(refusal.review_activity_id, id(213));
		assert.equal(refusal.review_body, undefined);
		assert.equal(refusal.review_link, undefined);
		const [, held] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.partialDeepStrictEqual(held, {
			version: 2,
			review_required: true,
			review_block: {
				reason: "newer_partner_reply",
				review_happened_at: "2026-01-02T12:00:00.000Z",
			},
		});
		assert.equal(held.send_outcome, undefined);
		assert.ok(!("review_activity_id" in held));
		assert.ok(!JSON.stringify(held.review_block).includes(id(213)));
		assert.equal((await releaseJob(d, "claim", { version: 2 }))[0], 409);
		assert.equal(
			(await approveManaged(d, { version: 2, review_activity_id: id(213) }))[0],
			409,
		);
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into email_mailbox values ('${id(213)}', '${fixture.attempts.confirmed.mailbox_user_id}'); commit`);
		const [, visible] = await save(
			managedOwner,
			`reply-drafts/${d}`,
			{},
			"GET",
		);
		assert.partialDeepStrictEqual(visible, {
			review_required: true,
			review_activity_id: id(213),
			review_block: { review_activity_id: id(213), review_body: "Exact reply" },
		});
		const refreshed = await managedRelease(d, {
			version: 2,
			review_activity_id: id(213),
			body: "Edited reply",
		});
		assert.equal(refreshed.version, 3);
		assert.notEqual(refreshed.manifest_sha256, approved.manifest_sha256);
	});

	test("incomplete source evidence holds approval until capture supplies the exact conversation", async () => {
		await managedMail(id(235), null);
		const d = await draft(235);
		const [blocked, refusal] = await approveManaged(d);
		assert.deepEqual(
			[blocked, refusal.reason],
			[409, "review_evidence_unavailable"],
		);
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			update email set conversation_id = 'RecoveredThread' where activity_id = '${id(235)}'; commit`);
		assert.equal((await managedRelease(d)).version, 2);
	});

	test("a capture gap after approval closes dispatch until explicit renewal", async () => {
		const d = await managedDraft(236);
		await managedMail(id(234), "ManagedThread236", "dell@example.test");
		const approved = await managedRelease(d);
		const [, lease] = await releaseJob(d, "claim", { version: 2 });
		await db.query(`begin; set local engine.job = 'old_system';
			update email set conversation_id = null where activity_id = '${id(236)}'; commit`);
		const [status, refusal] = await releaseJob(d, "dispatch", {
			version: 2,
			manifest_sha256: approved.manifest_sha256,
			claim_token: lease.claim_token,
			attempt_id: id(237),
		});
		assert.deepEqual(
			[status, refusal.reason],
			[409, "review_evidence_unavailable"],
		);
		const [, held] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.partialDeepStrictEqual(held, {
			version: 2,
			review_required: true,
			review_block: { reason: "review_evidence_unavailable" },
		});
		assert.equal(held.send_outcome, undefined);
		await db.query(`begin; set local engine.job = 'old_system';
			update email set conversation_id = 'ManagedThread236' where activity_id = '${id(236)}'; commit`);
		assert.equal((await approveManaged(d, { version: 2 }))[0], 409);
		const renewed = await managedRelease(d, {
			version: 2,
			review_activity_id: id(236),
			body: "Reviewed reply",
		});
		assert.equal(renewed.version, 3);
		const [claimStatus, newLease] = await releaseJob(d, "claim", {
			version: 3,
		});
		assert.equal(claimStatus, 200);
		assert.partialDeepStrictEqual(newLease.manifest, {
			source_activity_id: id(236),
			review_activity_id: id(236),
			review_happened_at: "2026-01-02 12:00:00+00",
		});
		const [, read] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.partialDeepStrictEqual(read, {
			body: "Reviewed reply",
			send_outcome: {
				outcome: "pending",
				draft_id: d,
				version: 3,
				retry_eligible: false,
			},
		});
	});

	test("legacy heuristic receipts remain pending without a filed link or retry", async () => {
		const d = await managedDraft(238);
		const [status, approved] = await submit(d);
		assert.equal(status, 200);
		assert.equal(
			(
				await releaseJob(d, "delivery", {
					version: 2,
					sha256: approved.sha256,
					status: "sent",
					sent_item_id: "sample-legacy-heuristic",
					sent_at: "2026-01-02T12:00:00Z",
				})
			)[0],
			200,
		);
		const [, read] = await save(managedOwner, `reply-drafts/${d}`, {}, "GET");
		assert.deepEqual(read.send_outcome, {
			outcome: "pending",
			draft_id: d,
			version: 2,
			attempt_id: null,
			email_activity_id: null,
			failure_reason: null,
			retry_eligible: false,
		});
		const [, legacy] = await list();
		assert.ok(
			Array.isArray(legacy.drafts) &&
				legacy.drafts.every((row) => row.draft_id !== d),
		);
		assert.equal(
			(
				await post(
					`reply-drafts/${d}/retry`,
					{
						version: 2,
						previous_attempt_id: id(239),
						attempt_id: id(238),
					},
					managedOwner,
				)
			)[0],
			409,
		);
	});

	test("a preparation lease can expire but its old token and every dispatch replay grant no Send", async () => {
		const d = await managedDraft(220);
		const approved = await managedRelease(d);
		const [status, lease] = await releaseJob(d, "claim", { version: 2 });
		assert.equal(status, 200);
		assert.equal((await releaseJob(d, "claim", { version: 2 }))[0], 409);
		await db.query(
			"update reply_draft_release set claim_expires_at = now() - interval '1 second' where draft_id = $1",
			[d],
		);
		const [nextStatus, nextLease] = await releaseJob(d, "claim", {
			version: 2,
		});
		assert.equal(nextStatus, 200);
		assert.notEqual(nextLease.claim_token, lease.claim_token);
		const dispatch = {
			idempotency_key: randomUUID(),
			version: 2,
			manifest_sha256: approved.manifest_sha256,
			claim_token: lease.claim_token,
			attempt_id: id(221),
		};
		assert.equal((await releaseJob(d, "dispatch", dispatch))[0], 409);
		dispatch.claim_token = nextLease.claim_token;
		const grants = await Promise.all([
			releaseJob(d, "dispatch", dispatch),
			releaseJob(d, "dispatch", dispatch),
		]);
		assert.deepEqual(
			grants.map(([status, body]) => [status, body.granted]).sort(),
			[
				[200, false],
				[200, true],
			],
		);

		await assert.rejects(
			db.query(
				"update reply_draft_release set attempt_id = $1 where draft_id = $2",
				[id(222), d],
			),
			{ constraint: "reply_draft_release_facts_persist" },
		);
		const [, replay] = await releaseJob(d, "dispatch", {
			...dispatch,
			idempotency_key: randomUUID(),
		});
		assert.equal(replay.granted, false);
		assert.equal((await releaseJob(d, "claim", { version: 2 }))[0], 409);
	});

	const fixtureState = async (draftId: string) => {
		const [status, body] = await save(
			managedOwner,
			`reply-drafts/${draftId}`,
			{},
			"GET",
		);
		assert.equal(status, 200);
		return body.release;
	};

	async function observe(
		args: Omit<typeof fixture.capture, "binding_id" | "sent_at"> & {
			binding_id: string | null;
			sent_at: string | null;
		},
		filed = true,
		...otherItems: string[]
	) {
		await db.query("begin");
		try {
			await db.query("set local role engine");
			await db.query(
				"select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', $1, true)",
				[args.mailbox_user_id],
			);
			for (const item of [args.sent_item_id, ...otherItems])
				await db.query("select record_reply_sent_capture($1, $2, $3, $4, $5)", [
					args.mailbox_user_id,
					item,
					args.binding_id,
					args.sent_at,
					filed ? args.email_activity_id : null,
				]);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	}

	async function boundAttempt(n: number, binding_id: string) {
		const draftId = await managedDraft(n);
		const approved = await managedRelease(draftId);
		const [claimed, lease] = await releaseJob(draftId, "claim", { version: 2 });
		assert.equal(claimed, 200);
		const attempt_id = randomUUID();
		const [dispatched, grant] = await releaseJob(draftId, "dispatch", {
			version: 2,
			manifest_sha256: approved.manifest_sha256,
			claim_token: lease.claim_token,
			attempt_id,
		});
		assert.deepEqual([dispatched, grant.granted], [200, true]);
		const binding = { version: 2, attempt_id, binding_id };
		assert.equal((await releaseJob(draftId, "binding", binding))[0], 200);
		return { draftId, binding };
	}

	async function assertPending(draftId: string, attempt_id: string) {
		const pending = {
			outcome: "pending",
			sent_item_id: null,
			sent_at: null,
			confirmed_at: null,
			email_activity_id: null,
		};
		const { rows } = await db.query(
			`select outcome, sent_item_id, sent_at, confirmed_at, email_activity_id
			from reply_draft_release where draft_id = $1 and attempt_id = $2`,
			[draftId, attempt_id],
		);
		assert.deepEqual(rows, [pending]);
		assert.partialDeepStrictEqual(await fixtureState(draftId), {
			attempt_id,
			...pending,
		});
	}

	for (const { n, together } of [
		{ n: 250, together: true },
		{ n: 252, together: false },
	]) {
		test(`competing Sent items after binding leave the release pending ${together ? "in one capture transaction" : "across capture calls"}`, async () => {
			const binding_id = `sample-competing-items-${n}`;
			const { draftId, binding } = await boundAttempt(n, binding_id);
			const capture = {
				...fixture.capture,
				binding_id,
				sent_item_id: `sample-first-item-${n}`,
				sent_at: "2026-01-03T12:00:00Z",
				email_activity_id: id(n + 1),
			};
			await managedMail(capture.email_activity_id, null, "joe@example.test");
			const second = `sample-second-item-${n}`;
			if (together) {
				await observe(capture, true, second);
			} else {
				await observe(capture);
				assert.partialDeepStrictEqual(await fixtureState(draftId), {
					outcome: "confirmed_sent",
					sent_item_id: capture.sent_item_id,
					email_activity_id: capture.email_activity_id,
				});
				await assert.rejects(
					db.query(
						`update reply_draft_release set outcome = 'pending', sent_item_id = null,
							sent_at = null, confirmed_at = null, email_activity_id = null where draft_id = $1`,
						[draftId],
					),
					{ constraint: "reply_draft_release_facts_persist" },
				);
				await observe({ ...capture, sent_item_id: second }, false);
			}
			await assertPending(draftId, binding.attempt_id);
			await observe(capture);
			assert.equal((await releaseJob(draftId, "binding", binding))[0], 200);
			await assertPending(draftId, binding.attempt_id);
		});
	}

	test("one Sent item observed under two bound attempts leaves both pending", async () => {
		const first = await boundAttempt(254, "sample-shared-item-first");
		const second = await boundAttempt(255, "sample-shared-item-second");
		const capture = { ...fixture.capture, sent_item_id: "sample-shared-item" };
		await observe({ ...capture, binding_id: first.binding.binding_id }, false);
		assert.partialDeepStrictEqual(await fixtureState(first.draftId), {
			outcome: "confirmed_sent",
			sent_item_id: capture.sent_item_id,
		});
		await observe({ ...capture, binding_id: second.binding.binding_id }, false);
		await assertPending(first.draftId, first.binding.attempt_id);
		await assertPending(second.draftId, second.binding.attempt_id);
	});

	test("the paired fixture confirms only exact capture and retries only the failed copy", async () => {
		const { attempts, capture, failure, retry_attempt_id } = fixture;
		for (const attempt of Object.values(attempts)) {
			await managedMail(attempt.draft_id, attempt.draft_id);
			await db.query(`begin; select set_config('engine.job', 'mail_capture', true);
			select set_config('engine.user_id', '${attempt.mailbox_user_id}', true);
			insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${attempt.draft_id}', '${attempt.draft_id}', '${attempt.mailbox_user_id}', 'mail_capture', 'Source', 'Subject', 'Body');
			commit`);
			const approved = await managedRelease(attempt.draft_id);
			const [claimStatus, lease] = await releaseJob(attempt.draft_id, "claim", {
				version: attempt.approved_revision,
			});
			assert.equal(claimStatus, 200);
			const [status, grant] = await releaseJob(attempt.draft_id, "dispatch", {
				version: attempt.approved_revision,
				manifest_sha256: approved.manifest_sha256,
				claim_token: lease.claim_token,
				attempt_id: attempt.attempt_id,
			});
			assert.deepEqual([status, grant.granted], [200, true]);
		}
		await managedMail(
			capture.email_activity_id,
			attempts.confirmed.draft_id,
			"joe@example.test",
		);
		const bind = (attempt: typeof attempts.confirmed, binding_id: string) =>
			releaseJob(attempt.draft_id, "binding", {
				version: attempt.approved_revision,
				attempt_id: attempt.attempt_id,
				binding_id,
			});
		const current = async (draftId: string) =>
			(
				await db.query(
					"select outcome, sent_item_id, email_activity_id from reply_draft_release where draft_id = $1 order by approved_revision desc limit 1",
					[draftId],
				)
			).rows[0];
		await observe({ ...capture, mailbox_user_id: id(3) }, false);
		await observe(
			{ ...capture, sent_item_id: "lookalike", binding_id: null },
			false,
		);
		assert.equal((await bind(attempts.confirmed, capture.binding_id))[0], 200);
		assert.equal(
			(await current(attempts.confirmed.draft_id)).outcome,
			"pending",
		);
		await observe(capture, false);
		assert.equal(
			(await current(attempts.confirmed.draft_id)).outcome,
			"confirmed_sent",
		);
		assert.equal(
			(await current(attempts.confirmed.draft_id)).email_activity_id,
			null,
		);
		await observe(capture);
		await observe(capture, false);
		assert.deepEqual(await current(attempts.confirmed.draft_id), {
			outcome: "confirmed_sent",
			sent_item_id: capture.sent_item_id,
			email_activity_id: capture.email_activity_id,
		});
		const pendingCapture = {
			...capture,
			binding_id: "sample-ambiguous-binding",
			sent_item_id: "ambiguous-one",
		};
		await observe(pendingCapture, false);
		await observe({ ...pendingCapture, sent_item_id: "ambiguous-two" }, false);
		assert.equal(
			(await bind(attempts.pending, pendingCapture.binding_id))[0],
			200,
		);
		assert.equal((await current(attempts.pending.draft_id)).outcome, "pending");

		const failed = attempts.failed;
		const report = (kind: string) =>
			releaseJob(failed.draft_id, "failure", {
				version: failed.approved_revision,
				attempt_id: failed.attempt_id,
				kind,
				...failure,
			});
		assert.equal((await report("delivery_report"))[0], 200);
		assert.equal((await current(failed.draft_id)).outcome, "pending");
		assert.equal((await report("not_submitted"))[0], 200);
		assert.equal((await current(failed.draft_id)).outcome, "failed");
		assert.equal((await report("delivery_report"))[0], 200);
		const [, failedRead] = await save(
			managedOwner,
			`reply-drafts/${failed.draft_id}`,
			{},
			"GET",
		);
		assert.deepEqual(failedRead.send_outcome, {
			outcome: "failed",
			draft_id: failed.draft_id,
			version: 2,
			attempt_id: failed.attempt_id,
			email_activity_id: null,
			failure_reason: failure.reason,
			retry_eligible: true,
		});
		const [reported, delivered] = await releaseJob(
			attempts.confirmed.draft_id,
			"failure",
			{
				version: attempts.confirmed.approved_revision,
				attempt_id: attempts.confirmed.attempt_id,
				kind: "delivery_report",
			},
		);
		assert.deepEqual([reported, delivered.outcome], [200, "confirmed_sent"]);
		const [, confirmedRead] = await save(
			managedOwner,
			`reply-drafts/${attempts.confirmed.draft_id}`,
			{},
			"GET",
		);
		assert.deepEqual(confirmedRead.send_outcome, {
			outcome: "confirmed_sent",
			draft_id: attempts.confirmed.draft_id,
			version: 2,
			attempt_id: attempts.confirmed.attempt_id,
			email_activity_id: capture.email_activity_id,
			failure_reason: null,
			retry_eligible: false,
		});
		const retry = (attempt: typeof failed, caller: Caller = managedOwner) =>
			post(
				`reply-drafts/${attempt.draft_id}/retry`,
				{
					version: attempt.approved_revision,
					previous_attempt_id: attempt.attempt_id,
					attempt_id: retry_attempt_id,
				},
				caller,
			);
		assert.equal((await retry(attempts.pending))[0], 409);
		assert.equal((await retry(attempts.confirmed))[0], 409);
		assert.equal((await retry(failed, { user: "dell" }))[0], 403);
		const results = await Promise.all([retry(failed), retry(failed)]);
		for (const [status, result] of results)
			assert.deepEqual(
				[status, result.version, result.attempt_id],
				[200, 3, retry_attempt_id],
			);
		assert.equal((await report("not_submitted"))[0], 409);
		const [claimed, nextLease] = await releaseJob(failed.draft_id, "claim", {
			version: 3,
		});
		assert.equal(claimed, 200);
		const retryDispatch = {
			version: 3,
			attempt_id: retry_attempt_id,
			claim_token: nextLease.claim_token,
			manifest_sha256: nextLease.manifest_sha256,
		};
		for (const granted of [true, false]) {
			const [status, response] = await releaseJob(
				failed.draft_id,
				"dispatch",
				retryDispatch,
			);
			assert.deepEqual([status, response.granted], [200, granted]);
		}
		assert.equal(
			(
				await releaseJob(failed.draft_id, "failure", {
					version: 3,
					attempt_id: failed.attempt_id,
					kind: "not_submitted",
					...failure,
				})
			)[0],
			409,
		);
		assert.equal((await current(failed.draft_id)).outcome, "pending");
		assert.equal(
			(
				await db.query(
					"select count(*)::int as count from reply_draft_release where draft_id = $1",
					[failed.draft_id],
				)
			).rows[0].count,
			2,
		);
		assert.match(
			JSON.stringify(await fixtureState(failed.draft_id)),
			/"outcome":"pending"/,
		);
	});

	test("capture-first recovers a bound attempt and pre-fence failure needs the exact claim", async () => {
		const d = await managedDraft(240);
		const approved = await managedRelease(d);
		const [, lease] = await releaseJob(d, "claim", { version: 2 });
		const attempt_id = id(241);
		assert.equal(
			(
				await releaseJob(d, "failure", {
					version: 2,
					attempt_id,
					claim_token: id(242),
					kind: "not_submitted",
					...fixture.failure,
				})
			)[0],
			409,
		);
		const [status, failure] = await releaseJob(d, "failure", {
			version: 2,
			attempt_id,
			claim_token: lease.claim_token,
			kind: "not_submitted",
			...fixture.failure,
		});
		assert.deepEqual([status, failure.outcome], [200, "failed"]);
		assert.equal(
			(
				await releaseJob(d, "dispatch", {
					version: 2,
					manifest_sha256: approved.manifest_sha256,
					attempt_id,
					claim_token: lease.claim_token,
				})
			)[0],
			409,
		);
		const nextAttempt = id(243);
		assert.equal(
			(
				await post(
					`reply-drafts/${d}/retry`,
					{
						version: 2,
						previous_attempt_id: attempt_id,
						attempt_id: nextAttempt,
					},
					managedOwner,
				)
			)[0],
			200,
		);
		const [, retryLease] = await releaseJob(d, "claim", { version: 3 });
		assert.equal(retryLease.attempt_id, nextAttempt);
		const [dispatched, grant] = await releaseJob(d, "dispatch", {
			version: 3,
			manifest_sha256: retryLease.manifest_sha256,
			attempt_id: nextAttempt,
			claim_token: retryLease.claim_token,
		});
		assert.deepEqual([dispatched, grant.granted], [200, true]);
		const binding_id = "sample-capture-first";
		const sent_item_id = "sample-capture-first-item";
		await observe({ ...fixture.capture, binding_id, sent_item_id }, false);
		assert.match(JSON.stringify(await fixtureState(d)), /"outcome":"pending"/);
		const binding = { version: 3, attempt_id: nextAttempt, binding_id };
		assert.equal((await releaseJob(d, "binding", binding))[0], 200);
		assert.equal((await releaseJob(d, "binding", binding))[0], 200);
		assert.equal(
			(
				await releaseJob(d, "binding", { ...binding, binding_id: "different" })
			)[0],
			409,
		);
		assert.match(
			JSON.stringify(await fixtureState(d)),
			/"sent_item_id":"sample-capture-first-item"/,
		);
	});

	test("a populated upgrade preserves old approvals and agrees with the fresh release constraints", async () => {
		const draftId = await managedDraft(230);
		const existing = await managedDraft(231);
		await managedRelease(existing);
		const [status] = await submit(draftId);
		assert.equal(status, 200);
		const migration = (await readSchema("add-reply-draft-release.sql")).replace(
			/^begin;$|^commit;$/gm,
			"",
		);
		const schedule = (await readSchema("add-reply-draft-schedule.sql")).replace(
			/^begin;$|^commit;$/gm,
			"",
		);
		const catalog = () =>
			db.query(`
			select 'column' as object, attname as name, jsonb_build_array(format_type(atttypid, atttypmod), attnotnull, attacl) as definition
				from pg_attribute where attrelid = 'reply_draft_release'::regclass and attnum > 0 and not attisdropped
			union all
			select 'policy', policyname, jsonb_build_array(roles, cmd, qual, with_check)
				from pg_policies where schemaname = 'next' and tablename = 'reply_draft_release'
			union all
			select 'table', relname, jsonb_build_array(relrowsecurity, relforcerowsecurity, relacl)
				from pg_class where oid = 'reply_draft_release'::regclass
			union all
			select 'trigger', tgname, jsonb_build_array(pg_get_triggerdef(oid))
				from pg_trigger where tgrelid = 'reply_draft_release'::regclass and not tgisinternal
			order by 1, 2
		`);
		const constraints = () =>
			db.query(`
		select conrelid::regclass::text, conname, pg_get_constraintdef(oid)
		from pg_constraint where conrelid in ('reply_draft_release'::regclass,
			'reply_draft_review_basis'::regclass, 'reply_draft_sent_capture'::regclass)
		order by 1, 2`);
		const { rows } = await constraints();
		const fresh = (await catalog()).rows;
		await db.query("begin");
		try {
			await db.query(
				"drop table reply_draft_release, reply_draft_review_basis, reply_draft_sent_capture cascade",
			);
			await db.query(migration);
			await db.query(migration);
			await db.query(
				`
				insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256)
				select id, revision, owner_user_id, jsonb_build_object(
					'draft_id', id, 'approved_revision', revision, 'mailbox_user_id', owner_user_id, 'source_activity_id', email_activity_id,
					'subject', subject, 'body', body, 'to', to_address, 'cc', cc_address, 'attachments', '[]'::jsonb), repeat('0', 64)
				from reply_draft where id = $1`,
				[existing],
			);
			await db.query(schedule);
			await db.query(schedule);
			await db.query(
				(await readSchema("add-doc-new-email.sql")).replace(
					/^begin;$|^commit;$/gm,
					"",
				),
			);
			assert.deepEqual((await constraints()).rows, rows);
			assert.deepEqual((await catalog()).rows, fresh);
			assert.deepEqual(
				(
					await db.query(
						"select outcome, scheduled_for, cancelled_at from reply_draft_release where draft_id = $1",
						[existing],
					)
				).rows,
				[{ outcome: "pending", scheduled_for: null, cancelled_at: null }],
			);
			const old = await db.query(
				`
			select d.status, d.revision, r.outcome, b.review_activity_id
			from reply_draft d left join reply_draft_release r on r.draft_id = d.id
			left join reply_draft_review_basis b on b.draft_id = d.id where d.id = $1`,
				[draftId],
			);
			assert.deepEqual(old.rows, [
				{
					status: "approved",
					revision: 2,
					outcome: null,
					review_activity_id: null,
				},
			]);
		} finally {
			await db.query("rollback");
		}
	});
});

test("the Doc email producer queue is separate and restricted to mailbox capture", async () => {
	assert.deepEqual(await save(job, "doc-email-releases", {}, "GET"), [
		200,
		{ releases: [], next_cursor: null },
	]);
	assert.equal(
		(
			await save(
				{ job: "old_system", for_user: "alex" },
				"doc-email-releases",
				{},
				"GET",
			)
		)[0],
		403,
	);
	assert.equal(
		(await save({ user: "alex" }, "doc-email-releases", {}, "GET"))[0],
		404,
	);
});

test("a prepaid follow-up preserves the existing pending draft for its exact source", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const owner = randomUUID();
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Joe Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		commit;`);
	const deal = await quietDeal(door.db, owner);
	const latest = await quietEmail(door.db, deal, owner, "Existing reply");
	const [status, draft] = await door.save(
		{ job: "mail_capture", for_user: "joe" },
		"reply-drafts",
		{
			idempotency_key: randomUUID(),
			activity_id: latest,
			subject: "Keep my draft",
			body: "An existing pending draft.",
			evidence: followUpQuote,
		},
	);
	assert.equal(status, 201);
	assert.equal(
		(
			await door.save({ job: "attention_alerts" }, "deals/attention-alerts", {
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	await seedLegacyFollowUps(door.db);
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	await dispatchDocBackup(followUpBindings(door.connectionString));
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(await door.db.query("select id, status, subject from reply_draft")).rows,
		[{ id: draft.draft_id, status: "pending", subject: "Keep my draft" }],
	);
	const { rows } = await door.db.query(
		"select result->>'draft_id' as draft_id from doc_judgment_job where activity_id = $1 and kind = 'follow_up_draft'",
		[latest],
	);
	assert.deepEqual(rows, [{ draft_id: draft.draft_id }]);
});

test("a newer prepaid follow-up records its own draft when the conversation already has one", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const owner = randomUUID();
	await door.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Joe Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		commit;`);
	const firstDeal = await quietDeal(door.db, owner);
	const secondDeal = await quietDeal(door.db, owner);
	const conversation = "A later inquiry in the same conversation";
	const generate = async () => {
		const [status] = await door.save(
			{ job: "attention_alerts" },
			"deals/attention-alerts",
			{ idempotency_key: randomUUID() },
		);
		assert.equal(status, 200);
		await seedLegacyFollowUps(door.db);
		const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
		try {
			await dispatchDocBackup(followUpBindings(door.connectionString));
			assert.equal(fetch.mock.callCount(), 1);
		} finally {
			fetch.mock.restore();
		}
	};
	const older = await quietEmail(door.db, firstDeal, owner, conversation, {
		age: 15,
	});
	await generate();
	const newer = await quietEmail(door.db, secondDeal, owner, conversation);
	await generate();

	const { rows } = await door.db.query(`
		select j.activity_id, d.email_activity_id, d.status, d.proposed_by_job
		from doc_judgment_job j
		join reply_draft d on d.id::text = j.result->>'draft_id'
		where j.kind = 'follow_up_draft'
		order by j.created_at
	`);
	assert.deepEqual(
		rows,
		[older, newer].map((activity_id) => ({
			activity_id,
			email_activity_id: activity_id,
			status: "pending",
			proposed_by_job: "follow_up_draft",
		})),
	);
});

test("both mailbox copies refuse a self-note reply and leave its unrelated draft alone", async () => {
	const address = "alex@example.test";
	const conversation_id = "Field reminder conversation";
	const [firstStatus, inbound] = await post("activities", {
		kind: "email",
		happened_at: "2026-01-01T12:00:00Z",
		email: {
			message_id: randomUUID(),
			conversation_id,
			sender: "doctor@example.com",
			recipients: [{ address, kind: "to" }],
			subject: "Example",
			body: "Please reply",
		},
		about: [{ party_id: id(1) }],
	});
	assert.equal(firstStatus, 201);
	const [draftStatus, draft] = await post("reply-drafts", {
		...draftArgs(10),
		activity_id: inbound.activity_id,
	});
	assert.equal(draftStatus, 201);
	const capture = {
		kind: "email",
		happened_at: new Date(Date.now() - 60_000).toISOString(),
		email: {
			message_id: randomUUID(),
			conversation_id,
			sender: address,
			recipients: [{ address, kind: "to" }],
			subject: "Reminder",
			body: "Call the designer.",
		},
	};
	const [status, note] = await post("activities", capture);
	assert.equal(status, 201);
	const activity_id = String(note.activity_id);
	const otherMailbox = { ...job, for_user: "blair" };
	const [copyStatus, copy] = await post(
		"activities",
		{
			...capture,
			email: {
				...capture.email,
				recipients: [
					...capture.email.recipients,
					{ address: mail.cc, kind: "cc" },
				],
			},
		},
		otherMailbox,
	);
	assert.equal(copyStatus, 201);
	assert.equal(copy.activity_id, activity_id);
	await db.query(`begin; set local engine.job='old_system';
		update email set authored=body, history='' where activity_id='${activity_id}';
		with filed as (
			insert into deal(name,owner_user_id) values ('Glasswing Plaza','${id(1)}') returning id
		) insert into activity_about(activity_id,deal_id) select '${activity_id}',id from filed;
		commit`);
	for (const caller of [job, otherMailbox]) {
		const [refused, result] = await post(
			"reply-drafts",
			{ ...draftArgs(10), activity_id },
			caller,
		);
		assert.equal(refused, 422, caller.for_user);
		assert.equal(result.error, "invalid_field_value");
		assert.deepEqual(result.fields, ["activity_id"]);
		const [queueStatus, queue] = await save(caller, "router-queue", {}, "GET");
		assert.equal(queueStatus, 200);
		const queued = (queue.emails as Record<string, unknown>[]).find(
			(email) => email.activity_id === activity_id,
		);
		assert.equal(queued?.self_note, caller === job);
	}
	await assert.rejects(
		nextTransaction(writerUrl, "save", async (tx) => {
			await stampNextSave(tx, { job: "follow_up_draft", for_user: "alex" });
			return storeReplyDraft(
				tx,
				{ activity_id, owner_user_id: id(1) },
				{
					proposed_by_job: "follow_up_draft",
					evidence: "Call the designer.",
					subject: "Checking in",
					body: "An invented follow-up.",
				},
			);
		}),
		{ message: "invalid_field_value" },
	);
	assert.deepEqual(
		(
			await db.query(
				"select id, status from reply_draft where email_activity_id in ($1, $2)",
				[activity_id, inbound.activity_id],
			)
		).rows,
		[{ id: draft.draft_id, status: "pending" }],
	);
});

test("managed submission skips a private self note and still reviews ordinary partner mail", async () => {
	const address = "alex@example.test";
	const otherMailbox = { ...job, for_user: "blair" };
	for (const hasPartnerReply of [false, true]) {
		const conversation_id = randomUUID();
		const capture = (
			sender: string,
			to: string,
			happened_at: string,
			caller: Caller,
		) =>
			post(
				"activities",
				{
					kind: "email",
					happened_at,
					email: {
						message_id: randomUUID(),
						conversation_id,
						sender,
						recipients: [{ address: to, kind: "to" }],
						subject: "Example",
						body: "Please reply",
					},
					about: [{ party_id: id(2) }],
				},
				caller,
			);
		const [sourceStatus, source] = await capture(
			mail.to,
			mail.cc,
			"2026-01-01T12:00:00Z",
			otherMailbox,
		);
		assert.equal(sourceStatus, 201);
		const [draftStatus, draft] = await post(
			"reply-drafts",
			{ ...draftArgs(10), activity_id: source.activity_id },
			otherMailbox,
		);
		assert.equal(draftStatus, 201);
		let partnerReplyId: unknown;
		if (hasPartnerReply) {
			const [status, reply] = await capture(
				address,
				mail.cc,
				"2026-01-02T12:00:00Z",
				otherMailbox,
			);
			assert.equal(status, 201);
			partnerReplyId = reply.activity_id;
		}
		const [noteStatus] = await capture(
			address,
			address,
			"2026-01-03T12:00:00Z",
			job,
		);
		assert.equal(noteStatus, 201);
		const args = { delivery_contract: "managed", cc: address };
		const [status, result] = await submit(draft.draft_id, args, "blair");
		if (hasPartnerReply) {
			assert.equal(status, 409);
			assert.partialDeepStrictEqual(result, {
				reason: "newer_partner_reply",
				review_activity_id: partnerReplyId,
			});
			const [reviewed, approval] = await submit(
				draft.draft_id,
				{ ...args, review_activity_id: partnerReplyId },
				"blair",
			);
			assert.equal(reviewed, 200, JSON.stringify(approval));
		} else {
			assert.equal(status, 200, JSON.stringify(result));
		}
	}
});
