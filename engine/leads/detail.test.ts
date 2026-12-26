import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { docRoutes } from "../doc.ts";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { docLinkPromptBoundary } from "../doc-prompt.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";
import worker from "../worker.ts";

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
test("opening a promoted lead shows sourced practice details without verifying contact", async (t) => {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, kind, name) values ('${uuid(1)}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${uuid(1)}', 'joe', true);
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into how_found (slug, label) values ('public_records', 'Public records');
		insert into census_county values ('99001', 'Example County', 'XX');
		insert into specialty (slug, label) values ('example-care', 'Example Care');
		insert into candidate (id, source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		values ('${uuid(2)}', 'example', 'practice', '{"county_fips":"99001","specialty":"Example Care",
			"segment":"Tenant","lease_estimate_confidence":"medium","row":{"practice_address":"1 Example Way",
			"website_url":"https://practice.example.test","unrelated":"ignored"}}',
			'Example Practice', 'Example', '2030-01-01', 'Example estimate'),
			('${uuid(3)}', 'example', 'email', '{"address":"office@example.test"}', 'Example Office', 'Example', null, null),
			('${uuid(4)}', 'example', 'street', '{"address":"contact@example.test","row":{"practice_address":"2 Example Way"}}',
				'Example Street', 'Example', null, null),
			('${uuid(5)}', 'example', 'website', '{"website_url":"https://bad host","pool":{"website":"http://nested.example.test"}}',
				'Example Website', 'Example', null, null),
			('${uuid(6)}', 'example', 'invalid', '{"website_url":"javascript:void(0)","website":"bare junk","row":{"website_url":"https://"}}',
				'Example Invalid', 'Example', null, null)
	`);
	const open = async (id: string) => {
		const caller = { user: "joe" };
		const [status, result] = await save(
			caller,
			`lead-management/candidates/${id}/promote`,
			{},
		);
		assert.equal(status, 200);
		const response = await request(
			caller,
			`leads?workspace=leads&lead_id=${result.party_id}`,
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		const page: unknown = await response.json();
		assert.ok(isArguments(page) && isArguments(page.detail));
		return page.detail;
	};
	const detail = await open(uuid(2));
	assert.partialDeepStrictEqual(detail, {
		county: "Example County",
		specialty: "Example Care",
		segment: "Tenant",
		event_confidence: "medium",
		est_lease_event: "2030-01-01",
		reachability: { evidence: [], research_state: "needs_research" },
	});
	assert.ok(
		isArguments(detail.research) && Array.isArray(detail.research.evidence),
	);
	const [finding] = detail.research.evidence;
	assert.ok(isArguments(finding));
	assert.partialDeepStrictEqual(finding, {
		flag_id: uuid(2),
		source: "example",
		kind: "practice",
	});
	assert.deepEqual(finding.value, {
		address: "1 Example Way",
		website: "https://practice.example.test",
	});
	const emailOnly = await open(uuid(3));
	assert.ok(isArguments(emailOnly.research));
	assert.deepEqual(emailOnly.research.evidence, []);
	await t.test(
		"an email in address leaves the nested street visible",
		async () => {
			const { research } = await open(uuid(4));
			assert.partialDeepStrictEqual(research, {
				evidence: [{ value: { address: "2 Example Way" } }],
			});
		},
	);
	await t.test(
		"a malformed website leaves the next valid URL visible",
		async () => {
			const { research } = await open(uuid(5));
			assert.partialDeepStrictEqual(research, {
				evidence: [{ value: { website: "http://nested.example.test" } }],
			});
		},
	);
	await t.test(
		"non-HTTP and malformed websites produce no finding",
		async () => {
			const { research } = await open(uuid(6));
			assert.ok(isArguments(research));
			assert.deepEqual(research.evidence, []);
		},
	);
});

test("Lead detail returns the older shared note by ID alongside the latest note", async (t) => {
	const { db, setup, cleanup, request } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});
	const [joe, dell, lead, source, reply, unrelated, migration] = Array.from(
		{ length: 7 },
		randomUUID,
	);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell'), ('${lead}', 'company', 'Example Lead');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into how_found (slug, label) values ('sample', 'Example');
		update party set how_found = 'sample' where id = '${lead}';
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
		insert into activity (id, kind, happened_at, summary, from_party_id)
			values ('${source}', 'note', '2026-01-01', '[Web sweep 11/10] New private practice opening', '${joe}'),
				('${migration}', 'note', '2026-01-03', '  Roster C-101/L-102 (legacy); imported', '${joe}'),
				('${unrelated}', 'note', '2026-01-03', 'Unrelated note', '${joe}');
		insert into activity_about (activity_id, party_id) values ('${source}', '${lead}'), ('${migration}', '${lead}'), ('${unrelated}', '${joe}');
		set local engine.job = '';
		set local engine.user_id = '${dell}';
		insert into activity (id, kind, happened_at, summary) values ('${reply}', 'note', '2026-01-02', 'Spoke with practice about relocation');
		insert into activity_about (activity_id, party_id) values ('${reply}', '${lead}');
		commit;`);
	const response = await request(
		{ user: "joe" },
		`leads?workspace=leads&lead_id=${lead}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const page: unknown = await response.json();
	assert.ok(isArguments(page) && isArguments(page.detail));
	assert.partialDeepStrictEqual(page.detail, {
		notes: "Spoke with practice about relocation",
		plans: "Spoke with practice about relocation",
		correspondence: [],
		note_entries: [
			{
				id: reply,
				summary: "Spoke with practice about relocation",
				author_name: "Example Dell",
			},
			{
				id: source,
				summary: "[Web sweep 11/10] New private practice opening",
				author_name: "Example Joe",
			},
		],
	});
	assert.ok(Array.isArray(page.detail.note_entries));
	assert.deepEqual(
		page.detail.note_entries
			.filter(isArguments)
			.map((note) => new Date(String(note.occurred_at)).toISOString()),
		["2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
	);
	await db.query(`begin; set local engine.job = 'old_system';
		update party set name = 'Joe Example' where id = '${joe}'; commit;`);
	const renamed = await request(
		{ user: "joe" },
		`leads?workspace=leads&lead_id=${lead}`,
		{ method: "GET" },
		{},
	);
	const renamedPage: unknown = await renamed.json();
	assert.ok(isArguments(renamedPage) && isArguments(renamedPage.detail));
	assert.ok(Array.isArray(renamedPage.detail.note_entries));
	assert.deepEqual(
		renamedPage.detail.note_entries
			.filter(isArguments)
			.map((entry) => entry.author_name),
		["Example Dell", "Joe"],
	);
});

test("Lead Activity shares a directly filed message and reserves send results for the sender", async () => {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	try {
		const [joe, dell, lead, source, outgoing, sibling, draft, attempt, claim] =
			Array.from({ length: 9 }, randomUUID);
		await db.query(`begin;
			set local engine.job = 'old_system';
			insert into party (id, kind, name) values ('${joe}', 'person', 'Example Joe'),
				('${dell}', 'person', 'Example Dell'), ('${lead}', 'company', 'Example Lead');
			insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
			insert into party_email (party_id, address, label, is_primary) values ('${dell}', 'copy@example.test', 'work', true);
			insert into how_found (slug, label) values ('sample', 'Example');
			update party set how_found = 'sample' where id = '${lead}';
			insert into role (slug, label) values ('lead', 'Lead');
			insert into stage (role, slug, label) values ('lead', 'new', 'New');
			insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new');
			insert into activity (id, kind, happened_at) values ('${source}', 'email', '2026-01-21'),
				('${outgoing}', 'email', '2026-01-22'), ('${sibling}', 'email', '2026-01-22');
			insert into email (activity_id, message_id, sender, subject, body, conversation_id)
				select id, '<' || id || '@example.test>', 'sender@example.test', 'Same subject', 'Same body', 'sample-thread'
				from activity where id in ('${source}', '${outgoing}', '${sibling}');
			insert into email_mailbox (activity_id, user_id)
				values ('${source}', '${joe}'), ('${outgoing}', '${joe}'), ('${sibling}', '${joe}');
			insert into activity_about (activity_id, party_id)
				values ('${source}', '${lead}'), ('${outgoing}', '${lead}'), ('${sibling}', '${joe}');
			set local engine.user_id = '${joe}';
			insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
				values ('${sibling}', 'possible_new_deal', '${sibling}', 'email', 'Same body', 'old_system');
			insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
				values ('${draft}', '${source}', '${joe}', 'old_system', 'Same subject', 'Same body', 'Example evidence');
			commit;`);
		const [filed, receipt] = await save(
			{ user: "joe" },
			`proposals/${sibling}/decision`,
			{
				idempotency_key: randomUUID(),
				decision: "accept",
				activity_id: sibling,
				lead_id: lead,
			},
		);
		assert.equal(filed, 200, JSON.stringify(receipt));
		const [approved] = await save(
			{ user: "joe" },
			`reply-drafts/${draft}/submission`,
			{
				idempotency_key: randomUUID(),
				version: 1,
				delivery_contract: "managed",
				subject: "Same subject",
				body: "Same body",
				to: "sender@example.test",
				cc: "copy@example.test",
				document_ids: [],
			},
		);
		assert.equal(approved, 200);
		await db.query(`begin;
			set local engine.job = 'mail_capture';
			set local engine.user_id = '${joe}';
			update reply_draft_release set attempt_id = '${attempt}', claim_token = '${claim}',
				claim_expires_at = now(), dispatched_at = now(), binding_id = 'sample-binding'
			where draft_id = '${draft}';
			select record_reply_sent_capture('${joe}', 'sample-sent', 'sample-binding', now(), '${outgoing}');
			commit;`);
		for (const user of ["joe", "dell"]) {
			const response = await request(
				{ user },
				`leads?workspace=leads&lead_id=${lead}`,
				{ method: "GET" },
				{},
			);
			assert.equal(response.status, 200);
			const page: unknown = await response.json();
			assert.ok(
				isArguments(page) &&
					isArguments(page.detail) &&
					Array.isArray(page.detail.correspondence),
			);
			const entries = page.detail.correspondence.filter(isArguments);
			const exact = entries.find((entry) => entry.id === outgoing);
			const other = entries.find((entry) => entry.id === sibling);
			assert.ok(exact && other);
			assert.equal(other.send_outcome, undefined);
			assert.deepEqual(
				exact.send_outcome,
				user === "joe"
					? {
							outcome: "confirmed_sent",
							draft_id: draft,
							version: 2,
							attempt_id: attempt,
							email_activity_id: outgoing,
							failure_reason: null,
							retry_eligible: false,
						}
					: undefined,
			);
		}
	} finally {
		await db.query("rollback");
		await cleanup();
	}
});

test("lead detail exposes the saved Doc result to its owner on the exact lead", async () => {
	const { db, setup, cleanup, request, connectionString } = doorTest();
	await setup();
	try {
		const [joe, dell, lead, twin] = [
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
		await db.query(`begin;
			set local engine.job = 'old_system';
			insert into how_found (slug, label) values ('example', 'Example');
			insert into party (id, kind, name, how_found) values
				('${joe}', 'person', 'Example One', null),
				('${dell}', 'person', 'Example Two', null),
				('${lead}', 'company', 'Example Twin', 'example'),
				('${twin}', 'company', 'Example Twin', 'example');
			insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
			insert into role (slug, label) values ('lead', 'Lead');
			insert into stage (role, slug, label) values ('lead', 'new', 'New');
			insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new'), ('${twin}', 'lead', 'new');
			commit;`);
		const detail = async (user: string, id: string) => {
			const response = await request(
				{ user },
				`leads/${id}`,
				{ method: "GET" },
				{},
			);
			assert.equal(response.status, 200);
			const page: unknown = await response.json();
			assert.ok(isArguments(page) && isArguments(page.detail));
			return page.detail;
		};
		assert.deepEqual((await detail("joe", lead)).doc_results, []);
		const routes = docRoutes();
		const doc = new Hono<typeof routes extends Hono<infer Env> ? Env : never>()
			.use("*", async (c, next) => {
				c.set("partner", { slug: "joe", display: "Example One" });
				await next();
			})
			.route("/", routes);
		const send = (path: string, body: object) =>
			doc.request(
				path,
				{ method: "POST", body: JSON.stringify(body) },
				{
					DATABASE_WRITER: { connectionString },
					DATABASE: { connectionString },
				},
			);
		const asked = await send("/turns", {
			idempotency_key: randomUUID(),
			question: "Review this lead",
		});
		assert.equal(asked.status, 202);
		const parent: unknown = await asked.json();
		assert.ok(isArguments(parent) && isArguments(parent.turn));
		const enqueued = await send(
			`/conversations/${parent.conversation_id}/turns/${parent.turn.id}/child-jobs`,
			{
				jobs: [
					{
						idempotency_key: randomUUID(),
						lead_id: lead,
						prompt: "Review the selected lead",
					},
				],
			},
		);
		assert.equal(enqueued.status, 202);
		const { credential } = await docLinkOwnerTransaction(
			connectionString,
			joe,
			(tx) => issueDocLink(tx, joe),
		);
		const mac = (path: string, body?: object) =>
			worker.request(
				`https://engine.example.test/api/engine/doc/link/${path}`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
						"Doc-Link-Readiness": "ready",
						"Doc-Link-Work": "lead_children",
					},
					...(body && { body: JSON.stringify(body) }),
				},
				{
					DATABASE_WRITER: { connectionString },
					DATABASE: { connectionString },
				},
			);
		assert.equal((await mac("claim")).status, 200); // Ordinary parent has first pick.
		const claimed = await mac("claim");
		assert.equal(claimed.status, 200);
		const child: unknown = await claimed.json();
		assert.ok(isArguments(child) && isArguments(child.job));
		assert.equal(child.kind, "lead_child");
		assert.equal(child.job.lead_id, lead);
		const text = "The exact lead is ready.";
		assert.equal(
			(
				await mac("result", {
					claim_id: child.claim_id,
					kind: "lead_child",
					outcome: { kind: "ready", text },
				})
			).status,
			204,
		);
		assert.deepEqual((await detail("joe", lead)).doc_results, [
			{
				job_id: child.job.id,
				text,
				href: `/api/engine/doc/child-jobs/${child.job.id}`,
			},
		]);
		assert.deepEqual((await detail("joe", twin)).doc_results, []);
		assert.deepEqual((await detail("dell", lead)).doc_results, []);
	} finally {
		await cleanup();
	}
});

test("lead detail reads its board facts with its history and Doc storage check", async (t) => {
	const { db, setup, cleanup, request, readerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	const [joe, dell, lead, quiet] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const noteId = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell'), ('${lead}', 'company', 'Example Lead'),
			('${quiet}', 'company', 'Example Quiet Lead');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into how_found (slug, label) values ('sample', 'Example');
		update party set how_found = 'sample' where id in ('${lead}', '${quiet}');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'new'), ('${quiet}', 'lead', 'new');
		insert into party_email (party_id, address, label, is_primary)
			values ('${lead}', 'office@example.test', 'work', true);
		insert into party_phone (party_id, number, extension, label, is_primary)
			values ('${lead}', '+12025550100', '123', 'work', true);
		insert into activity (id, kind, happened_at, summary, from_party_id)
			values ('${noteId}', 'note', '2026-01-01', 'Example note', '${joe}');
		insert into activity_about (activity_id, party_id)
			values ('${noteId}', '${lead}');
		commit;`);
	const opened = async (user: string, id: string) => {
		const { result, calls } = await countDriverCalls(t, readerUrl, () =>
			request({ user }, `leads/${id}`, { method: "GET" }, {}),
		);
		const page: unknown = await result.json();
		assert.ok(isArguments(page));
		return { status: result.status, calls, page };
	};
	const reads = [
		await opened("joe", lead),
		await opened("dell", lead),
		await opened("joe", quiet),
		await opened("joe", randomUUID()),
	];
	const boardResponse = await request(
		{ user: "joe" },
		"leads?workspace=leads",
		{ method: "GET" },
		{},
	);
	assert.equal(boardResponse.status, 200);
	const board: unknown = await boardResponse.json();
	assert.ok(isArguments(board) && Array.isArray(board.leads));
	const row: unknown = board.leads.find(
		(entry: unknown) => isArguments(entry) && entry.id === lead,
	);
	const page = reads[0]?.page;
	assert.ok(page && isArguments(row) && isArguments(row.reachability));
	const entry = {
		...row,
		reachability: { ...row.reachability, evaluated_at: page.generated_at },
	};
	const emptyPage = { total: 0, has_more: false, next_cursor: null };
	assert.deepEqual(page, {
		...board,
		generated_at: page.generated_at,
		leads: [entry],
		detail: {
			...entry,
			phone: "+12025550100 x123",
			email: "office@example.test",
			notes: "Example note",
			handling_advice: null,
			correspondence_coverage: "captured_entries_only",
			history_limit: 100,
			correspondence: [],
			source_email: null,
			stage_history: [],
			correspondence_page: emptyPage,
			stage_history_page: emptyPage,
			research: {
				state: "needs_research",
				evidence: [],
				coverage: "recorded_findings_only",
				external_search_performed: false,
				next_step: "Save findings from practice website, registry and filings.",
			},
			inquiries: [],
			documents: [],
			doc_results: [],
			note_entries: [
				{
					id: noteId,
					summary: "Example note",
					occurred_at: "2026-01-01 00:00:00+00",
					author_name: "Example Joe",
				},
			],
			record_links: [],
			plans: "Example note",
		},
	});
	assert.deepEqual(
		reads.map(({ status, calls, page }) => [
			status,
			calls,
			isArguments(page.detail)
				? [page.detail.notes, page.detail.doc_results]
				: page.error,
		]),
		[
			[200, 12, ["Example note", []]],
			[200, 12, ["Example note", []]],
			[200, 12, [null, []]],
			[404, 7, "not_found"],
		],
	);
});
