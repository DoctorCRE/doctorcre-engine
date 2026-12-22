import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { signSessionToken } from "./partner-auth.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import { partnerApp } from "./worker.ts";

const {
	db,
	setup,
	cleanup,
	request,
	save,
	readerUrl,
	writerUrl,
	connectionString,
} = doorTest();
const copiedMail = doorTest();
const [joe, dell, lead, notice, filing] = [
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
];
const joeAgenda = "2026-01-02T15:00:00.000Z";
const dellAgenda = "2026-01-03T15:00:00.000Z";
const joeHeartbeat = "2026-01-04T15:00:00.000Z";
const dellHeartbeat = "2026-01-05T15:00:00.000Z";

before(async () => {
	await setup();
	await db
		.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Joe Example', null), ('${dell}', 'person', 'Dell Example', null),
			('${lead}', 'person', 'Casey Example', 'inbound');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into lead_source_sender (address, name, fields) values
			('intake@example.test', 'Example sender', '{"name":"Contact","email":"Email"}');
		insert into activity (id, kind, happened_at) values ('${notice}', 'email', '2026-01-01T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${notice}', 'example-notice', 'intake@example.test', 'Example notice',
				'New request Contact: Casey Example · Email: casey@example.test');
		insert into email_mailbox (activity_id, user_id) values ('${notice}', '${dell}');
		insert into activity_about (activity_id, party_id) values ('${notice}', '${lead}');
		insert into lead_email_source (activity_id, party_id, mailbox_user_id, prospect, evidence)
			values ('${notice}', '${lead}', '${dell}',
				'{"name":"Casey Example","email":"casey@example.test"}', 'New request');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('${filing}', 'possible_new_deal', '${notice}', 'email', 'New request', 'old_system');
		insert into doc_link (owner_user_id, credential_hash)
			values ('${joe}', repeat('a', 64)), ('${dell}', repeat('b', 64));
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
});
after(cleanup);
before(copiedMail.setup);
after(copiedMail.cleanup);

function runs(
	mail: string | null,
	calendar: string | null,
	doc: string | null,
) {
	return {
		jobs: [
			{
				job: "mail",
				last_success_at: mail,
				source:
					"Latest Outlook mail check or recorded mail save. A check that finds no new mail still counts.",
			},
			{
				job: "calendar",
				last_success_at: calendar,
				source: "Observation time of the latest stored Outlook agenda.",
			},
			{
				job: "doc",
				last_success_at: doc,
				source: "Latest recorded Doc Link heartbeat from the Mac claim door.",
			},
		],
	};
}

const read = (user: string) => save({ user }, "job-runs", {}, "GET");

async function publishAgenda(for_user: string, observed_at: string) {
	const [status, body] = await save(
		{ job: "mail_capture", for_user },
		"calendar/agenda",
		{
			schema: "carr-calendar-agenda.v1",
			observed_at,
			items: [],
			follow_up_reviews: [],
			warnings: [],
		},
		"PUT",
	);
	assert.equal(status, 200, JSON.stringify(body));
}

test("requires a signed-in partner", async () => {
	const response = await request({ user: "joe" }, "job-runs", {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(response.status, 401);
});

test("reports each partner's mail saves, Outlook observation, and Doc Link heartbeat", async () => {
	assert.deepEqual(await read("joe"), [200, runs(null, null, null)]);
	assert.deepEqual(await read("dell"), [200, runs(null, null, null)]);

	await publishAgenda("joe", joeAgenda);
	await publishAgenda("dell", dellAgenda);
	await db.query(
		"update doc_link set last_seen_at = $1 where owner_user_id = $2",
		[joeHeartbeat, joe],
	);
	await db.query(
		"update doc_link set last_seen_at = $1 where owner_user_id = $2",
		[dellHeartbeat, dell],
	);
	await db.query(`begin;
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joe}';
		insert into email_mailbox (activity_id, user_id) values ('${notice}', '${joe}');
		commit;`);
	const {
		rows: [copy],
	} = await db.query<{ changed_at: Date }>(
		"select changed_at from email_mailbox where activity_id = $1 and user_id = $2",
		[notice, joe],
	);
	assert.ok(copy);
	assert.deepEqual(await read("joe"), [
		200,
		runs(copy.changed_at.toISOString(), joeAgenda, joeHeartbeat),
	]);
	assert.deepEqual(await read("dell"), [
		200,
		runs(null, dellAgenda, dellHeartbeat),
	]);

	const [linkStatus, linkBody] = await save(
		{ job: "mail_capture", for_user: "joe" },
		`activities/${notice}/about`,
		{ idempotency_key: randomUUID(), about: [{ party_id: joe }] },
	);
	assert.equal(linkStatus, 200, JSON.stringify(linkBody));
	const {
		rows: [link],
	} = await db.query<{ changed_at: Date }>(
		"select changed_at from activity_about where activity_id = $1 and party_id = $2",
		[notice, joe],
	);
	assert.ok(link);

	const [status, body] = await save(
		{ job: "mail_capture", for_user: "dell" },
		"leads/email-reconcile",
		{ activity_id: notice, idempotency_key: randomUUID() },
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.equal(body.filing_decisions, 1);
	const {
		rows: [transition],
	} = await db.query<{ changed_at: Date }>(
		"select changed_at from proposal where id = $1 and superseded_reason = 'Moved to Leads'",
		[filing],
	);
	assert.ok(transition);
	assert.deepEqual(await read("joe"), [
		200,
		runs(link.changed_at.toISOString(), joeAgenda, joeHeartbeat),
	]);
	assert.deepEqual(await read("dell"), [
		200,
		runs(transition.changed_at.toISOString(), dellAgenda, dellHeartbeat),
	]);
});

test("a quiet mail check newer than the last save is the mail time", async (t) => {
	const checked = "2099-01-01T00:00:00.000Z";
	await db.query(
		`insert into job_health (job_name, source, owner_user_id, last_started_at, last_finished_at,
			last_ok_at, last_outcome, expected_interval_minutes)
		values ('mail_capture', 'mac_job', $1, $2, $2, $2, 'ok', 10)`,
		[dell, checked],
	);
	t.after(() =>
		db.query("delete from job_health where job_name = 'mail_capture'"),
	);
	assert.partialDeepStrictEqual(await read("dell"), [
		200,
		{ jobs: [{ job: "mail", last_success_at: checked }] },
	]);
	assert.doesNotMatch(JSON.stringify(await read("joe")), /2099/);
});

test("reports copied mail filing time only for the attributed partner with the mailbox copy", async () => {
	const filingTime = "2024-03-01T00:00:00.000Z";
	const capture = randomUUID();
	const agent = randomUUID();
	const copyEmails = await readSchema("copy-emails.sql");
	await copiedMail.db
		.query(`begin; set local engine.job = 'old_system';
		insert into public.actor (id, slug, kind, display_name) values
			('${joe}', 'partner_one', 'human', 'Joe Example'),
			('${dell}', 'partner_two', 'human', 'Dell Example'),
			('${capture}', 'partner_one-local', 'automation', 'Example mail job'),
			('${agent}', 'codex', 'automation', 'Example agent');
		insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, created_by, updated_by)
			values ('${lead}', 'person', 'Casey Example', '${joe}', '${joe}');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe Example'), ('${dell}', 'person', 'Dell Example'),
			('${lead}', 'person', 'Casey Example');
		insert into app_user (id, slug) values
			('${joe}', 'partner_one'), ('${dell}', 'partner_two');
		insert into outside_id (source, value, party_id) values ('old_system', '${lead}', '${lead}');
		insert into public.activity_kind (slug, label, is_contact) values ('email_in', 'Email in', true);
		insert into public.activity
			(kind, occurred_at, recorded_at, updated_at, actor_id, summary, party_id, email_source, email_context)
		select 'email_in', '2024-01-01T00:00:00Z', recorded_at::timestamptz, updated_at::timestamptz,
			author::uuid, subject, '${lead}',
			jsonb_build_object('mailbox_owner', mailbox, 'sender_email', 'doctor@example.test'),
			jsonb_build_object('subject', subject)
		from (values
			('Shared mail', 'partner_one', '2024-02-01T00:00:00Z', '${filingTime}', '${capture}'),
			('Shared mail', 'partner_two', '2024-02-02T00:00:00Z', '2024-02-02T00:00:00Z', '${capture}'),
			('Mail only in Dell''s mailbox', 'partner_two', '2024-02-03T00:00:00Z', '2024-04-01T00:00:00Z', '${capture}'),
			('Mail filed by an agent', 'partner_one', '2024-02-04T00:00:00Z', '2024-05-01T00:00:00Z', '${agent}')
		) as mail(subject, mailbox, recorded_at, updated_at, author);
		insert into public.event (actor_id, verb, subject_type, subject_id, new_value, cause, occurred_at, sponsoring_human_slug)
		select actor_id, 'log-activity', 'party', party_id, jsonb_build_object('activity', id),
			case when actor_id = '${capture}' then 'ingest_email' else 'automation_job' end, occurred_at, 'partner_one'
		from public.activity where updated_at >= '${filingTime}';
		${copyEmails}
		update app_user set slug = 'joe', is_account_partner = true where id = '${joe}';
		update app_user set slug = 'dell', is_account_partner = true where id = '${dell}';
		commit;`)
		.catch(async (error: unknown) => {
			await copiedMail.db.query("rollback");
			throw error;
		});

	assert.deepEqual(
		await copiedMail.save({ user: "joe" }, "job-runs", {}, "GET"),
		[200, runs(filingTime, null, null)],
	);
	assert.deepEqual(
		await copiedMail.save({ user: "dell" }, "job-runs", {}, "GET"),
		[200, runs(null, null, null)],
	);
});

test("the reader cannot access Doc Link and the engine role enforces its owner policy", async () => {
	const reader = new pg.Client({ connectionString: readerUrl });
	const writer = new pg.Client({ connectionString: writerUrl });
	await reader.connect();
	await writer.connect();
	try {
		await reader.query("set role engine_reader");
		await reader.query("select changed_at from next.email_mailbox");
		await reader.query("select observed_at from next.calendar_agenda");
		await assert.rejects(
			reader.query("select last_seen_at from next.doc_link"),
			{ code: "42501" },
		);
		await writer.query("begin read only; set local role engine");
		const visible = "select owner_user_id from next.doc_link";
		assert.deepEqual((await writer.query(visible)).rows, []);
		for (const owner of [joe, dell]) {
			await writer.query("select set_config('engine.user_id', $1, true)", [
				owner,
			]);
			assert.deepEqual((await writer.query(visible)).rows, [
				{ owner_user_id: owner },
			]);
		}
	} finally {
		await Promise.all([reader.end(), writer.end()]);
	}
});

test("the Doc scoreboard requires sign-in and accepts a read-only verification session", async () => {
	const appOrigin = "https://app.example.test";
	const secret = randomUUID().replaceAll("-", "") + randomUUID();
	const token = randomUUID();
	const path = "/api/engine/job-runs/doc-scoreboard";
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(
		`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		 values ('verify-joe', $1, 'Fixture partner', 'verify@example.test', true, now(), now())`,
		[joe],
	);
	await db.query(
		`insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken",
			"googleAuthenticatedAt", "createdAt", "updatedAt", "expiresAt", read_only)
		 values ('verify-session', 'verify-joe', $1, $2, 'fixture-csrf', now(), now(), now(), now() + interval '15 minutes', true)`,
		[token, appOrigin],
	);
	await db.query(`
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('verify-google', 'verify-joe', 'google', 'fixture-google-subject', now(), now())
	`);
	const env = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_AUTH_SECRET: secret,
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
	};
	const anonymously = await partnerApp.request(appOrigin + path, {}, env);
	assert.equal(anonymously.status, 401);
	const cookie = `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signSessionToken(token, secret)}`)}`;
	const headers = { Cookie: cookie };
	const session = await partnerApp.request(
		`${appOrigin}/auth/session`,
		{ headers },
		env,
	);
	assert.equal(session.status, 200);
	assert.partialDeepStrictEqual(await session.json(), { read_only: true });
	const response = await partnerApp.request(appOrigin + path, { headers }, env);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "private, no-store");
	assert.partialDeepStrictEqual(await response.json(), {
		schema: "doc-scoreboard.v1",
	});
});
