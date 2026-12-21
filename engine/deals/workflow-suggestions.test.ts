import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import pg from "pg";
import { everythingAboutMarket } from "../knowledge/market.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { isArguments } from "../save-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { nextChecklistStep } from "./checklist.ts";
import { workflowSuggestions } from "./workflow-suggestions.ts";

const { db, setup, cleanup, save, request, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [
	partnerA,
	partnerB,
	lease,
	pending,
	stepped,
	suggested,
	moved,
	parked,
	closed,
	dead,
	invoiced,
	itemStep,
	openStep,
	stepProposal,
	phaseProposal,
	meeting,
	otherMeeting,
] = Array.from({ length: 17 }, (_, n) => id(n + 1));
const path = "deals/workflow-suggestions";
const job = { job: "workflow_suggestions" };
const run = (key = randomUUID()) => save(job, path, { idempotency_key: key });
const what = "RFP / LOI versions and submission";
const counters = "Live terms comparison and counters";
const evidence = "Checklist · next in Negotiating";
const asPartnerA = (statements: string) =>
	db
		.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${partnerA}', true);
		${statements}
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});

before(async () => {
	await setup();
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
		insert into party (id, kind, name) values ('${partnerA}', 'person', 'Partner A Example'), ('${partnerB}', 'person', 'Partner B Example');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		select set_config('engine.user_id', '${partnerA}', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values
			('pending', 'Prospective Client'), ('negotiation', 'Negotiating'), ('research', 'Research'),
			('site_selection', 'Site Selection'), ('closed', 'Closed'), ('dead', 'Lost');
		insert into deal (id, name, kind, owner_user_id, parking_reason) values
			('${lease}', 'Example Lease', 'lease', '${partnerA}', null),
			('${pending}', 'Example Pending', 'lease', '${partnerA}', null),
			('${stepped}', 'Example With Step', 'lease', '${partnerA}', null),
			('${suggested}', 'Example With Suggestion', 'lease', '${partnerA}', null),
			('${moved}', 'Example Phase Move', 'lease', '${partnerB}', null),
			('${parked}', 'Example Parked', 'lease', '${partnerA}', 'client_paused'),
			('${closed}', 'Example Closed', 'lease', '${partnerA}', null),
			('${dead}', 'Example Dead', 'lease', '${partnerA}', null),
			('${invoiced}', 'Example Invoiced', 'lease', '${partnerA}', null);
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${lease}', '2026-01-01T12:00:00Z', 'negotiation', null),
			('${pending}', '2026-01-01T12:00:00Z', 'pending', null),
			('${stepped}', '2026-01-01T12:00:00Z', 'negotiation', null),
			('${suggested}', '2026-01-01T12:00:00Z', 'negotiation', null),
			('${moved}', '2026-01-01T12:00:00Z', 'negotiation', null),
			('${parked}', '2026-01-01T12:00:00Z', 'negotiation', null),
			('${closed}', '2026-01-01T12:00:00Z', 'closed', null),
			('${dead}', '2026-01-01T12:00:00Z', 'dead', 'Example lost'),
			('${invoiced}', '2026-01-01T12:00:00Z', 'negotiation', null);
		insert into typical_length (deal_kind, todo, days) values ('lease', 'loi_submission', 14);
		insert into next_step (id, deal_id, what, item_title, source_ref, owner_party_id) values
			('${itemStep}', '${lease}', 'Example checklist', 'Read the plan', 'example:plan', '${partnerA}');
		insert into next_step (id, deal_id, what, owner_party_id) values
			('${openStep}', '${stepped}', 'Call the clinic', '${partnerA}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${invoiced}', '2026-01-15');
		select set_config('engine.job', 'agent', true), set_config('engine.user_id', '', true);
		insert into activity (id, kind, happened_at) values
			('${meeting}', 'meeting', '2026-01-02T15:00:00Z'),
			('${otherMeeting}', 'meeting', '2026-01-02T16:00:00Z');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what) values
			('${stepProposal}', 'next_step', '${meeting}', 'meeting', 'Example follow-up', 'agent', '${suggested}', 'Call the clinic');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, from_phase, to_phase) values
			('${phaseProposal}', 'phase_move', '${otherMeeting}', 'meeting', 'Example phase note', 'agent', '${moved}', 'research', 'site_selection');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
});
after(cleanup);

test("the workflow job batches replacement writes and skips locked and conflicting suggestions", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const [first, second, held, competing] = [id(25), id(26), id(27), id(28)];
	const [oldFirst, oldSecond, oldHeld, winner] = [
		id(29),
		id(30),
		id(31),
		id(32),
	];
	// The trigger puts a competing row in the unique index during the insert.
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Partner A Example'), ('${partnerB}', 'person', 'Partner B Example');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into deal (id, name, kind, owner_user_id) values
			('${first}', 'Example First', 'lease', '${partnerA}'),
			('${second}', 'Example Second', 'lease', '${partnerB}'),
			('${held}', 'Example Held', 'lease', '${partnerA}'),
			('${competing}', 'Example Competing', 'lease', '${partnerA}');
		insert into deal_phase_change (deal_id, happened_at, phase)
		select id, '2026-01-01T12:00:00Z', 'negotiation' from deal;
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, evidence, proposed_by_job, deal_id, what, todo_key) values
			('${oldFirst}', 'workflow_step', 'Example prior', 'workflow_suggestions', '${first}', 'Example prior', 'loi_grid'),
			('${oldSecond}', 'workflow_step', 'Example prior', 'workflow_suggestions', '${second}', 'Example prior', 'loi_grid'),
			('${oldHeld}', 'workflow_step', 'Example prior', 'workflow_suggestions', '${held}', 'Example prior', 'loi_grid');
		create function fixture_insert_competing_suggestion() returns trigger language plpgsql as $$
		begin
			insert into next.proposal (id, kind, evidence, proposed_by_job, deal_id, what, todo_key)
			values ('${winner}', new.kind, 'Example winner', new.proposed_by_job, new.deal_id, new.what, new.todo_key);
			return new;
		end $$;
		create trigger fixture_competing_suggestion before insert on proposal for each row
			when (new.deal_id = '${competing}' and new.id <> '${winner}')
			execute function fixture_insert_competing_suggestion();
		commit;`);

	const writer = new URL(fixture.connectionString);
	writer.searchParams.set("options", "-c statement_timeout=5000");
	const app = new Hono<NextSaveEnv>()
		.use(async (c, next) => {
			c.set("stamp", job);
			await next();
		})
		.route("/", workflowSuggestions);
	await fixture.db.query(
		`begin; select from proposal where id = '${oldHeld}' for update`,
	);
	const query = t.mock.method(pg.Client.prototype, "query");
	let response: Response;
	try {
		response = await app.request(
			`/${path}`,
			{
				method: "POST",
				body: JSON.stringify({ idempotency_key: randomUUID() }),
			},
			{ DATABASE_WRITER: { connectionString: writer.href } },
		);
	} finally {
		query.mock.restore();
		await fixture.db.query("rollback");
	}
	const statements = query.mock.calls.map(({ arguments: [statement] }) =>
		String(statement).trim().replaceAll('"', ""),
	);

	assert.deepEqual(
		[response.status, await response.json()],
		[200, { proposed: 2, already_proposed: 1 }],
	);
	const { rows } = await fixture.db.query({
		text: `select p.deal_id, p.status, p.todo_key, p.id = any($1::uuid[]) as original,
			coalesce(a.tier = 2 and a.recipient_id = p.ball_user_id and a.release_at is null, false) as released
		from proposal p left join attention_release_assignment a on a.source_kind = 'proposal' and a.source_id = p.id
		order by p.deal_id, p.status`,
		values: [[oldFirst, oldSecond, oldHeld, winner]],
		rowMode: "array",
	});
	assert.deepEqual(rows, [
		[first, "pending", "loi_submission", false, true],
		[first, "withdrawn", "loi_grid", true, false],
		[second, "pending", "loi_submission", false, true],
		[second, "withdrawn", "loi_grid", true, false],
		[held, "pending", "loi_grid", true, false],
		[competing, "pending", "loi_submission", true, false],
	]);
	assert.deepEqual(
		{
			withdrawals: statements.filter((sql) =>
				sql.startsWith("update proposal "),
			).length,
			inserts: statements.filter((sql) =>
				sql.startsWith("insert into proposal "),
			).length,
		},
		{ withdrawals: 1, inserts: 1 },
	);
});

test("the next checklist step skips a finished to-do and a critical date", () => {
	assert.deepEqual(
		nextChecklistStep(
			[
				{
					id: "negotiation",
					label: "Negotiating",
					items: [
						{
							id: "loi_submission",
							label: what,
							status: "complete",
						},
						{ id: "critical-date:1", label: "LOI expiry", status: "due" },
						{
							id: "loi_grid",
							label: "Live terms comparison and counters",
							status: "not_recorded",
						},
					],
				},
			],
			"negotiation",
		),
		{
			todo: "loi_grid",
			label: "Live terms comparison and counters",
			phaseLabel: "Negotiating",
		},
	);
	assert.equal(
		nextChecklistStep(
			[{ id: "pending", label: "Prospective Client", items: [] }],
			"pending",
		),
		null,
	);
	assert.equal(nextChecklistStep([], null), null);
});

test("an open deal with no step gets one checklist suggestion, and a rerun adds nothing", async () => {
	const [wrong] = await save({ job: "nightly_checklist" }, path, {
		idempotency_key: randomUUID(),
	});
	assert.equal(wrong, 403);
	const keys = [randomUUID(), randomUUID()];
	const replies = await Promise.all(keys.map(run));
	for (const [status] of replies) assert.equal(status, 200);
	assert.deepEqual(
		replies
			.map(([, body]) => body)
			.sort((a, b) => Number(b.proposed) - Number(a.proposed)),
		[
			{ proposed: 2, already_proposed: 0 },
			{ proposed: 0, already_proposed: 2 },
		],
	);
	const { rows } = await db.query<{
		name: string;
		what: string;
		evidence: string;
		owner_party_id: string | null;
		dated: boolean;
	}>(
		`select d.name, p.what, p.evidence, p.owner_party_id,
			p.due_on = ((p.created_at at time zone 'America/Chicago')::date + 14) as dated
		from proposal p join deal d on d.id = p.deal_id
		where p.kind = 'workflow_step' and p.status = 'pending'
		order by d.name`,
	);
	assert.deepEqual(rows, [
		{
			name: "Example Lease",
			what,
			evidence,
			owner_party_id: null,
			dated: true,
		},
		{
			name: "Example Phase Move",
			what,
			evidence,
			owner_party_id: null,
			dated: true,
		},
	]);
	const key = keys[replies.findIndex(([, body]) => body.proposed === 2)];
	assert.ok(key);
	assert.deepEqual(await run(key), [
		200,
		{ replayed: true, proposed: 2, already_proposed: 0 },
	]);
	assert.deepEqual(await run(), [200, { proposed: 0, already_proposed: 2 }]);
});

test("the deal read shows the suggestion and Home does not", async () => {
	const {
		rows: [row],
	} = await db.query<{ id: string; due_on: string }>(
		`select id, due_on::text from proposal where deal_id = $1 and kind = 'workflow_step'`,
		[lease],
	);
	assert.ok(row);
	const response = await request(
		{ user: "partner_a" },
		`deals/${lease}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const page: unknown = await response.json();
	assert.ok(isArguments(page));
	assert.deepEqual(page.workflow_suggestions, [
		{
			proposal_id: row.id,
			what,
			evidence,
			due_on: row.due_on,
			ball_user_id: partnerA,
			ball_display_name: "Partner A Example",
			routing_revision: "0",
		},
	]);
	const home = await request(
		{ user: "partner_a" },
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(home.status, 200);
	assert.equal(JSON.stringify(await home.json()).includes(row.id), false);
});

test("Accept saves the clicking partner's step, and a decided to-do is never proposed again", async () => {
	const proposalId = async (deal: string | undefined) => {
		assert.ok(deal);
		const { rows } = await db.query<{ id: string }>(
			`select id from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'`,
			[deal],
		);
		return rows[0]?.id;
	};
	const pendingWhat = async (deal: string | undefined) =>
		(
			await db.query<{ what: string }>(
				`select what from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'`,
				[deal],
			)
		).rows[0]?.what;
	const dismissed = await proposalId(moved);
	assert.ok(dismissed);
	assert.equal(
		(
			await save({ user: "partner_b" }, `proposals/${dismissed}/decision`, {
				idempotency_key: randomUUID(),
				decision: "dismiss",
			})
		)[0],
		200,
	);
	assert.deepEqual(await run(), [200, { proposed: 1, already_proposed: 1 }]);
	const again = await proposalId(moved);
	assert.ok(again);
	assert.equal(await pendingWhat(moved), counters);
	const [accepted, answer] = await save(
		{ user: "partner_b" },
		`proposals/${again}/decision`,
		{ idempotency_key: randomUUID(), decision: "accept" },
	);
	assert.equal(accepted, 200);
	assert.deepEqual(answer.created, { next_step_id: again });
	const {
		rows: [step],
	} = await db.query<{ owner: string; what: string; due_on: string }>(
		`select u.slug as owner, s.what, s.due_on::text
		from next_step s join app_user u on u.id = s.owner_party_id where s.id = $1`,
		[again],
	);
	assert.deepEqual(step, {
		owner: "partner_b",
		what: counters,
		due_on: (
			await db.query<{ due_on: string }>(
				"select due_on::text from proposal where id = $1",
				[again],
			)
		).rows[0]?.due_on,
	});
	const edited = await proposalId(lease);
	assert.ok(edited);
	const [editStatus, edit] = await save(
		{ user: "partner_a" },
		`proposals/${edited}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "accept",
			edits: {
				what: "Send the RFP",
				due_on: "2030-04-01",
				owner_party_id: partnerB,
			},
		},
	);
	assert.equal(editStatus, 200);
	assert.deepEqual(edit.created, { next_step_id: edited });
	const {
		rows: [owned],
	} = await db.query<{ owner: string; what: string; due_on: string }>(
		`select u.slug as owner, s.what, s.due_on::text
		from next_step s join app_user u on u.id = s.owner_party_id where s.id = $1`,
		[edited],
	);
	assert.deepEqual(owned, {
		owner: "partner_b",
		what: "Send the RFP",
		due_on: "2030-04-01",
	});
	assert.deepEqual(await run(), [200, { proposed: 0, already_proposed: 0 }]);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
		update next_step set resolution = 'done', done_at = now() where id = '${edited}';
		commit;`);
	assert.deepEqual(await run(), [200, { proposed: 1, already_proposed: 0 }]);
	assert.equal(await pendingWhat(lease), counters);
});

test("the keyed writer preserves old pending proposals and uses stable keys for new decisions", async () => {
	const oldPendingDeal = id(18);
	const keyedDeal = id(19);
	const legacyDecisionDeal = id(20);
	const unworkedDeal = id(21);
	const oldPending = id(22);
	const keyedDecision = id(23);
	const oldDecision = id(24);
	await db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	try {
		await db.query(`begin;
			set local engine.job = 'old_system';
			set local engine.user_id = '';
			insert into deal (id, name, kind, owner_user_id) values
				('${oldPendingDeal}', 'Example Old Pending', 'lease', '${partnerA}'),
				('${keyedDeal}', 'Example Renamed To-do', 'lease', '${partnerA}'),
				('${legacyDecisionDeal}', 'Example Old Decision', 'lease', '${partnerA}'),
				('${unworkedDeal}', 'Example New Work', 'lease', '${partnerA}');
			insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-01-01T12:00:00Z', 'negotiation'
			from deal where id in ('${oldPendingDeal}', '${keyedDeal}', '${legacyDecisionDeal}', '${unworkedDeal}');
			set local engine.job = 'workflow_suggestions';
			insert into proposal (id, kind, evidence, proposed_by_job, deal_id, what, todo_key) values
				('${oldPending}', 'workflow_step', 'Example old pending', 'workflow_suggestions',
					'${oldPendingDeal}', 'Example old wording', null),
				('${keyedDecision}', 'workflow_step', 'Example renamed to-do', 'workflow_suggestions',
					'${keyedDeal}', 'Example previous wording', 'loi_submission'),
				('${oldDecision}', 'workflow_step', 'Example old decision', 'workflow_suggestions',
					'${legacyDecisionDeal}', '${what}', null);
			set local engine.job = '';
			set local engine.user_id = '${partnerA}';
			update proposal set status = 'dismissed' where id in ('${keyedDecision}', '${oldDecision}');
			commit;`);
		assert.equal((await run())[0], 200);
		const { rows } = await db.query(
			`select deal_id, status, what, todo_key from proposal
			where deal_id = any($1::uuid[]) order by deal_id, status`,
			[[oldPendingDeal, keyedDeal, legacyDecisionDeal, unworkedDeal]],
		);
		assert.deepEqual(rows, [
			{
				deal_id: oldPendingDeal,
				status: "pending",
				what: "Example old wording",
				todo_key: null,
			},
			{
				deal_id: keyedDeal,
				status: "dismissed",
				what: "Example previous wording",
				todo_key: "loi_submission",
			},
			{
				deal_id: keyedDeal,
				status: "pending",
				what: counters,
				todo_key: "loi_grid",
			},
			{
				deal_id: legacyDecisionDeal,
				status: "dismissed",
				what,
				todo_key: null,
			},
			{
				deal_id: legacyDecisionDeal,
				status: "pending",
				what: counters,
				todo_key: "loi_grid",
			},
			{
				deal_id: unworkedDeal,
				status: "pending",
				what,
				todo_key: "loi_submission",
			},
		]);
	} finally {
		await db.query(`begin;
			set local engine.job = 'old_system';
			set local engine.user_id = '';
			delete from proposal where id in ('${oldPending}', '${oldDecision}');
			alter table proposal add constraint workflow_proposal_requires_key
				check (kind <> 'workflow_step' or todo_key is not null);
			commit;`);
	}
});

test("the workflow job saves one sourced draft for partner approval", async () => {
	const market = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into market (id, name) values ('${market}', 'Example Draft Metro');
		insert into market_county (market_id, county_fips) values ('${market}', '01001');
		commit;
	`);
	const path = "deals/workflow-suggestions/knowledge-drafts";
	const title = "Example asking rent for review";
	const draft = {
		idempotency_key: randomUUID(),
		kind: "market_observation",
		revision: {
			title,
			measure: "asking_rent",
			unit: "usd_per_square_foot_per_year",
			amount: 27,
		},
		sources: [
			{ locator: "Example survey for review", observed_on: "2000-01-01" },
		],
		scopes: [{ market_id: market }],
		topics: ["deal_workflow"],
	};

	const partnerOnly = new Hono<NextSaveEnv>();
	partnerOnly.use(async (c, next) => {
		c.set("stamp", { user: "partner_a" });
		await next();
	});
	partnerOnly.route("/", workflowSuggestions);
	assert.equal(
		(
			await partnerOnly.request(`/${path}`, {
				method: "POST",
				body: JSON.stringify(draft),
			})
		).status,
		403,
	);
	assert.equal((await save({ job: "nightly_checklist" }, path, draft))[0], 403);
	for (const invalid of [
		{ ...draft, idempotency_key: undefined },
		{ ...draft, kind: "workflow" },
		{ ...draft, sources: [] },
		{ ...draft, revision: { ...draft.revision, status: "approved" } },
	]) {
		assert.equal((await save(job, path, invalid))[0], 400);
	}
	assert.equal(
		(await save(job, path, { ...draft, topics: ["example_missing_topic"] }))[0],
		422,
	);
	const [status, saved] = await save(job, path, draft);
	assert.equal(status, 201, JSON.stringify(saved));
	assert.equal(saved.version, 1);
	assert.equal(typeof saved.item_id, "string");
	assert.deepEqual(await save(job, path, draft), [
		201,
		{ replayed: true, ...saved },
	]);
	assert.deepEqual(
		(
			await save(job, path, {
				...draft,
				revision: { ...draft.revision, amount: 29 },
			})
		).slice(0, 1),
		[409],
	);

	const observationRead = () =>
		nextPartnerRead(readerUrl, "partner_a", (tx) =>
			everythingAboutMarket(tx, { market_id: market }),
		);
	assert.deepEqual((await observationRead())?.observations, []);
	const { rows } = await db.query(
		`select item_id, version, status, changed_by_job from knowledge_revision where title = $1`,
		[title],
	);
	assert.deepEqual(rows, [
		{ ...saved, status: "draft", changed_by_job: "workflow_knowledge_draft" },
	]);

	await db.query("select set_config('engine.user_id', $1, false)", [partnerA]);
	const decide = (from: string, to: string) =>
		db.query(
			`select decide_knowledge_revision($1, 1, $2, $3,
			case when $3 = 'approved' then date '2000-01-01' end,
			case when $3 = 'approved' then date '2000-01-01' end)`,
			[saved.item_id, from, to],
		);
	await decide("draft", "proposed");
	assert.deepEqual((await observationRead())?.observations, []);
	await decide("proposed", "approved");
	assert.partialDeepStrictEqual((await observationRead())?.observations, [
		{
			item_id: saved.item_id,
			version: 1,
			title,
			amount: "27",
		},
	]);
});

test("a keyed suggestion that becomes ineligible leaves pending reads and is retained as withdrawn", async () => {
	const deal = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [partnerA]);
		await db.query(
			"insert into deal (id, name, kind, owner_user_id) values ($1, 'Example Withdrawal', 'lease', $2)",
			[deal, partnerA],
		);
		await db.query(
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2026-01-01T12:00:00Z', 'negotiation')",
			[deal],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const pending = () =>
		db.query<{ id: string; todo_key: string; what: string }>(
			"select id, todo_key, what from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'",
			[deal],
		);
	const suggestions = async () => {
		const response = await request(
			{ user: "partner_a" },
			`deals/${deal}`,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200);
		const page: unknown = await response.json();
		assert.ok(isArguments(page));
		return page.workflow_suggestions;
	};
	const park = async (reason: string | null) => {
		await db.query("begin");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [
				partnerA,
			]);
			await db.query("update deal set parking_reason = $2 where id = $1", [
				deal,
				reason,
			]);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};

	assert.equal((await run())[0], 200);
	const [original] = (await pending()).rows;
	assert.ok(original);
	assert.equal(original.todo_key, "loi_submission");
	assert.match(JSON.stringify(await suggestions()), new RegExp(original.id));
	await park("client_paused");

	assert.deepEqual(await suggestions(), []);
	const [stale] = await save(
		{ user: "partner_a" },
		`proposals/${original.id}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "accept",
		},
	);
	assert.equal(stale, 409);
	assert.equal((await run())[0], 200);
	assert.deepEqual((await pending()).rows, []);
	assert.deepEqual(await suggestions(), []);
	const { rows } = await db.query(
		`select status, what, withdrawn_reason, decided_at >= created_at as timed,
			decided_by_user_id from proposal where id = $1`,
		[original.id],
	);
	assert.deepEqual(rows, [
		{
			status: "withdrawn",
			what: original.what,
			withdrawn_reason: "To-do is no longer eligible for this deal",
			timed: true,
			decided_by_user_id: null,
		},
	]);
	assert.equal(
		(await db.query("select from next_step where id = $1", [original.id]))
			.rowCount,
		0,
	);
	assert.equal(
		(
			await db.query(
				`select from change where table_name = 'proposal' and record = jsonb_build_object('id', $1::uuid)
			and new_value ->> 'status' = 'withdrawn' and changed_by_job = 'workflow_suggestions'`,
				[original.id],
			)
		).rowCount,
		1,
	);

	await park(null);
	assert.equal((await run())[0], 200);
	const [replacement] = (await pending()).rows;
	assert.ok(replacement);
	assert.notEqual(replacement.id, original.id);
	assert.equal(replacement.todo_key, original.todo_key);
});

test("a newer executed lease withdraws only its finished suggestion and names the proof", async () => {
	const [signed, unsigned, advanced, client, property, file, leaseId] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await asPartnerA(`
		insert into phase (slug, label) values ('closing', 'Closing'), ('legal', 'Legal') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${signed}', 'Example Signed Lease', 'lease', '${partnerA}'),
			('${unsigned}', 'Example Unsigned Lease', 'lease', '${partnerA}'),
			('${advanced}', 'Example Advanced Lease', 'lease', '${partnerA}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${signed}', '2026-01-01T12:00:00Z', 'closing'),
			('${unsigned}', '2026-01-01T12:00:00Z', 'closing'),
			('${advanced}', '2026-01-01T12:00:00Z', 'negotiation');`);
	const suggestion = async (deal: string) =>
		(
			await db.query<{ id: string; todo_key: string }>(
				"select id, todo_key from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'",
				[deal],
			)
		).rows;
	assert.equal((await run())[0], 200);
	const [obsolete] = await suggestion(signed);
	const [untouched] = await suggestion(unsigned);
	const [overtaken] = await suggestion(advanced);
	assert.equal(obsolete?.todo_key, "executed_lease");
	assert.equal(untouched?.todo_key, "executed_lease");

	await asPartnerA(`
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Signed Clinic', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal_party (deal_id, party_id, role) values ('${signed}', '${client}', 'client');
		insert into property (id, address) values ('${property}', '200 Example Way');
		insert into deal_property (deal_id, property_id) values ('${signed}', '${property}');
		insert into document (id, name, r2_key) values ('${file}', 'Example executed lease', 'example-signed-lease');
		insert into lease (id, party_id, property_id, deal_id) values ('${leaseId}', '${client}', '${property}', '${signed}');
		insert into lease_version (lease_id, version, document_id, executed_on, expiration_on) values
			('${leaseId}', 1, '${file}', '2026-02-15', '2036-02-15');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${advanced}', '2026-02-01T12:00:00Z', 'legal');`);
	assert.equal((await run())[0], 200);

	const withdrawal = async (proposal: string | undefined) =>
		(
			await db.query(
				"select status, withdrawn_reason from proposal where id = $1",
				[proposal],
			)
		).rows;
	assert.deepEqual(await withdrawal(obsolete?.id), [
		{
			status: "withdrawn",
			withdrawn_reason:
				"Executed lease / amendment is done: Example executed lease",
		},
	]);
	assert.deepEqual(await withdrawal(overtaken?.id), [
		{ status: "withdrawn", withdrawn_reason: "Deal moved to Legal" },
	]);
	await assert.rejects(
		db.query(`begin; set local role engine;
			set local engine.job = 'workflow_suggestions'; set local engine.user_id = '';
			update proposal set withdrawn_reason = 'Example rewrite' where id = '${obsolete?.id}';
			commit;`),
		{ constraint: "proposal_withdrawal_actor" },
	);
	await db.query("rollback");
	assert.notEqual((await suggestion(signed))[0]?.todo_key, "executed_lease");
	assert.deepEqual(await suggestion(unsigned), [untouched]);
	const { rows: commitments } = await db.query(
		"select status from next_step where id = $1",
		[openStep],
	);
	assert.deepEqual(commitments, [{ status: "open" }]);
});

test("the withdrawal reason migration lets only the job name a reason, once, and can run twice", async (t) => {
	const old = copyTest();
	await old.setup();
	t.after(old.cleanup);
	const [owner, deal] = [randomUUID(), randomUUID()];
	await old.db.query(`revoke update (withdrawn_reason) on proposal from engine;
		create or replace trigger withdraw_workflow_suggestion before insert or update of status on proposal
			for each row when (new.status = 'withdrawn') execute function withdraw_workflow_suggestion();
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Partner A Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true);
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Migrated Deal', 'lease', '${owner}');
		set local engine.job = 'workflow_suggestions';
		insert into proposal (kind, evidence, proposed_by_job, deal_id, what, todo_key)
			values ('workflow_step', 'Checklist · next in Closing', 'workflow_suggestions', '${deal}',
				'Executed lease / amendment', 'executed_lease');
		commit;`);
	const migration = await readSchema("add-workflow-withdrawal-reasons.sql");
	await old.db.query(migration);
	await old.db.query(migration);
	const asJob = (change: string) =>
		old.db.query(`begin; set local role engine;
			set local engine.job = 'workflow_suggestions'; set local engine.user_id = '';
			update proposal set ${change} where deal_id = '${deal}';
			commit;`);
	await asJob(
		"status = 'withdrawn', withdrawn_reason = 'Executed lease / amendment is done: Example lease'",
	);
	await assert.rejects(asJob("withdrawn_reason = 'Example rewrite'"), {
		constraint: "proposal_withdrawal_actor",
	});
	await old.db.query("rollback");
	const { rows } = await old.db.query(
		`select p.withdrawn_reason, f.proconfig from proposal p,
			pg_proc f where f.oid = 'withdraw_workflow_suggestion()'::regprocedure and p.deal_id = $1`,
		[deal],
	);
	assert.deepEqual(rows, [
		{
			withdrawn_reason: "Executed lease / amendment is done: Example lease",
			proconfig: ["search_path=pg_catalog, next, pg_temp"],
		},
	]);
});

test("re-evaluation keeps a snoozed commitment's return date while withdrawing the suggestion it replaced", async () => {
	const [deal, step] = [randomUUID(), randomUUID()];
	await asPartnerA(`
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Snoozed Deal', 'lease', '${partnerA}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');`);
	assert.equal((await run())[0], 200);
	const {
		rows: [suggested],
	} = await db.query<{ id: string }>(
		"select id from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'",
		[deal],
	);
	assert.ok(suggested);
	await asPartnerA(`
		insert into next_step (id, deal_id, what, owner_party_id, due_on, hold_until) values
			('${step}', '${deal}', 'Send the LOI draft', '${partnerA}', '2030-01-10', '2030-01-03');
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until) values
			('${partnerA}', '${step}', 'snoozed', '2030-01-05T15:00:00Z');`);
	const held = async () =>
		(
			await db.query(
				`select s.status, s.due_on::text, s.hold_until::text, m.snoozed_until
				from next_step s join home_mark m on m.next_step_id = s.id where s.id = $1`,
				[step],
			)
		).rows;
	const before = await held();
	assert.equal((await run())[0], 200);
	assert.equal((await run())[0], 200);
	assert.deepEqual(await held(), before);
	assert.deepEqual(
		(
			await db.query(
				"select status, withdrawn_reason from proposal where id = $1",
				[suggested.id],
			)
		).rows,
		[
			{
				status: "withdrawn",
				withdrawn_reason: "To-do is no longer eligible for this deal",
			},
		],
	);
});
