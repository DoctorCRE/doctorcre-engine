import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextTransaction } from "./next-connection.ts";
import { freshness, readSourceHealth } from "./source-health.ts";
import { doorTest } from "./test-door.ts";

const { db, readerUrl, setup, cleanup, request, save } = doorTest();
const [owner, other, message, deal, call] = [
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
];
const path = "job-runs/sources";
const ago = (hours: number) =>
	new Date(Date.now() - hours * 3600_000).toISOString();
const oldAgenda = ago(20);

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example One'), ('${other}', 'person', 'Example Two');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true), ('${other}', 'dell', true);
		insert into job values ('call_capture', 'Example call capture');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${other}');
		insert into activity (id, kind, happened_at) values ('${message}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${message}', 'example', 'example@example.test', 'Secret example', 'Private');
		insert into activity_about (activity_id, party_id) values ('${message}', '${owner}');
		insert into calendar_agenda (user_id, observed_at, snapshot)
			values ('${owner}', '${oldAgenda}', '{"token":"private"}'), ('${other}', now(), '{}');
		insert into doc_link (owner_user_id, credential_hash, last_seen_at, local_folder)
			values ('${owner}', repeat('b', 64), now() - interval '5 minutes', '{"canonical_root": "/private"}');
		insert into save_receipt (idempotency_key, verb, request_hash, answer)
			values (gen_random_uuid(), 'queue-checklist-reminders', 'private', '{}');
		update lead_radar_source set last_status = 'ok', last_ok_at = now() - interval '1 hour', items_last_run = 0 where enabled;
		update territory_radar_source set last_status = 'ok', last_ok_at = now() where enabled;
		update territory_radar_source set last_status = 'failed' where id = (select min(id) from territory_radar_source where enabled);
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${owner}';
		insert into email_mailbox (activity_id, user_id) values ('${message}', '${owner}');
		commit;`);
});
after(cleanup);

test("new mail, a silent collector and a stalled calendar remain independent private signals", async () => {
	const response = await request({ user: "joe" }, path, { method: "GET" });
	assert.equal(response.status, 200);
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	const text = await response.text();
	assert.doesNotMatch(
		text,
		/secret|private|token|example|bbbbbbbb|https?:|[a-f0-9]{8}-/i,
	);
	const { sources } = JSON.parse(text);
	assert.equal(sources.mail.status, "current");
	assert.equal(sources.calendar.status, "behind");
	assert.equal(sources.calendar.last_success_at, oldAgenda);
	assert.equal(sources.doc.status, "behind");
	assert.equal(sources.nightly.status, "current");
	assert.equal(sources.lead_radar.status, "current");
	assert.equal(sources.territory_radar.status, "behind");
	assert.equal(sources.calls.status, "unknown");
	assert.equal(sources.publisher.status, "unknown");
	assert.equal(sources.documents.status, "unknown");
	const otherResponse = await request({ user: "dell" }, path, {
		method: "GET",
	});
	const otherBody = JSON.parse(await otherResponse.text());
	assert.equal(otherBody.sources.calendar.status, "current");
	assert.equal(otherBody.sources.doc.last_success_at, null);
	assert.equal(otherBody.sources.mail.status, "unknown");
	assert.equal(otherBody.sources.mail.last_success_at, null);
});

test("accepting a captured call's log keeps its recorder's capture time", async () => {
	await db.query(`begin;
		set local engine.job = 'call_capture';
		set local engine.user_id = '${other}';
		insert into activity (id, kind, happened_at) values ('${call}', 'call', now() - interval '1 hour');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		commit;`);
	const {
		rows: [{ captured }],
	} = await db.query(
		`select to_char(changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as captured
		from activity where id = $1`,
		[call],
	);
	const [proposed, proposal] = await save(
		{ job: "call_capture", for_user: "dell" },
		"proposals",
		{
			idempotency_key: randomUUID(),
			kind: "log_call",
			activity_id: call,
			deal_id: deal,
			what: "Agreed on timing.",
			evidence: "We agreed on timing.",
		},
	);
	assert.equal(proposed, 201);
	const [accepted] = await save(
		{ user: "dell" },
		`proposals/${proposal.proposal_id}/decision`,
		{ idempotency_key: randomUUID(), decision: "accept" },
	);
	assert.equal(accepted, 200);
	const calls = async (user: string) =>
		JSON.parse(await (await request({ user }, path, { method: "GET" })).text())
			.sources.calls;
	assert.deepEqual(await calls("dell"), {
		status: "current",
		last_success_at: captured,
		oldest_unresolved_at: null,
	});
	assert.equal((await calls("joe")).last_success_at, null);
});

test("source checks require a partner and refuse user selectors", async () => {
	const caller = { user: "joe" };
	assert.equal(
		(await request(caller, path, { method: "GET", headers: { Cookie: "" } }))
			.status,
		401,
	);
	assert.equal(
		(await request(caller, `${path}?actor=${other}`, { method: "GET" })).status,
		403,
	);
});

test("a quiet capture is unknown, while a scheduled check can fall behind", () => {
	const last = "2026-01-01T00:00:00.000Z";
	const now = Date.parse(last);
	assert.equal(freshness(now + 1000, last, 1000).status, "current");
	assert.equal(freshness(now + 1001, last, 1000).status, "behind");
	assert.equal(freshness(now + 1001, last, 1000, "unknown").status, "unknown");
	assert.equal(freshness(now - 1, last, 1000).status, "unknown");
	assert.equal(freshness(now, last, 1000, "unknown", last).status, "behind");
});

test("Mon-Sat daily lead radar sources stay current across Sunday and DST transitions", async () => {
	const readLead = async (dailyLastOk: string, at: string) => {
		await db.query(
			`with job as (select set_config('engine.job', 'old_system', true))
			update lead_radar_source set last_status = 'ok', items_last_run = 1,
				last_ok_at = case when cadence = 'daily' then $1::timestamptz else $2::timestamptz - interval '1 hour' end
			from job where enabled and cadence <> 'manual'`,
			[dailyLastOk, at],
		);
		const health = await nextTransaction(readerUrl, "read", (tx) =>
			readSourceHealth(
				tx,
				{ id: owner, mail: null, calendar: null },
				null,
				false,
				new Date(at),
			),
		);
		return health.sources.lead_radar;
	};

	const satWinter = "2026-02-07T13:00:00.000Z";
	assert.equal(
		(await readLead(satWinter, "2026-02-08T14:00:00.000Z")).status,
		"current",
	);
	assert.equal(
		(await readLead(satWinter, "2026-02-09T12:59:59.000Z")).status,
		"current",
	);
	assert.deepEqual(await readLead(satWinter, "2026-02-09T13:00:01.000Z"), {
		status: "behind",
		last_success_at: "2026-02-09T12:00:01.000Z",
		oldest_unresolved_at: "2026-02-09T13:00:00.000Z",
	});

	const friWinter = "2026-02-06T13:00:00.000Z";
	assert.deepEqual(await readLead(friWinter, "2026-02-07T13:00:01.000Z"), {
		status: "behind",
		last_success_at: "2026-02-07T12:00:01.000Z",
		oldest_unresolved_at: "2026-02-07T13:00:00.000Z",
	});
	assert.equal(
		(await readLead(friWinter, "2026-02-08T14:00:00.000Z")).status,
		"behind",
	);

	const satSpring = "2026-03-07T13:00:00.000Z";
	assert.equal(
		(await readLead(satSpring, "2026-03-09T11:59:59.000Z")).status,
		"current",
	);
	assert.equal(
		(await readLead(satSpring, "2026-03-09T12:00:01.000Z"))
			.oldest_unresolved_at,
		"2026-03-09T12:00:00.000Z",
	);

	const satFall = "2026-10-31T12:00:00.000Z";
	assert.equal(
		(await readLead(satFall, "2026-11-02T12:59:59.000Z")).status,
		"current",
	);
	assert.equal(
		(await readLead(satFall, "2026-11-02T13:00:01.000Z")).oldest_unresolved_at,
		"2026-11-02T13:00:00.000Z",
	);
});
