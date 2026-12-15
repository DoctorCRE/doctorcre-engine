import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";
import { publishLiveNotices } from "./publish.ts";
import { channelTest } from "./test-channel.ts";
import { eventAudiences } from "./topics.ts";

const { db, setup, cleanup, request, save } = doorTest();
const outbox = { job: "outlook-outbox" };
const capture = { job: "capture" };
const mailCapture = { job: "mail_capture", for_user: "example-partner" };
const partner = { user: mailCapture.for_user };
const userId = "00000000-0000-4000-8000-000000000001";
const emailId = "00000000-0000-4000-8000-000000000002";
const ccPartner = randomUUID();
const upgrade = { Upgrade: "websocket" };

before(async () => {
	await setup();
	await db.query(`begin;
		insert into job values ('capture', 'Example listener'), ('call_capture', 'Example capture');
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${userId}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${userId}', '${partner.user}', true);
		insert into party (id, kind, name) values ('${ccPartner}', 'person', 'Example Copy Partner');
		insert into app_user (id, slug, is_account_partner) values ('${ccPartner}', 'sample-copy-partner', true);
		insert into party_email (party_id, address, label, is_primary) values ('${ccPartner}', 'copy@example.test', 'work', true);
		insert into activity (id, kind, happened_at) values ('${emailId}', 'email', '2026-01-01T12:00:00Z');
		insert into activity_about (activity_id, party_id) values ('${emailId}', '${userId}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${emailId}', 'example-message', 'sender@example.test', 'Example message', 'Please reply');
		insert into email_mailbox (activity_id, user_id) values ('${emailId}', '${userId}');
		commit;`);
});
after(cleanup);

test("the Studio live door requires Jobs Access, a registered job and an upgrade", async () => {
	const refused = {
		LIVE_CHANNEL: { getByName: () => assert.fail("Socket opened") },
	};
	for (const [caller, headers, status, error] of [
		[partner, { ...upgrade, "Engine-Job": outbox.job }, 401, "unauthorized"],
		[
			outbox,
			{ ...upgrade, "Cf-Access-Jwt-Assertion": "invalid" },
			401,
			"unauthorized",
		],
		[outbox, { ...upgrade, "Engine-Job": "" }, 403, "unknown_job"],
		[{ job: "unregistered" }, upgrade, 403, "unknown_job"],
	] as const) {
		const response = await request(caller, "/jobs/live", { headers }, refused);
		assert.equal(response.status, status);
		assert.partialDeepStrictEqual(await response.json(), { error });
	}
	for (const init of [{}, { method: "HEAD", headers: upgrade }]) {
		const response = await request(outbox, "live", init, refused);
		assert.equal(response.status, 426);
		assert.equal(response.headers.get("Upgrade"), "websocket");
	}
});

test("job sockets isolate reply approvals and published recording notices, including replay", async (t) => {
	const channel = channelTest(t);
	const bindings = {
		LIVE_CHANNEL: {
			getByName(name: string) {
				assert.equal(name, "partners");
				return channel;
			},
		},
	};
	const connect = async (caller: { job: string }, path = "live") => {
		const response = await request(
			caller,
			path,
			{
				headers: { ...upgrade, "x-live-job": "forged" },
			},
			bindings,
		);
		assert.equal(response.status, 101);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const [client, socket] = channel.lastPair();
		assert.equal(response.webSocket, client);
		assert.ok(socket);
		assert.deepEqual(channel.context.getTags(socket), [
			"job",
			`job:${caller.job}`,
		]);
		assert.deepEqual(socket.attachment, { jobSlug: caller.job });
		return socket;
	};
	for (const query of ["after=epoch%3A-1", "after=epoch%3A0&after=epoch%3A1"]) {
		const response = await request(
			outbox,
			`live?${query}`,
			{ headers: upgrade },
			{
				LIVE_CHANNEL: {
					getByName: () => assert.fail("Malformed cursor reached the channel"),
				},
			},
		);
		assert.equal(response.status, 400);
	}
	const outboxSocket = await connect(outbox);
	const captureSocket = await connect(capture);
	const mailSocket = await connect(mailCapture);
	const [hello] = outboxSocket.frames;
	assert.partialDeepStrictEqual(hello, { type: "hello", seq: 0 });
	assert.ok(
		hello &&
			typeof hello === "object" &&
			"epoch" in hello &&
			typeof hello.epoch === "string",
	);
	assert.equal(
		(
			await channel.fetch(
				new Request("https://live-channel.internal/tab", {
					headers: {
						...upgrade,
						"x-live-user": userId,
						"x-live-session": "a".repeat(64),
						"x-live-expiry": String(Date.now() + 60_000),
					},
				}),
			)
		).status,
		101,
	);
	const [, tab] = channel.lastPair();
	assert.ok(tab);

	const reply = { subject: "Example reply", body: "Example reply body" };
	const [draftStatus, draft] = await save(mailCapture, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: emailId,
		evidence: "Please reply",
		...reply,
	});
	assert.equal(draftStatus, 201);
	assert.equal(typeof draft.draft_id, "string");
	const approved = await request(
		partner,
		`reply-drafts/${draft.draft_id}/submission`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				to: "sender@example.test",
				cc: "copy@example.test",
				document_ids: [],
				...reply,
			}),
		},
		bindings,
	);
	assert.equal(approved.status, 200);
	assert.partialDeepStrictEqual(await approved.json(), { status: "approved" });
	assert.deepEqual(captureSocket.frames, [hello]);
	assert.deepEqual(mailSocket.frames, [hello]);
	assert.partialDeepStrictEqual(outboxSocket.frames, [
		hello,
		{ type: "notice", topic: "reply_delivery", id: draft.draft_id },
	]);
	assert.partialDeepStrictEqual(tab.frames, [
		hello,
		{ type: "notice", topic: "reply_draft", id: draft.draft_id },
	]);

	const meeting = await request(
		{ job: "call_capture", for_user: partner.user },
		"activities",
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				kind: "meeting",
				happened_at: "2026-01-01T12:00:00Z",
				about: [{ party_id: userId }],
			}),
		},
		bindings,
	);
	const meetingBody = await meeting.json();
	assert.equal(meeting.status, 201, JSON.stringify(meetingBody));
	assert.deepEqual(captureSocket.frames, [hello]);
	assert.equal(outboxSocket.frames.length, 2);
	assert.deepEqual(mailSocket.frames, [hello]);
	assert.deepEqual(
		tab.frames.map((frame) =>
			frame && typeof frame === "object" && "topic" in frame
				? frame.topic
				: undefined,
		),
		[undefined, "reply_draft", "activity", "meeting"],
	);

	const recordingId = randomUUID();
	const tabFrames = tab.frames.slice();
	await publishLiveNotices(bindings, [
		{
			topic: "meeting_record",
			id: recordingId,
			version: null,
			audience: eventAudiences.meeting_record,
		},
	]);
	assert.equal(captureSocket.frames.length, 2);
	assert.partialDeepStrictEqual(captureSocket.frames[1], {
		type: "notice",
		topic: "meeting_record",
		id: recordingId,
	});
	assert.equal(outboxSocket.frames.length, 2);
	assert.deepEqual(mailSocket.frames, [hello]);
	assert.deepEqual(tab.frames, tabFrames);

	channel.wake();
	const resumed = await connect(
		outbox,
		`live?after=${encodeURIComponent(`${hello.epoch}:0`)}`,
	);
	assert.deepEqual(resumed.frames.slice(0, -1), [outboxSocket.frames[1]]);
	assert.partialDeepStrictEqual(resumed.frames.at(-1), {
		type: "hello",
		epoch: hello.epoch,
	});
	const reset = await connect(outbox, "live?after=wrong-epoch%3A0");
	assert.partialDeepStrictEqual(reset.frames, [
		{ type: "reset", epoch: hello.epoch },
	]);
});

test("the mail capture job reads exact active recipient holds from the next schema", async () => {
	const blockedId = randomUUID();
	const expiredId = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${blockedId}', 'person', 'Example Hold'),
			('${expiredId}', 'person', 'Example Expired Hold');
		insert into party_email (party_id, address, label) values
			('${blockedId}', 'held@example.test', 'work'), ('${expiredId}', 'expired@example.test', 'work');
		insert into do_not_contact (party_id, reason, until_date) values
			('${blockedId}', 'Example restriction', null), ('${expiredId}', 'Example restriction', current_date - 1);
		commit;`);
	const input = {
		emails: [
			" HELD@example.test ",
			"held@example.test",
			"unknown@example.test",
			"expired@example.test",
		],
	};
	assert.deepEqual(await save(mailCapture, "mail-contact-policy", input), [
		200,
		{
			recipients: [
				{ email: "expired@example.test", blocked: false },
				{ email: "held@example.test", blocked: true },
				{ email: "unknown@example.test", blocked: false },
			],
		},
	]);
	const [wrongJob] = await save(outbox, "mail-contact-policy", input);
	assert.equal(wrongJob, 403);
	const [invalid] = await save(mailCapture, "mail-contact-policy", {
		emails: ["not an email"],
	});
	assert.equal(invalid, 400);
});
