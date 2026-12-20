import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { checklistOf, checklistType } from "../deals/checklist.ts";
import { approveOnSharedMail, copyTest, readSchema } from "../test-copy.ts";
import { blockedBy } from "../test-lock.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const JOE = "15190000-0000-4000-8000-000000000001";
const DELL = "15190000-0000-4000-8000-000000000002";
const MISSING = "15190000-0000-4000-8000-000000000003";
const CHECKED = "date '2000-01-01'";
const TOMORROW = `${CHECKED} + 1`;
const AFTER = `${CHECKED} + 2`;

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Example Partner One'), ('${DELL}', 'person', 'Example Partner Two');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		commit;
	`);
	await seedWorkflows();
	await seedDeals();
});
after(cleanup);

async function as(
	user: string,
	role: "engine" | "engine_reader",
	job: string | null = null,
) {
	const actor = new pg.Client({
		connectionString,
		options: "-c search_path=next,pg_temp",
	});
	await actor.connect();
	await actor.query(`set role ${role}`);
	await actor.query(
		"select set_config('engine.user_id', $1, false), set_config('engine.job', $2, false)",
		[user, job ?? ""],
	);
	return actor;
}

async function asPartner(run: (actor: pg.Client) => Promise<void>) {
	const actor = await as(JOE, "engine");
	try {
		await run(actor);
	} finally {
		await actor.end();
	}
}

async function createItem(
	actor: pg.Client,
	kind: string,
	owner: string | null = null,
) {
	const { rows } = await actor.query<{ id: string }>(
		"insert into knowledge_item (kind, private_to_user_id) values ($1, $2) returning id",
		[kind, owner],
	);
	assert.ok(rows[0]);
	return rows[0].id;
}

async function draft(
	actor: pg.Client,
	{
		item,
		version,
		title,
		locator = "Example source",
		topic = true,
	}: {
		item: string;
		version: number;
		title: string;
		locator?: string;
		topic?: boolean;
	},
) {
	const { rows } = await actor.query<{ version: number }>(
		"insert into knowledge_revision (item_id, title, notes) values ($1, $2, 'Example notes') returning version",
		[item, title],
	);
	assert.equal(rows[0]?.version, version);
	await actor.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, $2, $3)",
		[item, version, locator],
	);
	if (topic)
		await actor.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'deal_follow_up')",
			[item, version],
		);
}

function decide(
	actor: pg.Client,
	item: string,
	version: number,
	expected: string,
	result: string,
	day = "null",
) {
	return actor.query(
		`select * from decide_knowledge_revision($1, $2, $3, $4, ${day},
			case when $4 in ('approved', 'retired') then ${CHECKED} end)`,
		[item, version, expected, result],
	);
}

async function current(actor: pg.Client, item: string, day = CHECKED) {
	const { rows } = await actor.query(
		`select version, title, approved_by_user_id from current_knowledge_revision($1, ${day})`,
		[item],
	);
	return rows;
}

test("workflow suggestions can draft shared knowledge for partner review only", async () => {
	const draftKnowledge = (actor: pg.Client, kind = "procedure") =>
		actor.query<{ item_id: string; version: number }>(
			"select * from draft_workflow_knowledge($1, $2, $3, '[]', array['deal_follow_up'])",
			[
				kind,
				{
					title: "Example suggestion",
					notes: "Example draft notes",
					status: "approved",
					private_to_user_id: JOE,
				},
				JSON.stringify([{ locator: "Example shared source" }]),
			],
		);
	for (const [role, job] of [
		["engine", null],
		["engine", "old_system"],
		["engine", "workflow_knowledge_draft"],
		["engine_reader", "workflow_suggestions"],
	] as const) {
		const actor = await as(JOE, role, job);
		try {
			await assert.rejects(draftKnowledge(actor), { code: "42501" });
		} finally {
			await actor.end();
		}
	}
	const actor = await as("", "engine", "workflow_suggestions");
	try {
		const {
			rows: [draft],
		} = await draftKnowledge(actor);
		assert.ok(draft);
		assert.equal(draft.version, 1);
		const item = draft.item_id;
		assert.equal(
			(await actor.query("select current_setting('engine.job') as job")).rows[0]
				?.job,
			"workflow_suggestions",
		);
		await assert.rejects(draftKnowledge(actor, "workflow"), { code: "42501" });
		await assert.rejects(createItem(actor, "procedure", JOE), {
			code: "42501",
		});
		await assert.rejects(decide(actor, item, 1, "draft", "proposed"), {
			code: "P0002",
		});
		assert.equal(
			(
				await actor.query(
					"update knowledge_revision set status = 'approved' where item_id = $1",
					[item],
				)
			).rowCount,
			0,
		);
		await asPartner(async (partner) => {
			const { rows: review } = await partner.query(
				`select status, private_to_user_id, r.changed_by_job, locator, topic
				from knowledge_item i join knowledge_revision r on r.item_id = i.id
				join knowledge_source using (item_id, version)
				join knowledge_revision_topic using (item_id, version) where i.id = $1`,
				[item],
			);
			assert.deepEqual(review, [
				{
					status: "draft",
					private_to_user_id: null,
					changed_by_job: "workflow_knowledge_draft",
					locator: "Example shared source",
					topic: "deal_follow_up",
				},
			]);
			assert.deepEqual(await current(partner, item), []);
			await decide(partner, item, 1, "draft", "proposed");
			await assert.rejects(
				decide(actor, item, 1, "proposed", "approved", CHECKED),
				{
					code: "P0002",
				},
			);
			await decide(partner, item, 1, "proposed", "approved", CHECKED);
			assert.deepEqual(await current(partner, item), [
				{ version: 1, title: "Example suggestion", approved_by_user_id: JOE },
			]);
		});
	} finally {
		await actor.end();
	}
});

test("an exact partner decision seals a sourced revision and takes effect on the Central day", () =>
	asPartner(async (actor) => {
		const item = await createItem(actor, "doctrine");
		await draft(actor, { item, version: 1, title: "Example first" });
		await decide(actor, item, 1, "draft", "proposed");
		await decide(actor, item, 1, "proposed", "approved", CHECKED);
		await draft(actor, { item, version: 2, title: "Example second" });
		const first = [
			{ version: 1, title: "Example first", approved_by_user_id: JOE },
		];
		assert.deepEqual(await current(actor, item), first);
		await decide(actor, item, 2, "draft", "proposed");
		for (const edit of [
			"update knowledge_source set locator = 'Replaced' where item_id = $1 and version = 2",
			"delete from knowledge_revision_topic where item_id = $1 and version = 2",
			"insert into knowledge_source (item_id, version, locator) values ($1, 2, 'New source')",
		])
			await assert.rejects(actor.query(edit, [item]), { code: "P0002" });
		await assert.rejects(
			actor.query(
				"update knowledge_revision set title = 'Replaced' where item_id = $1 and version = 2",
				[item],
			),
			{ code: "23514" },
		);

		const teammate = await as(DELL, "engine");
		try {
			const outcomes = await Promise.allSettled([
				decide(actor, item, 2, "proposed", "approved", TOMORROW),
				decide(teammate, item, 2, "proposed", "approved", TOMORROW),
			]);
			assert.equal(
				outcomes.filter((outcome) => outcome.status === "fulfilled").length,
				1,
			);
			const winner = outcomes[0]?.status === "fulfilled" ? JOE : DELL;
			assert.deepEqual(await current(actor, item), first);
			const second = [
				{ version: 2, title: "Example second", approved_by_user_id: winner },
			];
			assert.deepEqual(await current(actor, item, TOMORROW), second);
			await draft(actor, { item, version: 3, title: "Example retirement" });
			await decide(actor, item, 3, "draft", "proposed");
			await assert.rejects(
				decide(actor, item, 3, "proposed", "retired", CHECKED),
				{ code: "23514" },
			);
			await decide(actor, item, 3, "proposed", "retired", AFTER);
			assert.deepEqual(await current(actor, item, TOMORROW), second);
			assert.deepEqual(await current(actor, item, AFTER), []);
		} finally {
			await teammate.end();
		}
	}));

test("missing topic or checked source, lesson approval, and job-as-partner decisions fail", () =>
	asPartner(async (actor) => {
		const incomplete = await createItem(actor, "doctrine");
		await draft(actor, {
			item: incomplete,
			version: 1,
			title: "Example without a topic",
			topic: false,
		});
		await decide(actor, incomplete, 1, "draft", "proposed");
		await assert.rejects(
			actor.query(
				`update knowledge_revision set status = 'approved', effective_on = ${CHECKED},
				last_checked_on = ${CHECKED} where item_id = $1`,
				[incomplete],
			),
			{ code: "23514", message: "Knowledge revision needs a topic" },
		);
		await assert.rejects(
			decide(actor, incomplete, 1, "proposed", "approved", CHECKED),
			{ code: "23514" },
		);
		assert.deepEqual(await current(actor, incomplete), []);

		const item = await createItem(actor, "doctrine");
		await draft(actor, { item, version: 1, title: "Example future source" });
		await actor.query(
			`update knowledge_source set observed_on = ${TOMORROW} where item_id = $1`,
			[item],
		);
		await decide(actor, item, 1, "draft", "proposed");
		await assert.rejects(
			decide(actor, item, 1, "proposed", "approved", CHECKED),
			{
				code: "23514",
				message: "Knowledge revision needs a source checked by approval",
			},
		);
		const job = await as(JOE, "engine", "workflow_suggestions");
		try {
			await assert.rejects(
				decide(job, item, 1, "proposed", "approved", CHECKED),
				{ code: "P0002" },
			);
			assert.equal(
				(
					await job.query(
						"update knowledge_revision set status = 'approved' where item_id = $1",
						[item],
					)
				).rowCount,
				0,
			);
			await assert.rejects(createItem(job, "doctrine"), { code: "42501" });
		} finally {
			await job.end();
		}

		const lesson = await createItem(actor, "lesson");
		await draft(actor, { item: lesson, version: 1, title: "Example lesson" });
		await assert.rejects(
			decide(actor, lesson, 1, "draft", "approved", CHECKED),
			{ code: "23514" },
		);
		await assert.rejects(
			actor.query(
				"update knowledge_revision set status = 'proposed' where item_id = $1",
				[lesson],
			),
			{ code: "23514" },
		);
		await decide(actor, lesson, 1, "draft", "reference");
		assert.deepEqual(await current(actor, lesson), []);
	}));

test("private revisions and their children are visible only to their owner", () =>
	asPartner(async (actor) => {
		const teammate = await as(DELL, "engine");
		const teammateReader = await as(DELL, "engine_reader");
		const job = await as(JOE, "engine", "workflow_suggestions");
		try {
			const joeItem = await createItem(actor, "doctrine", JOE);
			const dellItem = await createItem(teammate, "doctrine", DELL);
			const shared = await createItem(actor, "doctrine");
			for (const [user, item, title] of [
				[actor, joeItem, "Example private one"],
				[teammate, dellItem, "Example private two"],
				[actor, shared, "Example shared"],
			] as const) {
				await draft(user, {
					item,
					version: 1,
					title,
					locator: `${title} source`,
				});
				await user.query(
					"insert into knowledge_scope (item_id, version, practice_type) values ($1, 1, 'dental')",
					[item],
				);
				await decide(user, item, 1, "draft", "proposed");
				await decide(user, item, 1, "proposed", "approved", CHECKED);
			}
			for (const [viewer, visible] of [
				[actor, ["Example private one", "Example shared"]],
				[teammate, ["Example private two", "Example shared"]],
				[teammateReader, ["Example private two", "Example shared"]],
				[job, []],
			] as const) {
				const { rows } = await viewer.query<{ title: string }>(
					"select title from knowledge_revision where item_id = any($1::uuid[]) order by title",
					[[joeItem, dellItem, shared]],
				);
				assert.deepEqual(
					rows.map(({ title }) => title),
					visible,
				);
			}
			for (const id of [joeItem, MISSING]) {
				for (const viewer of [teammate, teammateReader, job]) {
					assert.deepEqual(await current(viewer, id), []);
					for (const table of [
						"knowledge_revision_topic",
						"knowledge_source",
						"knowledge_scope",
					])
						assert.deepEqual(
							(
								await viewer.query(
									`select * from ${table} where item_id = $1`,
									[id],
								)
							).rows,
							[],
						);
				}
				await assert.rejects(
					teammate.query(
						"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example attempted lookup')",
						[id],
					),
					{ code: "P0002", message: "Knowledge draft unavailable" },
				);
				await assert.rejects(decide(teammate, id, 1, "proposed", "declined"), {
					code: "P0002",
				});
			}

			for (const reader of [actor, teammate, job]) {
				const raw = await reader.query(
					"select from change where table_name like 'knowledge_%'",
				);
				assert.equal(raw.rowCount, 0);
			}
			const projected = await teammateReader.query(
				"select from next_partner.change where table_name like 'knowledge_%'",
			);
			assert.equal(projected.rowCount, 0);
			await db.query(
				"insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_item_id) values ($1, 'example', 'example', $2, $3)",
				[joeItem, { item: joeItem, title: "Example private one" }, joeItem],
			);
			for (const viewer of [actor, teammate, teammateReader, job]) {
				const receipt = await viewer.query(
					"select answer from save_receipt where idempotency_key = $1",
					[joeItem],
				);
				assert.equal(receipt.rowCount, 0);
			}
		} finally {
			await Promise.all([teammate.end(), teammateReader.end(), job.end()]);
		}
	}));

async function seedWorkflows() {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit');
		insert into deal_reason (slug, label) values ('renewal', 'Renewal');
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established');
		select seed_knowledge_workflows();
		select seed_knowledge_workflows();
		commit;
	`);
}

function legacySteps(type: string | null) {
	return checklistOf({
		deal: { id: "", owner: null, type, invoiced_on: null },
		lease: null,
		criticalDates: [],
		templateCurrent: true,
		commissions: [],
		requests: [],
		today: "2026-01-01",
	}).phases.flatMap(({ id: phase, items }) =>
		items.map(({ id: todo_key, label }) => ({ phase, todo_key, label })),
	);
}

type Placement = ReturnType<typeof legacySteps>[number];
const placements = async (actor: pg.Client, deal: string) =>
	(
		await actor.query<Placement>(
			"select phase, todo_key, label from workflow_steps_for_deal($1)",
			[deal],
		)
	).rows;
const id = (n: number) =>
	`15190000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function seedDeals() {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values
			('${id(10)}', 'company', 'Example client one', 'referral'),
			('${id(11)}', 'company', 'Example client two', 'referral'),
			('${id(12)}', 'company', 'Example client three', 'referral'),
			('${id(13)}', 'company', 'Example vendor', 'referral');
		insert into party_role (party_id, role, practice_stage) values
			('${id(10)}', 'client', 'starting'),
			('${id(11)}', 'client', 'starting'),
			('${id(12)}', 'client', 'established'),
			('${id(13)}', 'vendor', null);
		insert into client_vertical (party_id, vertical) values
			('${id(10)}', 'Dental'), ('${id(12)}', 'Dental');
		insert into vendor_vertical (party_id, vertical) values
			('${id(13)}', 'Example dental label'), ('${id(13)}', 'Example unmatched label');
		insert into property (id, address) values ('${id(15)}', '100 Example Way');
		insert into lease (id, property_id, party_id) values ('${id(16)}', '${id(15)}', '${id(10)}');
		insert into deal (id, name, kind, reason, renews_lease_id, owner_user_id) values
			('${id(20)}', 'Example standard lease', 'lease', null, null, '${JOE}'),
			('${id(21)}', 'Example standard purchase', 'purchase', null, null, '${JOE}'),
			('${id(22)}', 'Example recorded renewal', 'lease', 'renewal', '${id(16)}', '${JOE}'),
			('${id(23)}', 'Example imported renewal', 'lease', null, null, '${JOE}'),
			('${id(24)}', 'Example fallback', 'build_to_suit', null, null, '${JOE}'),
			('${id(25)}', 'Example second client lease', 'lease', null, null, '${JOE}'),
			('${id(26)}', 'Example third client lease', 'lease', null, null, '${JOE}');
		insert into imported_deal_board (deal_id, renewal_lease_unrecorded) values ('${id(23)}', true);
		insert into deal_party (deal_id, party_id, role) values
			('${id(20)}', '${id(10)}', 'client'),
			('${id(25)}', '${id(11)}', 'client'),
			('${id(26)}', '${id(12)}', 'client');
		commit;
	`);
}

async function copyWorkflowDraft(
	actor: pg.Client,
	workflow: string,
	version: number,
) {
	await draft(actor, {
		item: workflow,
		version,
		title: "Example revised workflow",
	});
	await actor.query(
		`
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select workflow_id, $2, todo_key, phase, position, label, common
		from playbook_step where workflow_id = $1 and version = 1
	`,
		[workflow, version],
	);
}

test("unfiled mail needs both a mailbox binding and mail capture attribution", async () => {
	for (const [job, bound, allowed] of [
		["mail_capture", true, true],
		["mail_capture", false, false],
		["old_system", true, false],
		["old_system", false, false],
	] as const) {
		await db.query("begin");
		try {
			await db.query("select set_config('engine.job', $1, true)", [job]);
			const { rows } = await db.query<{ activity_id: string }>(`
				with captured as (
					insert into activity (kind, happened_at) values ('email', now()) returning id
				)
				insert into email (activity_id, message_id, sender, subject, body)
				select id, id || '@example.test', 'broker@example.test', 'Example subject', 'Example body'
				from captured returning activity_id`);
			const email = rows[0]?.activity_id;
			assert.ok(email);
			if (bound)
				await db.query(
					"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
					[email, JOE],
				);
			if (allowed) await db.query("set constraints all immediate");
			else
				await assert.rejects(db.query("set constraints all immediate"), {
					code: "23514",
					constraint: "email_about_a_record",
				});
		} finally {
			await db.query("rollback");
		}
	}
});

const routeTodos = "select * from router_deal_workflow_todos($1)";
const saveAutoResult =
	"select * from write_auto_deal_todo_result($1, $2, $3, $4, $5)";

test("automatic results require the engine role and unattended mail capture", async () => {
	for (const [user, role, job] of [
		["", "engine_reader", "mail_capture"],
		[JOE, "engine", "mail_capture"],
		[JOE, "engine", null],
		["", "engine", null],
		["", "engine", "workflow_suggestions"],
	] as const) {
		const actor = await as(user, role, job);
		try {
			await assert.rejects(
				actor.query(saveAutoResult, [
					id(24),
					"representation",
					"Summary",
					"Detail",
					null,
				]),
				{ code: "42501" },
			);
		} finally {
			await actor.end();
		}
	}
});

test("mail capture rejects invalid results and reports a missing deal", async () => {
	const actor = await as("", "engine", "mail_capture");
	try {
		for (const [summary, detail] of [
			[null, "Detail"],
			[" \t\n", "Detail"],
			["S".repeat(301), "Detail"],
			["Summary", null],
			["Summary", " \t\n"],
			["Summary", "D".repeat(2001)],
		]) {
			await assert.rejects(
				actor.query(saveAutoResult, [
					id(24),
					"representation",
					summary,
					detail,
					null,
				]),
				{ code: "23514", constraint: undefined },
			);
		}
		await assert.rejects(
			actor.query(saveAutoResult, [
				MISSING,
				"representation",
				"Summary",
				"Detail",
				null,
			]),
			{ code: "P0002" },
		);
	} finally {
		await actor.end();
	}
});

test("mail capture reads applicable progress and saves results without overwriting partner work", () =>
	asPartner(async (actor) => {
		const deal = id(24);
		await actor.query("begin");
		try {
			const {
				rows: [workflow],
			} = await actor.query<{ id: string; status: string }>(
				"select w.id, r.status from workflow w join knowledge_revision r on r.item_id = w.id where w.selector = 'fallback' and r.version = 1",
			);
			assert.ok(workflow);
			if (workflow.status === "draft") {
				await decide(actor, workflow.id, 1, "draft", "proposed");
				await decide(actor, workflow.id, 1, "proposed", "approved", CHECKED);
			}
			await actor.query(
				"select write_deal_todo_skip($1, 'requirements', 'Example skip')",
				[deal],
			);
			await actor.query(
				"select write_deal_todo_result($1, 'market_survey', 'Partner summary', 'Partner detail')",
				[deal],
			);
			const expected = (summary: string | null, completed: boolean) =>
				legacySteps(null).map((step) => ({
					...step,
					workflow_id: workflow.id,
					version: 1,
					completed: step.todo_key === "representation" && completed,
					skipped: step.todo_key === "requirements",
					partner_edited: ["requirements", "market_survey"].includes(
						step.todo_key,
					),
					result_summary:
						step.todo_key === "representation"
							? summary
							: step.todo_key === "market_survey"
								? "Partner summary"
								: null,
				}));
			assert.deepEqual(
				(await actor.query(routeTodos, [deal])).rows,
				expected(null, false),
			);
			for (const [user, job] of [
				[JOE, "workflow_suggestions"],
				[MISSING, ""],
				["", ""],
			]) {
				await actor.query(
					"select set_config('engine.user_id', $1, true), set_config('engine.job', $2, true)",
					[user, job],
				);
				assert.deepEqual((await actor.query(routeTodos, [deal])).rows, []);
			}
			await actor.query(
				"set local engine.job = 'mail_capture'; set local engine.user_id = ''",
			);
			await actor.query("set local role engine_reader");
			assert.deepEqual(
				(await actor.query(routeTodos, [deal])).rows,
				expected(null, false),
			);
			await actor.query("set local role engine");
			assert.deepEqual(
				(
					await actor.query(
						"select * from deal_todo_progress where deal_id = $1",
						[deal],
					)
				).rows,
				[],
			);
			await actor.query("savepoint applicable");
			await assert.rejects(
				actor.query(saveAutoResult, [
					deal,
					"move_in",
					"Summary",
					"Detail",
					null,
				]),
				{ code: "23514", constraint: "deal_todo_progress_applicable" },
			);
			await actor.query("rollback to savepoint applicable");
			const completedAt = "2026-01-02T03:04:05Z";
			for (const [key, at, summary, status, completed] of [
				["representation", null, "S".repeat(300), "saved", false],
				["representation", completedAt, "Complete", "saved", true],
				[
					"representation",
					"2026-01-03T03:04:05Z",
					"Later evidence",
					"completion_preserved",
					true,
				],
				["representation", null, "More evidence", "completion_preserved", true],
				["requirements", completedAt, "Ignored", "skipped_preserved", false],
				["market_survey", completedAt, "Ignored", "partner_preserved", false],
			] as const) {
				assert.deepEqual(
					(
						await actor.query(saveAutoResult, [
							deal,
							key,
							summary,
							"D".repeat(2000),
							at,
						])
					).rows,
					[{ deal_id: deal, todo_key: key, status, completed }],
				);
			}
			assert.deepEqual(
				(await actor.query(routeTodos, [deal])).rows,
				expected("Complete", true),
			);
			assert.equal(
				(await actor.query("select current_setting('engine.job') as job"))
					.rows[0]?.job,
				"mail_capture",
			);
			await actor.query(
				"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
				[JOE],
			);
			assert.deepEqual(
				(
					await actor.query(
						`select todo_key, completed_at, skip_reason, result_summary, result_detail,
				changed_by_user_id, changed_by_job from deal_todo_progress where deal_id = $1 order by todo_key`,
						[deal],
					)
				).rows,
				[
					{
						todo_key: "market_survey",
						completed_at: null,
						skip_reason: null,
						result_summary: "Partner summary",
						result_detail: "Partner detail",
						changed_by_user_id: JOE,
						changed_by_job: null,
					},
					{
						todo_key: "representation",
						completed_at: new Date(completedAt),
						skip_reason: null,
						result_summary: "Complete",
						result_detail: "D".repeat(2000),
						changed_by_user_id: null,
						changed_by_job: "mail_capture",
					},
					{
						todo_key: "requirements",
						completed_at: null,
						skip_reason: "Example skip",
						result_summary: null,
						result_detail: null,
						changed_by_user_id: JOE,
						changed_by_job: null,
					},
				],
			);
		} finally {
			await actor.query("rollback");
		}
	}));

test("the workflow proof migration upgrades the mail functions and safely reapplies", async () => {
	const migration = await readSchema("add-auto-mail-and-workflow-results.sql");
	const proof = await readSchema("add-deal-todo-mail-proof.sql");
	const definitions = `select proname, prosecdef, proconfig, pg_get_functiondef(p.oid) as definition,
		has_function_privilege('public', p.oid, 'execute') as pub_exec,
		has_function_privilege('engine', p.oid, 'execute') as engine_exec,
		has_function_privilege('engine_reader', p.oid, 'execute') as reader_exec
		from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname = 'next' and proname in ('email_about_a_record', 'router_deal_workflow_todos', 'write_auto_deal_todo_result')
		order by proname`;
	const { rows: fresh } = await db.query(definitions);
	assert.partialDeepStrictEqual(fresh, [
		{ proname: "email_about_a_record", engine_exec: false, reader_exec: false },
		{
			proname: "router_deal_workflow_todos",
			engine_exec: true,
			reader_exec: true,
		},
		{
			proname: "write_auto_deal_todo_result",
			engine_exec: true,
			reader_exec: false,
		},
	]);
	for (const fn of fresh)
		assert.partialDeepStrictEqual(fn, {
			prosecdef: true,
			proconfig: ["search_path=pg_catalog, next, pg_temp"],
			pub_exec: false,
		});
	await db.query(await readSchema("allow-unfiled-trusted-accounting-mail.sql"));
	await db.query(`drop function router_deal_workflow_todos(uuid),
		write_auto_deal_todo_result(uuid, text, text, text, timestamptz);
		drop table deal_todo_mail_proof`);
	await db.query(migration);
	for (let run = 0; run < 2; run++) {
		await db.query(proof);
		await db.query(await readSchema("add-doc-email-partner-cc.sql"));
		await db.query(await readSchema("add-doc-acts-playbook.sql"));
		assert.deepEqual((await db.query(definitions)).rows, fresh);
	}
});

test("approved workflow drafts match the old checklist order and keep every stored timing key", () =>
	asPartner(async (actor) => {
		const { rows } = await actor.query<{
			id: string;
			deal_kind: string;
			selector: string;
			status: string;
		}>(
			"select w.id, w.deal_kind, w.selector, r.status from workflow w join knowledge_revision r on r.item_id = w.id",
		);
		assert.equal(rows.length, 4);
		for (const workflow of rows) {
			assert.equal(workflow.status, "draft");
			await decide(actor, workflow.id, 1, "draft", "proposed");
			await decide(actor, workflow.id, 1, "proposed", "approved", CHECKED);
		}
		for (const [deal, type] of [
			[id(20), "lease"],
			[id(21), "purchase"],
			[id(22), "renewal"],
			[
				id(23),
				checklistType({
					renewal_lease_unrecorded: true,
					kind: "lease",
					type: "renewal",
					reason: "renewal",
				}),
			],
			[id(24), null],
		] as const)
			assert.deepEqual(await placements(actor, deal), legacySteps(type));
		assert.equal((await placements(actor, id(24))).length, 13);
		assert.equal(
			(
				await actor.query(
					"select distinct template_state from workflow_steps_for_deal($1)",
					[id(24)],
				)
			).rows[0]?.template_state,
			"deal_type_unknown",
		);

		const job = await as(JOE, "engine", "workflow_suggestions");
		const unrelatedJob = await as(JOE, "engine", "agent");
		try {
			assert.deepEqual(await placements(job, id(20)), legacySteps("lease"));
			assert.deepEqual(await placements(unrelatedJob, id(20)), []);
		} finally {
			await Promise.all([job.end(), unrelatedJob.end()]);
		}

		const timing = await db.query<{ todo: string }>(
			"select todo from typical_length",
		);
		assert.ok(timing.rowCount === 0);
		await db.query(await readSchema("seed-typical-lengths.sql"));
		const missing = await actor.query(
			"select t.todo from typical_length t left join todo on key = t.todo where key is null",
		);
		assert.equal(missing.rowCount, 0);
		assert.equal(
			(
				await actor.query(
					"select completion_mode from todo where key = 'before_research'",
				)
			).rows[0]?.completion_mode,
			"timing_only",
		);

		const lease = rows.find(
			(row) => row.deal_kind === "lease" && row.selector === "standard",
		)?.id;
		const purchase = rows.find((row) => row.deal_kind === "purchase")?.id;
		assert.ok(lease && purchase);
		await copyWorkflowDraft(actor, lease, 2);
		await assert.rejects(
			actor.query(
				"insert into playbook_completion (deal_id, workflow_id, version, todo_key) values ($1, $2, 2, 'move_in')",
				[id(20), lease],
			),
			{ code: "23514" },
		);
		await assert.rejects(
			actor.query(
				"insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common) values ($1, 2, 'before_research', 'research', 99, 'Timing', true)",
				[lease],
			),
			{ code: "23514" },
		);
		await actor.query(
			`
			insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes)
			values ($1, 2, 'feasibility', 'research', 99, 'Example sourced addition', false, 'Example client reason')
		`,
			[lease],
		);
		await actor.query(
			`
			insert into knowledge_scope (item_id, version, todo_key, client_party_id, practice_stage)
			values ($1, 2, 'feasibility', $2, 'starting'), ($1, 2, 'feasibility', $3, 'starting')
		`,
			[lease, id(10), id(11)],
		);
		await actor.query(
			`
			insert into knowledge_scope (item_id, version, todo_key, client_party_id, deal_id, practice_type)
			values ($1, 2, 'feasibility', $2, $3, 'dental')
		`,
			[lease, id(10), id(20)],
		);
		await assert.rejects(
			actor.query(
				`
			insert into knowledge_scope (item_id, version, todo_key, client_party_id, deal_id)
			values ($1, 2, 'feasibility', $2, $3)
		`,
				[lease, id(11), id(20)],
			),
			{ code: "23514" },
		);
		await decide(actor, lease, 2, "draft", "proposed");
		await decide(actor, lease, 2, "proposed", "approved", CHECKED);
		await checkProgress(actor, id(20), lease);
		for (const deal of [id(20), id(25)])
			assert.equal(
				(await placements(actor, deal)).filter(
					(p) => p.todo_key === "feasibility",
				).length,
				1,
			);
		assert.deepEqual(await placements(actor, id(26)), legacySteps("lease"));

		const savedScopes = await actor.query<{
			id: string;
			client_party_id: string;
		}>(
			`
			select id, client_party_id from knowledge_scope where item_id = $1 and deal_id is null
		`,
			[lease],
		);
		const discarded = savedScopes.rows.find(
			(scope) => scope.client_party_id === id(10),
		)?.id;
		const kept = savedScopes.rows.find(
			(scope) => scope.client_party_id === id(11),
		)?.id;
		assert.ok(discarded && kept);
		await actor.query("select merge_party($1, $2)", [id(10), id(11)]);
		assert.deepEqual(
			(
				await actor.query(
					"select id from knowledge_scope where item_id = $1 and deal_id is null",
					[lease],
				)
			).rows,
			[{ id: kept }],
		);
		assert.equal(
			(await placements(actor, id(20))).filter(
				(p) => p.todo_key === "feasibility",
			).length,
			1,
		);
		assert.deepEqual(
			(
				await db.query(
					`
			select record, coalesced_into, old_value->>'client_party_id' as old_client, merge_of
			from change where table_name = 'knowledge_scope' and action = 'delete' and merge_of = $1
		`,
					[id(10)],
				)
			).rows,
			[
				{
					record: { id: discarded },
					coalesced_into: { id: kept },
					old_client: id(10),
					merge_of: id(10),
				},
			],
		);

		await copyWorkflowDraft(actor, lease, 3);
		await actor.query(
			"delete from playbook_step where workflow_id = $1 and version = 3 and todo_key = 'representation'",
			[lease],
		);
		await decide(actor, lease, 3, "draft", "proposed");
		await assert.rejects(
			decide(actor, lease, 3, "proposed", "approved", CHECKED),
			{ code: "23514", message: "Workflow approval keeps every common to-do" },
		);
		await copyWorkflowDraft(actor, purchase, 2);
		await actor.query(
			"update playbook_step set common = false where workflow_id = $1 and version = 2 and todo_key = 'representation'",
			[purchase],
		);
		await actor.query(
			"insert into knowledge_scope (item_id, version, todo_key, practice_type) values ($1, 2, 'representation', 'dental')",
			[purchase],
		);
		await decide(actor, purchase, 2, "draft", "proposed");
		await assert.rejects(
			actor.query(
				`update knowledge_revision set status = 'approved', effective_on = ${CHECKED},
				last_checked_on = ${CHECKED} where item_id = $1 and version = 2`,
				[purchase],
			),
			{ code: "23514", message: "Workflow approval keeps every common to-do" },
		);
		assert.deepEqual(await placements(actor, id(21)), legacySteps("purchase"));
	}));

async function checkProgress(actor: pg.Client, deal: string, lease: string) {
	const record =
		"insert into playbook_completion (deal_id, workflow_id, version, todo_key) values ($1, $2, $3, $4)";
	await assert.rejects(actor.query(record, [deal, lease, 1, "move_in"]), {
		code: "23514",
	});
	await assert.rejects(
		actor.query(record, [deal, lease, 2, "representation"]),
		{ code: "23514" },
	);
	await assert.rejects(actor.query(record, [id(21), lease, 2, "move_in"]), {
		code: "23514",
	});
	await assert.rejects(
		actor.query("select write_deal_todo_skip($1, 'executed_comp', '   ')", [
			deal,
		]),
		{ code: "23514" },
	);
	await actor.query(
		"select write_deal_todo_skip($1, 'executed_comp', 'Example skip')",
		[deal],
	);
	await actor.query("select complete_deal_todo($1, $2, 2, 'move_in')", [
		deal,
		lease,
	]);

	const progress = () =>
		actor.query(
			"select todo_key, skip_reason, completed_at is not null as done from deal_todo_progress where deal_id = $1 order by todo_key",
			[deal],
		);
	await actor.query("update deal set kind = 'purchase' where id = $1", [deal]);
	assert.equal(
		(await placements(actor, deal)).some((p) => p.todo_key === "move_in"),
		false,
	);
	assert.deepEqual((await progress()).rows, [
		{ todo_key: "executed_comp", skip_reason: "Example skip", done: false },
		{ todo_key: "move_in", skip_reason: null, done: true },
	]);
	await actor.query("update deal set kind = 'lease' where id = $1", [deal]);
	assert.equal(
		(await placements(actor, deal)).some((p) => p.todo_key === "move_in"),
		true,
	);
	assert.equal((await progress()).rows[1]?.done, true);
	await assert.rejects(
		actor.query(
			"update deal_todo_progress set completed_at = null where deal_id = $1",
			[deal],
		),
		{ code: "42501" },
	);
	await actor.query("select reopen_deal_todo($1, 'move_in')", [deal]);
	assert.equal((await progress()).rows[1]?.done, false);
	assert.deepEqual(
		(
			await actor.query(
				"select workflow_id, version from playbook_completion where deal_id = $1 and todo_key = 'move_in'",
				[deal],
			)
		).rows,
		[{ workflow_id: lease, version: 2 }],
	);
}

test("reviewed practice links preserve the vendor's source labels and reject incompatible merges", () =>
	asPartner(async (actor) => {
		const review =
			"select vertical, practice_type from review_vendor_practice_type($1, $2, $3, $4)";
		const label = "Example dental label";
		await assert.rejects(
			actor.query(review, [id(13), label, null, "unlisted"]),
			{ code: "23503" },
		);
		assert.deepEqual(
			(await actor.query(review, [id(13), label, null, "dental"])).rows,
			[{ vertical: label, practice_type: "dental" }],
		);
		await assert.rejects(actor.query(review, [id(13), label, null, "other"]), {
			code: "P0002",
		});
		assert.deepEqual(
			(
				await actor.query(
					"select vertical, practice_type from vendor_vertical where party_id = $1 order by vertical",
					[id(13)],
				)
			).rows,
			[
				{ vertical: label, practice_type: "dental" },
				{ vertical: "Example unmatched label", practice_type: null },
			],
		);
		await assert.rejects(
			actor.query(
				"update party_role set practice_stage = 'starting' where party_id = $1 and role = 'vendor'",
				[id(13)],
			),
			{ code: "23514" },
		);
		const duplicate = id(14);
		await actor.query(
			"insert into party (id, kind, name, how_found) values ($1, 'company', 'Example duplicate', 'referral')",
			[duplicate],
		);
		await actor.query(
			"insert into party_role (party_id, role, practice_stage) values ($1, 'client', 'starting')",
			[duplicate],
		);
		await actor.query(
			"insert into client_vertical (party_id, vertical) values ($1, 'Orthodontics')",
			[duplicate],
		);
		await assert.rejects(
			actor.query("select merge_party($1, $2)", [duplicate, id(12)]),
			{ constraint: "merge_party_client_verticals" },
		);
		await actor.query("delete from client_vertical where party_id = $1", [
			duplicate,
		]);
		await assert.rejects(
			actor.query("select merge_party($1, $2)", [duplicate, id(12)]),
			{ constraint: "merge_party_practice_stages" },
		);
		assert.equal(
			(
				await actor.query(
					"select practice_stage from party_role where party_id = $1",
					[duplicate],
				)
			).rows[0]?.practice_stage,
			"starting",
		);
	}));

test("mailbox evidence is visible to its partner and refused on a job draft", () =>
	asPartner(async (actor) => {
		const activity = id(40);
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2000-01-01T12:00:00Z');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', '<example-source@example.com>', 'example@example.com', 'Example source', 'Example body');
			insert into email_mailbox (activity_id, user_id) values ('${activity}', '${JOE}');
			insert into activity_about (activity_id, party_id) values ('${activity}', '${JOE}');
			commit;
		`);
		const job = await as(JOE, "engine", "workflow_suggestions");
		try {
			await assert.rejects(
				job.query(
					`select draft_workflow_knowledge('doctrine', $1, $2, '[]',
						array['deal_follow_up'])`,
					[
						{ title: "Example shared draft", notes: "Example notes" },
						JSON.stringify([
							{ locator: "Example source" },
							{ activity_id: activity },
						]),
					],
				),
				{
					code: "23514",
					message: "Workflow knowledge draft needs shared sources",
				},
			);
		} finally {
			await job.end();
		}
		const item = await createItem(actor, "doctrine");
		await draft(actor, { item, version: 1, title: "Example sourced doctrine" });
		await actor.query("delete from knowledge_source where item_id = $1", [
			item,
		]);
		await actor.query(
			"insert into knowledge_source (item_id, version, activity_id) values ($1, 1, $2)",
			[item, activity],
		);
		await decide(actor, item, 1, "draft", "proposed");
		await approveOnSharedMail(db, activity, () =>
			decide(actor, item, 1, "proposed", "approved", CHECKED),
		);
		const teammate = await as(DELL, "engine_reader");
		try {
			assert.equal((await current(actor, item)).length, 1);
			assert.deepEqual(await current(teammate, item), []);
			assert.equal(
				(
					await teammate.query(
						"select activity_id from knowledge_source where item_id = $1",
						[item],
					)
				).rowCount,
				0,
			);
		} finally {
			await teammate.end();
		}
	}));

test("market observations keep measured vacancy and refuse invalid scope, unit, and denominator", () =>
	asPartner(async (actor) => {
		await actor.query(`
			insert into market (id, name) values ('${id(50)}', 'Example Metro');
			insert into market_county (market_id, county_fips) values ('${id(50)}', '01001');
			insert into market_city (market_id, city) values ('${id(50)}', 'Example Town');
		`);
		const item = await createItem(actor, "market_observation");
		const metric = `insert into knowledge_revision (item_id, title, measure, unit, amount, denominator, denominator_unit)
			values ($1, 'Example vacancy', 'vacant_area', $2, 2000, $3, 'square_feet')`;
		await assert.rejects(actor.query(metric, [item, "square_feet", 0]), {
			code: "23514",
		});
		await assert.rejects(actor.query(metric, [item, "usd", 10000]), {
			code: "23514",
		});
		await actor.query(metric, [item, "square_feet", 10000]);
		await actor.query(
			`insert into knowledge_revision_topic values ($1, 1, 'deal_follow_up')`,
			[item],
		);
		await actor.query(
			`insert into knowledge_source (item_id, version, locator, observed_on)
			values ($1, 1, 'Example market survey', ${CHECKED})`,
			[item],
		);

		const approve = async () => {
			await actor.query("begin");
			try {
				await decide(actor, item, 1, "draft", "proposed");
				await decide(actor, item, 1, "proposed", "approved", CHECKED);
				await actor.query("commit");
			} catch (error) {
				await actor.query("rollback");
				throw error;
			}
		};
		await assert.rejects(approve(), { code: "23514" });
		await actor.query(
			`insert into knowledge_scope (item_id, version, practice_stage)
			values ($1, 1, 'starting')`,
			[item],
		);
		await assert.rejects(approve(), { code: "23514" });
		await actor.query("delete from knowledge_scope where item_id = $1", [item]);
		await actor.query(
			`insert into knowledge_scope (item_id, version, market_id, market_city)
			values ($1, 1, $2, 'Example Town')`,
			[item, id(50)],
		);
		await approve();
		const { rows } = await actor.query(
			`select amount / denominator = 0.2 as vacancy
			from current_knowledge_revision($1, ${CHECKED})`,
			[item],
		);
		assert.deepEqual(rows, [{ vacancy: true }]);
		await assert.rejects(
			actor.query("delete from market_county where market_id = $1", [id(50)]),
			{ code: "23514" },
		);
	}));

test("town verification follows current property geography while reviewed closing evidence stays sealed", () =>
	asPartner(async (actor) => {
		const market = id(51);
		const property = id(52);
		const deal = id(53);
		const original = id(54);
		const survivor = id(55);
		const former = id(65);
		await actor.query(`
			insert into role (slug, label) values ('listing_agent', 'Listing agent');
			insert into market (id, name) values ('${market}', 'Example Closing Metro');
			insert into market_city (market_id, city) values ('${market}', 'Example Closing Town');
			insert into market_county (market_id, county_fips) values ('${market}', '01001');
			insert into property (id, address, county_fips) values ('${property}', 'Example Building', '01001');
			insert into deal (id, name, kind, market_id, owner_user_id)
			values ('${deal}', 'Example Closing', 'lease', '${market}', '${JOE}');
			insert into party (id, kind, name) values
				('${original}', 'person', 'Example Original Agent'), ('${survivor}', 'person', 'Example Surviving Agent'),
				('${former}', 'person', 'Example Former Agent');
			insert into deal_party (deal_id, party_id, role) values
				('${deal}', '${original}', 'listing_agent'), ('${deal}', '${survivor}', 'listing_agent');
			insert into deal_phase_change (deal_id, happened_at, phase) values
				('${deal}', '2000-01-01T12:00:00Z', 'research'), ('${deal}', '2000-01-02T12:00:00Z', 'closed');
			insert into deal_party (deal_id, party_id, role, created_at)
			values ('${deal}', '${former}', 'listing_agent', '1999-12-01T12:00:00Z');
			delete from deal_party where deal_id = '${deal}' and party_id = '${former}';
		`);
		const town = `insert into property_market_city (property_id, market_id, city, source_locator, observed_on,
			last_checked_on, confirmed_address, confirmed_county_fips)
			values ($1, $2, 'Example Closing Town', 'Example Review', ${CHECKED}, ${CHECKED}, $3, '01001')`;
		await assert.rejects(
			actor.query(town, [property, market, "Wrong Building"]),
			{ code: "23514" },
		);
		await actor.query(town, [property, market, "Example Building"]);
		const confirm = `select confirm_deal_town($1, $2, $3, 'Example Closing Town', '01001', ${TOMORROW},
			$4, null, 'Example Reviewed Closing', $5, $6) as id`;
		const agents = JSON.stringify([
			{
				party_id: original,
				evidence_locators: ["Example Loc A", "Example Loc B"],
			},
			{
				party_id: survivor,
				evidence_locators: ["Example Loc B", "Example Loc C"],
			},
			{ party_id: former, evidence_locators: ["Example Former Evidence"] },
		]);
		const closeAt = "2000-01-02T12:00:00Z";
		await assert.rejects(
			actor.query(confirm, [
				deal,
				property,
				market,
				"2000-01-01T12:00:00Z",
				null,
				agents,
			]),
			{ code: "23514" },
		);
		await assert.rejects(
			actor.query(confirm, [
				deal,
				property,
				market,
				closeAt,
				null,
				JSON.stringify([{ party_id: JOE, evidence_locators: ["Example Loc"] }]),
			]),
			{ code: "23514" },
		);
		const result = await actor.query<{ id: string }>(confirm, [
			deal,
			property,
			market,
			closeAt,
			null,
			agents,
		]);
		const history = result.rows[0]?.id;
		assert.ok(history);
		assert.equal(
			(
				await actor.query(
					"select from deal_town_history_agent where history_id = $1 and party_id = $2",
					[history, former],
				)
			).rowCount,
			1,
		);
		await assert.rejects(
			actor.query(
				"update deal_town_history set evidence_locator = 'Replacement' where id = $1",
				[history],
			),
			{ code: "42501" },
		);
		await actor.query(
			"update property set address = 'Example Corrected Building' where id = $1",
			[property],
		);
		assert.deepEqual(
			(
				await actor.query(
					"select property_town_current(t) as current from property_market_city t where property_id = $1",
					[property],
				)
			).rows,
			[{ current: false }],
		);
		await actor.query(
			"update market_city set retired_on = knowledge_business_day() where market_id = $1",
			[market],
		);
		await actor.query(
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2000-01-03T12:00:00Z', 'research')",
			[deal],
		);
		await actor.query("select merge_party($1, $2)", [original, survivor]);
		assert.deepEqual(
			(
				await actor.query(
					"select party_id, evidence_locators from deal_town_history_agent where history_id = $1 and party_id <> $2",
					[history, former],
				)
			).rows,
			[
				{
					party_id: survivor,
					evidence_locators: [
						"Example Loc A",
						"Example Loc B",
						"Example Loc C",
					],
				},
			],
		);
		assert.equal(
			(
				await db.query(
					`select from change where table_name = 'deal_town_history_agent' and action = 'delete'
				and merge_of = $1 and coalesced_into = jsonb_build_object('history_id', $2::uuid, 'party_id', $3::uuid)`,
					[original, history, survivor],
				)
			).rowCount,
			1,
		);
		await actor.query(confirm, [
			deal,
			property,
			market,
			closeAt,
			history,
			"[]",
		]);
		await assert.rejects(
			actor.query(confirm, [deal, property, market, closeAt, history, "[]"]),
			{ code: "23505" },
		);
		assert.equal(
			(
				await actor.query("select from deal_town_history where deal_id = $1", [
					deal,
				])
			).rowCount,
			2,
		);
	}));

test("a future observation cannot become effective after concurrent removal of the last county", () =>
	asPartner(async (actor) => {
		const market = id(56);
		await actor.query(`
			insert into market (id, name) values ('${market}', 'Example Future Metro');
			insert into market_county (market_id, county_fips) values ('${market}', '01001');
		`);
		const item = await createItem(actor, "market_observation");
		await actor.query(
			"insert into knowledge_revision (item_id, title, measure, unit, amount) values ($1, 'Example population', 'population', 'people', 0)",
			[item],
		);
		await actor.query(
			"insert into knowledge_scope (item_id, version, market_id) values ($1, 1, $2)",
			[item, market],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator, observed_on) values ($1, 1, 'Example Publication', date '2000-01-01')",
			[item],
		);
		await actor.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_follow_up')",
			[item],
		);
		await decide(actor, item, 1, "draft", "proposed");
		const countyEditor = await as(DELL, "engine");
		try {
			await countyEditor.query("begin");
			await countyEditor.query(
				"delete from market_county where market_id = $1",
				[market],
			);
			const approval = assert.rejects(
				decide(
					actor,
					item,
					1,
					"proposed",
					"approved",
					"knowledge_business_day() + 1",
				),
				{ code: "23514" },
			);
			await countyEditor.query("commit");
			await approval;
		} finally {
			await countyEditor.end();
		}
		assert.deepEqual(
			await current(actor, item, "knowledge_business_day() + 1"),
			[],
		);
	}));

test("a sealed lender term follows its named program through a vendor merge", () =>
	asPartner(async (actor) => {
		const duplicate = id(57);
		const survivor = id(58);
		await actor.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Lender Before Merge'), ('${survivor}', 'company', 'Example Lender After Merge');
			insert into party_role (party_id, role) values ('${duplicate}', 'vendor'), ('${survivor}', 'vendor');
			insert into vendor_loan_program (party_id, loan_program) values
				('${duplicate}', 'Example Program'), ('${survivor}', 'Example Program');
		`);
		const item = await createItem(actor, "lender_term", JOE);
		const term = `insert into knowledge_revision (item_id, title, measure, unit, amount, vendor_party_id, loan_program)
			values ($1, 'Example loan ceiling', 'loan_amount', 'usd', 100000, $2, $3)`;
		await assert.rejects(
			actor.query(term, [item, duplicate, "Unknown Program"]),
			{ code: "23503" },
		);
		await actor.query(term, [item, duplicate, "Example Program"]);
		await actor.query(
			`insert into knowledge_revision_topic values ($1, 1, 'deal_follow_up')`,
			[item],
		);
		await actor.query(
			`insert into knowledge_source (item_id, version, locator)
			values ($1, 1, 'Example Lender Sheet')`,
			[item],
		);
		await decide(actor, item, 1, "draft", "proposed");
		await decide(actor, item, 1, "proposed", "approved", CHECKED);
		const teammate = await as(DELL, "engine");
		try {
			await teammate.query("select merge_party($1, $2)", [duplicate, survivor]);
		} finally {
			await teammate.end();
		}
		assert.deepEqual(
			(
				await actor.query(
					"select vendor_party_id, loan_program from current_knowledge_revision($1)",
					[item],
				)
			).rows,
			[{ vendor_party_id: survivor, loan_program: "Example Program" }],
		);
	}));

test("overrides keep their exact approved revision and proposal decisions settle the stable key", () =>
	asPartner(async (actor) => {
		const item = await createItem(actor, "rule_of_thumb");
		const metric = `insert into knowledge_revision (item_id, title, measure, unit, amount)
			values ($1, 'Example space', 'space_per_operatory', 'square_feet_per_operatory', 100)`;
		const override = `insert into playbook_override (todo_key, deal_id, item_id, version, amount, reason)
			values ('executed_comp', $1, $2, 1, $3, 'Example adjustment')`;
		await actor.query(metric, [item]);
		await assert.rejects(actor.query(override, [id(24), item, 125]), {
			code: "23514",
		});
		await actor.query(
			"insert into knowledge_revision_topic values ($1, 1, 'deal_follow_up')",
			[item],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example Research')",
			[item],
		);
		await decide(actor, item, 1, "draft", "proposed");
		await decide(actor, item, 1, "proposed", "approved", CHECKED);
		await assert.rejects(actor.query(override, [id(24), item, -10]), {
			code: "23514",
		});
		await actor.query(override, [id(24), item, 125]);
		await actor.query(metric, [item]);
		await actor.query(
			"insert into knowledge_revision_topic values ($1, 2, 'deal_follow_up')",
			[item],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 2, 'Example Updated Research')",
			[item],
		);
		await decide(actor, item, 2, "draft", "proposed");
		await decide(actor, item, 2, "proposed", "approved", CHECKED);
		assert.deepEqual(
			(
				await actor.query(
					"select version, amount from playbook_override where item_id = $1",
					[item],
				)
			).rows,
			[{ version: 1, amount: "125" }],
		);

		const job = await as(JOE, "engine", "workflow_suggestions");
		try {
			const proposal = await job.query<{ id: string }>(
				`insert into proposal (kind, evidence, proposed_by_job, deal_id, what, todo_key)
				values ('workflow_step', 'Example phase', 'workflow_suggestions', $1, 'Example pending to-do', 'executed_comp')
				returning id`,
				[id(24)],
			);
			assert.ok(proposal.rows[0]);
			await actor.query(
				"update proposal set status = 'dismissed' where id = $1",
				[proposal.rows[0].id],
			);
			assert.deepEqual(
				(
					await actor.query(
						"select todo_key, settled from deal_todo_progress where deal_id = $1",
						[id(24)],
					)
				).rows,
				[{ todo_key: "executed_comp", settled: true }],
			);
			assert.equal(
				(
					await job.query("select from deal_todo_progress where deal_id = $1", [
						id(24),
					])
				).rowCount,
				0,
			);
		} finally {
			await job.end();
		}
	}));

test("a due deal requires market coverage at commit and can add its county in the same save", () =>
	asPartner(async (actor) => {
		const market = id(59);
		const deal = id(60);
		await actor.query(`
			insert into market (id, name) values ('${market}', 'Example New Metro');
			insert into deal (id, name, owner_user_id, market_id)
			values ('${deal}', 'Example Active Search', '${JOE}', '${market}');
		`);
		const due =
			"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2000-01-01T12:00Z', 'site_selection')";
		await actor.query("begin");
		await actor.query(due, [deal]);
		await assert.rejects(actor.query("commit"), { code: "23514" });
		await actor.query("begin");
		await actor.query(due, [deal]);
		await actor.query(
			"insert into market_county (market_id, county_fips) values ($1, '01001')",
			[market],
		);
		await actor.query("commit");
		await assert.rejects(
			actor.query("delete from market_county where market_id = $1", [market]),
			{ code: "23514" },
		);
		await actor.query("begin");
		await actor.query("delete from market_county where market_id = $1", [
			market,
		]);
		await actor.query(
			"insert into market_county (market_id, county_fips) values ($1, '01003')",
			[market],
		);
		await actor.query("commit");
	}));

test("business judgment stays in history until a sourced procedure is approved", () =>
	asPartner(async (actor) => {
		const procedure = await createItem(actor, "procedure");
		const lesson = await createItem(actor, "lesson");
		const rule = await createItem(actor, "company_rule");
		const note = "Example judgment";
		await draft(actor, { item: procedure, version: 1, title: note });
		await draft(actor, { item: lesson, version: 1, title: note, topic: false });
		await draft(actor, { item: rule, version: 1, title: note });
		await actor.query(
			"insert into knowledge_scope (item_id, version, deal_kind) values ($1, 1, 'lease')",
			[procedure],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, deal_id) values ($1, 1, $2)",
			[procedure, id(21)],
		);
		await decide(actor, lesson, 1, "draft", "reference");
		await decide(actor, procedure, 1, "draft", "proposed");
		await assert.rejects(decide(actor, rule, 1, "draft", "proposed"), {
			code: "23514",
		});
		const ids = [procedure, lesson];
		assert.deepEqual(
			(
				await actor.query(
					"select item_id, status from knowledge_revision where item_id = any($1) order by status",
					[ids],
				)
			).rows,
			[
				{ item_id: procedure, status: "proposed" },
				{ item_id: lesson, status: "reference" },
			],
		);
		assert.deepEqual(await current(actor, procedure), []);
		assert.deepEqual(await current(actor, lesson), []);
		await decide(actor, procedure, 1, "proposed", "approved", CHECKED);
		assert.deepEqual(
			(
				await actor.query(
					`select r.item_id, s.deal_kind, s.deal_id from unnest($1::uuid[]) item(id)
			cross join lateral current_knowledge_revision(item.id) r
			join knowledge_revision_topic t using (item_id, version)
			join knowledge_scope s using (item_id, version)
			where t.topic = 'deal_follow_up'`,
					[ids],
				)
			).rows,
			[{ item_id: procedure, deal_kind: "lease", deal_id: null }],
		);
		assert.equal(
			(
				await actor.query(
					"select deal_id from knowledge_source where item_id = $1 and deal_id is not null",
					[procedure],
				)
			).rows[0]?.deal_id,
			id(21),
		);
	}));

test("a phase save cannot miss a county-less market added after its snapshot", () =>
	asPartner(async (actor) => {
		const market = id(61);
		const deal = id(62);
		await actor.query(`
			insert into market (id, name) values ('${market}', 'Example Concurrent Metro');
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Concurrent Search', '${JOE}');
			insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2000-01-01T12:00Z', 'research');
		`);
		const phaseEditor = await as(DELL, "engine");
		try {
			await phaseEditor.query("begin isolation level repeatable read");
			assert.deepEqual(
				(
					await phaseEditor.query("select market_id from deal where id = $1", [
						deal,
					])
				).rows,
				[{ market_id: null }],
			);
			await actor.query("update deal set market_id = $1 where id = $2", [
				market,
				deal,
			]);
			await assert.rejects(
				phaseEditor.query(
					"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2000-01-02T12:00Z', 'site_selection')",
					[deal],
				),
				{ code: "40001" },
			);
		} finally {
			await phaseEditor.query("rollback");
			await phaseEditor.end();
		}
	}));

test("town practice counts need a category and one dated source series while calendar winners protect counties", () =>
	asPartner(async (actor) => {
		const first = id(63);
		const next = id(64);
		await actor.query(`
			insert into market (id, name) values ('${first}', 'Example Count Metro'), ('${next}', 'Example Future Count Metro');
			insert into market_county (market_id, county_fips) values ('${first}', '01001'), ('${next}', '01003');
			insert into market_city (market_id, city) values ('${first}', 'Example Count Town');
		`);
		const item = await createItem(actor, "market_observation");
		const insertCount = `insert into knowledge_revision (item_id, title, notes, measure, unit, amount)
			values ($1, 'Example practice count', 'Example official count method', 'practice_count', 'practice_locations', $2)
			returning version`;
		await assert.rejects(actor.query(insertCount, [item, "0.5"]), {
			code: "23514",
		});
		const addRevision = async (
			version: number,
			market: string | null,
			town: string | null,
		) => {
			await actor.query(insertCount, [item, 0]);
			await actor.query(
				"insert into knowledge_revision_topic values ($1, $2, 'deal_follow_up')",
				[item, version],
			);
			await actor.query(
				`insert into knowledge_source (item_id, version, locator, observed_on)
				values ($1, $2, 'Example Population Series', ${CHECKED})`,
				[item, version],
			);
			if (market)
				await actor.query(
					`insert into knowledge_scope (item_id, version, market_id, market_city, practice_type)
				values ($1, $2, $3, $4, $5)`,
					[item, version, market, town, version === 1 ? null : "dental"],
				);
		};
		await addRevision(1, first, "Example Count Town");
		const tryApproval = async () => {
			await actor.query("begin");
			try {
				await decide(actor, item, 1, "draft", "proposed");
				await actor.query(
					`update knowledge_revision set status = 'approved', effective_on = ${CHECKED},
					last_checked_on = ${CHECKED} where item_id = $1`,
					[item],
				);
				await actor.query("commit");
			} catch (error) {
				await actor.query("rollback");
				throw error;
			}
		};
		await assert.rejects(tryApproval(), { code: "23514" });
		await actor.query(
			"update knowledge_scope set practice_type = 'dental' where item_id = $1",
			[item],
		);
		await actor.query(
			`insert into knowledge_source (item_id, version, locator, observed_on)
			values ($1, 1, 'Example Earlier Series', ${CHECKED} - 1)`,
			[item],
		);
		await assert.rejects(tryApproval(), { code: "23514" });
		await actor.query(
			"delete from knowledge_source where item_id = $1 and locator = 'Example Earlier Series'",
			[item],
		);
		await tryApproval();

		const laterDay = "date '2999-01-01'";
		await addRevision(2, next, null);
		await decide(actor, item, 2, "draft", "proposed");
		await decide(actor, item, 2, "proposed", "approved", laterDay);
		await actor.query(
			"update market_city set retired_on = knowledge_business_day() where market_id = $1",
			[first],
		);
		const removeCounty = (market: string) =>
			actor.query("delete from market_county where market_id = $1", [market]);
		await assert.rejects(removeCounty(first), { code: "23514" });
		await assert.rejects(removeCounty(next), { code: "23514" });
		await addRevision(3, null, null);
		await decide(actor, item, 3, "draft", "proposed");
		await decide(actor, item, 3, "proposed", "retired", laterDay);
		assert.equal((await removeCounty(next)).rowCount, 1);
		await assert.rejects(removeCounty(first), { code: "23514" });
		assert.deepEqual(await current(actor, item, laterDay), []);
	}));

test("client merges keep one identical sourced scope and override and refuse conflicting values", () =>
	asPartner(async (actor) => {
		const duplicate = id(66);
		const survivor = id(67);
		await actor.query(`
			insert into party (id, kind, name, how_found) values
				('${duplicate}', 'company', 'Example Client Duplicate', 'referral'),
				('${survivor}', 'company', 'Example Client Survivor', 'referral');
			insert into party_role (party_id, role, practice_stage) values
				('${duplicate}', 'client', 'starting'), ('${survivor}', 'client', 'starting');
			insert into client_vertical (party_id, vertical) values ('${duplicate}', 'Dental'), ('${survivor}', 'Dental');
		`);
		const item = await createItem(actor, "rule_of_thumb");
		await actor.query(
			`insert into knowledge_revision (item_id, title, measure, unit, amount)
			values ($1, 'Example space guide', 'space_per_operatory', 'square_feet_per_operatory', 100)`,
			[item],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example Design Guide')",
			[item],
		);
		await actor.query(
			"insert into knowledge_revision_topic values ($1, 1, 'deal_follow_up')",
			[item],
		);
		await actor.query(
			`insert into knowledge_scope (item_id, version, client_party_id, practice_type, practice_stage)
			values ($1, 1, $2, 'dental', 'starting'), ($1, 1, $3, 'dental', 'starting')`,
			[item, duplicate, survivor],
		);
		await decide(actor, item, 1, "draft", "proposed");
		await decide(actor, item, 1, "proposed", "approved", CHECKED);

		const override = `insert into playbook_override (todo_key, client_party_id, item_id, version, reason, amount)
			values ('executed_comp', $1, $2, 1, 'Example exception', $3)`;
		await actor.query(override, [duplicate, item, 105]);
		await actor.query(override, [survivor, item, 110]);
		const merge = () =>
			actor.query("select merge_party($1, $2)", [duplicate, survivor]);
		await assert.rejects(merge(), {
			code: "23514",
			message: "Settle the different client override values before merging",
		});
		await actor.query(
			"update playbook_override set ended_at = statement_timestamp() where item_id = $1 and client_party_id = $2",
			[item, duplicate],
		);
		await actor.query(override, [duplicate, item, 110]);
		await merge();
		assert.deepEqual(
			(
				await actor.query(
					`select s.client_party_id, r.amount from current_knowledge_revision($1) r join knowledge_scope s using (item_id, version)
			join party_role p on (p.party_id, p.role, p.practice_stage) = (s.client_party_id, 'client', s.practice_stage)
			join client_vertical cv on cv.party_id = p.party_id join practice_type pt on (pt.label, pt.slug) = (cv.vertical, s.practice_type)`,
					[item],
				)
			).rows,
			[{ client_party_id: survivor, amount: "100" }],
		);
		assert.deepEqual(
			(
				await actor.query(
					"select client_party_id, amount, ended_at is null as live from playbook_override where item_id = $1 order by amount",
					[item],
				)
			).rows,
			[
				{ client_party_id: survivor, amount: "105", live: false },
				{ client_party_id: survivor, amount: "110", live: true },
			],
		);
		assert.deepEqual(
			(
				await db.query(
					`select table_name, old_value ->> 'client_party_id' as merged_client, coalesced_into ? 'id' as kept
			from change where merge_of = $1 and action = 'delete' and table_name in ('knowledge_scope', 'playbook_override')
			order by table_name`,
					[duplicate],
				)
			).rows,
			[
				{ table_name: "knowledge_scope", merged_client: duplicate, kept: true },
				{
					table_name: "playbook_override",
					merged_client: duplicate,
					kept: true,
				},
			],
		);
	}));

test("the ontology upgrade replaces legacy selectors and preserves other scope rules on replay", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		set engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase');
		insert into phase (slug, label) values ('negotiation', 'Negotiation'), ('legal', 'Legal');
		alter table knowledge_scope
			drop constraint knowledge_scope_has_selector,
			drop constraint knowledge_scope_unique_selectors,
			add check (num_nonnulls(deal_kind, practice_type, practice_stage, market_id, client_party_id,
				deal_id, workflow_id, todo_key) > 0),
			add unique nulls not distinct (item_id, version, deal_kind, practice_type, practice_stage, market_id,
				market_city, client_party_id, deal_id, workflow_id, todo_key),
			add constraint scope_one_ontology_selector check (num_nonnulls(phase, concept) <= 1),
			add constraint scope_one_per_phase unique (item_id, version, phase);
	`);
	const item = await createItem(db, "company_rule");
	await draft(db, { item, version: 1, title: "Example scope upgrade" });
	await db.query(
		"insert into knowledge_scope (item_id, version, deal_kind) values ($1, 1, 'lease')",
		[item],
	);
	const migration = await readSchema("add-brokerage-ontology.sql");
	await db.query("alter table knowledge_scope disable trigger stamp_change");
	for (let run = 0; run < 2; run++) {
		await db.query(migration);
		await assert.rejects(
			db.query(
				"update knowledge_scope set changed_by_job = null where item_id = $1",
				[item],
			),
			{
				code: "23514",
				constraint: "knowledge_scope_changed_by_a_user_or_a_job",
			},
		);
	}
	await db.query("alter table knowledge_scope enable trigger stamp_change");
	await db.query(
		`insert into knowledge_scope (item_id, version, phase, concept) values
			($1, 1, 'negotiation', null), ($1, 1, null, 'cash_deal_cya')`,
		[item],
	);
	await assert.rejects(
		db.query("insert into knowledge_scope (item_id, version) values ($1, 1)", [
			item,
		]),
		{ code: "23514", constraint: "knowledge_scope_has_selector" },
	);
	await assert.rejects(
		db.query(
			"insert into knowledge_scope (item_id, version, concept) values ($1, 1, 'cash_deal_cya')",
			[item],
		),
		{ code: "23505", constraint: "knowledge_scope_unique_selectors" },
	);
	await assert.rejects(
		db.query(
			"insert into knowledge_scope (item_id, version, phase, concept) values ($1, 1, 'legal', 'cash_deal_cya')",
			[item],
		),
		{ code: "23514", constraint: "scope_one_ontology_selector" },
	);
	await assert.rejects(
		db.query(
			"insert into knowledge_scope (item_id, version, phase, deal_kind) values ($1, 1, 'negotiation', 'purchase')",
			[item],
		),
		{ code: "23505", constraint: "scope_one_per_phase" },
	);
});

test("the scope authorship repair preserves rows and refuses invalid history", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Example Partner One');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true);
		insert into phase (slug, label) values ('negotiation', 'Negotiation');
	`);
	const item = await createItem(db, "company_rule");
	await draft(db, { item, version: 1, title: "Example scope repair" });
	await db.query(
		"insert into knowledge_scope (item_id, version, phase) values ($1, 1, 'negotiation')",
		[item],
	);
	const scope = async () =>
		(await db.query("select * from knowledge_scope where item_id = $1", [item]))
			.rows;
	const original = await scope();
	await db.query(`
		alter table knowledge_scope
			drop constraint knowledge_scope_changed_by_a_user_or_a_job,
			disable trigger stamp_change;
	`);
	const setAuthors = (
		user: string | null,
		job: string | null,
		forUser: string | null = null,
	) =>
		db.query(
			`update knowledge_scope set changed_by_user_id = $2, changed_by_job = $3, changed_for_user_id = $4
			where item_id = $1`,
			[item, user, job, forUser],
		);
	const repair = await readSchema("restore-knowledge-scope-authorship.sql");
	const authorshipViolation = {
		code: "23514",
		constraint: "knowledge_scope_changed_by_a_user_or_a_job",
	};
	await setAuthors(null, null);
	const invalid = await scope();
	await assert.rejects(db.query(repair), authorshipViolation);
	await db.query("rollback");
	assert.deepEqual(await scope(), invalid);

	await db.query(`
		alter table knowledge_scope add constraint knowledge_scope_changed_by_a_user_or_a_job
			check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
				and (changed_by_job is not null or changed_for_user_id is null)) not valid;
	`);
	await assert.rejects(db.query(repair), authorshipViolation);
	await db.query("rollback");
	assert.deepEqual(await scope(), invalid);
	await setAuthors(null, "old_system");
	await db.query(repair);
	const validation = await db.query(`
		select convalidated from pg_constraint where conrelid = 'knowledge_scope'::regclass
			and conname = 'knowledge_scope_changed_by_a_user_or_a_job'
	`);
	assert.deepEqual(validation.rows, [{ convalidated: true }]);
	await db.query(
		"alter table knowledge_scope drop constraint knowledge_scope_changed_by_a_user_or_a_job",
	);
	await db.query(repair);
	await db.query(repair);
	assert.deepEqual(await scope(), original);
	await assert.rejects(setAuthors(null, null), authorshipViolation);
	await assert.rejects(setAuthors(JOE, "old_system"), authorshipViolation);
	await assert.rejects(setAuthors(JOE, null, JOE), authorshipViolation);
	await setAuthors(JOE, null);
	await setAuthors(null, "old_system", JOE);
});

test("the scope repair refuses a different rule with the authorship name", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		alter table knowledge_scope drop constraint knowledge_scope_changed_by_a_user_or_a_job,
			add constraint knowledge_scope_changed_by_a_user_or_a_job check (true);
	`);
	const repair = await readSchema("restore-knowledge-scope-authorship.sql");
	await assert.rejects(
		db.query(repair),
		/unexpected scope authorship constraint/,
	);
	await db.query("rollback");
	const rule = await db.query(`
		select pg_get_constraintdef(oid) as definition from pg_constraint
		where conrelid = 'knowledge_scope'::regclass and conname = 'knowledge_scope_changed_by_a_user_or_a_job'
	`);
	assert.deepEqual(rule.rows, [{ definition: "CHECK (true)" }]);
});

test("BK-1 & BK-5: ontology tables enforce constraints, acyclic same-privacy supersession, forced RLS, change exclusion, and idempotent migration", async () => {
	const migration = await readSchema("add-brokerage-ontology.sql");
	await db.query(migration);
	await db.query(migration);

	const { rows: seeded } = await db.query(
		"select slug, label, definition, kind from knowledge_concept order by slug",
	);
	assert.deepEqual(seeded, [
		{
			slug: "cash_deal_cya",
			label: "Cash purchase protection",
			definition:
				"Purchase transaction with no financing lender recorded on the deal.",
			kind: "posture",
		},
		{
			slug: "competing_leverage",
			label: "Competing leverage",
			definition:
				"Two or more active property options give negotiating leverage across landlords or sellers.",
			kind: "posture",
		},
		{
			slug: "de_novo_startup",
			label: "De novo start-up",
			definition: "First-location or start-up practice transaction.",
			kind: "posture",
		},
		{
			slug: "renewal_posture",
			label: "Lease renewal posture",
			definition:
				"Renewal deal or deal linked to an existing lease being renewed.",
			kind: "posture",
		},
	]);

	const { rows: linkColumns } = await db.query<{ column_name: string }>(
		`select column_name from information_schema.columns
		where table_schema = 'next' and table_name = 'knowledge_concept_link'
		order by column_name`,
	);
	assert.deepEqual(
		linkColumns.map((col) => col.column_name),
		[
			"changed_at",
			"changed_by_job",
			"changed_by_user_id",
			"changed_for_user_id",
			"concept",
			"document_template_key",
			"email_template_key",
			"enforcement",
			"id",
			"knowledge_item_id",
		],
	);

	const sha = "a".repeat(64);
	const rejectOwner = async (statement: string, code = "23514") => {
		await db.query("begin; set local engine.job = 'old_system'");
		try {
			await assert.rejects(db.query(statement), { code });
		} finally {
			await db.query("rollback");
		}
	};

	await rejectOwner(
		"insert into knowledge_concept (slug, label, definition, kind) values ('Bad-Slug', 'Bad', 'Def', 'term')",
	);
	await rejectOwner(
		"insert into knowledge_concept (slug, label, definition, kind) values ('untrimmed_label', ' Leading', 'Def', 'term')",
	);
	await rejectOwner(
		"insert into knowledge_concept (slug, label, definition, kind) values ('bad_kind', 'Bad kind', 'Def', 'other')",
	);
	await rejectOwner(
		"insert into knowledge_concept_synonym (alias, concept) values ('MixedCase', 'competing_leverage')",
	);
	await rejectOwner(
		"insert into knowledge_concept_synonym (alias, concept) values (' trailing ', 'competing_leverage')",
	);
	await rejectOwner(
		`insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
		values ('bad_ext', 'Bad Ext', 'template.docx', 'xlsx', 'loi', 'company-templates/${sha}', '${sha}', 100)`,
	);
	await rejectOwner(
		`insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
		values ('bad_r2', 'Bad R2', 'template.docx', 'docx', 'loi', 'other/${sha}', '${sha}', 100)`,
	);
	await rejectOwner(
		`insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
		values ('bad_role', 'Bad Role', 'template.docx', 'docx', 'unknown', 'company-templates/${sha}', '${sha}', 100)`,
	);

	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into knowledge_concept (slug, label, definition, kind)
		values ('ti_allowance', 'TI allowance', 'Tenant improvement allowance terms.', 'term');
		insert into knowledge_concept_synonym (alias, concept)
		values ('buildout allowance', 'ti_allowance');
		insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
		values ('example_loi_doc', 'Example LOI', 'example_loi.docx', 'docx', 'loi', 'company-templates/${sha}', '${sha}', 2048);
		commit;
	`);

	await rejectOwner(
		`insert into knowledge_concept_link (concept, email_template_key, document_template_key, enforcement)
		values ('ti_allowance', 'rfp_loi', 'example_loi_doc', 'advisory')`,
	);
	await rejectOwner(
		`insert into knowledge_concept_link (concept, email_template_key, enforcement)
		values ('ti_allowance', 'rfp_loi', 'mandatory_read')`,
	);

	await asPartner(async (joeActor) => {
		const sharedA = await createItem(joeActor, "doctrine");
		const sharedB = await createItem(joeActor, "doctrine");
		const sharedC = await createItem(joeActor, "doctrine");
		const joePrivate1 = await createItem(joeActor, "doctrine", JOE);
		const joePrivate2 = await createItem(joeActor, "doctrine", JOE);
		await draft(joeActor, { item: sharedA, version: 1, title: "Shared A" });
		await draft(joeActor, { item: sharedB, version: 1, title: "Shared B" });
		await draft(joeActor, { item: sharedC, version: 1, title: "Shared C" });
		await draft(joeActor, {
			item: joePrivate1,
			version: 1,
			title: "Partner A private 1",
		});
		await draft(joeActor, {
			item: joePrivate2,
			version: 1,
			title: "Partner A private 2",
		});

		const dellActor = await as(DELL, "engine");
		const dellReader = await as(DELL, "engine_reader");
		try {
			const dellPrivate = await createItem(dellActor, "doctrine", DELL);
			await draft(dellActor, {
				item: dellPrivate,
				version: 1,
				title: "Partner B private",
			});

			await rejectOwner(
				`insert into knowledge_concept_link (concept, knowledge_item_id, enforcement)
				values ('ti_allowance', '${sharedA}', 'mandatory_template')`,
			);

			await db.query(`
				begin;
				set local engine.job = 'old_system';
				insert into knowledge_concept_link (concept, knowledge_item_id, enforcement)
				values ('ti_allowance', '${sharedA}', 'mandatory_read'),
					('ti_allowance', '${joePrivate1}', 'advisory');
				commit;
			`);

			await rejectOwner(
				`insert into knowledge_concept_link (concept, knowledge_item_id, enforcement)
				values ('ti_allowance', '${sharedA}', 'advisory')`,
				"23505",
			);

			// RLS hides Partner A's private concept link from Partner B while showing the shared link.
			assert.deepEqual(
				(
					await dellReader.query(
						"select knowledge_item_id from knowledge_concept_link where concept = 'ti_allowance'",
					)
				).rows,
				[{ knowledge_item_id: sharedA }],
			);

			// Self-supersession, cross-privacy supersession, and cycles are all rejected.
			await assert.rejects(
				joeActor.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $1)",
					[sharedA],
				),
				{ code: "23514" },
			);
			await assert.rejects(
				joeActor.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
					[sharedA, joePrivate1],
				),
				{ code: "23514" },
			);
			await assert.rejects(
				joeActor.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
					[joePrivate1, sharedA],
				),
				{ code: "23514" },
			);
			await assert.rejects(
				joeActor.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
					[joePrivate1, dellPrivate],
				),
				{
					code: "23514",
					message: "Knowledge supersession cannot cross privacy boundaries",
				},
			);

			// Same-privacy supersession succeeds for both shared-to-shared and same-owner private.
			await joeActor.query(
				"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
				[joePrivate2, joePrivate1],
			);
			assert.equal(
				(
					await dellReader.query(
						"select from knowledge_supersession where item_id = $1",
						[joePrivate2],
					)
				).rowCount,
				0,
			);

			await joeActor.query(
				"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2), ($2, 1, $3)",
				[sharedC, sharedB, sharedA],
			);
			await assert.rejects(
				joeActor.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
					[sharedA, sharedC],
				),
				{
					code: "23514",
					message: "Knowledge supersession cannot form a cycle",
				},
			);

			// Sealed revisions forbid supersession edits.
			await decide(joeActor, sharedC, 1, "draft", "proposed");
			await assert.rejects(
				joeActor.query(
					"delete from knowledge_supersession where item_id = $1 and version = 1",
					[sharedC],
				),
				{ code: "P0002" },
			);

			// Zero rows from the 5 ontology tables leak through change or next_partner.change.
			const ontologyTables = [
				"knowledge_concept",
				"knowledge_concept_synonym",
				"company_document_template",
				"knowledge_concept_link",
				"knowledge_supersession",
			];
			assert.equal(
				(
					await joeActor.query(
						"select from change where table_name = any($1::text[])",
						[ontologyTables],
					)
				).rowCount,
				0,
			);
			assert.equal(
				(
					await dellReader.query(
						"select from next_partner.change where table_name = any($1::text[])",
						[ontologyTables],
					)
				).rowCount,
				0,
			);
		} finally {
			await Promise.all([dellActor.end(), dellReader.end()]);
		}
	});
});

test("disjoint concurrent supersession writes cannot close a cycle", () =>
	asPartner(async (first) => {
		const items: string[] = [];
		for (const title of ["Example A", "Example B", "Example C", "Example D"]) {
			const item = await createItem(first, "doctrine");
			await draft(first, { item, version: 1, title });
			items.push(item);
		}
		const [a, b, c, d] = items;
		const insert =
			"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)";
		await first.query(insert, [b, c]);
		await first.query(insert, [d, a]);

		const second = await as(DELL, "engine");
		try {
			await first.query("begin");
			await second.query("begin; set local statement_timeout = '10s'");
			await first.query(insert, [a, b]);
			const closingEdge = second.query(insert, [c, d]);
			const waiting = await blockedBy(first, closingEdge);
			await first.query("commit");
			await assert.rejects(closingEdge, {
				code: "23514",
				constraint: "knowledge_supersession_acyclic",
			});
			assert.ok(waiting);
		} finally {
			await first.query("rollback");
			await second.end();
		}
	}));

test("a repeatable read writer with an older snapshot cannot commit a supersession cycle", () =>
	asPartner(async (first) => {
		const items: string[] = [];
		for (const title of ["Example A", "Example B", "Example C", "Example D"]) {
			const item = await createItem(first, "doctrine");
			await draft(first, { item, version: 1, title });
			items.push(item);
		}
		const [a, b, c, d] = items;
		const insert =
			"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)";
		await first.query(insert, [b, c]);
		await first.query(insert, [d, a]);

		const second = await as(DELL, "engine");
		try {
			await first.query("begin");
			await first.query(insert, [a, b]);
			await second.query("begin isolation level repeatable read");
			const edge =
				"select from knowledge_supersession where item_id = $1 and supersedes_item_id = $2";
			assert.equal((await second.query(edge, [a, b])).rowCount, 0);
			await first.query("commit");
			assert.equal((await second.query(edge, [a, b])).rowCount, 0);
			await assert.rejects(second.query(insert, [c, d]), { code: "40001" });
			assert.equal((await second.query("commit")).command, "ROLLBACK");
			assert.equal((await first.query(edge, [c, d])).rowCount, 0);
		} finally {
			await first.query("rollback");
			await second.end();
		}
	}));

test("BK-2: knowledge_scope.(phase, concept), merge coalescing, gate_on enforcement, and weighted search_vector", () =>
	asPartner(async (actor) => {
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into phase (slug, label) values ('dead', 'Dead') on conflict (slug) do nothing;
			insert into knowledge_concept (slug, label, definition, kind)
			values ('exclusivity_clause', 'Exclusivity clause', 'Exclusive dental use protection.', 'clause')
			on conflict (slug) do nothing;
			commit;
		`);

		// Non-company_rule rejects non-empty gate_on.
		const doctrine = await createItem(actor, "doctrine");
		await assert.rejects(
			actor.query(
				"insert into knowledge_revision (item_id, title, notes, gate_on) values ($1, 'Bad gate', 'Notes', array['advisory'])",
				[doctrine],
			),
			{ code: "23514" },
		);

		// Company rule accepts gate_on, phase-only scope, and concept-only scope; seals gate_on once proposed.
		const rule = await createItem(actor, "company_rule");
		await actor.query(
			"insert into knowledge_revision (item_id, title, notes, gate_on) values ($1, 'Exclusivity negotiation rule', 'Check landlord exclusivity language.', array['advisory', 'email_draft'])",
			[rule],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example Policy')",
			[rule],
		);
		await actor.query(
			"insert into knowledge_revision_topic values ($1, 1, 'negotiation')",
			[rule],
		);
		await actor.query(
			"insert into knowledge_scope (item_id, version, phase) values ($1, 1, 'negotiation')",
			[rule],
		);
		await actor.query(
			"insert into knowledge_scope (item_id, version, concept) values ($1, 1, 'exclusivity_clause')",
			[rule],
		);
		await assert.rejects(
			actor.query(
				"insert into knowledge_scope (item_id, version, phase) values ($1, 1, 'dead')",
				[rule],
			),
			{ code: "23514" },
		);
		await decide(actor, rule, 1, "draft", "proposed");
		await assert.rejects(
			actor.query(
				"update knowledge_revision set gate_on = array['deal_save'] where item_id = $1 and version = 1",
				[rule],
			),
			{ code: "23514", message: "Knowledge proposal content is sealed" },
		);
		await decide(actor, rule, 1, "proposed", "approved", CHECKED);

		// Weighted search_vector ranks title matches (A) above body-only matches (B).
		const bodyOnly = await createItem(actor, "playbook");
		await actor.query(
			"insert into knowledge_revision (item_id, title, notes) values ($1, 'General lease guidance', 'Contains exclusivity discussion in the body.')",
			[bodyOnly],
		);
		const { rows: ranked } = await actor.query<{ item_id: string }>(
			`select item_id from knowledge_revision
			where item_id = any($1::uuid[])
				and search_vector @@ websearch_to_tsquery('english', 'exclusivity')
			order by ts_rank_cd(search_vector, websearch_to_tsquery('english', 'exclusivity')) desc`,
			[[rule, bodyOnly]],
		);
		assert.deepEqual(
			ranked.map((r) => r.item_id),
			[rule, bodyOnly],
		);

		// Deal-scoped phase must match deal's current phase on save, and client merge coalesces (phase, concept).
		const dupClient = "15198800-0000-4000-8000-000000000001";
		const survClient = "15198800-0000-4000-8000-000000000002";
		const phaseDeal = "15198800-0000-4000-8000-000000000003";
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into party (id, kind, name, how_found) values
				('${dupClient}', 'company', 'Example Merge Dup', 'referral'),
				('${survClient}', 'company', 'Example Merge Surv', 'referral');
			insert into party_role (party_id, role, practice_stage) values
				('${dupClient}', 'client', 'starting'),
				('${survClient}', 'client', 'starting');
			insert into deal (id, name, kind, owner_user_id) values ('${phaseDeal}', 'Example Phase Deal', 'lease', '${JOE}');
			insert into deal_party (deal_id, party_id, role) values ('${phaseDeal}', '${dupClient}', 'client');
			insert into deal_phase_change (deal_id, happened_at, phase) values ('${phaseDeal}', now() - interval '1 hour', 'negotiation');
			commit;
		`);

		const dealRule = await createItem(actor, "company_rule");
		await actor.query(
			"insert into knowledge_revision (item_id, title, notes) values ($1, 'Deal phase rule', 'Notes')",
			[dealRule],
		);
		await actor.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example Source')",
			[dealRule],
		);
		await actor.query(
			"insert into knowledge_revision_topic values ($1, 1, 'negotiation')",
			[dealRule],
		);
		await assert.rejects(
			actor.query(
				"insert into knowledge_scope (item_id, version, deal_id, phase) values ($1, 1, $2, 'closing')",
				[dealRule, phaseDeal],
			),
			{
				code: "23514",
				message: "Knowledge scope selectors do not match the deal",
			},
		);
		await actor.query(
			`insert into knowledge_scope (item_id, version, client_party_id, deal_id, phase, concept) values
				($1, 1, $2, null, 'negotiation', 'exclusivity_clause'),
				($1, 1, $3, null, 'negotiation', 'exclusivity_clause'),
				($1, 1, $2, $4, 'negotiation', 'exclusivity_clause')`,
			[dealRule, dupClient, survClient, phaseDeal],
		);
		await decide(actor, dealRule, 1, "draft", "proposed");
		await decide(actor, dealRule, 1, "proposed", "approved", CHECKED);

		// Even if the deal moves to 'legal' after approval, client merge still rekeys and coalesces scopes cleanly.
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into deal_phase_change (deal_id, happened_at, phase) values ('${phaseDeal}', now(), 'legal');
			commit;
		`);
		await actor.query("select merge_party($1, $2)", [dupClient, survClient]);
		const { rows: mergedScopes } = await actor.query(
			`select client_party_id, deal_id, phase, concept from knowledge_scope
			where item_id = $1 and version = 1 order by deal_id nulls first`,
			[dealRule],
		);
		assert.deepEqual(mergedScopes, [
			{
				client_party_id: survClient,
				deal_id: null,
				phase: "negotiation",
				concept: "exclusivity_clause",
			},
			{
				client_party_id: survClient,
				deal_id: phaseDeal,
				phase: "negotiation",
				concept: "exclusivity_clause",
			},
		]);
	}));

test("BK-3: live_knowledge_revision supersession, lesson reference RLS, and shared-chat recipient visibility", () =>
	asPartner(async (joeActor) => {
		const dellActor = await as(DELL, "engine");
		try {
			// 1. live_knowledge_revision lifecycle: draft -> future effective_on -> live -> retired.
			const oldRule = await createItem(joeActor, "doctrine");
			await draft(joeActor, {
				item: oldRule,
				version: 1,
				title: "Old TI rule",
			});
			await decide(joeActor, oldRule, 1, "draft", "proposed");
			await decide(joeActor, oldRule, 1, "proposed", "approved", CHECKED);

			const newRule = await createItem(joeActor, "doctrine");
			await draft(joeActor, {
				item: newRule,
				version: 1,
				title: "New TI rule",
			});
			await joeActor.query(
				"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, 1, $2)",
				[newRule, oldRule],
			);

			const liveVersions = async (
				viewer: pg.Client,
				item: string,
				day = CHECKED,
			) =>
				(
					await viewer.query<{ version: number }>(
						`select version from live_knowledge_revision($1, ${day})`,
						[item],
					)
				).rows.map((r) => r.version);

			// Draft superseder does not hide oldRule.
			assert.deepEqual(await liveVersions(joeActor, oldRule), [1]);
			await decide(joeActor, newRule, 1, "draft", "proposed");
			assert.deepEqual(await liveVersions(joeActor, oldRule), [1]);

			// Future effective_on hides oldRule only once effective.
			await decide(joeActor, newRule, 1, "proposed", "approved", TOMORROW);
			assert.deepEqual(await liveVersions(joeActor, oldRule, CHECKED), [1]);
			assert.deepEqual(await liveVersions(joeActor, oldRule, TOMORROW), []);
			assert.deepEqual(await liveVersions(joeActor, newRule, TOMORROW), [1]);

			// Retiring newRule restores oldRule.
			await draft(joeActor, {
				item: newRule,
				version: 2,
				title: "Retired TI rule",
			});
			await decide(joeActor, newRule, 2, "draft", "proposed");
			await decide(joeActor, newRule, 2, "proposed", "retired", AFTER);
			assert.deepEqual(await liveVersions(joeActor, oldRule, AFTER), [1]);

			// 2. doc_knowledge_owner accepts 'approved' and 'reference' (lesson), rejecting draft/proposed/retired/other-private.
			const lesson = await createItem(joeActor, "lesson");
			await draft(joeActor, {
				item: lesson,
				version: 1,
				title: "Historical HVAC lesson",
				topic: false,
			});
			await decide(joeActor, lesson, 1, "draft", "reference");

			const draftOnly = await createItem(joeActor, "doctrine");
			await draft(joeActor, {
				item: draftOnly,
				version: 1,
				title: "Unapproved draft",
			});
			const dellPrivate = await createItem(dellActor, "lesson", DELL);
			await draft(dellActor, {
				item: dellPrivate,
				version: 1,
				title: "Partner B private lesson",
				topic: false,
			});
			await decide(dellActor, dellPrivate, 1, "draft", "reference");

			const convId = "15198810-0000-4000-8000-000000000001";
			const turnId = "15198810-0000-4000-8000-000000000002";
			const claimId = "15198810-0000-4000-8000-000000000003";
			await joeActor.query(
				"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
				[convId, JOE],
			);
			await joeActor.query(
				`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash,
					question, state)
				values ($1, $2, $3, 1, $1, 'hash1', 'Question?', 'queued')`,
				[turnId, convId, JOE],
			);
			await joeActor.query(
				`update doc_turn set state = 'working', claim_id = $2, claim_until = now() + interval '5 minutes',
					claim_state = '{"reads":0,"knowledge_reads":0,"sources":{}}'::jsonb
				where id = $1`,
				[turnId, claimId],
			);

			// 3. remember_doc_share_sources tracks reads + knowledge_reads step-by-step and nulls batched jumps > 1.
			await joeActor.query(
				`update doc_turn set claim_state = jsonb_build_object(
					'reads', 0, 'knowledge_reads', 1,
					'sources', jsonb_build_object(
						'knowledge:' || $2::text || ':1',
						jsonb_build_object('ref', jsonb_build_object('kind', 'knowledge', 'id', $2::text), 'version', 1)
					)
				) where id = $1`,
				[turnId, oldRule],
			);
			const { rows: stepSources } = await joeActor.query<{
				share_sources: unknown;
			}>("select share_sources from doc_turn where id = $1", [turnId]);
			assert.deepEqual(stepSources[0]?.share_sources, [
				{ kind: "knowledge", id: oldRule, version: 1 },
			]);

			// Jumping knowledge_reads from 1 to 3 in one update nulls share_sources.
			await joeActor.query(
				`update doc_turn set claim_state = jsonb_set(claim_state, '{knowledge_reads}', '3'::jsonb)
				where id = $1`,
				[turnId],
			);
			assert.equal(
				(
					await joeActor.query(
						"select share_sources from doc_turn where id = $1",
						[turnId],
					)
				).rows[0]?.share_sources,
				null,
			);

			// Settle turn as answered and test doc_knowledge_revision RLS.
			await joeActor.query(
				`update doc_turn set state = 'answered', claim_id = null, claim_until = null, claim_state = null,
					answer = '{"kind":"answer","text":"Example","sources":[],"proposal":null}'::jsonb
				where id = $1`,
				[turnId],
			);
			await joeActor.query(
				"insert into doc_knowledge_revision (turn_id, item_id, version) values ($1, $2, 1), ($1, $3, 1)",
				[turnId, oldRule, lesson],
			);
			for (const [badItem, badVersion] of [
				[draftOnly, 1],
				[newRule, 2],
				[dellPrivate, 1],
			] as const) {
				await assert.rejects(
					joeActor.query(
						"insert into doc_knowledge_revision (turn_id, item_id, version) values ($1, $2, $3)",
						[turnId, badItem, badVersion],
					),
					{ code: "42501" },
				);
			}

			// 4. doc_share_visible_turns checks the recipient even when the sender calls it.
			const joeOnlyEmail = "15198810-0000-4000-8000-000000000010";
			await db.query(`
				begin;
				set local engine.job = 'old_system';
				insert into activity (id, kind, happened_at) values ('${joeOnlyEmail}', 'email', now());
				insert into email (activity_id, message_id, sender, subject, body)
				values ('${joeOnlyEmail}', 'partner-a-only@example.test', 'sender@example.test', 'Private source', 'Body');
				insert into email_mailbox (activity_id, user_id) values ('${joeOnlyEmail}', '${JOE}');
				insert into activity_about (activity_id, party_id) values ('${joeOnlyEmail}', '${JOE}');
				commit;
			`);
			const mailBackedRule = await createItem(joeActor, "doctrine");
			await joeActor.query(
				"insert into knowledge_revision (item_id, title, notes) values ($1, 'Mail-backed rule', 'Notes')",
				[mailBackedRule],
			);
			const { rows: mailSrcRows } = await joeActor.query<{ id: string }>(
				"insert into knowledge_source (item_id, version, activity_id) values ($1, 1, $2) returning id",
				[mailBackedRule, joeOnlyEmail],
			);
			const mailSourceId = mailSrcRows[0]?.id;
			assert.ok(mailSourceId);
			await joeActor.query(
				"insert into knowledge_revision_topic values ($1, 1, 'negotiation')",
				[mailBackedRule],
			);
			await decide(joeActor, mailBackedRule, 1, "draft", "proposed");
			await approveOnSharedMail(db, joeOnlyEmail, () =>
				decide(joeActor, mailBackedRule, 1, "proposed", "approved", CHECKED),
			);

			const { rows: lessonSrcRows } = await joeActor.query<{ id: string }>(
				"select id from knowledge_source where item_id = $1 and version = 1",
				[lesson],
			);
			const lessonSourceId = lessonSrcRows[0]?.id;
			assert.ok(lessonSourceId);

			const history = [
				{
					id: "turn-shared",
					evidence: [
						{ kind: "knowledge", id: oldRule, version: 1 },
						{ kind: "knowledge", id: lesson, version: 1 },
						{ kind: "knowledge_source", id: lessonSourceId },
					],
				},
				{
					id: "turn-private-mail",
					evidence: [
						{ kind: "knowledge", id: mailBackedRule, version: 1 },
						{ kind: "knowledge_source", id: mailSourceId },
					],
				},
				{
					id: "turn-after-withheld",
					evidence: [{ kind: "knowledge", id: oldRule, version: 1 }],
				},
			];
			const { rows: visibleForDell } = await joeActor.query<{
				turns: Array<{ id: string }>;
			}>("select doc_share_visible_turns($1::jsonb, $2::uuid) as turns", [
				JSON.stringify(history),
				DELL,
			]);
			assert.deepEqual(
				visibleForDell[0]?.turns.map((t) => t.id),
				["turn-shared"],
			);
		} finally {
			await dellActor.end();
		}
	}));

test("BK-4: deal_active_concepts derives structural postures and data-driven synonym postures without firm hardcoding", async () => {
	const dCompeting = "15198820-0000-4000-8000-000000000001";
	const dCashStartup = "15198820-0000-4000-8000-000000000002";
	const dRenewalLease = "15198820-0000-4000-8000-000000000003";
	const clientBrandLoc = "15198820-0000-4000-8000-000000000010";
	const brandOrg = "15198820-0000-4000-8000-000000000011";
	const clientPreOpen = "15198820-0000-4000-8000-000000000012";
	const introVendor = "15198820-0000-4000-8000-000000000013";
	const lenderParty = "15198820-0000-4000-8000-000000000014";
	const landlordParty = "15198820-0000-4000-8000-000000000015";
	const prop1 = "15198820-0000-4000-8000-000000000021";
	const prop2 = "15198820-0000-4000-8000-000000000022";
	const existingLease = "15198820-0000-4000-8000-000000000030";

	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_reason (slug, label) values ('start_up', 'Start-up') on conflict (slug) do nothing;
		insert into practice_stage (slug, label) values ('pre_opening', 'Pre-opening') on conflict (slug) do nothing;
		insert into role (slug, label, category_of) values
			('lender', 'Lender', 'vendor'),
			('landlord', 'Landlord', null)
		on conflict (slug) do nothing;

		insert into knowledge_concept (slug, label, definition, kind) values
			('example_partner_program', 'Example Partner Program', 'Data-driven partner program posture.', 'posture'),
			('example_intro_program', 'Example Intro Program', 'Data-driven intro vendor posture.', 'posture'),
			('example_referral_posture', 'Example Referral Posture', 'Data-driven referral detail posture.', 'posture'),
			('non_posture_term', 'Non-posture term', 'Should not fire as a deal posture.', 'term')
		on conflict (slug) do nothing;
		insert into knowledge_concept_synonym (alias, concept) values
			('example partner', 'example_partner_program'),
			('example intro advisors', 'example_intro_program'),
			('example dental network', 'example_referral_posture'),
			('competing option alias', 'competing_leverage'),
			('example nonposture', 'non_posture_term')
		on conflict (alias) do nothing;

		insert into party (id, kind, name, how_found, how_found_detail) values
			('${clientBrandLoc}', 'company', 'Example Metro Dental', 'referral', 'Example Partnership & Nonposture'),
			('${brandOrg}', 'company', 'Example Partner Group', null, null),
			('${clientPreOpen}', 'company', 'Example Startup Dental', 'referral', 'Referred via Example Dental Network!'),
			('${introVendor}', 'company', 'Example Intro Advisors LLC', 'referral', null),
			('${lenderParty}', 'company', 'Example Practice Bank', 'referral', null),
			('${landlordParty}', 'company', 'Competing Option Alias Holdings', null, null);
		insert into party_role (party_id, role, practice_stage) values
			('${clientBrandLoc}', 'client', 'established'),
			('${clientPreOpen}', 'client', 'pre_opening'),
			('${introVendor}', 'vendor', null),
			('${lenderParty}', 'vendor', null),
			('${lenderParty}', 'lender', null),
			('${landlordParty}', 'landlord', null);
		insert into client (party_id) values ('${clientBrandLoc}'), ('${clientPreOpen}');
		insert into client_brand (location_id, brand_id, started_on)
		values ('${clientBrandLoc}', '${brandOrg}', date '2025-01-01');

		insert into property (id, address) values
			('${prop1}', '100 Example Medical Pkwy'),
			('${prop2}', '200 Example Oak Blvd');
		insert into lease (id, property_id, party_id)
		values ('${existingLease}', '${prop1}', '${clientBrandLoc}');

		insert into deal (id, name, kind, reason, renews_lease_id, owner_user_id) values
			('${dCompeting}', 'Example Competing Deal', 'lease', null, null, '${JOE}'),
			('${dCashStartup}', 'Example Cash Startup Deal', 'purchase', null, null, '${JOE}'),
			('${dRenewalLease}', 'Example Lease Link Renewal', 'lease', 'renewal', '${existingLease}', '${JOE}');

		insert into deal_party (deal_id, party_id, role) values
			('${dCompeting}', '${clientBrandLoc}', 'client'),
			('${dCompeting}', '${landlordParty}', 'landlord'),
			('${dCashStartup}', '${clientPreOpen}', 'client');
		insert into deal_property (deal_id, property_id) values
			('${dCompeting}', '${prop1}'),
			('${dCompeting}', '${prop2}');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status) values
			('${dCompeting}', '${prop1}', 1, '${clientBrandLoc}', 'client', now() - interval '2 days', 'open'),
			('${dCompeting}', '${prop2}', 2, '${clientBrandLoc}', 'client', now() - interval '1 day', 'countered');
		insert into introduction (vendor_id, made_by, introduced_party_id, deal_id, confirmed)
		values ('${introVendor}', 'vendor', '${clientBrandLoc}', '${dCompeting}', true);
		commit;
	`);

	// Non-partner / job caller gets zero rows.
	const jobCaller = await as(JOE, "engine", "workflow_suggestions");
	try {
		assert.deepEqual(
			(
				await jobCaller.query("select * from deal_active_concepts($1)", [
					dCompeting,
				])
			).rows,
			[],
		);
	} finally {
		await jobCaller.end();
	}

	await asPartner(async (actor) => {
		const conceptsOf = async (dealId: string) =>
			(
				await actor.query<{
					concept: string;
					matched_by: string;
				}>("select concept, matched_by from deal_active_concepts($1)", [dealId])
			).rows;

		// dCompeting has 2 active properties (deal_property + offer), active client_brand ('Example Partner Group'),
		// confirmed introduction ('Example Intro Advisors LLC'), and landlord matching 'competing option alias'
		// (where 'structural' wins over 'synonym'!), while 'Example Partnership' respects word boundaries.
		assert.deepEqual(await conceptsOf(dCompeting), [
			{ concept: "competing_leverage", matched_by: "structural" },
			{ concept: "example_intro_program", matched_by: "synonym" },
			{ concept: "example_partner_program", matched_by: "synonym" },
		]);

		// Rejecting prop2 drops active properties to 1 -> competing_leverage switches from structural to synonym (from landlord name),
		// and removing landlord drops competing_leverage completely.
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status)
			values ('${dCompeting}', '${prop2}', 3, '${clientBrandLoc}', 'client', now(), 'rejected');
			delete from deal_party where deal_id = '${dCompeting}' and party_id = '${landlordParty}';
			commit;
		`);
		assert.deepEqual(await conceptsOf(dCompeting), [
			{ concept: "example_intro_program", matched_by: "synonym" },
			{ concept: "example_partner_program", matched_by: "synonym" },
		]);

		// Accepting prop1 also suppresses competing_leverage even if prop2 were open.
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status) values
				('${dCompeting}', '${prop2}', 4, '${clientBrandLoc}', 'client', now() + interval '1 second', 'open'),
				('${dCompeting}', '${prop1}', 5, '${clientBrandLoc}', 'client', now() + interval '2 seconds', 'accepted');
			commit;
		`);
		assert.deepEqual(await conceptsOf(dCompeting), [
			{ concept: "example_intro_program", matched_by: "synonym" },
			{ concept: "example_partner_program", matched_by: "synonym" },
		]);

		// dCashStartup has purchase without lender -> cash_deal_cya, client practice_stage = 'pre_opening' -> de_novo_startup,
		// and how_found_detail -> example_referral_posture.
		assert.deepEqual(await conceptsOf(dCashStartup), [
			{ concept: "cash_deal_cya", matched_by: "structural" },
			{ concept: "de_novo_startup", matched_by: "structural" },
			{ concept: "example_referral_posture", matched_by: "synonym" },
		]);

		// Adding a lender removes cash_deal_cya.
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			insert into deal_party (deal_id, party_id, role) values ('${dCashStartup}', '${lenderParty}', 'lender');
			commit;
		`);
		assert.deepEqual(await conceptsOf(dCashStartup), [
			{ concept: "de_novo_startup", matched_by: "structural" },
			{ concept: "example_referral_posture", matched_by: "synonym" },
		]);

		// dRenewalLease has renews_lease_id set -> renewal_posture.
		assert.deepEqual(await conceptsOf(dRenewalLease), [
			{ concept: "renewal_posture", matched_by: "structural" },
		]);
	});
});
