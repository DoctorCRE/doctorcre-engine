import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import sendOutcomes from "../fixtures/home-mail-send-outcomes.json" with {
	type: "json",
};
import { answeredDraftReason } from "../reply-dismissal.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { blockedBy } from "../test-lock.ts";
import { withTestClient } from "../test-pool.ts";
import app from "../test-worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const writer = `activity_door_${randomUUID().replaceAll("-", "")}`;
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, CASEY, DEAL, MISSING, DELL] = [
	sendOutcomes.capture.mailbox_user_id,
	id(2),
	id(3),
	id(4),
	id(1101),
];
const ORIGIN = "https://engine.example.test";
const TEAM = "https://example.cloudflareaccess.com";
const invoiceSender = "invoice-mailbox@example.test";
const receiptSender = "payment-receipt-mailbox@example.test";
const replyCc = "dell@partner-copy.example.test";
const access = await generateKeyPair("RS256", { extractable: true });
const jobToken = await new SignJWT({})
	.setProtectedHeader({ alg: "RS256", kid: "made-up-kid" })
	.setIssuer(TEAM)
	.setAudience("made-up-jobs")
	.setExpirationTime("10 minutes")
	.sign(access.privateKey);

before(async () => {
	const key = await exportJWK(access.publicKey);
	mock.method(globalThis, "fetch", async () =>
		Response.json({ keys: [{ ...key, kid: "made-up-kid" }] }),
	);
	await setup();
	await db.query(`create role ${writer} login; grant engine, engine_reader to ${writer};
		begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Joe Example'), ('${CASEY}', 'person', 'Casey Example'), ('${DELL}', 'person', 'Dell Example');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_email (party_id, address, label) values
			('${JOE}', 'joe@example.com', 'work'), ('${CASEY}', 'casey@example.com', 'work');
		insert into party_email (party_id, address, label, is_primary) values ('${DELL}', '${replyCc}', 'work', true);
		insert into invoice_mailbox (address) values ('${invoiceSender}');
		insert into payment_receipt_mailbox (address) values ('${receiptSender}');
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Deal', '${JOE}'); commit;`);
});
after(async () => {
	mock.restoreAll();
	await db.query(`drop owned by ${writer}; drop role ${writer}`);
	await cleanup();
});

type Answer = { status: number; body: Record<string, unknown> };
async function ask(
	path: string,
	body: object | undefined,
	headers: object,
	user = "joe",
	bindings: object = {},
) {
	const url = new URL(connectionString);
	url.username = writer;
	const session = { actor: { slug: user, display: user }, csrf_token: "x" };
	const response = await app.request(
		`${ORIGIN}${path}`,
		{
			method: body === undefined ? "GET" : "POST",
			headers: { ...headers },
			body: JSON.stringify(body),
		},
		{
			ACCESS_TEAM_DOMAIN: TEAM,
			JOBS_ACCESS_AUD: "made-up-jobs",
			DATABASE_WRITER: { connectionString: url.href },
			DATABASE: { connectionString: url.href },

			TEST_SESSION: { fetch: async () => Response.json(session) },
			...bindings,
		},
	);
	const answer = (await response.json()) as Answer["body"];
	return { status: response.status, body: answer };
}
const MAIL_CAPTURE = { "Engine-Job": "mail_capture", "Engine-For-User": "joe" };
async function jobRequest(path: string, body: object | undefined, job: object) {
	return ask(`/jobs/${path}`, body, {
		"Cf-Access-Jwt-Assertion": jobToken,
		...job,
	});
}
const viaJob = (body: object, job: object = MAIL_CAPTURE, path = "") =>
	jobRequest(`activities${path}`, body, job);
const appRequest = (
	path: string,
	body?: object,
	user?: string,
	bindings?: object,
) =>
	ask(
		`/api/engine/${path}`,
		body,
		{
			Cookie: "__Host-example_session=made-up",
			Origin: ORIGIN,
			"Sec-Fetch-Site": "same-origin",
			"x-carr-csrf": "x",
		},
		user,
		bindings,
	);
const viaApp = (body: object) => appRequest("activities", body);
async function refused(
	asked: Promise<Answer>,
	status: number,
	error: string,
	details = {},
) {
	const { status: given, body } = await asked;
	const { correlation_id: _id, hint: _hint, ...rest } = body;
	assert.deepEqual([given, rest], [status, { error, ...details }]);
}

const mail = (message_id: string, fields = {}, more = {}) => ({
	idempotency_key: randomUUID(),
	kind: "email",
	happened_at: "2026-11-02T15:00:00Z",
	email: {
		message_id,
		sender: "Casey@Example.com",
		recipients: [
			{ address: "joe@example.com", kind: "to" },
			{ address: "pat@example.net", kind: "cc" },
		],
		subject: "Example subject",
		body: "Example body",
		...fields,
	},
	...more,
});
const note = (more = {}) => ({
	idempotency_key: randomUUID(),
	kind: "note",
	happened_at: "2026-11-03T12:00:00-06:00",
	about: [{ party_id: CASEY }],
	...more,
});

test("mail capture queues each new message once per mailbox partner", async () => {
	const conversation_id = "summary-job-thread";
	const first = mail("summary-job-first", { conversation_id });
	const second = mail("summary-job-second", { conversation_id });
	const otherMailbox = { ...MAIL_CAPTURE, "Engine-For-User": "dell" };
	const one = await viaJob(first);
	const two = await viaJob(second);
	assert.equal(one.status, 201);
	assert.equal(two.status, 201);
	assert.equal((await viaJob(first)).body.replayed, true);
	assert.equal(
		(await viaJob({ ...first, idempotency_key: randomUUID() })).status,
		201,
	);
	const other = await viaJob(
		{ ...first, idempotency_key: randomUUID() },
		otherMailbox,
	);
	assert.equal(other.status, 201);
	assert.equal(other.body.activity_id, one.body.activity_id);
	const { rows } = await db.query(
		`select activity_id, owner_user_id, idempotency_key, kind from doc_judgment_job
		where activity_id in ($1, $2) and kind <> 'email_split' order by activity_id, owner_user_id`,
		[one.body.activity_id, two.body.activity_id],
	);
	assert.deepEqual(
		rows
			.map(({ activity_id, owner_user_id, idempotency_key, kind }) => {
				assert.equal(idempotency_key, activity_id);
				assert.equal(kind, "email_summary");
				return `${activity_id}:${owner_user_id}`;
			})
			.sort(),
		[
			`${one.body.activity_id}:${JOE}`,
			`${one.body.activity_id}:${DELL}`,
			`${two.body.activity_id}:${JOE}`,
		].sort(),
	);
});

test("mail capture queues one split for an email that arrives without it", async () => {
	const unsplit = mail("split-job-unsplit");
	const split = mail("split-job-split", {
		authored: "Example body",
		history: "",
	});
	const first = await viaJob(unsplit);
	const second = await viaJob(
		{ ...unsplit, idempotency_key: randomUUID() },
		{ ...MAIL_CAPTURE, "Engine-For-User": "dell" },
	);
	const whole = await viaJob(split);
	assert.equal(second.body.activity_id, first.body.activity_id);
	const { rows } = await db.query(
		`select activity_id, owner_user_id from doc_judgment_job
		where kind = 'email_split' and activity_id in ($1, $2)`,
		[first.body.activity_id, whole.body.activity_id],
	);
	assert.deepEqual(rows, [
		{ activity_id: first.body.activity_id, owner_user_id: JOE },
	]);
});

test("mail capture skips lead notices and available summaries", async () => {
	const sender = "summary-excluded@example.test";
	await db.query(
		"insert into lead_source_sender (address, name) values ($1, 'Example source')",
		[sender],
	);
	const lead = await viaJob(
		mail("summary-lead-notice", { sender }, { about: [{ party_id: CASEY }] }),
	);
	assert.equal(lead.status, 201);
	await assertRows(
		0,
		"select from doc_judgment_job where activity_id = $1",
		lead.body.activity_id,
	);

	const otherMailbox = { ...MAIL_CAPTURE, "Engine-For-User": "dell" };
	for (const available of [true, false]) {
		const message = mail(`summary-prior-${available}`);
		const saved = await viaJob(message);
		assert.equal(saved.status, 201);
		await db.query(
			`insert into email_summary
			(activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
			values ($1, $1, 'sha256:' || repeat('a', 64), 'example.v1', $2, $3, '{}', '2026-01-01')`,
			[
				saved.body.activity_id,
				available ? "available" : "unavailable",
				available ? "An older summary." : null,
			],
		);
		assert.equal(
			(
				await viaJob(
					{ ...message, idempotency_key: randomUUID() },
					otherMailbox,
				)
			).status,
			201,
		);
		await assertRows(
			available ? 0 : 1,
			"select from doc_judgment_job where activity_id = $1 and owner_user_id = $2",
			saved.body.activity_id,
			DELL,
		);
	}
});

test("mail capture succeeds before the enqueue migrations", async () => {
	await db.query(
		"drop function queue_email_summary(uuid); drop function queue_email_split(uuid)",
	);
	try {
		const response = await viaJob(mail("summary-before-enqueue-migration"));
		assert.equal(response.status, 201);
		await assertRows(
			1,
			"select from email_mailbox where activity_id = $1 and user_id = $2",
			response.body.activity_id,
			JOE,
		);
		await assertRows(
			0,
			"select from doc_judgment_job where activity_id = $1",
			response.body.activity_id,
		);
	} finally {
		await db.query(await readSchema("add-queue-email-summary.sql"));
		await db.query(await readSchema("add-email-split-job.sql"));
	}
});

const stored = async (message_id: string) =>
	(
		await db.query(
			`select e.sender, e.body, a.from_party_id, a.changed_by_job, a.changed_for_user_id
			from email e join activity a on a.id = e.activity_id where e.message_id = $1`,
			[message_id],
		)
	).rows;

const intake = (body: object, user = "joe") =>
	jobRequest("leads/email-intake", body, {
		...MAIL_CAPTURE,
		"Engine-For-User": user,
	});
function notice(id: string, facts = {}, contact = `${id}@clinic.example.test`) {
	const evidence = "I need help opening Example Clinic.";
	const email = mail(`${id}@example.test`, {
		sender: "notices@example.test",
		body: `${evidence} Contact ${contact}.`,
	});
	return {
		...email,
		kind: "lead_source",
		evidence,
		prospect: {
			kind: "company",
			name: "Example Clinic",
			email: contact,
			...facts,
		},
	};
}
async function assertRows(
	count: number,
	statement: string,
	...values: unknown[]
) {
	assert.equal((await db.query(statement, values)).rowCount, count);
}

const [storedNotice, ordinary] = [id(80), id(81)];
const [unrelated, filing, suggestedDeal, otherFiling, reply] = [
	id(82),
	id(83),
	id(84),
	id(85),
	id(86),
];
const reconcile = (activity_id: string, options = {}) =>
	jobRequest(
		"leads/email-reconcile",
		{
			activity_id,
			idempotency_key: randomUUID(),
			...options,
		},
		MAIL_CAPTURE,
	);

test("reconciliation moves exact filings to Leads and keeps other Home work", async () => {
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into lead_source_sender (domain, name) values ('source.example.test', 'Example domain');
		insert into lead_source_sender (address, name, fields) values
			('intake@source.example.test', 'Example sender', '{"name":"Contact","street_address":"Address"}');
		insert into activity (id, kind, happened_at)
			select id, 'email', '2026-11-02T15:00:00Z'
			from unnest(array['${storedNotice}', '${ordinary}']::uuid[]) as e(id);
		insert into email (activity_id, message_id, conversation_id, sender, subject, body, imported)
			select id, null, 'same-thread', sender, 'Example notice',
				'New request Contact: Maya Example · maya@example.test Address: 12 Fixture Row', true
			from (values ('${storedNotice}'::uuid, 'intake@source.example.test'), ('${ordinary}', 'other@example.test')) as e(id, sender);
		insert into email_mailbox (activity_id, user_id) select id, '${JOE}' from activity where id in ('${storedNotice}', '${ordinary}');
		insert into activity_about (activity_id, party_id) select id, '${JOE}' from activity where id in ('${storedNotice}', '${ordinary}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('${filing}', 'possible_new_deal', '${storedNotice}', 'email', 'Example notice', 'old_system'),
				('${otherFiling}', 'possible_new_deal', '${ordinary}', 'email', 'Other email', 'old_system');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what)
			values ('${suggestedDeal}', 'file_to_deal', '${storedNotice}', 'email', 'Example notice', 'old_system', '${DEAL}', null),
				('${unrelated}', 'next_step', '${storedNotice}', 'email', 'Please call', 'old_system', '${DEAL}', 'Call the prospect');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${reply}', '${storedNotice}', '${JOE}', 'old_system', 'Re: Example notice', 'Thanks for writing.', 'New request');
		commit;`);
	const key = randomUUID();
	assert.deepEqual(
		await reconcile(storedNotice, { dry_run: true, idempotency_key: key }),
		{ status: 200, body: { eligible_emails: 1, filing_decisions: 2 } },
	);
	await assertRows(
		1,
		`select where not exists (select from lead_email_source where activity_id = $1)
		and not exists (select from save_receipt where idempotency_key = $2)`,
		storedNotice,
		key,
	);

	const {
		status,
		body: { party_id, filing_decisions },
	} = await reconcile(storedNotice, { idempotency_key: key });
	assert.equal(status, 200);
	assert.equal(filing_decisions, 2);
	assert.ok(typeof party_id === "string");
	await assertRows(
		2,
		`select from proposal where id in ($1, $2) and status = 'superseded'
		and changed_by_job = 'mail_capture' and superseded_reason = 'Moved to Leads'`,
		filing,
		suggestedDeal,
	);
	const home = await ask("/api/engine/home/inbox?view=dashboard", undefined, {
		Cookie: "__Host-example_session=made-up",
	});
	assert.equal(home.status, 200);
	const cards = JSON.stringify(home.body);
	for (const kept of [reply, unrelated, otherFiling])
		assert.ok(cards.includes(kept), kept);
	for (const settled of [filing, suggestedDeal])
		assert.ok(!cards.includes(settled), settled);

	await assertRows(
		1,
		`select from lead_email_source s join party p on p.id = s.party_id
		join party_role r on r.party_id = p.id and r.role = 'lead'
		join lead_email_attention a on a.party_id = p.id
		where s.activity_id = $1 and p.id = $2 and p.name = 'Maya Example'
		and r.owner_user_id is null and a.acknowledged_at is null`,
		storedNotice,
		party_id,
	);
	await db.query(`begin; select set_config('engine.user_id', '${JOE}', true);
		update party_role set owner_user_id = '${JOE}' where party_id = '${party_id}' and role = 'lead';
		update lead_email_attention set acknowledged_by_user_id = '${JOE}', acknowledged_at = now()
		where party_id = '${party_id}'; commit;`);
	const history = async () =>
		(
			await db.query(
				`select id from change
		where record->>'id' in ($1, $2) or record->>'party_id' = $3 order by id`,
				[filing, suggestedDeal, party_id],
			)
		).rows;
	const before = await history();
	assert.deepEqual(await reconcile(storedNotice), {
		status: 200,
		body: { party_id, eligible_emails: 1, filing_decisions: 0 },
	});
	assert.deepEqual(await history(), before);
	await assertRows(
		1,
		`select from party_role r join lead_email_attention a using (party_id)
		where r.party_id = $1 and r.role = 'lead' and r.owner_user_id = $2 and a.acknowledged_by_user_id = $2`,
		party_id,
		JOE,
	);

	assert.deepEqual(await reconcile(ordinary), {
		status: 200,
		body: { eligible_emails: 0, filing_decisions: 0 },
	});
	await assertRows(
		1,
		`select from proposal where id = $1 and status = 'pending'
		and not exists (select from lead_email_source where activity_id = $2)`,
		otherFiling,
		ordinary,
	);
});

async function copiedNotice(
	activity_id: string,
	sender: string,
	body: string,
	nameLabel?: string,
) {
	const activity = db.escapeLiteral(activity_id);
	const address = db.escapeLiteral(sender);
	const text = db.escapeLiteral(body);
	const fields = nameLabel
		? db.escapeLiteral(JSON.stringify({ name: nameLabel }))
		: "null";
	await db
		.query(`begin;
		set local engine.job = 'old_system';
		insert into lead_source_sender (address, name, fields) values (${address}, 'Example source', ${fields});
		insert into activity (id, kind, happened_at) values (${activity}, 'email', '2026-11-02T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body, imported)
			values (${activity}, null, ${address}, 'Example notice', ${text}, true);
		insert into email_mailbox (activity_id, user_id) values (${activity}, '${JOE}');
		insert into activity_about (activity_id, party_id) values (${activity}, '${JOE}');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('possible_new_deal', ${activity}, 'email', 'Example notice', 'old_system');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
}

for (const { number, separator, marker } of [
	{ number: 87, separator: "\r\n", marker: "-----Original Message-----" },
	{ number: 89, separator: " ", marker: "Begin forwarded message:" },
]) {
	test(`reconciliation leaves filings pending when the notice follows ${marker}`, async () => {
		const activity_id = id(number);
		await copiedNotice(
			activity_id,
			`withdrawals-${number}@example.test`,
			[
				"Please withdraw this inquiry.",
				marker,
				"Name: Robin Example",
				"Email: robin@example.test",
			].join(separator),
		);
		const none = {
			status: 200,
			body: { eligible_emails: 0, filing_decisions: 0 },
		};
		assert.deepEqual(await reconcile(activity_id, { dry_run: true }), none);
		assert.deepEqual(await reconcile(activity_id), none);
		await assertRows(
			1,
			`select from proposal where activity_id = $1 and status = 'pending'
			and not exists (select from lead_email_source where activity_id = $1)`,
			activity_id,
		);
	});
}

function studioReport(
	id: string,
	contact: string,
	practice = "EXAMPLE REPORT LLC",
) {
	const sender = "reports@example.test";
	const body = `Example Lead Report ${practice} Dental · EXAMPLE CITY, FL Contact: ${contact} No Google Listing Identified: example`;
	const lead = execFileSync(
		"python3",
		[
			"-B",
			"-c",
			`import json, sys
from studio.mail.intake import lead_notice
print(json.dumps(lead_notice(sys.argv[1], sys.argv[2], {"name": "Contact"})))`,
			body,
			sender,
		],
		{ encoding: "utf8" },
	);
	return intake(mail(`${id}@example.test`, { sender, body }, JSON.parse(lead)));
}

for (const [slot, contact, email, phone] of [
	["email", "— · report-only@example.test", "report-only@example.test", null],
	["phone", "(202) 555-0121", null, "+12025550121"],
	[
		"both",
		"202-555-0122 · both@example.test",
		"both@example.test",
		"+12025550122",
	],
]) {
	test(`Studio keeps contact details before flattened report commentary (${slot})`, async () => {
		const result = await studioReport(
			`report-${slot}`,
			`AVERY SAMPLE · ${contact}`,
		);
		assert.equal(result.status, 201);
		await assertRows(
			1,
			`select from party p left join party_email e on e.party_id = p.id
			left join party_phone ph on ph.party_id = p.id where p.id = $1
			and e.address::text is not distinct from $2 and ph.number::text is not distinct from $3`,
			result.body.party_id,
			email,
			phone,
		);
	});
}

test("resent reports without channels share a lead only for the same name and practice", async () => {
	const [first, resent] = await Promise.all([
		studioReport("original", "SAMPLE TERRY M · —"),
		studioReport("resent", "Terry M. Sample · —", "Example Report LLC"),
	]);
	assert.deepEqual([first.status, resent.status].sort(), [200, 201]);
	assert.equal(first.body.party_id, resent.body.party_id);
	await assertRows(
		2,
		"select from lead_email_source where party_id = $1",
		first.body.party_id,
	);
	const other = await studioReport(
		"other-practice",
		"SAMPLE TERRY M · —",
		"OTHER EXAMPLE LLC",
	);
	assert.equal(other.status, 201);
	assert.notEqual(first.body.party_id, other.body.party_id);
});

for (const [raw, name] of [
	["MARY ANN B SAMPLE", "Mary Ann B Sample"],
	["KEVIN DO", "Kevin Do"],
] as const) {
	test(`report intake keeps the surname in ${raw}`, async () => {
		const result = await studioReport(`surname-${raw.length}`, `${raw} · —`);
		assert.equal(result.status, 201);
		await assertRows(
			1,
			"select from party where id = $1 and name = $2",
			result.body.party_id,
			name,
		);
	});
}

test("a structured report preserves the practice, city and known specialty outside the quote", async () => {
	await db.query(
		"begin; set local engine.job = 'old_system'; insert into specialty (slug,label) values ('psychiatry', 'Psychiatry'); commit",
	);
	const name = "EXAMPLE JANE M";
	const evidence = `Contact: ${name} · — · report-person@example.test`;
	const request = notice("structured-report", {
		kind: "person",
		name,
		email: "report-person@example.test",
	});
	request.email.body = [
		"Example Lead Report · 1 Needs Space",
		"EXAMPLE PRACTICE LLCNEEDS SPACESeeking an office.",
		"Psychiatr, Wellness · EXAMPLE CITY, FL",
		evidence,
	].join("\n");
	const result = await intake({ ...request, evidence });
	assert.equal(result.status, 201);
	await assertRows(
		1,
		`select from party p join party_company pc on pc.person_id = p.id
		join party company on company.id = pc.company_id join party_specialty ps on ps.person_id = p.id
		where p.id = $1 and p.name = 'Jane M. Example' and p.city = 'Example City'
		and company.name = 'Example Practice LLC' and ps.specialty = 'psychiatry'`,
		result.body.party_id,
	);
});

test("a lead report uses corroborating name order and reuses the practice without treating a suite as a city", async () => {
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (kind, name) values ('company', 'Example Place LLC');
		commit`);
	const request = notice("name-order", {
		kind: "person",
		name: "EXAMPLE ALEX",
		email: undefined,
	});
	const evidence = "Contact: EXAMPLE ALEX · —";
	request.email.body = `Example Lead Report EXAMPLE PLACE LLCEXPANDING Unlisted · SUITE C, FL ${evidence} Alex Example is opening a clinic.`;
	const result = await intake({ ...request, evidence });
	assert.equal(result.status, 201);
	await assertRows(
		1,
		`select from party p join party_company pc on pc.person_id = p.id
		join party company on company.id = pc.company_id
		where p.id = $1 and p.name = 'Alex Example' and p.city is null and company.name = 'Example Place LLC'`,
		result.body.party_id,
	);
	await assertRows(
		1,
		"select from party where lower(name) = 'example place llc'",
	);
});

test("a flattened lead report can identify a contact by practice without direct contact details", async () => {
	const migration = await readSchema("allow-structured-lead-reports.sql");
	await db.query(migration);
	await db.query(migration);
	const activity = randomUUID();
	await copiedNotice(
		activity,
		"practice-source@example.test",
		"Example Lead Report EXAMPLE HEALTH LLC Unlisted Specialty · EXAMPLE TOWN, FL Contact: SAMPLE AVERY · — No Google Listing",
		"Contact",
	);
	const { body } = await reconcile(activity);
	assert.ok(body.party_id);
	await assertRows(
		1,
		`select from party p join party_company pc on pc.person_id = p.id
		join party company on company.id = pc.company_id
		where p.id = $1 and p.name = 'Avery Sample' and p.city = 'Example Town'
		and company.name = 'Example Health LLC' and not exists(select from party_specialty where person_id = p.id)`,
		body.party_id,
	);
});

test("reconciliation moves a copied one-line notice with default labels", async () => {
	const activity_id = id(88);
	await copiedNotice(
		activity_id,
		"forms@example.test",
		"New request Name: Alex Example Email: alex@example.test",
	);
	assert.deepEqual(await reconcile(activity_id, { dry_run: true }), {
		status: 200,
		body: { eligible_emails: 1, filing_decisions: 1 },
	});
	const { status, body } = await reconcile(activity_id);
	assert.equal(status, 200);
	assert.ok(typeof body.party_id === "string");
	await assertRows(
		1,
		`select from lead_email_source s join party p on p.id = s.party_id
		join party_email e on e.party_id = p.id
		join proposal f on f.activity_id = s.activity_id
		where s.activity_id = $1 and p.id = $2 and p.name = 'Alex Example'
		and e.address = 'alex@example.test' and f.status = 'superseded'`,
		activity_id,
		body.party_id,
	);
});

for (const { number, hint, prefix, phone, street } of [
	{
		number: 90,
		hint: "alone",
		prefix: "—",
		phone: null,
		street: "64 Fixture Row Suite B",
	},
	{
		number: 93,
		hint: "after a phone",
		prefix: "214-555-0142",
		phone: "+12145550142",
		street: "64 Fixture Ave. Northwest #12-B",
	},
	{
		number: 94,
		hint: "on a numbered highway with directions",
		prefix: "—",
		phone: null,
		street: "4100 E Highway 80 W",
	},
	{
		number: 95,
		hint: "on a numbered route with an abbreviated type",
		prefix: "—",
		phone: null,
		street: "825 Rte 9",
	},
]) {
	test(`reconciliation moves a copied notice with a combined contact address ${hint}`, async () => {
		const activity_id = id(number);
		await copiedNotice(
			activity_id,
			`address-notices-${number}@example.test`,
			`New inquiry Contact: Dana Example · ${prefix} Address: ${street}, Example City, TX 75001 Received: 2026-11-02`,
			"Contact",
		);
		assert.deepEqual(await reconcile(activity_id, { dry_run: true }), {
			status: 200,
			body: { eligible_emails: 1, filing_decisions: 1 },
		});
		const { status, body } = await reconcile(activity_id);
		assert.equal(status, 200);
		assert.ok(typeof body.party_id === "string");
		await assertRows(
			1,
			`select from lead_email_source s join party p on p.id = s.party_id
		join proposal f on f.activity_id = s.activity_id
		where s.activity_id = $1 and p.id = $2 and p.name = 'Dana Example'
		and p.city = 'Example City' and s.prospect->>'street_address' = $4
		and s.prospect->>'city' = 'Example City' and f.status = 'superseded'
		and s.prospect->>'phone' is not distinct from $3::text`,
			activity_id,
			body.party_id,
			phone,
			street,
		);
	});
}

for (const { number, missing, body } of [
	{
		number: 91,
		missing: "a prospect name",
		body: "New inquiry Contact: · — Address: 64 Fixture Row, Example City, TX 75001",
	},
	{
		number: 92,
		missing: "a prospect contact detail",
		body: "Target property: 64 Fixture Row, Example City, TX 75001 Contact: Taylor Example · — No phone listed",
	},
]) {
	test(`reconciliation keeps a copied notice without ${missing} pending`, async () => {
		const activity_id = id(number);
		await copiedNotice(
			activity_id,
			`missing-${number}@example.test`,
			body,
			"Contact",
		);
		assert.deepEqual(await reconcile(activity_id), {
			status: 200,
			body: { eligible_emails: 0, filing_decisions: 0 },
		});
		await assertRows(
			1,
			`select from proposal where activity_id = $1 and status = 'pending'
			and not exists (select from lead_email_source where activity_id = $1)`,
			activity_id,
		);
	});
}

test("reconciliation drops invalid streets and retains a valid phone", async () => {
	for (const [offset, street] of [
		"64",
		"24 hours to call",
		"7 Oaks Dental",
		"19 Example Dental LLC",
		"64 Fixture Row!",
		"64 Fixture Road 80",
		"24 hours should be enough",
	].entries()) {
		const activity_id = id(120 + offset);
		await copiedNotice(
			activity_id,
			`bad-street-${offset}@example.test`,
			`Contact: 7 Oaks Dental · ${offset === 0 ? "214-555-0143" : "—"} Address: ${street}, Example City, TX 75001`,
			"Contact",
		);
		const { status, body } = await reconcile(activity_id);
		assert.equal(status, 200);
		assert.equal(body.eligible_emails, offset === 0 ? 1 : 0, street);
		await assertRows(
			offset === 0 ? 1 : 0,
			`select from lead_email_source where activity_id = $1`,
			activity_id,
		);
		await assertRows(
			0,
			`select from lead_email_source where activity_id = $1 and prospect ?| array['street_address', 'city']`,
			activity_id,
		);
	}
});

for (const [offset, sentence] of [
	"24 hours should be enough",
	"3 brokers will follow up",
	"10 people can make the call on Monday",
].entries()) {
	test(`reconciliation drops the sentence ${JSON.stringify(sentence)} as a street`, async () => {
		const activity_id = id(127 + offset);
		const phone = `214-555-015${offset}`;
		await copiedNotice(
			activity_id,
			`numbered-sentence-${offset}@example.test`,
			`Contact: Dana Example · ${phone} Address: ${sentence}, Example City, TX 75001`,
			"Contact",
		);
		const { status, body } = await reconcile(activity_id);
		assert.equal(status, 200);
		assert.equal(body.eligible_emails, 1);
		await assertRows(
			1,
			`select from lead_email_source where activity_id = $1
			and prospect->>'phone' = $2 and not (prospect ?| array['street_address', 'city'])`,
			activity_id,
			`+1${phone.replaceAll("-", "")}`,
		);
	});
}

test("reconciliation stops reading facts at the end of the contact block", async () => {
	for (const [offset, rest] of [
		"— Received: 2026-11-02 · Address: 64 Fixture Row, Example City, TX 75001",
		"— > Earlier reply · Address: 64 Fixture Row, Example City, TX 75001",
		"— · Email: earlier@example.test",
		"Received: 2026-11-02 Email: earlier@example.test",
		"— · Profile updated · earlier@example.test",
	].entries()) {
		const activity_id = id(130 + offset);
		await copiedNotice(
			activity_id,
			`contact-block-${offset}@example.test`,
			`Name: Dana Example · ${rest}`,
		);
		assert.deepEqual(
			await reconcile(activity_id),
			{
				status: 200,
				body: { eligible_emails: 0, filing_decisions: 0 },
			},
			rest,
		);
		await assertRows(
			1,
			`select from proposal where activity_id = $1 and status = 'pending'`,
			activity_id,
		);
	}
});

test("reconciliation reads the email slot after an empty phone slot", async () => {
	const activity_id = id(140);
	await copiedNotice(
		activity_id,
		"email-slot@example.test",
		"Name: Dana Example · — · dana@example.test Address: 64 Fixture Row, Example City, TX 75001 · Email: earlier@example.test",
	);
	const { status, body } = await reconcile(activity_id);
	assert.equal(status, 200);
	assert.equal(body.filing_decisions, 1);
	assert.ok(typeof body.party_id === "string");
	await assertRows(
		1,
		`select from lead_email_source s join proposal f using (activity_id)
		where s.activity_id = $1 and s.party_id = $2 and f.status = 'superseded'
		and s.prospect = '{"kind":"person","name":"Dana Example","email":"dana@example.test"}'::jsonb`,
		activity_id,
		body.party_id,
	);
});

test("reconciliation accepts a repeated city and drops a conflicting address", async () => {
	for (const [offset, city] of ["example   city", "Different City"].entries()) {
		const activity_id = id(141 + offset);
		await copiedNotice(
			activity_id,
			`city-label-${offset}@example.test`,
			`Name: Dana Example · 214-555-0144 Address: 64 Fixture Row, Example City, TX 75001 City: ${city}`,
		);
		assert.deepEqual(await reconcile(activity_id, { dry_run: true }), {
			status: 200,
			body: { eligible_emails: 1, filing_decisions: 1 },
		});
		const { status, body } = await reconcile(activity_id);
		assert.equal(status, 200);
		assert.ok(typeof body.party_id === "string");
		await assertRows(
			1,
			`select from lead_email_source s join proposal f using (activity_id)
			where s.activity_id = $1 and s.party_id = $2 and f.status = 'superseded'
			and s.prospect->>'phone' = '+12145550144'
			and s.prospect->>'street_address' is not distinct from $3::text
			and s.prospect->>'city' is not distinct from $4::text`,
			activity_id,
			body.party_id,
			offset === 0 ? "64 Fixture Row" : null,
			offset === 0 ? "Example City" : null,
		);
	}
});

test("the router queue identifies emails saved by lead intake", async () => {
	const happened_at = new Date().toISOString();
	const source = notice("router-source");
	const lead = await intake({ ...source, happened_at });
	const ordinary = await viaJob(
		mail(
			"router-ordinary@example.test",
			{ sender: source.email.sender },
			{ happened_at, about: [{ party_id: CASEY }] },
		),
	);
	assert.equal(lead.status, 201);
	assert.equal(ordinary.status, 201);

	const { status, body } = await jobRequest(
		"router-queue?limit=200",
		undefined,
		MAIL_CAPTURE,
	);
	assert.equal(status, 200);
	assert.ok(Array.isArray(body.emails));
	const flags = new Map(
		body.emails.map((email) => [email.activity_id, email.lead_source]),
	);
	assert.equal(flags.get(lead.body.activity_id), true);
	assert.equal(flags.get(ordinary.body.activity_id), false);
});

test("a second lead mailbox can fill the first complete split on the same source", async () => {
	const request = notice("Intake-A");
	const first = await intake(request);
	assert.equal(first.status, 201);
	assert.equal((await intake(request)).body.replayed, true);
	assert.deepEqual(await savedEmailText(first.body.activity_id), {
		body: request.email.body,
		authored: null,
		history: null,
	});
	const split = { authored: request.email.body, history: splitText.history };
	const email = {
		...request.email,
		body: `${split.authored}\n\n${split.history}`,
		...split,
	};
	const second = await intake(
		{ ...request, email, idempotency_key: randomUUID() },
		"dell",
	);
	assert.equal(second.status, 200);
	assert.equal(second.body.party_id, first.body.party_id);
	assert.equal(second.body.activity_id, first.body.activity_id);
	const stored = { body: request.email.body, ...split };
	assert.deepEqual(await savedEmailText(first.body.activity_id), stored);
	for (const duplicate of [
		request.email,
		{ ...email, authored: "Different sender text.", history: "" },
	]) {
		const retry = await intake(
			{ ...request, email: duplicate, idempotency_key: randomUUID() },
			"joe",
		);
		assert.equal(retry.status, 200);
		assert.equal(retry.body.activity_id, first.body.activity_id);
		assert.equal(retry.body.party_id, first.body.party_id);
		assert.deepEqual(await savedEmailText(first.body.activity_id), stored);
	}
	await assertRows(
		1,
		`select from lead_email_attention n join lead_email_source s using (activity_id, party_id)
		join activity_about a using (activity_id, party_id) join email e using (activity_id)
		join party p on p.id = a.party_id join party_role r on r.party_id = p.id
		where e.message_id = $1 and e.sender = 'notices@example.test' and e.body = $2 and p.name = 'Example Clinic'
			and r.stage = 'new' and p.how_found = 'inbound' and r.owner_user_id is null
			and r.changed_by_job = 'mail_capture' and s.mailbox_user_id = $3
			and n.acknowledged_at is null and (select count(*) from email_mailbox where activity_id = e.activity_id) = 2`,
		request.email.message_id,
		request.email.body,
		JOE,
	);
});

test("concurrent phone matches converge and later intake preserves claim and acknowledgement", async () => {
	const phone = (id: string) =>
		notice(id, { email: undefined, phone: "+15125550101" }, "(512) 555-0101");
	const [a, b] = await Promise.all([
		intake(phone("phone-a")),
		intake(phone("phone-b"), "dell"),
	]);
	assert.deepEqual([a.status, b.status].sort(), [200, 201]);
	const { party_id } = a.body;
	assert.equal(b.body.party_id, party_id);
	const acknowledge =
		"update lead_email_attention set acknowledged_by_user_id = $2, acknowledged_at = now() where party_id = $1";
	await assert.rejects(db.query(acknowledge, [party_id, DELL]), {
		constraint: "lead_email_attention_acknowledged_once",
	});
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [DELL]);
	await db.query(
		"update party_role set owner_user_id = $2 where party_id = $1",
		[party_id, DELL],
	);
	await db.query(acknowledge, [party_id, DELL]);
	await db.query("commit");
	const again = await intake(phone("phone-c"));
	assert.equal(again.status, 200);
	assert.equal(again.body.party_id, party_id);
	await assertRows(
		1,
		`select from party_role join lead_email_attention using (party_id)
		where party_id = $1 and owner_user_id = $2 and acknowledged_by_user_id = $2
			and (select count(*) from lead_email_source where party_id = $1) = 3`,
		party_id,
		DELL,
	);
});

test("intake waits for a partner's save of the same email", async () => {
	await db.query(
		"begin; select pg_advisory_xact_lock(hashtextextended('race@clinic.example.test', 0))",
	);
	let finished = false;
	const pending = intake(
		notice("race", {}, "race@clinic.example.test"),
	).finally(() => {
		finished = true;
	});
	let waited = false;
	try {
		const deadline = AbortSignal.timeout(10_000);
		while (!finished && !waited) {
			deadline.throwIfAborted();
			const { rows } = await db.query(`select from pg_locks
				where locktype = 'advisory' and not granted
				and pg_backend_pid() = any(pg_blocking_pids(pid))`);
			waited = rows.length > 0;
		}
	} finally {
		await db.query("commit");
	}
	assert.ok(waited, "intake must take the bare address lock");
	assert.equal((await pending).status, 201);
});

test("later notices match contact facts first recorded on an existing lead", async () => {
	const phone = "+15125550102";
	const first = await intake(notice("contact-original"));
	assert.equal(first.status, 201);
	const combined = notice("contact-combined", {
		email: "contact-original@clinic.example.test",
		phone,
	});
	combined.email.body +=
		" Contact contact-original@clinic.example.test or (512) 555-0102.";
	const second = await intake(combined);
	assert.equal(second.status, 200);
	assert.equal(second.body.party_id, first.body.party_id);
	const last = await intake(
		notice("contact-phone", { email: undefined, phone }, "(512) 555-0102"),
	);
	assert.equal(last.status, 200);
	assert.equal(last.body.party_id, first.body.party_id);
});

test("a street and city qualify a notice and reuse email already stored by Message-ID", async () => {
	const address = (id: string) => {
		const request = notice(
			id,
			{
				email: undefined,
				street_address: "42 Example Way",
				city: "Sample City",
			},
			"42 Example Way, Sample City",
		);
		return { ...request, evidence: request.email.body };
	};
	const request = address("address");
	const { email, happened_at } = request;
	const filed = await viaJob({
		idempotency_key: randomUUID(),
		kind: "email",
		email,
		happened_at,
		about: [{ party_id: CASEY }],
	});
	assert.equal(filed.status, 201);
	const result = await intake(request);
	assert.equal(result.status, 201);
	assert.equal(result.body.activity_id, filed.body.activity_id);
	await assertRows(
		1,
		`select from party p join lead_email_source s on s.party_id = p.id where s.activity_id = $1
			and p.city = 'Sample City' and s.prospect->>'street_address' = '42 Example Way'`,
		result.body.activity_id,
	);
	const distinct = await intake(address("new-address"));
	assert.equal(distinct.status, 201);
	assert.notEqual(distinct.body.party_id, result.body.party_id);
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [DELL]);
	await db.query("select merge_party($1, $2)", [
		distinct.body.party_id,
		result.body.party_id,
	]);
	await db.query("commit");
	await assertRows(
		2,
		`select from lead_email_attention n join lead_email_source s using (party_id)
			where n.party_id = $1 and n.activity_id = $2`,
		result.body.party_id,
		result.body.activity_id,
	);
});

test("lead intake accepts formatted phones and city-only CRE inquiries with email", async () => {
	const formattedPhone = notice(
		"formatted-phone",
		{ email: undefined, phone: "(512) 555-0199" },
		"Call Dr. Sample at (512) 555-0199 about dental space.",
	);
	const phoneResult = await intake({
		...formattedPhone,
		evidence: formattedPhone.email.body,
	});
	assert.equal(phoneResult.status, 201);

	const cityOnly = notice(
		"city-only-cre",
		{
			email: "city-only-cre@example.test",
			city: "Austin",
			street_address: undefined,
		},
		"Looking for 3,000 SF dental space in Austin. Reach me at city-only-cre@example.test",
	);
	const cityResult = await intake({
		...cityOnly,
		evidence: cityOnly.email.body,
	});
	assert.equal(cityResult.status, 201);
	await assertRows(
		1,
		`select from party p join lead_email_source s on s.party_id = p.id where s.activity_id = $1 and p.city = 'Austin'`,
		cityResult.body.activity_id,
	);
});

test("lead intake creates a lead from a phone after an international number and a sentence break", async () => {
	const phone = "+15125550149";
	const result = await intake(
		notice(
			"intake-phone-after-international-sentence",
			{ email: undefined, phone },
			"+33 44 20 7946 0958. (512) 555-0149",
		),
	);
	assert.equal(result.status, 201);
	await assertRows(
		1,
		`select from lead_email_source s join party_phone p using (party_id)
			where s.activity_id = $1 and p.number = $2 and s.prospect->>'phone' = $2`,
		result.body.activity_id,
		phone,
	);
});

test("lead intake matches complete phone numbers and stores their E.164 form", {
	concurrency: 4,
}, async (t) => {
	const phones = [
		["domestic", "(512) 555.0146", "+1 512-555-0146", "+15125550146"],
		[
			"country code and area code",
			"+1 (512) 555-0158",
			"+1 (512) 555-0158",
			"+15125550158",
		],
		[
			"international",
			"+44 (20) 7946 0958",
			"+44 20 7946-0958",
			"+442079460958",
		],
		[
			"international with spaces",
			"+44 20 7946 0958",
			"+44 20 7946 0958",
			"+442079460958",
		],
		[
			"international after another number",
			"+442079460958",
			"+33 44 20 7946 0958 or +44 20 7946 0958",
			"+442079460958",
		],
		["ext", "(512) 555-0147 ext. 123", "512-555-0147 x123", "+15125550147"],
		["x", "512-555-0148x123", "(512) 555-0148 ext. 123", "+15125550148"],
		[
			"extension",
			"512-555-0158 ext. 12",
			"512-555-0158 ext 204",
			"+15125550158",
		],
		[
			"sentence boundary",
			"+15125550158",
			"(512) 555-0158. 3,000 SF needed",
			"+15125550158",
		],
		["line break", "+15125550150", "512-555-0150.\n3,000 SF", "+15125550150"],
		["double space", "+15125550151", "512-555-0151  3,000 SF", "+15125550151"],
		["comma", "+15125550152", "512-555-0152, 3,000 SF", "+15125550152"],
		["semicolon", "+15125550153", "512-555-0153; 3,000 SF", "+15125550153"],
		["room number", "+15125550154", "Room 12 (512) 555-0154", "+15125550154"],
		["dots", "512.555.0158", "512.555.0158", "+15125550158"],
		[
			"two spaces after area code",
			"+15125550157",
			"(512)  555-0157",
			"+15125550157",
		],
		["mixed separators", "(512)  555-0157", "(512) - 555-0157", "+15125550157"],
		["spaces", "+15125550157", "512 555 0157", "+15125550157"],
		["no separators", "+15125550157", "5125550157", "+15125550157"],
		[
			"country code without plus",
			"+15125550158",
			"1-512-555-0158",
			"+15125550158",
		],
	] as const;
	await Promise.all(
		phones.map(([name, phone, contact, e164]) =>
			t.test(name, async () => {
				const result = await intake(
					notice(`intake-phone-${name}`, { email: undefined, phone }, contact),
				);
				assert.ok(
					[200, 201].includes(result.status),
					`Intake returned ${result.status}`,
				);
				await withTestClient(connectionString, async (client) => {
					const { rowCount } = await client.query(
						"select from next.lead_email_source where activity_id = $1 and prospect->>'phone' = $2",
						[result.body.activity_id, e164],
					);
					assert.equal(rowCount, 1);
				});
			}),
		),
	);
});

test("lead intake leaves only evidence for invalid phones and phone fragments", async (t) => {
	for (const [name, phone, contact] of [
		["prose in proposal", "call 512-555-0149", "512-555-0149"],
		["letters in proposal", "512-555-ABCD", "512-555-0149"],
		["unbalanced proposal", "(512 555-0149", "512-555-0149"],
		["short", "555-12", "555-12"],
		["long", "+1234567890123456", "+1234567890123456"],
		["hyphen-suffix", "(512) 555-0149", "512-555-0149-44"],
		["space after hyphen suffix", "+15125550147", "512-555-0147- 44"],
		["spaced hyphen suffix", "+15125550147", "512-555-0147 - 44"],
		["dot-suffix", "(512) 555-0149", "(512) 555-0149.44"],
		["digit-suffix", "(512) 555-0149", "51255501491"],
		["digit-prefix", "(512) 555-0149", "95125550149"],
		["word-prefix", "(512) 555-0149", "case512-555-0149"],
		["word-suffix", "(512) 555-0149", "512-555-0149abc"],
		["hyphen-prefix", "(512) 555-0149", "9-512-555-0149"],
		["spaced hyphen prefix", "+15125550147", "9 - 512-555-0147"],
		["dot-prefix", "(512) 555-0149", "9.512-555-0149"],
		["international-prefix", "+15125550149", "+44 512-555-0149"],
		[
			"international-prefix before area code",
			"+15125550149",
			"+44 (512) 555-0149",
		],
		["international fragment", "+442079460958", "+33 44 20 7946 0958"],
		["dotted international fragment", "+442079460958", "+33 44.20.7946.0958"],
		[
			"international fragment with parenthesized prefix",
			"+442079460958",
			"+(33) 44 20 7946 0958",
		],
		[
			"domestic fragment with country code",
			"+15125550145",
			"+44 1 (512) 555-0145",
		],
		["different number", "+15125550149", "512-555-0150"],
	]) {
		await t.test(name, async () => {
			const request = notice(
				`intake-phone-${name}`,
				{ email: undefined, phone },
				contact,
			);
			const leads = "select from party_role where role = 'lead'";
			const before = await db.query(leads);
			const result = await intake(request);
			assert.equal(result.status, 422);
			assert.equal(result.body.error, "lead_email_not_eligible");
			await assertRows(
				1,
				`select from lead_email_evidence where message_id = $1
					and not exists (select from email where message_id = $1)`,
				request.email.message_id,
			);
			assert.equal((await db.query(leads)).rowCount, before.rowCount);
		});
	}
});

test("ineligible email leaves evidence only", async (t) => {
	const { rowCount: proposals } = await db.query("select from proposal");
	const internal = notice("internal");
	internal.email.sender = "joe@example.com";
	const cases = [
		internal,
		{ ...notice("system"), kind: "system" },
		{ ...notice("uncertain"), kind: "uncertain" },
		notice("no-contact", { email: undefined }),
		notice("no-name", { name: undefined }),
		notice("blank-name", { name: " \t\n " }),
		notice("invalid-address", {}, "invalid-address"),
		notice(
			"email-substring",
			{ email: "clinic@example.test" },
			"new.clinic@example.test",
		),
		notice(
			"address-outside-quote",
			{
				email: undefined,
				street_address: "42 Example Way",
				city: "Sample City",
			},
			"42 Example Way, Sample City",
		),
	];
	const partialAddress = notice(
		"address-substring",
		{ email: undefined, street_address: "42 Example Way", city: "Sample City" },
		"142 Example Way, Sample City",
	);
	cases.push({ ...partialAddress, evidence: partialAddress.email.body });
	for (const item of cases) {
		await t.test(item.email.message_id, async () => {
			const result = await intake(item);
			assert.equal(result.status, 422);
			assert.equal(result.body.error, "lead_email_not_eligible");
			assert.ok(result.body.hint);
			await assertRows(
				1,
				`select from lead_email_evidence where message_id = $1 and source->'email'->>'body' = $2
					and not exists (select from email where message_id = $1)`,
				item.email.message_id,
				item.email.body,
			);
		});
	}
	assert.equal((await db.query("select from proposal")).rowCount, proposals);
});

test("the database requires a prospect name and valid contact facts on a lead source", async () => {
	const lead = await intake(notice("source-constraint"));
	assert.equal(lead.status, 201);
	const { party_id } = lead.body;
	const filed = await viaJob(
		mail(
			"source-constraint-followup@example.test",
			{},
			{ about: [{ party_id }] },
		),
	);
	assert.equal(filed.status, 201);
	await db.query("set role engine");
	try {
		for (const facts of [
			{},
			{ name: " \t", email: "clinic@example.test" },
			{ name: "Example Clinic" },
			{ name: "Example Clinic", email: "invalid", phone: "123" },
			{ name: "Example Clinic", street_address: "42 Example Way" },
			{
				name: "Example Person",
				practice: "Example Clinic",
				city: "Example City",
			},
		]) {
			await assert.rejects(
				db.query(
					`insert into lead_email_source (activity_id, party_id, mailbox_user_id, prospect, evidence)
					values ($1, $2, $3, $4, 'Example body')`,
					[filed.body.activity_id, party_id, JOE, facts],
				),
				{ constraint: "lead_email_source_prospect_identity" },
			);
		}
	} finally {
		await db.query("reset role");
	}
});

test("a failed attention insert rolls back the lead and email, then the same save can succeed", async () => {
	const request = notice("rollback");
	request.kind = "direct_inquiry";
	request.email.sender = request.prospect.email;
	await db.query(
		"alter table lead_email_attention add constraint test_reject check (false) not valid",
	);
	try {
		await refused(intake(request), 422, "database_refused_the_statement", {
			rule: "test_reject",
		});
		await assertRows(
			0,
			"select from party_email where address = $1",
			request.prospect.email,
		);
		assert.deepEqual(await stored(request.email.message_id), []);
	} finally {
		await db.query(
			"alter table lead_email_attention drop constraint test_reject",
		);
	}
	assert.equal((await intake(request)).status, 201);
});

test("an email links its contacts, never the partners, and lists unknown addresses", async () => {
	const about = [{ deal_id: DEAL }];
	const { status, body } = await viaJob(
		mail("made-up-1@example.com", {}, { about }),
	);
	assert.deepEqual(
		[status, body],
		[
			201,
			{
				activity_id: body.activity_id,
				existing: false,
				about: [...about, { party_id: CASEY }],
				unmatched: ["pat@example.net"],
				link: { outcome: "linked", rule: "explicit", deal_id: DEAL },
			},
		],
	);
	assert.deepEqual(await stored("made-up-1@example.com"), [
		{
			sender: "casey@example.com",
			body: "Example body",
			from_party_id: CASEY,
			changed_by_job: "mail_capture",
			changed_for_user_id: JOE,
		},
	]);
});

test("a recapture reports its binding and leaves the stored email and links intact", async () => {
	const copy = () => viaJob(mail("made-up-2@example.com"));
	const copies = await Promise.all([copy(), copy()]);
	const existing = copies.map(({ body }) => body.existing).sort();
	assert.deepEqual(existing, [false, true]);
	const about = [{ deal_id: DEAL }];
	const later = mail("made-up-2@example.com", { body: "Other" }, { about });
	const answer = await viaJob(later);
	assert.deepEqual(answer.body, {
		activity_id: copies[0]?.body.activity_id,
		existing: true,
		about: [{ party_id: CASEY }],
		unmatched: ["pat@example.net"],
		link: { outcome: "linked", rule: "explicit", deal_id: DEAL },
	});
	const kept = (await stored("made-up-2@example.com")).map((row) => row.body);
	assert.deepEqual(kept, ["Example body"]);
	const retry = await viaJob(later);
	assert.deepEqual(retry.body, { replayed: true, ...answer.body });
	await refused(viaJob({ ...later, about: [] }), 409, "key_reuse");
});

test("an email about no record, or with a padded Message-ID, is not stored", async () => {
	const stranger = { sender: "nobody@example.org", recipients: [] };
	const lost = mail("made-up-3@example.com", stranger);
	await refused(viaJob(lost), 422, "about_nothing");
	for (const message_id of ["", " made-up-4@example.com"])
		await refused(viaJob(mail(message_id)), 422, "message_id_invalid");
	assert.deepEqual(await stored("made-up-3@example.com"), []);
});

test("broker correspondence with unknown participants is retained for routing and summary", async () => {
	const message_id = "broker-note-with-new-contacts@example.test";
	const sender = "broker-alias@example.com";
	const message = mail(
		message_id,
		{
			sender,
			recipients: [
				{ address: "joe@example.com", kind: "cc" },
				{ address: "new-cobroker@example.test", kind: "to" },
			],
		},
		{ happened_at: new Date().toISOString() },
	);
	await refused(viaApp(message), 422, "about_nothing");
	const { status, body } = await viaJob(message);
	assert.equal(status, 201, JSON.stringify(body));
	assert.ok(typeof body.activity_id === "string");
	assert.deepEqual(body.about, []);
	assert.partialDeepStrictEqual((await stored(message_id))[0], { sender });
	const queue = await jobRequest(
		"router-queue?limit=200",
		undefined,
		MAIL_CAPTURE,
	);
	assert.equal(queue.status, 200);
	assert.ok(Array.isArray(queue.body.emails));
	assert.partialDeepStrictEqual(
		queue.body.emails.find((email) => email.activity_id === body.activity_id),
		{ message_id, about: [], sender: { address: sender, internal: true } },
	);
	const retry = await viaJob({ ...message, idempotency_key: randomUUID() });
	assert.equal(retry.body.activity_id, body.activity_id);
	await assertRows(
		1,
		`select from next.doc_judgment_job
		where activity_id = $1 and owner_user_id = $2 and kind = 'email_summary'`,
		body.activity_id,
		JOE,
	);
});

test("a clear active deal mention files human mail without outside recipients", async (t) => {
	const [open, closed, generic, short, property, tinyProperty, client] = [
		id(9000),
		id(9001),
		id(9002),
		id(9003),
		id(9004),
		id(9005),
		id(9006),
	];
	await db
		.query(`begin; select set_config('engine.job', 'old_system', true);
		select set_config('engine.user_id', '${JOE}', true);
		insert into deal (id, name, owner_user_id) values
			('${open}', 'Fablewing Annex', '${JOE}'), ('${closed}', 'Fablewing Depot', '${JOE}'),
			('${generic}', 'Warehouse', '${JOE}'), ('${short}', 'Vireo', '${JOE}');
		insert into deal (name, owner_user_id, parking_reason) values ('Fablewing Gallery', '${JOE}', 'client_paused');
		insert into party_email (party_id, address, label) values ('${JOE}', 'person@personal.example.test', 'personal');
		insert into property (id, address) values ('${property}', '375 Fablewing Lane'), ('${tinyProperty}', '7 A St');
		insert into deal_property (deal_id, property_id) values ('${open}', '${property}'), ('${open}', '${tinyProperty}');
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closed}', '2026-11-01', 'closed');
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Thimblequill Works', 'inbound');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal_party (deal_id, party_id, role) values ('${open}', '${client}', 'client');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	for (const [name, fields] of [
		["street", { body: "Can you meet at 375 Fablewing   LANE?" }],
		[
			"internal",
			{ sender: "team@example.com", subject: "Floor plan 375 Fablewing Ln." },
		],
		[
			"sent",
			{
				sender: "joe@example.com",
				subject: "Executed lease Fablewing Annex",
				sent_capture: {
					sent_item_id: "test-sent",
					binding_id: null,
					sent_at: null,
				},
			},
		],
		[
			"split",
			{
				body: "375 Fablewing Ln\n> 55 Old Way",
				authored: "375 Fablewing Ln",
				history: "> 55 Old Way",
			},
		],
		["deal", { subject: "Re: (FABLEWING ANNEX)" }],
		["client", { body: "Can we send it to Thimblequill Works?" }],
	] as const) {
		await t.test(name, async () => {
			const message = mail(`deal-mention-${name}`, {
				sender: "new-lender@example.test",
				recipients: [],
				...fields,
			});
			const { status, body } = await viaJob(message);
			assert.equal(status, 201, JSON.stringify(body));
			assert.deepEqual(body.about, [{ deal_id: open }]);
			assert.equal((await stored(message.email.message_id)).length, 1);
		});
	}
	for (const [name, fields] of [
		["venue", { body: "Location: 375 Fablewing Lane" }],
		["signature", { body: "Thanks,\n375 Fablewing Lane" }],
		["generic", { subject: "Warehouse available" }],
		["short-name", { subject: "Vireo available" }],
		["short-street", { subject: "Available at 7 A St" }],
		["name-fragment", { body: "Fablewing Annexation" }],
		["closed-deal", { subject: "Fablewing Depot" }],
		["parked-deal", { subject: "Fablewing Gallery" }],
		["personal-domain", { sender: "unknown@personal.example.test" }],
		[
			"no-reply",
			{ sender: "no-reply+update@example.test", subject: "Fablewing Annex" },
		],
		["bulk", { sender: "newsletter@example.com", subject: "Fablewing Annex" }],
	] as const) {
		await t.test(name, async () => {
			const message = mail(`refused-deal-mention-${name}`, {
				sender: "stranger@example.test",
				recipients: [],
				...fields,
			});
			await refused(viaJob(message), 422, "about_nothing");
			assert.deepEqual(await stored(message.email.message_id), []);
		});
	}
	await t.test("unrelated-to-broker", async () => {
		const message = mail("refused-deal-mention-unrelated-to-broker", {
			sender: "stranger@example.test",
			recipients: [{ address: "joe@example.com", kind: "to" }],
		});
		const { status, body } = await viaJob(message);
		assert.equal(status, 201, JSON.stringify(body));
		assert.partialDeepStrictEqual(body, {
			activity_id: null,
			about: [],
			first_time_sender: true,
		});
		assert.deepEqual(await stored(message.email.message_id), []);
	});
});

for (const [mailbox, sender] of [
	["invoice_mailbox", invoiceSender],
	["payment_receipt_mailbox", receiptSender],
] as const) {
	test(`unfiled mail from ${mailbox} is retained for the router queue`, async () => {
		const message_id = `unfiled-${sender}`;
		const { status, body } = await viaJob(
			mail(
				message_id,
				{ sender: ` ${sender.toUpperCase()} `, recipients: [] },
				{ happened_at: new Date().toISOString() },
			),
		);
		assert.equal(status, 201, JSON.stringify(body));
		assert.ok(typeof body.activity_id === "string");
		assert.deepEqual(body.about, []);
		await assertRows(
			1,
			`select from next.email e
			where e.activity_id = $1 and e.message_id = $2 and e.sender = $3
				and not exists (select from next.activity_about a where a.activity_id = e.activity_id)`,
			body.activity_id,
			message_id,
			sender,
		);

		const queue = await jobRequest(
			"router-queue?limit=200",
			undefined,
			MAIL_CAPTURE,
		);
		assert.equal(queue.status, 200);
		assert.ok(Array.isArray(queue.body.emails));
		assert.partialDeepStrictEqual(
			queue.body.emails.find((email) => email.activity_id === body.activity_id),
			{ message_id, about: [], sender: { address: sender } },
		);
	});
}

test("unfiled mail from an untrusted sender fails capture and the database constraint", async () => {
	const sender = "untrusted@example.test";
	const message_id = "unfiled-untrusted@example.test";
	const filed = await viaJob(
		mail(
			"filed-trusted@example.test",
			{ sender: invoiceSender, recipients: [] },
			{
				about: [{ party_id: CASEY }],
			},
		),
	);
	assert.equal(filed.status, 201, JSON.stringify(filed.body));
	await refused(
		viaJob(
			mail(message_id, {
				sender,
				recipients: [{ address: invoiceSender, kind: "to" }],
			}),
		),
		422,
		"about_nothing",
	);

	await db.query("begin; set local engine.job = 'old_system'");
	try {
		await db.query(
			`with source as (
				insert into next.activity (kind, happened_at) values ('email', now()) returning id
			)
			insert into next.email (activity_id, message_id, sender, subject, body)
			select id, $1, $2, 'Example subject', 'Example body' from source`,
			[message_id, sender],
		);
		await assert.rejects(db.query("commit"), {
			code: "23514",
			constraint: "email_about_a_record",
		});
	} finally {
		await db.query("rollback");
	}
	assert.deepEqual(await stored(message_id), []);
});

test("the automatic mail migration is repeatable and preserves trigger privileges", async () => {
	const migration = await readSchema("add-auto-mail-and-workflow-results.sql");
	const definition = `select prosecdef, proconfig, pg_get_functiondef(oid) as definition,
		has_function_privilege('public', oid, 'execute') as pub_exec
		from pg_proc where oid = 'next.email_about_a_record()'::regprocedure`;
	await db.query("drop function next.router_deal_workflow_todos(uuid)");
	await withTestClient(connectionString, (client) => client.query(migration));
	const [installed] = (await db.query(definition)).rows;
	assert.partialDeepStrictEqual(installed, {
		prosecdef: true,
		proconfig: ["search_path=pg_catalog, next, pg_temp"],
		pub_exec: false,
	});
	await db.query(
		`grant execute on function next.email_about_a_record() to public;
		drop function next.router_deal_workflow_todos(uuid)`,
	);
	for (let run = 0; run < 2; run++) {
		await withTestClient(connectionString, (client) => client.query(migration));
		assert.deepEqual((await db.query(definition)).rows, [installed]);
	}
	await db.query(await readSchema("add-deal-todo-mail-proof.sql"));
	await db.query(await readSchema("add-doc-email-partner-cc.sql"));
});

test("an omitted conversation id and null replay the same email save", async () => {
	const message = mail("missing-conversation@example.test");
	const first = await viaJob(message);
	assert.equal(first.status, 201);
	const retry = await viaJob({
		...message,
		email: { ...message.email, conversation_id: null },
	});
	assert.deepEqual(retry.body, { replayed: true, ...first.body });
	const { rows } = await db.query(
		"select conversation_id from email where activity_id = $1",
		[first.body.activity_id],
	);
	assert.deepEqual(rows, [{ conversation_id: null }]);
});

test("a partner's call is stamped with them and its records must exist", async () => {
	const call = note({ kind: "call", reached: true });
	const { status, body } = await viaApp(call);
	assert.deepEqual([status, body.about, body.unmatched], [201, call.about, []]);
	const { rows } = await db.query(
		"select reached, changed_by_user_id from activity where id = $1",
		[body.activity_id],
	);
	assert.deepEqual(rows, [{ reached: true, changed_by_user_id: JOE }]);
	const fields = (name: string) => ({ fields: [name] });
	const refusals: [object, number, string, object][] = [
		[{ about: undefined }, 400, "missing_required", fields("about")],
		[{ reached: false }, 400, "invalid_field_value", fields("reached")],
		[
			{ about: [{ property_id: MISSING }] },
			404,
			"not_found",
			{
				about: [{ property_id: MISSING }],
			},
		],
		[
			{ from_party_id: MISSING },
			422,
			"database_refused_the_statement",
			{
				rule: "activity_from_party_id_fkey",
			},
		],
	];
	for (const [more, ...refusal] of refusals)
		await refused(viaApp(note(more)), ...refusal);
});

test("an activity without a time gets the save time and replays the same row", async () => {
	const summary = "Example just now";
	const args = note({
		kind: "call",
		happened_at: undefined,
		summary,
	});
	const {
		rows: [before],
	} = await db.query("select now() as time");
	const first = await viaApp(args);
	assert.equal(first.status, 201);
	assert.deepEqual(await viaApp(args), {
		status: 201,
		body: { ...first.body, replayed: true },
	});
	const { rows } = await db.query(
		`select id, happened_at >= $1 and happened_at <= now() as saved_now
		 from activity where summary = $2`,
		[before.time, summary],
	);
	assert.deepEqual(rows, [{ id: first.body.activity_id, saved_now: true }]);
	await refused(
		viaApp({ ...args, happened_at: "2026-01-01T12:00:00Z" }),
		409,
		"key_reuse",
	);
	await refused(
		viaJob({ ...mail("missing-time@example.test"), happened_at: undefined }),
		400,
		"missing_required",
		{ fields: ["happened_at"] },
	);
	await refused(
		viaApp({
			...args,
			kind: "meeting",
			calendar_review_key: "0123456789abcdef",
		}),
		400,
		"missing_required",
		{ fields: ["happened_at"] },
	);
});

test("filing adds links to a stored activity and keeps the ones there", async () => {
	const { activity_id } = (await viaJob(note())).body;
	const about = [{ party_id: CASEY }, { deal_id: DEAL }];
	const filing = { idempotency_key: randomUUID(), about };
	assert.deepEqual(
		await viaJob(filing, MAIL_CAPTURE, `/${activity_id}/about`),
		{
			status: 200,
			body: { activity_id, about },
		},
	);
	const elsewhere = `/${MISSING}/about`;
	await refused(viaJob(filing, MAIL_CAPTURE, elsewhere), 409, "key_reuse");
	const another = { ...filing, idempotency_key: randomUUID() };
	await refused(viaJob(another, MAIL_CAPTURE, elsewhere), 404, "not_found");
});

test("a job names itself and a partner the engine knows", async () => {
	for (const job of [{}, { "Engine-Job": "made_up_job" }])
		await refused(viaJob(note(), job), 403, "unknown_job");
	const pat = { ...MAIL_CAPTURE, "Engine-For-User": "pat" };
	await refused(viaJob(note(), pat), 422, "actor_not_provisioned");
	assert.equal((await ask("/jobs/activities", note(), {})).status, 401);
});

const otherMailbox = { ...MAIL_CAPTURE, "Engine-For-User": "dell" };

test("a conversation link is shared across partner mailboxes", async (t) => {
	const conversation_id = "mailbox-scoped-thread";
	const parent = await viaJob(
		mail(
			"mailbox-scoped-parent",
			{ conversation_id },
			{ about: [{ deal_id: DEAL }] },
		),
	);
	assert.equal(parent.status, 201);
	const same = await viaJob(mail("mailbox-scoped-own", { conversation_id }));
	const foreign = await viaJob(
		mail("mailbox-scoped-foreign", { conversation_id }),
		otherMailbox,
	);
	assert.deepEqual(same.body.link, {
		outcome: "linked",
		deal_id: DEAL,
		rule: "conversation",
	});
	assert.deepEqual(same.body.about, [{ deal_id: DEAL }, { party_id: CASEY }]);
	t.after(async () => {
		await db.query(`begin; set local engine.job = 'old_system';
			delete from email_mailbox where activity_id='${foreign.body.activity_id}'; commit`);
	});
	assert.deepEqual(foreign.body.link, same.body.link);
	assert.deepEqual(foreign.body.about, same.body.about);
});

test("a reviewed deal defeats a conflicting job link and leaves partner saves available", async () => {
	const other = randomUUID();
	await db.query("begin");
	await db.query("set local engine.job = 'old_system'");
	await db.query(
		"insert into deal (id, name, owner_user_id) values ($1, 'Example reviewed conflict', $2)",
		[other, JOE],
	);
	await db.query("commit");
	const message = mail("reviewed-conflict");
	const captured = await viaJob(message);
	assert.equal(captured.status, 201);
	const activity = captured.body.activity_id;
	const path = `activities/${activity}/about`;
	assert.equal(
		(
			await appRequest(path, {
				idempotency_key: randomUUID(),
				about: [{ deal_id: DEAL }],
			})
		).status,
		200,
	);
	const conflict = {
		idempotency_key: randomUUID(),
		about: [{ deal_id: other }],
	};
	await refused(
		viaJob(conflict, MAIL_CAPTURE, `/${activity}/about`),
		409,
		"link_conflict",
		{ reviewed_deal_id: DEAL },
	);
	const repeat = await viaJob({ ...message, ...conflict });
	assert.equal(repeat.status, 201);
	assert.deepEqual(repeat.body.link, {
		outcome: "conflict",
		code: "link_conflict",
		reviewed_deal_id: DEAL,
	});
	assert.deepEqual(repeat.body.about, [{ party_id: CASEY }, { deal_id: DEAL }]);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id from activity_about where activity_id = $1 and deal_id is not null",
				[activity],
			)
		).rows,
		[{ deal_id: DEAL }],
	);
	await refused(
		viaJob(
			{ ...conflict, idempotency_key: randomUUID() },
			otherMailbox,
			`/${activity}/about`,
		),
		409,
		"email_not_stored",
	);
	assert.equal(
		(await appRequest(path, { ...conflict, idempotency_key: randomUUID() }))
			.status,
		200,
	);
});

const { sent_item_id, binding_id, sent_at } = sendOutcomes.capture;
const exactSent = { sent_item_id, binding_id, sent_at };
const replyText = { subject: "Re: Example", body: "Example reply" };
const replyTo = "casey@example.com";

function sentMail(messageId: string, capture: object = {}) {
	return mail(messageId, {
		sender: "joe@example.com",
		recipients: [
			{ address: replyTo, kind: "to" },
			{ address: replyCc, kind: "cc" },
		],
		...replyText,
		...capture,
	});
}

async function fencedReply(
	name: string,
	attempt: (typeof sendOutcomes.attempts)["confirmed"],
	to = replyTo,
	sourceAbout = {},
) {
	const source = await viaJob(
		mail(`${name}-source`, { conversation_id: `${name}-thread` }, sourceAbout),
	);
	assert.equal(source.status, 201, JSON.stringify(source.body));
	const draft = await jobRequest(
		"reply-drafts",
		{
			idempotency_key: randomUUID(),
			activity_id: source.body.activity_id,
			evidence: "Asked for a reply",
			...replyText,
		},
		MAIL_CAPTURE,
	);
	assert.equal(draft.status, 201, JSON.stringify(draft.body));
	assert.equal(typeof draft.body.draft_id, "string");
	const path = `reply-drafts/${draft.body.draft_id}`;
	const approved = await appRequest(`${path}/submission`, {
		idempotency_key: randomUUID(),
		version: 1,
		to,
		cc: replyCc,
		document_ids: [],
		delivery_contract: "managed",
		...replyText,
	});
	const version = attempt.approved_revision;
	assert.equal(approved.status, 200, JSON.stringify(approved.body));
	assert.equal(approved.body.version, version);
	const releaseJob = (action: string, fields = {}) =>
		jobRequest(
			`${path}/${action}`,
			{ idempotency_key: randomUUID(), version, ...fields },
			MAIL_CAPTURE,
		);
	const lease = await releaseJob("claim");
	assert.equal(lease.status, 200, JSON.stringify(lease.body));
	const { attempt_id } = attempt;
	const dispatch = await releaseJob("dispatch", {
		claim_token: lease.body.claim_token,
		manifest_sha256: approved.body.manifest_sha256,
		attempt_id,
	});
	assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
	assert.equal(dispatch.body.granted, true);
	return {
		async bind(bindingId: string) {
			const bound = await releaseJob("binding", {
				attempt_id,
				binding_id: bindingId,
			});
			assert.equal(bound.status, 200, JSON.stringify(bound.body));
		},
		async detail() {
			const detail = await appRequest(path);
			assert.equal(detail.status, 200, JSON.stringify(detail.body));
			return detail.body;
		},
		async release() {
			const { release } = await this.detail();
			assert.partialDeepStrictEqual(release, { attempt_id });
			return release;
		},
	};
}

const pendingSent = {
	outcome: "pending",
	sent_item_id: null,
	sent_at: null,
	confirmed_at: null,
	email_activity_id: null,
};

for (const bindingFirst of [true, false]) {
	test(`Sent capture ${bindingFirst ? "after" : "before"} binding confirms a managed lead reply without a filing target`, async () => {
		const lead = randomUUID();
		await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${lead}', 'person', 'Example Lead', 'inbound');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${lead}', 'lead', 'new', '${JOE}'); commit`);
		const to = "unmatched@example.test";
		const name = bindingFirst ? "unfiled-bound-first" : "unfiled-capture-first";
		const reply = await fencedReply(
			name,
			{ ...sendOutcomes.attempts.confirmed, attempt_id: randomUUID() },
			to,
			{ about: [{ party_id: lead }] },
		);
		const capture = {
			...exactSent,
			binding_id: `${name}-binding`,
			sent_item_id: `${name}-item`,
		};
		if (bindingFirst) await reply.bind(capture.binding_id);
		const request = sentMail(name, {
			conversation_id: `${name}-thread`,
			recipients: [{ address: to, kind: "to" }],
		});
		const withoutBinding = await viaJob({
			...request,
			idempotency_key: randomUUID(),
			email: {
				...request.email,
				message_id: `${name}-no-binding`,
				sent_capture: { ...capture, binding_id: null },
			},
		});
		assert.equal(withoutBinding.status, 201);
		assert.ok(typeof withoutBinding.body.activity_id === "string");
		await refused(
			viaJob(
				{ ...request, email: { ...request.email, sent_capture: capture } },
				otherMailbox,
			),
			422,
			"about_nothing",
		);
		assert.partialDeepStrictEqual(await reply.release(), pendingSent);

		const exact = {
			...request,
			email: { ...request.email, sent_capture: capture },
		};
		await refused(
			viaJob(
				sentMail(`${name}-unrelated`, {
					recipients: [{ address: "unrelated@example.test", kind: "to" }],
					sent_capture: {
						...capture,
						binding_id: `${name}-unrelated-binding`,
						sent_item_id: `${name}-unrelated-item`,
					},
				}),
			),
			422,
			"about_nothing",
		);
		const observed = await viaJob(exact);
		assert.equal(observed.status, 201, JSON.stringify(observed.body));
		assert.partialDeepStrictEqual(observed.body, {
			activity_id: null,
			about: [],
		});
		if (!bindingFirst) {
			assert.partialDeepStrictEqual(await reply.release(), pendingSent);
			await reply.bind(capture.binding_id);
		}
		assert.partialDeepStrictEqual(await reply.release(), {
			outcome: "confirmed_sent",
			sent_item_id: capture.sent_item_id,
			email_activity_id: null,
		});
		assert.deepEqual((await viaJob(exact)).body, {
			...observed.body,
			replayed: true,
		});

		const filed = await viaJob({
			...exact,
			idempotency_key: randomUUID(),
			about: [{ party_id: lead }],
		});
		assert.equal(filed.status, 201, JSON.stringify(filed.body));
		assert.equal(typeof filed.body.activity_id, "string");
		assert.partialDeepStrictEqual(await reply.release(), {
			outcome: "confirmed_sent",
			sent_item_id: capture.sent_item_id,
			email_activity_id: filed.body.activity_id,
		});
	});
}

test("draft detail keeps a grouped stored split when the exact Sent copy is unsplit", async () => {
	const name = "sent-split";
	const reply = await fencedReply(name, {
		...sendOutcomes.attempts.confirmed,
		attempt_id: randomUUID(),
	});
	const capture = {
		...exactSent,
		binding_id: "sent-split-binding",
		sent_item_id: "sent-split-item",
	};
	await reply.bind(capture.binding_id);
	const splitCopy = randomUUID();
	const authored = "The example reply.";
	const folded = "Earlier quoted mail.";
	const body = `${authored}\n\n${folded}`;
	await db.query("begin");
	try {
		await db.query("set local engine.job = 'old_system'");
		await db.query(
			"insert into activity (id, kind, happened_at) values ($1, 'email', '2026-11-02T15:00:00Z')",
			[splitCopy],
		);
		await db.query(
			`insert into email (activity_id, conversation_id, sender, subject, body, authored, history, imported)
			values ($1, $2, 'joe@example.com', $3, $4, $5, $6, true)`,
			[splitCopy, `${name}-thread`, replyText.subject, body, authored, folded],
		);
		await db.query(
			"insert into activity_about (activity_id, party_id) values ($1, $2)",
			[splitCopy, CASEY],
		);
		await db.query(
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[splitCopy, JOE],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const request = sentMail(name, { conversation_id: `${name}-thread`, body });
	const file = await viaJob(request);
	assert.equal(file.status, 201, JSON.stringify(file.body));
	const filedId = file.body.activity_id;
	const before = (await reply.detail()).thread;
	assert.ok(Array.isArray(before));
	assert.partialDeepStrictEqual(
		before.find((message) => message.activity_id === splitCopy),
		{
			body: authored,
			folded,
		},
	);

	const observed = await viaJob({
		...request,
		idempotency_key: randomUUID(),
		email: { ...request.email, sent_capture: capture },
	});
	assert.equal(observed.status, 201, JSON.stringify(observed.body));
	const after = (await reply.detail()).thread;
	assert.ok(Array.isArray(after));
	assert.equal(after.length, before.length);
	assert.partialDeepStrictEqual(
		after.find((message) => message.activity_id === filedId),
		{
			body: authored,
			folded,
			send_outcome: { outcome: "confirmed_sent", email_activity_id: filedId },
		},
	);
});

test("Sent capture on a bound reply joins the existing canonical email and replays once", async () => {
	const reply = await fencedReply(
		"binding-first",
		sendOutcomes.attempts.confirmed,
	);
	await reply.bind(exactSent.binding_id);
	const original = sentMail("sent-before-evidence");
	const filed = await viaJob(original);
	assert.equal(filed.status, 201, JSON.stringify(filed.body));
	const { activity_id } = filed.body;
	assert.equal(typeof activity_id, "string");
	assert.partialDeepStrictEqual(await reply.release(), pendingSent);

	const email = { ...original.email, sent_capture: exactSent };
	await refused(viaJob({ ...original, email }), 409, "key_reuse");
	const capture = { ...original, email, idempotency_key: randomUUID() };
	const observed = await viaJob(capture);
	assert.equal(observed.status, 201, JSON.stringify(observed.body));
	assert.partialDeepStrictEqual(observed.body, { activity_id, existing: true });
	const confirmed = await reply.release();
	assert.partialDeepStrictEqual(confirmed, {
		outcome: "confirmed_sent",
		sent_item_id: exactSent.sent_item_id,
		sent_at: null,
		email_activity_id: activity_id,
	});
	assert.ok(
		confirmed && typeof confirmed === "object" && "confirmed_at" in confirmed,
	);
	assert.ok(typeof confirmed.confirmed_at === "string");
	assert.ok(Number.isFinite(Date.parse(confirmed.confirmed_at)));

	assert.deepEqual((await viaJob(capture)).body, {
		...observed.body,
		replayed: true,
	});
	const duplicate = await viaJob({ ...capture, idempotency_key: randomUUID() });
	assert.equal(duplicate.status, 201, JSON.stringify(duplicate.body));
	assert.deepEqual(duplicate.body, observed.body);
	assert.deepEqual(await reply.release(), confirmed);

	const competing = await viaJob(
		sentMail("competing-sent-item", {
			sent_capture: {
				...exactSent,
				sent_item_id: `${exactSent.sent_item_id}-competing`,
			},
		}),
	);
	assert.equal(competing.status, 201, JSON.stringify(competing.body));
	assert.partialDeepStrictEqual(await reply.release(), pendingSent);
});

test("Sent capture before binding recovers the new canonical email", async () => {
	const reply = await fencedReply(
		"capture-first",
		sendOutcomes.attempts.pending,
	);
	const capture = {
		sent_item_id: `${exactSent.sent_item_id}-early`,
		binding_id: `${exactSent.binding_id}-early`,
		sent_at: "2026-11-03T07:00:00+15:59",
	};
	const observed = await viaJob(
		sentMail("sent-before-binding", { sent_capture: capture }),
	);
	assert.equal(observed.status, 201, JSON.stringify(observed.body));
	assert.equal(observed.body.existing, false);
	assert.equal(typeof observed.body.activity_id, "string");
	assert.partialDeepStrictEqual(await reply.release(), pendingSent);

	await reply.bind(capture.binding_id);
	const confirmed = await reply.release();
	assert.partialDeepStrictEqual(confirmed, {
		outcome: "confirmed_sent",
		sent_item_id: capture.sent_item_id,
		sent_at: "2026-11-02T15:01:00+00:00",
		email_activity_id: observed.body.activity_id,
	});
	assert.ok(
		confirmed && typeof confirmed === "object" && "confirmed_at" in confirmed,
	);
	assert.ok(typeof confirmed.confirmed_at === "string");
	assert.ok(Number.isFinite(Date.parse(confirmed.confirmed_at)));
});

test("Sent capture ignores same-content lookalikes and a foreign mailbox's binding", async () => {
	const reply = await fencedReply("lookalike", sendOutcomes.attempts.failed);
	const capture = {
		...exactSent,
		sent_item_id: `${exactSent.sent_item_id}-lookalike`,
		binding_id: `${exactSent.binding_id}-lookalike`,
	};
	await reply.bind(capture.binding_id);
	for (const [request, mailbox] of [
		[
			sentMail("lookalike-unbound", {
				sent_capture: { ...capture, binding_id: null },
			}),
			MAIL_CAPTURE,
		],
		[sentMail("lookalike-no-capture"), MAIL_CAPTURE],
		[sentMail("lookalike-foreign", { sent_capture: capture }), otherMailbox],
	] as const) {
		const observed = await viaJob(request, mailbox);
		assert.equal(observed.status, 201, JSON.stringify(observed.body));
		assert.partialDeepStrictEqual(await reply.release(), pendingSent);
	}
});

test("Sent capture is refused outside a mailbox-stamped mail capture email", async () => {
	const request = sentMail("wrong-sent-caller", { sent_capture: exactSent });
	const invalid = ["email"];
	await refused(viaApp(request), 400, "invalid_field_value", {
		fields: invalid,
	});
	await refused(
		viaJob(request, { ...MAIL_CAPTURE, "Engine-Job": "agent" }),
		400,
		"invalid_field_value",
		{ fields: invalid },
	);
	await refused(
		viaJob(request, { "Engine-Job": "mail_capture" }),
		422,
		"actor_not_provisioned",
	);
	await refused(viaJob({ ...request, ...note() }), 400, "invalid_field_value", {
		fields: invalid,
	});
});

test("Sent capture requires each exact wire field with its declared type", async () => {
	for (const sent_capture of [
		null,
		[],
		{ ...exactSent, sent_item_id: undefined },
		{ ...exactSent, sent_item_id: null },
		{ ...exactSent, sent_item_id: "" },
		{ ...exactSent, sent_item_id: " padded" },
		{ ...exactSent, sent_item_id: "item\0" },
		{ ...exactSent, binding_id: undefined },
		{ ...exactSent, binding_id: 42 },
		{ ...exactSent, binding_id: " " },
		{ ...exactSent, binding_id: "binding " },
		{ ...exactSent, binding_id: "binding\0" },
		{ ...exactSent, sent_at: undefined },
		{ ...exactSent, sent_at: 42 },
		{ ...exactSent, sent_at: "2026-11-02T15:00:00" },
		{ ...exactSent, email_activity_id: sendOutcomes.capture.email_activity_id },
	]) {
		await refused(
			viaJob(sentMail("invalid-sent-capture", { sent_capture })),
			400,
			"invalid_field_value",
			{ fields: ["email"] },
		);
	}
});

for (const instant of [
	"2026-11-02T15:00:00+16:00",
	"2026-11-02T15:00:00-16:00",
	"0000-01-01T00:00:00Z",
	"2026-02-30T00:00:00Z",
]) {
	for (const field of ["sent_at", "happened_at"]) {
		test(`mail capture rejects ${field} of ${instant} without saving`, async () => {
			const label = `invalid-${field}-${instant}`;
			const request = sentMail(label, {
				sent_capture: {
					...exactSent,
					sent_item_id: label,
					sent_at: field === "sent_at" ? instant : exactSent.sent_at,
				},
			});
			await refused(
				viaJob({
					...request,
					summary: label,
					happened_at: field === "happened_at" ? instant : request.happened_at,
				}),
				400,
				"invalid_field_value",
				{ fields: [field === "sent_at" ? "email" : field] },
			);
			await assertRows(
				0,
				`select from activity where summary = $1
				 union all select from reply_draft_sent_capture where sent_item_id = $1`,
				label,
			);
		});
	}
}

test("a calendar review saves one meeting per partner and replays each request", async () => {
	const calendar_review_key = "0123456789abcdef";
	const meeting = note({
		kind: "meeting",
		calendar_review_key,
		summary: "Example meeting",
		about: [{ deal_id: DEAL }],
	});
	const first = await viaApp(meeting);
	const { activity_id } = first.body;
	assert.deepEqual(first, {
		status: 201,
		body: { activity_id, existing: false, about: meeting.about, unmatched: [] },
	});
	assert.deepEqual((await viaApp(meeting)).body, {
		...first.body,
		replayed: true,
	});

	const second = note({
		...meeting,
		idempotency_key: randomUUID(),
		summary: "Changed summary",
		about: [{ party_id: CASEY }],
	});
	const existing = await viaApp(second);
	assert.deepEqual(existing, {
		status: 201,
		body: { ...first.body, existing: true },
	});
	assert.deepEqual((await viaApp(second)).body, {
		...existing.body,
		replayed: true,
	});

	const other = await viaJob(
		{ ...meeting, idempotency_key: randomUUID() },
		otherMailbox,
	);
	assert.equal(other.status, 201);
	assert.equal(other.body.existing, false);
	assert.notEqual(other.body.activity_id, activity_id);
	const { rows } = await db.query(
		`select id, kind, summary, calendar_review_user_id from activity
		where calendar_review_key = $1 order by calendar_review_user_id`,
		[calendar_review_key],
	);
	assert.deepEqual(rows, [
		{
			id: activity_id,
			kind: "meeting",
			summary: "Example meeting",
			calendar_review_user_id: JOE,
		},
		{
			id: other.body.activity_id,
			kind: "meeting",
			summary: "Example meeting",
			calendar_review_user_id: DELL,
		},
	]);
});

test("only a meeting can carry a 16-character lowercase hex calendar review key", async () => {
	const fields = { fields: ["calendar_review_key"] };
	await refused(
		viaApp(note({ calendar_review_key: "0123456789abcdef" })),
		400,
		"invalid_field_value",
		fields,
	);
	for (const calendar_review_key of [
		null,
		"0123456789abcde",
		"0123456789abcdeg",
		"0123456789ABCDEF",
	])
		await refused(
			viaApp(note({ kind: "meeting", calendar_review_key })),
			400,
			"invalid_field_value",
			fields,
		);
});

test("conversation id, sender name and ordered recipients survive a second mailbox copy", async () => {
	const message = mail("router-facts@example.com", {
		sender_name: "Casey Display",
		conversation_id: "Opaque-Outlook-Id=",
	});
	const first = await viaJob(message);
	const second = await viaJob(
		mail("router-facts@example.com", {
			sender_name: "Changed",
			conversation_id: "Different-Outlook-Id",
			subject: "Changed",
			body: "Changed",
			recipients: [],
		}),
		otherMailbox,
	);
	assert.equal(second.body.activity_id, first.body.activity_id);
	assert.equal(second.body.existing, true);
	const { rows } = await db.query(
		`select sender, sender_name, subject, body, conversation_id from email where activity_id = $1`,
		[first.body.activity_id],
	);
	assert.deepEqual(rows, [
		{
			sender: "casey@example.com",
			sender_name: "Casey Display",
			subject: "Example subject",
			body: "Example body",
			conversation_id: "Opaque-Outlook-Id=",
		},
	]);
	assert.deepEqual(
		(
			await db.query(
				`select address, kind from email_recipient where activity_id = $1 order by position`,
				[first.body.activity_id],
			)
		).rows,
		message.email.recipients,
	);
	assert.deepEqual(
		(
			await db.query(
				`select user_id from email_mailbox where activity_id = $1 order by user_id`,
				[first.body.activity_id],
			)
		).rows,
		[{ user_id: JOE }, { user_id: DELL }],
	);
	await refused(
		viaJob(mail("invalid-conversation@example.com", { conversation_id: 42 })),
		400,
		"invalid_field_value",
		{ fields: ["email"] },
	);
	await refused(
		viaJob(
			mail("invalid-kind@example.com", {
				recipients: [{ address: "joe@example.com", kind: "bcc" }],
			}),
		),
		400,
		"invalid_field_value",
		{ fields: ["email"] },
	);
});

const splitText = {
	authored: "Thanks for the update.\n\nFriday works for me.",
	history: "From: Casey Example\nIs Friday open?",
};

async function savedEmailText(activityId: unknown) {
	const { rows } = await db.query<{
		body: string;
		authored: string | null;
		history: string | null;
	}>("select body, authored, history from email where activity_id = $1", [
		activityId,
	]);
	assert.equal(rows.length, 1);
	return rows[0];
}

for (const [form, history] of [
	["with quoted history", splitText.history],
	["without quoted history", ""],
] as const) {
	test(`lead intake stores the sender's words ${form} beside the original body`, async () => {
		const source = notice(
			history ? "lead-with-history" : "lead-without-history",
		);
		const authored = `${source.email.body}\n\nFriday works for me.`;
		const body = history ? `${authored}\n\n${history}` : authored;
		const request = {
			...source,
			email: { ...source.email, body, authored, history },
		};
		const first = await intake(request);
		assert.equal(first.status, 201);
		const replay = await intake(request);
		assert.equal(replay.body.replayed, true);
		assert.equal(replay.body.activity_id, first.body.activity_id);
		assert.equal(replay.body.party_id, first.body.party_id);
		const retry = await intake({ ...request, idempotency_key: randomUUID() });
		assert.equal(retry.status, 200);
		assert.equal(retry.body.activity_id, first.body.activity_id);
		assert.equal(retry.body.party_id, first.body.party_id);
		assert.deepEqual(await savedEmailText(first.body.activity_id), {
			body,
			authored,
			history,
		});
		await assertRows(
			1,
			`select from lead_email_source s join email e using (activity_id)
			where e.message_id = $1`,
			request.email.message_id,
		);
		await assertRows(
			1,
			`select from party_role r join party_email e using (party_id)
			where r.role = 'lead' and e.address = $1`,
			request.prospect.email,
		);
	});
}

for (const field of ["authored", "history"] as const) {
	test(`lead intake refuses NUL in email.${field}`, async () => {
		const request = notice(`lead-nul-${field}`);
		await refused(
			intake({
				...request,
				email: { ...request.email, ...splitText, [field]: "Text\0with NUL" },
			}),
			400,
			"invalid_field_value",
			{ fields: ["email"] },
		);
		assert.deepEqual(await stored(request.email.message_id), []);
	});
}

test("email split: a legacy request saves the unsplit body with no pair", async () => {
	const request = mail("legacy-email@example.test");
	const answer = await viaJob(request);
	assert.equal(answer.status, 201);
	assert.deepEqual(await savedEmailText(answer.body.activity_id), {
		body: request.email.body,
		authored: null,
		history: null,
	});
	await db.query("begin; select set_config('engine.job', 'old_system', true)");
	try {
		await assert.rejects(
			db.query("update email set authored = $2 where activity_id = $1", [
				answer.body.activity_id,
				splitText.authored,
			]),
			{ code: "23514", constraint: "email_authored_history_pair" },
		);
	} finally {
		await db.query("rollback");
	}
});

test("email split: a complete request stores both parts beside the body", async () => {
	const body = `${splitText.authored}\n\n${splitText.history}`;
	const answer = await viaJob(
		mail("complete-email@example.test", { body, ...splitText }),
	);
	assert.equal(answer.status, 201);
	assert.deepEqual(await savedEmailText(answer.body.activity_id), {
		body,
		...splitText,
	});
	await assertRows(
		1,
		`select from activity a where id = $1
		and (activity_entry(a)->'email'->>'body') = $2
		and not ((activity_entry(a)->'email') ?| array['authored', 'history'])`,
		answer.body.activity_id,
		body,
	);
});

test("email split: either part can be an empty string", async () => {
	const pairs = [
		{ authored: "", history: splitText.history },
		{ authored: splitText.authored, history: "" },
	];
	for (const [index, pair] of pairs.entries()) {
		const body = pair.authored || pair.history;
		const answer = await viaJob(
			mail(`empty-part-${index}@example.test`, { body, ...pair }),
		);
		assert.equal(answer.status, 201);
		assert.deepEqual(await savedEmailText(answer.body.activity_id), {
			body,
			...pair,
		});
	}
});

test("email split: a partial or non-string pair is refused", async () => {
	const messageId = "partial-split@example.test";
	const idempotency_key = randomUUID();
	for (const fields of [
		{ authored: splitText.authored },
		{ history: splitText.history },
		{ authored: null, history: null },
		{ authored: splitText.authored, history: 42 },
	]) {
		await refused(
			viaJob(mail(messageId, fields, { idempotency_key })),
			400,
			"invalid_field_value",
			{ fields: ["email"] },
		);
	}
	assert.deepEqual(await stored(messageId), []);
	const corrected = await viaJob(
		mail(messageId, splitText, { idempotency_key }),
	);
	assert.equal(corrected.status, 201);
});

test("email split: a retry with a new key keeps the first stored pair", async () => {
	const messageId = "split-retry@example.test";
	const pair = { authored: "", history: splitText.history };
	const body = pair.history;
	const first = await viaJob(mail(messageId, { body, ...pair }));
	assert.equal(first.status, 201);
	const retry = await viaJob(
		mail(messageId, {
			body: "Replacement",
			authored: "Replacement",
			history: "",
		}),
	);
	assert.equal(retry.status, 201);
	assert.equal(retry.body.existing, true);
	assert.equal(retry.body.activity_id, first.body.activity_id);
	assert.deepEqual(await savedEmailText(first.body.activity_id), {
		body,
		...pair,
	});
});

test("email split: only a new mailbox capture fills a preview's missing pair", async () => {
	const messageId = "split-second-mailbox@example.test";
	const preview = "Thanks for the update.";
	const first = await viaJob(mail(messageId, { body: preview }));
	assert.equal(first.status, 201);
	const retry = await viaJob(
		mail(messageId, {
			body: "Same mailbox text",
			authored: "Same mailbox text",
			history: "",
		}),
	);
	assert.equal(retry.status, 201);
	assert.equal(retry.body.existing, true);
	assert.equal(retry.body.activity_id, first.body.activity_id);
	assert.deepEqual(await savedEmailText(first.body.activity_id), {
		body: preview,
		authored: null,
		history: null,
	});
	const second = await viaJob(
		mail(messageId, {
			body: `${splitText.authored}\n\n${splitText.history}`,
			...splitText,
		}),
		otherMailbox,
	);
	assert.equal(second.status, 201);
	assert.equal(second.body.existing, true);
	assert.equal(second.body.activity_id, first.body.activity_id);
	assert.deepEqual(await savedEmailText(first.body.activity_id), {
		body: preview,
		...splitText,
	});
	await assertRows(
		2,
		"select from email_mailbox where activity_id = $1 and user_id in ($2, $3)",
		first.body.activity_id,
		JOE,
		DELL,
	);
});

test("email split: a preview-only capture stores no pair", async () => {
	const preview = "Thanks for the update…";
	const answer = await viaJob(
		mail("preview-only@example.test", { body: preview }),
	);
	assert.equal(answer.status, 201);
	assert.deepEqual(await savedEmailText(answer.body.activity_id), {
		body: preview,
		authored: null,
		history: null,
	});
});

test("an email refuses recipient fields it does not store", async () => {
	const message_id = "recipient-field@example.com";
	await refused(
		viaJob(
			mail(message_id, {
				recipients: [
					{ address: "joe@example.com", kind: "to", name: "Joe Example" },
				],
			}),
		),
		400,
		"invalid_field_value",
		{ fields: ["email"] },
	);
	assert.deepEqual(await stored(message_id), []);
});

const filedEmails = (query: string, job = otherMailbox) =>
	jobRequest(`filed-emails${query}`, undefined, job);

test("filed mail pages by id without an age limit and only for its mailbox", async () => {
	const expected = [];
	for (const outgoing of [false, true]) {
		const { body } = await viaJob(
			mail(
				`filed-${outgoing}@example.com`,
				{ sender: outgoing ? "joe@example.com" : "casey@example.com" },
				{ happened_at: "2001-01-01T00:00:00Z", about: [{ deal_id: DEAL }] },
			),
			otherMailbox,
		);
		expected.push({
			activity_id: body.activity_id,
			deal_ids: [DEAL],
			outgoing,
			body: "Example body",
			happened_at: "2001-01-01T00:00:00.000Z",
		});
	}
	await viaJob(
		mail("other-mailbox@example.com", {}, { about: [{ deal_id: DEAL }] }),
	);
	await viaJob(mail("no-deal@example.com"), otherMailbox);
	expected.sort((a, b) =>
		String(a.activity_id).localeCompare(String(b.activity_id)),
	);
	const first = await filedEmails("?after=&limit=1");
	assert.equal(first.status, 200);
	assert.deepEqual(first.body, {
		emails: [expected[0]],
		next_cursor: expected[0]?.activity_id,
	});
	const second = await filedEmails(`?after=${first.body.next_cursor}&limit=1`);
	assert.deepEqual(second.body, { emails: [expected[1]], next_cursor: null });
	assert.deepEqual(
		(await filedEmails(`?after=${expected[1]?.activity_id}&limit=1`)).body,
		{ emails: [], next_cursor: null },
	);
	for (const [query, fields] of [
		["?after=bad", ["after"]],
		["?limit=0", ["limit"]],
		["?limit=1.5", ["limit"]],
		["?after=bad&limit=0", ["after", "limit"]],
	] as const)
		await refused(filedEmails(query), 400, "invalid_field_value", { fields });
	assert.equal(
		(await filedEmails("", { ...otherMailbox, "Engine-For-User": "unknown" }))
			.status,
		422,
	);
	assert.equal(
		(await filedEmails("", { ...otherMailbox, "Engine-Job": "unknown" }))
			.status,
		403,
	);
	assert.equal((await ask("/jobs/filed-emails", undefined, {})).status, 401);
});

test("partner asks require a confirmed mention on the exact shared record", async () => {
	const lead = randomUUID();
	const vendor = randomUUID();
	const nonPartner = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values ('${nonPartner}', 'person', 'Example Non-Partner');
		insert into app_user (id, slug) values ('${nonPartner}', 'casey');
		insert into party (id, kind, name, how_found) values
			('${lead}', 'company', 'Example Lead', 'inbound'),
			('${vendor}', 'company', 'Example Vendor', 'inbound');
		insert into party_role (party_id, role, stage) values
			('${lead}', 'lead', 'new'), ('${vendor}', 'vendor', null);
		commit;`);
	for (const { target, about } of [
		{ target: { kind: "deal", id: DEAL }, about: [{ deal_id: DEAL }] },
		{ target: { kind: "lead", id: lead }, about: [{ party_id: lead }] },
		{ target: { kind: "vendor", id: vendor }, about: [{ party_id: vendor }] },
	]) {
		const pasted = await viaApp(
			note({ about, target, summary: "@Dell please check" }),
		);
		assert.equal(pasted.status, 201);
		assert.equal(pasted.body.partner_ask_id, undefined);
		const input = note({
			about,
			target,
			summary: "@Dell please check",
			addressed_partner_id: DELL,
		});
		const { status, body } = await viaApp(input);
		assert.equal(status, 201);
		assert.equal(typeof body.partner_ask_id, "string");
		assert.deepEqual(await viaApp(input), {
			status,
			body: { replayed: true, ...body },
		});
		const { rows } = await db.query(
			`select a.id, a.note_id, a.target_kind, coalesce(a.deal_id, a.party_id) as target_id,
				a.author_id, a.recipient_id, n.changed_by_user_id
			from partner_ask a join activity n on n.id = a.note_id
			where coalesce(a.deal_id, a.party_id) = $1`,
			[target.id],
		);
		assert.deepEqual(rows, [
			{
				id: body.partner_ask_id,
				note_id: body.activity_id,
				target_kind: target.kind,
				target_id: target.id,
				author_id: JOE,
				recipient_id: DELL,
				changed_by_user_id: JOE,
			},
		]);
		const saved = await db.query(
			`select count(*)::int as count from activity_about b join activity a on a.id = b.activity_id
			where coalesce(b.deal_id, b.party_id) = $1 and a.summary = $2`,
			[target.id, "@Dell please check"],
		);
		assert.equal(saved.rows[0].count, 2);
	}
	const wrong = note({
		summary: "Refused example",
		target: { kind: "vendor", id: lead },
		about: [{ party_id: lead }],
		addressed_partner_id: DELL,
	});
	await refused(viaApp(wrong), 404, "not_found");
	await refused(
		appRequest(
			"activities",
			{ ...wrong, target: { kind: "lead", id: lead } },
			"casey",
		),
		403,
		"AUTHORIZATION_REFUSED",
	);
	await refused(
		viaApp({ ...wrong, target: { kind: "deal", id: DEAL } }),
		400,
		"invalid_field_value",
		{ fields: ["about"] },
	);
	await refused(
		viaJob({ ...wrong, target: { kind: "lead", id: lead } }),
		403,
		"AUTHORIZATION_REFUSED",
	);
	await refused(
		viaApp({
			...wrong,
			target: { kind: "lead", id: lead },
			addressed_partner_id: JOE,
		}),
		400,
		"invalid_field_value",
		{ fields: ["addressed_partner_id"] },
	);
	assert.equal(
		(await db.query("select from activity where summary = 'Refused example'"))
			.rowCount,
		0,
	);
});

test("capture distinguishes street directions and transaction text from a signature", async (t) => {
	const target = randomUUID(),
		site = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into deal(id,name,owner_user_id) values ('${target}','Silverwing Annex','${JOE}');
		insert into deal(name,owner_user_id) values ('Oakridge Bank Trust','${JOE}'), ('Bellavista PLLC','${JOE}');
		insert into property(id,address,name) values ('${site}','742 Fable Road NW','Meadowlark Medical Plaza');
		insert into deal_property(deal_id,property_id) values ('${target}','${site}'); commit`);
	for (const [subject, body, reason] of [
		["Floor plan 742 Fable Road SE", "Please check.", "several_deals"],
		[
			"Update",
			"See you then.\n\nAlex Example\nMeadowlark Medical Plaza\nalex@broker.test",
			"no_match",
		],
		[
			"Silverwing Annex",
			"New site:\n17 Novel Ave\ncoordinator@calendar.example.test",
			"several_deals",
		],
	] as const) {
		await t.test(subject, async () => {
			const result = await viaJob(mail(randomUUID(), { subject, body }));
			assert.equal(result.status, 201);
			assert.deepEqual(result.body.link, { outcome: "review", reason });
			assert.deepEqual(result.body.about, [{ party_id: CASEY }]);
		});
	}
	for (const name of ["Oakridge Bank Trust", "Bellavista PLLC"]) {
		const fields = {
			subject: "Lunch plans",
			body: `See you then.\n\nAlex Example\n${name}\nalex@broker.test`,
		};
		await t.test(`known contact signing with ${name}`, async () => {
			const { status, body } = await viaJob(mail(randomUUID(), fields));
			assert.equal(status, 201);
			assert.deepEqual(body.about, [{ party_id: CASEY }]);
			assert.deepEqual(body.link, { outcome: "review", reason: "no_match" });
		});
		await t.test(`stranger signing with ${name}`, async () => {
			const message = mail(randomUUID(), {
				...fields,
				sender: "stranger@example.test",
			});
			const { status, body } = await viaJob(message);
			assert.equal(status, 201);
			assert.partialDeepStrictEqual(body, {
				activity_id: null,
				about: [],
				first_time_sender: true,
			});
			assert.deepEqual(await stored(message.email.message_id), []);
		});
	}
});

test("capture retains mail from an unknown sender at two practices' shared domain", async () => {
	const first = randomUUID(),
		second = randomUUID(),
		other = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into role(slug,label) values ('client','Client') on conflict do nothing;
		insert into party(id,kind,name,how_found) values ('${first}','company','Fable Health','inbound'), ('${second}','company','Novel Health','inbound');
		insert into party_role(party_id,role) values ('${first}','client'), ('${second}','client');
		insert into party_email(party_id,address,label) values ('${first}','first@shared.example.test','work'), ('${second}','second@shared.example.test','work');
		insert into deal(id,name,owner_user_id) values ('${other}','Novel Suite','${JOE}');
		insert into deal_party(deal_id,party_id,role) values ('${DEAL}','${first}','client'), ('${other}','${second}','client'); commit`);
	const message = mail(randomUUID(), {
		sender: "staff@shared.example.test",
		recipients: [],
	});
	const { status, body } = await viaJob(message);
	assert.equal(status, 201, JSON.stringify(body));
	assert.deepEqual(body.link, { outcome: "review", reason: "several_deals" });
	assert.deepEqual(body.about, []);
	assert.equal((await stored(message.email.message_id)).length, 1);
});

test("a partner's new note on a deal queues Doc triage once per deal; other saves do not", async () => {
	const [second, staff] = [randomUUID(), randomUUID()];
	await db.query(`begin; set local engine.job='old_system';
		insert into deal (id, name, owner_user_id) values ('${second}', 'Example Second Deal', '${JOE}');
		insert into party (id, kind, name) values ('${staff}', 'person', 'Example Staff');
		insert into app_user (id, slug, is_account_partner) values ('${staff}', 'example_staff', false); commit`);
	const triage = async (activity: unknown) =>
		(
			await db.query(
				`select e.occurrence_key, e.owner_user_id, e.record_kind, e.source_version = (
						select max(id)::text from change where table_name = 'activity' and record = jsonb_build_object('id', e.record_id)
					) as change_version, w.state
				from doc_event e left join doc_work w on w.id = e.job_id
				where e.kind = 'deal_note_added' and e.record_id = $1 order by e.occurrence_key`,
				[activity],
			)
		).rows;
	const about = [{ deal_id: DEAL }, { deal_id: second }, { party_id: CASEY }];
	const request = note({
		about,
		summary: "Example tenant wants a shorter term",
	});
	const published: { topic: string }[] = [];
	const LIVE_CHANNEL = {
		getByName: () => ({
			async fetch(publish: Request) {
				const { notices } = (await publish.json()) as {
					notices: { topic: string }[];
				};
				published.push(...notices);
				return new Response(null, { status: 204 });
			},
		}),
	};
	const first = await appRequest("activities", request, "joe", {
		LIVE_CHANNEL,
	});
	assert.equal(first.status, 201, JSON.stringify(first.body));
	const queued = (deal: string) => ({
		occurrence_key: `deal_note:${first.body.activity_id}:${deal}`,
		owner_user_id: JOE,
		record_kind: "activity",
		change_version: true,
		state: "queued",
	});
	const expected = [queued(DEAL), queued(second)].sort((a, b) =>
		a.occurrence_key.localeCompare(b.occurrence_key),
	);
	assert.deepEqual(await triage(first.body.activity_id), expected);
	const { rows: jobs } = await db.query(
		"select job_id from doc_event where record_id = $1 order by occurrence_key",
		[first.body.activity_id],
	);
	assert.deepEqual(
		published.filter(({ topic }) => topic === "doc_work"),
		jobs.map(({ job_id }) => ({
			id: job_id,
			topic: "doc_work",
			version: null,
			audience: { kind: "user_mac", userId: JOE },
		})),
	);
	assert.equal((await viaApp(request)).body.replayed, true);
	assert.deepEqual(await triage(first.body.activity_id), expected);

	const agent = await viaJob(
		note({ about: [{ deal_id: DEAL }], summary: "Example agent note" }),
		{ "Engine-Job": "agent", "Engine-For-User": "dell" },
	);
	assert.deepEqual(
		(await triage(agent.body.activity_id)).map((row) => row.owner_user_id),
		[DELL],
	);

	const ignored = [
		viaJob(note({ about: [{ deal_id: DEAL }], summary: "Imported note" })),
		viaApp(note({ about: [{ deal_id: DEAL }], summary: " \n " })),
		viaApp(note({ summary: "Example contact note" })),
		appRequest(
			"activities",
			note({ about: [{ deal_id: DEAL }], summary: "Staff note" }),
			"example_staff",
		),
		viaApp(note({ kind: "call", about: [{ deal_id: DEAL }], summary: "Call" })),
	];
	for (const saved of await Promise.all(ignored)) {
		assert.equal(saved.status, 201, JSON.stringify(saved.body));
		assert.deepEqual(await triage(saved.body.activity_id), []);
	}
});

const joeReply = {
	sender: "joe@example.com",
	recipients: [{ address: "casey@example.com", kind: "to" }],
};
const at = (hour: number) => ({
	happened_at: `2026-11-02T${hour}:00:00Z`,
	about: [{ party_id: CASEY }],
});
async function captured(body: object, job: object = MAIL_CAPTURE) {
	const answer = await viaJob(body, job);
	assert.equal(answer.status, 201, JSON.stringify(answer.body));
	return String(answer.body.activity_id);
}
const inbound = (conversation_id: string, hour: number, fields = {}) =>
	captured(mail(randomUUID(), { conversation_id, ...fields }, at(hour)));
async function pendingDraft(source: string, owner = JOE) {
	const draft = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${source}', '${owner}', 'old_system', 'Re: Example subject', 'Example reply', 'Example body');
		commit;`);
	return draft;
}
async function approvedDraft(source: string) {
	const draft = await pendingDraft(source);
	await db.query(`begin; set local engine.user_id = '${JOE}';
		update reply_draft set status = 'approved', to_address = 'casey@example.com', cc_address = '${replyCc}'
			where id = '${draft}';
		commit;`);
	return draft;
}
async function delivered(source: string, outcome: string) {
	const draft = await approvedDraft(source);
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${JOE}';
		update reply_draft set ${outcome} where id = '${draft}'; commit;`);
	return draft;
}
async function draftStates(...drafts: string[]) {
	const { rows } = await db.query<{
		id: string;
		status: string;
		dismiss_reason: string | null;
	}>(
		"select id, status, dismiss_reason from reply_draft where id = any($1::uuid[])",
		[drafts],
	);
	return drafts.map((draft) => {
		const row = rows.find(({ id }) => id === draft);
		return row?.dismiss_reason ?? row?.status;
	});
}

test("a partner's captured reply closes only their own pending drafts it answers", async () => {
	const thread = "answered-drafts";
	const [first, second, approved, sent, failed, same, newer] =
		await Promise.all(
			[10, 11, 12, 12, 12, 16, 17].map((hour) => inbound(thread, hour)),
		);
	assert.ok(first && second && approved && sent && failed && same && newer);
	const elsewhere = await inbound("answered-drafts-elsewhere", 10);
	const drafts = [
		await pendingDraft(first),
		await pendingDraft(second),
		await pendingDraft(same),
		await pendingDraft(newer),
		await pendingDraft(first, DELL),
		await pendingDraft(elsewhere),
		await approvedDraft(approved),
		await delivered(
			sent,
			"status = 'sent', sent_at = now(), sent_item_id = 'answered-drafts-sent'",
		),
		await delivered(
			failed,
			"status = 'failed', failure_reason = 'attachment_missing'",
		),
	];
	await captured(
		mail(
			"answered-drafts-reply",
			{ conversation_id: thread, ...joeReply },
			at(16),
		),
	);
	assert.deepEqual(await draftStates(...drafts), [
		answeredDraftReason,
		answeredDraftReason,
		answeredDraftReason,
		"pending",
		"pending",
		"pending",
		"approved",
		"sent",
		"failed",
	]);
});

test("a reply closes drafts when it first reaches its sender's mailbox, and never again", async () => {
	const conversation_id = "answered-mailboxes";
	const first = await pendingDraft(await inbound(conversation_id, 10));
	const laterSource = await inbound(conversation_id, 11);
	const reply = mail(
		"answered-mailboxes-reply",
		{ conversation_id, ...joeReply },
		at(12),
	);
	const again = () => ({ ...reply, idempotency_key: randomUUID() });
	await captured(reply, otherMailbox);
	assert.deepEqual(await draftStates(first), ["pending"]);
	// The stored email keeps its conversation when a later copy carries none.
	await captured({
		...again(),
		email: { ...reply.email, conversation_id: null },
	});
	assert.deepEqual(await draftStates(first), [answeredDraftReason]);
	const deliberate = await pendingDraft(laterSource);
	await captured(again());
	await captured(again(), otherMailbox);
	assert.deepEqual(await draftStates(first, deliberate), [
		answeredDraftReason,
		"pending",
	]);
});

for (const [name, fields, state] of [
	["a forward", { ...joeReply, subject: " FW: Example subject" }, "pending"],
	[
		"a copy",
		{
			...joeReply,
			recipients: [
				{ address: "pat@example.net", kind: "to" },
				{ address: "casey@example.com", kind: "cc" },
			],
		},
		"pending",
	],
	["the other partner's email", { ...joeReply, sender: replyCc }, "pending"],
	["a client's email", {}, "pending"],
	["a reply", joeReply, answeredDraftReason],
] as const)
	test(`${name} recorded by the partner leaves their draft ${state === "pending" ? "pending" : "replaced"}`, async () => {
		const conversation_id = `answered-by ${name}`;
		const draft = await pendingDraft(
			await inbound(conversation_id, 10, {
				recipients: [
					{ address: "joe@example.com", kind: "to" },
					{ address: "pat@example.net", kind: "to" },
				],
			}),
		);
		const saved = await viaApp(
			mail(
				`answered-by-${randomUUID()}`,
				{ conversation_id, ...fields },
				at(12),
			),
		);
		assert.equal(saved.status, 201, JSON.stringify(saved.body));
		assert.deepEqual(await draftStates(draft), [state]);
	});

for (const [name, stored, copy, state] of [
	[
		"a forward whose copy lost its subject and recipients",
		{ ...joeReply, subject: "FW: Plan" },
		{ ...joeReply, subject: "", recipients: [] },
		"pending",
	],
	[
		"a reply whose copy reads as a forward",
		joeReply,
		{ ...joeReply, subject: "FW: Plan" },
		answeredDraftReason,
	],
	[
		"a client's email whose copy names the partner as sender",
		{ ...joeReply, sender: "casey@example.com" },
		joeReply,
		"pending",
	],
	[
		"a reply whose copy names another sender",
		joeReply,
		{ ...joeReply, sender: "casey@example.com" },
		answeredDraftReason,
	],
] as const)
	test(`the stored email decides whether ${name} answers a draft`, async () => {
		const conversation_id = `answered-copies ${name}`;
		const draft = await pendingDraft(await inbound(conversation_id, 10));
		const message_id = randomUUID();
		await captured(
			mail(message_id, { conversation_id, ...stored }, at(11)),
			otherMailbox,
		);
		assert.deepEqual(await draftStates(draft), ["pending"]);
		await captured(mail(message_id, { conversation_id, ...copy }, at(11)));
		assert.deepEqual(await draftStates(draft), [state]);
	});

test("only an email to the person a follow-up is drafted for closes it", async () => {
	const conversation_id = "answered-follow-up";
	const to = (address: string) => [{ address, kind: "to" }];
	const followUp = await pendingDraft(
		await inbound(conversation_id, 10, {
			...joeReply,
			recipients: [
				...to(replyCc),
				{ address: "pat@example.net", kind: "cc" },
				...joeReply.recipients,
				...to("lee@example.net"),
			],
		}),
	);
	for (const other of [replyCc, "pat@example.net", "lee@example.net"]) {
		await inbound(conversation_id, 11, {
			...joeReply,
			recipients: to(other),
		});
		assert.deepEqual(await draftStates(followUp), ["pending"], other);
	}
	await inbound(conversation_id, 12, joeReply);
	assert.deepEqual(await draftStates(followUp), [answeredDraftReason]);
});

test("a draft readdressed before its send was cancelled waits for an email to its new recipient", async () => {
	const conversation_id = "answered-readdressed";
	const draft = await pendingDraft(await inbound(conversation_id, 10));
	const path = `reply-drafts/${draft}`;
	const approved = await appRequest(`${path}/submission`, {
		idempotency_key: randomUUID(),
		version: 1,
		to: "lee@example.net",
		cc: replyCc,
		document_ids: [],
		delivery_contract: "managed",
		scheduled_for: "2099-07-06T13:00:00.000Z",
		...replyText,
	});
	assert.equal(approved.status, 200, JSON.stringify(approved.body));
	const cancelled = await appRequest(`${path}/cancel`, {
		idempotency_key: randomUUID(),
		version: approved.body.version,
	});
	assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
	await inbound(conversation_id, 11, joeReply);
	assert.deepEqual(await draftStates(draft), ["pending"]);
	await inbound(conversation_id, 12, {
		...joeReply,
		recipients: [{ address: "lee@example.net", kind: "to" }],
	});
	assert.deepEqual(await draftStates(draft), [answeredDraftReason]);
});

test("a reply from a user who is not an account partner leaves their draft pending", async () => {
	const assistant = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${assistant}', 'person', 'Sam Example');
		insert into app_user (id, slug) values ('${assistant}', 'sam');
		insert into party_email (party_id, address, label) values ('${assistant}', 'sam@example.test', 'work');
		commit;`);
	const conversation_id = "answered-assistant";
	const draft = await pendingDraft(
		await inbound(conversation_id, 10),
		assistant,
	);
	await captured(
		mail(
			"answered-assistant-reply",
			{ conversation_id, ...joeReply, sender: "sam@example.test" },
			at(12),
		),
		{ ...MAIL_CAPTURE, "Engine-For-User": "sam" },
	);
	assert.deepEqual(await draftStates(draft), ["pending"]);
});

test("a captured reply waits for the draft lock before it takes the review lock", async () => {
	const conversation_id = "answered-lock-order";
	const draft = await pendingDraft(await inbound(conversation_id, 10));
	const reply = mail(
		"answered-lock-order-reply",
		{ conversation_id, ...joeReply },
		at(12),
	);
	await captured(reply, otherMailbox);
	for (const message of [
		{ ...reply, idempotency_key: randomUUID() },
		mail("answered-lock-order-new", { conversation_id, ...joeReply }, at(13)),
	]) {
		await db.query("begin");
		await db.query(
			"select pg_advisory_xact_lock(hashtextextended('reply draft ' || $1 || ' ' || $2, 0))",
			[JOE, conversation_id],
		);
		const capture = captured(message);
		try {
			assert.ok(await blockedBy(db, capture));
			const { rows } = await db.query(
				"select pg_try_advisory_xact_lock(hashtextextended('reply review conversation ' || $1, 0)) as free",
				[conversation_id],
			);
			assert.deepEqual(rows, [{ free: true }]);
		} finally {
			await db.query("commit");
		}
		await capture;
	}
	assert.deepEqual(await draftStates(draft), [answeredDraftReason]);
});
