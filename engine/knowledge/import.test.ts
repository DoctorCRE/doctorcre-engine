import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const id = (n: number) =>
	`15190008-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const deal = id(2);
const represented = id(3);

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into public.actor (id, slug, kind, display_name) values ('${partner}', 'example-partner', 'human', 'Example Partner');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partner}');
		insert into knowledge_item (id, kind) values ('${represented}', 'doctrine');
		insert into knowledge_revision (item_id, title, notes) values ('${represented}', 'Example Retained', 'Example Notes');
		commit;
	`);
});
after(cleanup);

const fixtureRow = (key: string) => ({
	source_key: `example:${key}:v1`,
	source_locator: `Example locator ${key}`,
	source_record: { original: key },
});

type CopyReport = {
	source_key: string;
	source_fingerprint: string;
	disposition: "archived" | "copied" | "represented" | "unresolved";
	child_key: string | null;
	item_id: string | null;
	copied: boolean;
};

test("the reviewed inventory accounts for every key, preserves attribution and replays without overwriting partner edits", async () => {
	const copy = await readSchema("copy-knowledge.sql");
	await db.query(
		"create temporary table knowledge_inventory_input (document jsonb not null)",
	);
	const guidance = {
		kind: "procedure",
		visibility: "shared",
		title: "Example Procedure",
		notes: "Example Guidance",
		topics: ["deal_follow_up"],
	};
	const fixture = [
		{
			...fixtureRow("procedure"),
			disposition: "copied",
			destinations: [
				{
					...guidance,
					child_key: "procedure",
					visibility: "private",
					private_to_user_id: partner,
				},
			],
		},
		{
			...fixtureRow("history"),
			disposition: "copied",
			destinations: [
				{
					...guidance,
					child_key: "history",
					historical: true,
					author_id: partner,
					changed_at: "2005-01-02T11:30:00Z",
				},
			],
		},
		{
			...fixtureRow("lesson"),
			disposition: "copied",
			destinations: [{ ...guidance, child_key: "lesson", kind: "lesson" }],
		},
		{
			...fixtureRow("split"),
			disposition: "copied",
			destinations: [
				{
					visibility: "shared",
					kind: "rule_of_thumb",
					child_key: "operatory",
					title: "Example Operatory",
					measure: "space_per_operatory",
					unit: "square_feet_per_operatory",
					amount: 150,
				},
				{ ...guidance, child_key: "terms", title: "Example Terms" },
			],
		},
		{
			...fixtureRow("duplicate"),
			disposition: "represented",
			represented_item_id: represented,
			represented_version: 1,
		},
		{
			...fixtureRow("archive"),
			disposition: "archived",
			reason: "Example nonbusiness material",
		},
		{
			...fixtureRow("scope"),
			disposition: "unresolved",
			reason: "Example scope needs review",
		},
		{
			...fixtureRow("owner"),
			disposition: "copied",
			destinations: [
				{ ...guidance, visibility: "private", child_key: "unsponsored" },
			],
		},
	];
	await db.query(
		"insert into knowledge_inventory_input (document) values ($1)",
		[JSON.stringify(fixture)],
	);

	const runCopy = async () => {
		try {
			const result = await db.query(copy);
			assert.ok(Array.isArray(result));
			const report: CopyReport[] = result.at(-2)?.rows ?? [];
			return { counts: result.at(-3)?.rows, report };
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};
	const { counts, report } = await runCopy();
	assert.deepEqual(counts, [
		{ disposition: "archived", source_count: 1 },
		{ disposition: "copied", source_count: 4 },
		{ disposition: "represented", source_count: 1 },
		{ disposition: "unresolved", source_count: 2 },
	]);
	assert.ok(Array.isArray(report));
	assert.equal(report.filter((entry) => entry.copied).length, 5);
	assert.equal(
		report.find((entry) => entry.disposition === "represented")?.item_id,
		represented,
	);
	assert.equal(
		report.every((entry) => /^[0-9a-f]{64}$/.test(entry.source_fingerprint)),
		true,
	);
	const reconciliation = () =>
		db.query(
			"select * from knowledge_import_reconciliation order by source_key",
		);
	const reconciled = report
		.filter((entry) => entry.disposition !== "copied")
		.map(({ source_key, source_fingerprint, disposition }) => ({
			source_key,
			source_fingerprint,
			disposition,
		}));
	assert.deepEqual((await reconciliation()).rows, reconciled);
	for (const role of ["engine", "engine_reader"]) {
		await db.query(`set role ${role}`);
		try {
			await assert.rejects(reconciliation(), { code: "42501" });
		} finally {
			await db.query("reset role");
		}
	}

	const imported = () =>
		db.query(
			`select r.item_id, import_key, status, r.changed_by_user_id, r.changed_by_job,
			to_char(r.changed_at, 'YYYY-MM-DD HH24:MI:SS') as changed_at
		from knowledge_revision r where import_key is not null order by import_key`,
		);
	const initial = (await imported()).rows;
	assert.equal(initial.length, 5);
	assert.equal(initial.filter((r) => r.status === "reference").length, 2);
	const history = initial.find((r) => r.changed_by_user_id === partner);
	assert.equal(history?.status, "reference");
	assert.equal(history?.changed_at, "2005-01-02 11:30:00");
	const procedure = report.find(
		(entry) => entry.child_key === "procedure",
	)?.item_id;
	assert.ok(procedure);
	assert.deepEqual(
		(
			await db.query(
				`select changed_by_user_id, changed_by_job from change
			where table_name = 'knowledge_revision' and action = 'insert' and record ->> 'item_id' = $1`,
				[procedure],
			)
		).rows,
		[{ changed_by_user_id: null, changed_by_job: "old_system" }],
	);
	await db.query(
		"begin; set local role engine; set local engine.job = 'old_system'",
	);
	try {
		const attempted = await db.query(
			"update knowledge_revision set status = 'reference' where item_id = $1",
			[procedure],
		);
		assert.equal(attempted.rowCount, 0);
	} finally {
		await db.query("rollback");
	}
	await db.query(`begin; set local engine.user_id = '${partner}'; set local role engine;
		update knowledge_revision set title = 'Example Partner Edit' where item_id = '${procedure}';
		commit;`);
	const beforeReplay = (await imported()).rows;
	const { counts: again, report: replay } = await runCopy();
	assert.deepEqual(again, counts);
	assert.deepEqual(
		replay,
		report.map((entry) => ({ ...entry, copied: false })),
	);
	assert.deepEqual((await imported()).rows, beforeReplay);
	assert.deepEqual((await reconciliation()).rows, reconciled);
	assert.equal(
		(
			await db.query(
				"select title from knowledge_revision where item_id = $1",
				[procedure],
			)
		).rows[0]?.title,
		"Example Partner Edit",
	);
	assert.equal(
		(
			await db.query(
				"select from knowledge_revision where import_key is not null and status = 'approved'",
			)
		).rowCount,
		0,
	);

	await db.query(
		"update knowledge_inventory_input set document = jsonb_set(document, '{0,source_record,original}', '\"changed\"')",
	);
	await assert.rejects(db.query(copy), {
		code: "23514",
		message: "Source content changed under a copied knowledge key",
	});
	await db.query("rollback");
	assert.deepEqual((await imported()).rows, beforeReplay);
	for (const index of [4, 5, 6, 7]) {
		const path = [String(index), "source_record", "original"];
		await db.query(
			"update knowledge_inventory_input set document = jsonb_set($1::jsonb, $2, '\"changed\"')",
			[JSON.stringify(fixture), path],
		);
		await assert.rejects(runCopy(), {
			code: "23514",
			message: "Source content changed under a reconciled knowledge key",
		});
		assert.deepEqual((await reconciliation()).rows, reconciled);
		assert.deepEqual((await imported()).rows, beforeReplay);
	}

	const corrected = fixture.map((entry) =>
		entry.source_key === fixtureRow("owner").source_key
			? {
					...entry,
					destinations: [{ ...guidance, child_key: "reviewed-owner" }],
				}
			: entry,
	);
	await db.query("update knowledge_inventory_input set document = $1", [
		JSON.stringify(corrected),
	]);
	const resolved = await runCopy();
	assert.equal(resolved.report.filter((entry) => entry.copied).length, 1);
	assert.deepEqual(
		(await reconciliation()).rows,
		reconciled.filter(
			({ source_key }) => source_key !== fixtureRow("owner").source_key,
		),
	);
	assert.equal(
		(await runCopy()).report.some((entry) => entry.copied),
		false,
	);
});

test("proposal reconciliation preserves decisions and refuses enforcement until ambiguous keys are reviewed", async () => {
	const reconcile = await readSchema("enforce-workflow-proposal-key.sql");
	const mapped = id(4);
	const ambiguous = id(5);
	const ambiguousDeal = id(7);
	const keyedDeal = id(8);
	const baseline = (
		await db.query<{ definition: string }>(
			"select pg_get_functiondef('workflow_baseline()'::regprocedure) as definition",
		)
	).rows[0]?.definition;
	assert.ok(baseline);
	await db.query(
		baseline
			.replace("'Executed comp'", "'Example ambiguous wording'")
			.replace("'Move-in'", "'Example ambiguous wording'"),
	);
	await db.query(`
		begin;
		alter table proposal drop constraint workflow_proposal_requires_key;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into deal (id, name, kind, owner_user_id) values
			('${ambiguousDeal}', 'Example ambiguous deal', 'lease', '${partner}'),
			('${keyedDeal}', 'Example keyed deal', 'lease', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${ambiguousDeal}', '2000-01-01T12:00Z', 'negotiation'),
			('${keyedDeal}', '2000-01-01T12:00Z', 'negotiation');
		set local engine.job = 'workflow_suggestions';
		set local role engine;
		insert into proposal (id, kind, evidence, proposed_by_job, deal_id, what, todo_key) values
			('${mapped}', 'workflow_step', 'Example evidence', 'workflow_suggestions', '${deal}', 'Signed representation agreement', null),
			('${ambiguous}', 'workflow_step', 'Example evidence', 'workflow_suggestions', '${ambiguousDeal}', 'Example ambiguous wording', null);
		commit;
		begin;
		set local engine.user_id = '${partner}';
		set local role engine;
		update proposal set status = 'dismissed' where id = '${mapped}';
		commit;
	`);
	const runWriter = (request: string) =>
		save({ job: "workflow_suggestions" }, "deals/workflow-suggestions", {
			idempotency_key: request,
		});
	const pendingKey = async (dealId: string) =>
		(
			await db.query<{ id: string; todo_key: string | null }>(
				"select id, todo_key from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'",
				[dealId],
			)
		).rows[0];
	assert.deepEqual(await runWriter(id(9)), [
		200,
		{ proposed: 1, already_proposed: 1 },
	]);
	assert.deepEqual(await pendingKey(ambiguousDeal), {
		id: ambiguous,
		todo_key: null,
	});
	const actual = await pendingKey(keyedDeal);
	assert.ok(actual);
	assert.equal(actual.todo_key, "loi_submission");
	const keyed = actual.id;
	const proposal = () =>
		db.query(
			"select id, status, what, decided_by_user_id, decided_at, todo_key from proposal where id = any($1) order by id",
			[[mapped, ambiguous, keyed]],
		);
	const beforeMapping = (await proposal()).rows;
	await assert.rejects(db.query(reconcile), {
		code: "23514",
		message: "Workflow proposals need a reviewed to-do key before enforcement",
	});
	await db.query("rollback");
	assert.deepEqual((await proposal()).rows, beforeMapping);
	assert.deepEqual(
		(
			await db.query(
				"select distinct todo_key from workflow_baseline() where label = 'Example ambiguous wording' order by todo_key",
			)
		).rows,
		[{ todo_key: "executed_comp" }, { todo_key: "move_in" }],
	);
	assert.deepEqual(
		(
			await db.query(`
		select p.id from proposal p where p.kind = 'workflow_step' and p.todo_key is null and not exists (
			select from workflow_baseline() b where b.label = p.what group by b.label having count(distinct b.todo_key) = 1
		)`)
		).rows,
		[{ id: ambiguous }],
	);

	await db.query(`
		create temporary table workflow_proposal_key_review (
			proposal_id uuid primary key,
			todo_key text not null
		);
		insert into workflow_proposal_key_review values ('${ambiguous}', 'executed_comp');
	`);
	await db.query(reconcile);
	await db.query(reconcile);
	assert.deepEqual(
		(await proposal()).rows,
		beforeMapping.map((row) => ({
			...row,
			todo_key:
				row.todo_key ??
				(row.id === mapped ? "representation" : "executed_comp"),
		})),
	);
	assert.deepEqual(
		(
			await db.query(
				"select todo_key, settled from deal_todo_progress where deal_id = $1",
				[deal],
			)
		).rows,
		[{ todo_key: "representation", settled: true }],
	);
	await assert.rejects(
		db.query(`
		begin;
		set local engine.job = 'workflow_suggestions';
		set local role engine;
		insert into proposal (kind, evidence, proposed_by_job, deal_id, what)
		values ('workflow_step', 'Example evidence', 'workflow_suggestions', '${deal}', 'Example unkeyed proposal');
		commit;
	`),
		{ constraint: "workflow_proposal_requires_key" },
	);
	await db.query("rollback");

	const afterEnforcement = id(10);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id)
		values ('${afterEnforcement}', 'Example after enforcement', 'lease', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase)
		values ('${afterEnforcement}', '2000-01-01T12:00Z', 'negotiation');
		commit;
	`);
	assert.deepEqual(await runWriter(id(11)), [
		200,
		{ proposed: 2, already_proposed: 1 },
	]);
	const reconciled = (await proposal()).rows.find(
		(row) => row.id === ambiguous,
	);
	assert.equal(reconciled?.status, "withdrawn");
	assert.equal(reconciled?.todo_key, "executed_comp");
	assert.equal((await pendingKey(ambiguousDeal))?.todo_key, "loi_submission");
	assert.equal(
		(await pendingKey(afterEnforcement))?.todo_key,
		"loi_submission",
	);
});
