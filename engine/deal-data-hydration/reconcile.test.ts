import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type TestContext, test } from "node:test";
import { URL } from "node:url";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import {
	candidateIdentity,
	digest,
	hydrationUuid,
	survivor,
	targetIdentity,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import { preflight } from "../../scripts/deal-data-hydration/workflow.ts";
import {
	applyReviewed,
	type Build,
	dryRun,
	prepareHydration,
} from "../../scripts/deal-data-hydration.ts";
import type { DB } from "../next-database.d.ts";
import { copyTest, readSchema } from "../test-copy.ts";

if (import.meta.main)
	test("source identity excludes the revision and encodes RFC 3986 path segments", () => {
		const source = {
			kind: "book / notes!",
			record: "item#1",
			revision: "before",
		};
		assert.equal(
			candidateIdentity("next_step", source),
			"urn:doctorcre:deal-hydration:v1/next_step/book%20%2F%20notes%21/item%231",
		);
		assert.equal(
			hydrationUuid("next_step", source),
			"9a2eb68f-e129-5e59-9f3c-982223539634",
		);
		assert.equal(
			hydrationUuid("next_step", source),
			hydrationUuid("next_step", { ...source, revision: "after" }),
		);
		const id = randomUUID();
		assert.equal(
			hydrationUuid("next_step", { ...source, record: id }),
			hydrationUuid("next_step", { ...source, record: id.toUpperCase() }),
		);
		assert.equal(
			survivor(
				"a",
				new Map([
					["a", { id: "a", merged_into: "b" }],
					["b", { id: "b", merged_into: "a" }],
				]),
			),
			null,
		);
	});

export async function hydrationFixture(t: TestContext) {
	const fixture = copyTest();
	await fixture.setup();
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: fixture.connectionString,
				options: "-c search_path=next,pg_temp -c timezone=UTC",
			}),
		}),
	});
	t.after(async () => {
		await db.destroy();
		await fixture.cleanup();
	});
	return { db, fixture, ...(await seedHydration(fixture.db)) };
}

if (import.meta.main)
	test("a reviewed hydration batch above 100 inserts is refused before saving any changes", async (t) => {
		const { db, fixture, deal } = await hydrationFixture(t);
		const properties = Array.from({ length: 101 }, () => randomUUID());
		await fixture.db.query("begin; set local engine.job = 'old_system'");
		await fixture.db.query(
			"insert into property (id, address) select id, 'Example property ' || n from unnest($1::uuid[]) with ordinality as p(id, n)",
			[properties],
		);
		await fixture.db.query("commit");
		const { runner } = await hydrationBuild(fixture, {
			deals: [deal],
			facts: [],
			sources: ["example"],
			prepare: async () =>
				properties.map((property) => ({
					table: "deal_property",
					deal,
					source: { kind: "example", record: property, revision: "snapshot" },
					vacancy: "reviewed absence",
					key: { deal_id: deal, property_id: property },
					after: { deal_id: deal, property_id: property },
				})),
		});
		const report = await dryRun(db, runner);
		assert.equal(
			report.candidates.filter(({ state }) => state === "insert").length,
			101,
		);
		await assert.rejects(applyReviewed(db, runner, report), /100 inserts/);
		assert.equal(
			(await fixture.db.query("select from deal_property")).rowCount,
			0,
		);
	});

export async function seedHydration(
	connection: pg.Client,
	dealIds?: readonly [string, string],
) {
	const [
		owner,
		client,
		deal,
		failing,
		property,
		missing,
		step,
		otherStep,
		outside,
	] = Array.from({ length: 9 }, (_, index) =>
		index === 2
			? (dealIds?.[0] ?? randomUUID())
			: index === 3
				? (dealIds?.[1] ?? randomUUID())
				: randomUUID(),
	);
	await connection.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${owner}', 'person', 'Sample Partner', null), ('${client}', 'company', 'Sample Practice', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into phase (slug, label) values ('research', 'Research');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Sample Deal A', '${owner}'), ('${failing}', 'Sample Deal B', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2031-04-30', 'research'), ('${failing}', '2031-04-30', 'research');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client'), ('${failing}', '${client}', 'client');
		commit`);
	assert.ok(
		owner &&
			client &&
			deal &&
			failing &&
			property &&
			missing &&
			step &&
			otherStep &&
			outside,
	);
	return {
		owner,
		client,
		deal,
		failing,
		property,
		missing,
		step,
		otherStep,
		outside,
	};
}

if (import.meta.main)
	test("preview, atomic apply, recovery and an independent deal's constraint refusal", async (t) => {
		const {
			db,
			fixture,
			owner,
			deal,
			failing,
			property,
			missing,
			step,
			otherStep,
			outside,
		} = await hydrationFixture(t);
		const source = (record: string) => ({
			kind: "example",
			record,
			revision: "snapshot",
		});
		const { runner: build } = await hydrationBuild(fixture, {
			deals: [deal, failing],
			facts: [],
			sources: ["example"],
			prepare: async () => [
				{
					table: "next_step",
					deal,
					source: source(step),
					vacancy: "reviewed absence",
					key: { id: step },
					after: {
						id: step,
						deal_id: deal,
						owner_party_id: owner,
						what: "Check sample layout",
						due_on: "2031-05-08",
					},
				},
				{
					table: "next_step",
					deal: failing,
					source: source(otherStep),
					vacancy: "reviewed absence",
					key: { id: otherStep },
					after: {
						id: otherStep,
						deal_id: failing,
						owner_party_id: owner,
						what: "Check mock layout",
						due_on: "2031-05-08",
					},
				},
				{
					table: "deal_property",
					deal: failing,
					source: source(property),
					vacancy: "reviewed absence",
					key: { deal_id: failing, property_id: missing },
					after: { deal_id: failing, property_id: missing },
					dependencies: [{ table: "next_step", key: { id: otherStep } }],
				},
				{
					table: "next_step",
					deal: outside,
					source: source(outside),
					vacancy: "reviewed absence",
					key: { id: outside },
					after: { id: outside, deal_id: outside },
				},
			],
		});
		const report = await dryRun(db, build);
		assert.deepEqual(Object.keys(report.scope).sort(), [deal, failing].sort());
		assert.equal(
			report.candidates.filter((row) => row.state === "insert").length,
			3,
		);
		assert.equal((await fixture.db.query("select from next_step")).rowCount, 0);
		const outcomes = await applyReviewed(db, build, report);
		assert.equal(
			outcomes.find((row) => row.deal === deal)?.status,
			"committed",
		);
		assert.equal(
			outcomes.find((row) => row.deal === failing)?.status,
			"constraint_refusal",
		);
		assert.deepEqual(
			(await fixture.db.query("select id, changed_by_job from next_step")).rows,
			[{ id: step, changed_by_job: "old_system" }],
		);
		assert.equal(
			(await applyReviewed(db, build, report)).find((row) => row.deal === deal)
				?.status,
			"already_committed",
		);
		const again = await dryRun(db, build);
		assert.deepEqual(
			again.candidates
				.filter(
					({ state, table }) =>
						table === "next_step" && state === "already_present",
				)
				.map(({ deal }) => deal),
			[deal],
		);

		await fixture.db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		delete from next_step where id = '${step}';
		commit`);
		assert.equal(
			(await dryRun(db, build)).candidates.find((row) => row.deal === deal)
				?.state,
			"protected",
		);
		assert.equal(
			(await applyReviewed(db, build, report)).find((row) => row.deal === deal)
				?.status,
			"stale",
		);
	});

export async function hydrationBuild(
	fixture: Pick<ReturnType<typeof copyTest>, "db" | "connectionString">,
	{
		facts,
		deals,
		sources,
		unavailable = [],
		prepare = prepareHydration(async () => null),
		check = async () => {},
	}: {
		facts: unknown[];
		deals: string[];
		sources: string[];
		unavailable?: {
			deal: string;
			source: string;
			reason: "unreadable";
			locator: string;
		}[];
		prepare?: Build["prepare"];
		check?: Build["preflight"];
	},
) {
	const code = {
		link: digest(
			await readFile(
				new URL("../../engine/activity/link-ladder.ts", import.meta.url),
			),
		),
		parse: digest(
			await readFile(
				new URL("../../engine/deals/lease-candidate.ts", import.meta.url),
			),
		),
	};
	const { rows: workflows } = await fixture.db.query<{
		workflow: string;
		version: number;
	}>(`select w.id as workflow, r.version from workflow w
		cross join lateral current_knowledge_revision(w.id) r order by w.id`);
	const connection = new URL(fixture.connectionString);
	const manifest = {
		sourceSnapshot: "sample_snapshot",
		destination: `${connection.hostname}:${connection.port || "5432"}/${connection.pathname.slice(1)}`,
		businessDate: "2031-05-06",
		cutoff: "2031-05-05T12:00:00-05:00",
		rules: { ...code, workflows },
		sources: sources.map((kind) => ({
			kind,
			digest: digest(`synthetic ${kind} archive`),
		})),
		unavailable,
		facts,
	};
	// The pinned runner needs its review list to reach its scope logic.
	const inProcess = { ...manifest, deals };
	return {
		manifest,
		runner: {
			manifest: inProcess,
			code,
			revision: "synthetic_run_revision",
			sourceDigest: digest(JSON.stringify(manifest)),
			preflight: check,
			prepare,
		} satisfies Build & { code: typeof code },
	};
}

export const privateName = "Sample Cedar Requirements";
export const sourceRecord = "sample-archive-record-27";
export const privateLocator = "sample/archive/unreadable-28";
const portfolioIds = {
	open: "10000000-0000-4000-8000-000000000001",
	parked: "20000000-0000-4000-8000-000000000002",
	closed: "30000000-0000-4000-8000-000000000003",
	lost: "40000000-0000-4000-8000-000000000004",
};

export function spaceFact(deal: string, record = sourceRecord) {
	return {
		kind: "space_need",
		deal,
		id: randomUUID(),
		source: { kind: "old_system", record, revision: "sample_revision" },
		vacancy: "independent sample review",
		mappedDeal: deal,
		name: privateName,
		minSf: 900,
		maxSf: 1500,
		spaceType: null,
		market: null,
		rate: null,
		mustHaves: null,
		vendor: null,
	};
}

export async function portfolioFixture(
	t: TestContext,
	fixture: Omit<ReturnType<typeof copyTest>, "database"> = copyTest(),
) {
	await fixture.setup();
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: fixture.connectionString,
				options: "-c search_path=next,pg_temp -c timezone=UTC",
				types: {
					// The generated DB type represents a calendar day as a string.
					getTypeParser: (oid, format) =>
						oid === pg.types.builtins.DATE && format !== "binary"
							? (value: string) => value
							: pg.types.getTypeParser(oid, format),
				},
			}),
		}),
	});
	t.after(async () => {
		await db.destroy();
		await fixture.db.query("rollback");
		await fixture.cleanup();
	});
	const { closed, lost } = portfolioIds;
	const {
		owner,
		client,
		deal: open,
		failing: parked,
		outside,
	} = await seedHydration(fixture.db, [portfolioIds.open, portfolioIds.parked]);
	await fixture.db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		update deal set parking_reason = 'client_paused' where id = '${parked}';
		select set_config('engine.user_id', '', true), set_config('engine.job', 'old_system', true);
		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Lost');
		insert into deal (id, name, owner_user_id) values
			('${closed}', 'Sample Won Deal', '${owner}'),
			('${lost}', 'Sample Lost Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${closed}', '${client}', 'client'), ('${lost}', '${client}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${closed}', '2031-04-30', 'closed', null),
			('${lost}', '2031-04-30', 'dead', 'Sample search ended');
		insert into outside_id (source, value, party_id) values ('old_system', '${owner}', '${owner}');
		commit`);
	await fixture.db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const expectedScope = [
		{ deal_id: open, cohort: "open", parked: false, phase: "research" },
		{ deal_id: parked, cohort: "open", parked: true, phase: "research" },
		{ deal_id: closed, cohort: "closed_won", parked: false, phase: "closed" },
		{ deal_id: lost, cohort: "lost", parked: false, phase: "dead" },
	].sort((a, b) => a.deal_id.localeCompare(b.deal_id));
	const dealIds = expectedScope.map(({ deal_id }) => deal_id);
	const build = (
		facts: unknown[],
		unavailable: Parameters<typeof hydrationBuild>[1]["unavailable"] = [],
	) =>
		hydrationBuild(fixture, {
			facts,
			unavailable,
			deals: dealIds,
			sources: ["old_system"],
			check: preflight,
		});

	const action = (deal: string, what = "Review sample layout") => ({
		kind: "legacy_action",
		id: randomUUID(),
		deal,
		legacyDeal: deal,
		legacyOwner: owner,
		source: {
			kind: "old_system",
			record: `sample-action-${deal}`,
			revision: "sample_revision",
		},
		vacancy: "independent sample review",
		what,
		dueOn: "2031-05-08",
		status: "open",
		holdUntil: null,
		itemTitle: null,
	});

	async function startWorkflow() {
		const workflow = randomUUID();
		await fixture.db.query(`begin; set local engine.job = 'old_system';
			insert into deal_kind (slug, label) values ('lease', 'Lease');
			insert into phase (slug, label)
				select distinct phase, phase from workflow_baseline() where 'lease' = any(templates)
				on conflict (slug) do nothing;
			update deal set kind = 'lease' where id = '${open}';
			insert into knowledge_item (id, kind) values ('${workflow}', 'workflow');
			insert into workflow (id, deal_kind, selector) values ('${workflow}', 'lease', 'standard');
			commit`);
		await publish(1);
		return { workflow, publish };
		async function publish(version: number) {
			const day = version === 1 ? "2000-01-01" : "2000-01-02";
			await fixture.db.query(`begin; set local engine.user_id = '${owner}';
				insert into knowledge_revision (item_id, title) values ('${workflow}', 'Sample workflow');
				insert into knowledge_revision_topic (item_id, version, topic) values ('${workflow}', ${version}, 'deal_workflow');
				insert into knowledge_source (item_id, version, locator) values ('${workflow}', ${version}, 'sample-rule-source');
				insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
					select '${workflow}', ${version}, todo_key, phase,
						row_number() over (partition by phase order by placement), label, true
					from workflow_baseline() where 'lease' = any(templates);
				select from decide_knowledge_revision('${workflow}', ${version}, 'draft', 'proposed');
				select from decide_knowledge_revision('${workflow}', ${version}, 'proposed', 'approved', '${day}', '${day}');
				commit`);
			assert.deepEqual(
				(
					await fixture.db.query(
						"select version from current_knowledge_revision($1)",
						[workflow],
					)
				).rows,
				[{ version }],
			);
		}
	}

	return {
		db,
		fixture,
		owner,
		open,
		parked,
		closed,
		lost,
		outside,
		dealIds,
		expectedScope,
		build,
		action,
		startWorkflow,
	};
}

if (import.meta.main) {
	test("preview scopes all four deal states and names an outside deal", async (t) => {
		const { db, outside, expectedScope, build } = await portfolioFixture(t);
		const facts = [
			...expectedScope.map(({ deal_id }) =>
				spaceFact(deal_id, `sample-${deal_id}`),
			),
			spaceFact(outside),
		];
		const { runner } = await build(facts);
		const report = await dryRun(db, runner);
		assert.deepEqual(
			Object.entries(report.scope).map(([deal_id, entry]) => ({
				deal_id,
				cohort: entry.cohort,
				parked: Reflect.get(entry, "parked"),
				phase: entry.phase,
			})),
			expectedScope,
		);
		assert.deepEqual(
			report.candidates.map(({ deal, state }) => ({ deal, state })),
			[
				...expectedScope.map(({ deal_id }) => ({
					deal: deal_id,
					state: "insert",
				})),
				{ deal: outside, state: "out_of_scope" },
			],
		);
		assert.equal(
			report.candidates.find(({ deal }) => deal === outside)?.reason,
			"deal is not in the portfolio",
		);
	});

	test("each deal holds its row lock and a failed second bundle resumes without duplicate writes", async (t) => {
		const { db, fixture, open, closed, action, build } =
			await portfolioFixture(t);
		const first = spaceFact(open, "first-bundle");
		const next = spaceFact(closed, "second-bundle");
		const firstAction = action(open);
		const nextAction = action(closed);
		const { runner } = await build([first, firstAction, next, nextAction]);
		const report = await dryRun(db, runner);
		const simulatedFailure = new Error(
			"sample interruption before the second bundle writes",
		);
		let observedFirstLock = false;
		let observedSecondLock = false;
		const assertLocked = async (deal: string) => {
			await assert.rejects(
				fixture.db.query(
					"select id from deal where id = $1 for update nowait",
					[deal],
				),
				{ code: "55P03" },
			);
		};
		await assert.rejects(
			applyReviewed(
				db,
				{
					...runner,
					preflight: async (tx) => {
						await runner.preflight(tx);
						const access = await sql<{
							mode: string;
						}>`select current_setting('transaction_read_only') as mode`.execute(
							tx,
						);
						// The whole-run preflight runs before either deal is locked.
						if (access.rows[0]?.mode === "on") return;
						const persisted = await fixture.db.query(
							"select id from space_need",
						);
						if (!persisted.rowCount) {
							await assertLocked(open);
							observedFirstLock = true;
						} else {
							assert.deepEqual(persisted.rows, [{ id: first.id }]);
							assert.deepEqual(
								(await fixture.db.query("select id from next_step")).rows,
								[{ id: firstAction.id }],
							);
							await assertLocked(closed);
							observedSecondLock = true;
							throw simulatedFailure;
						}
					},
				},
				report,
			),
			simulatedFailure,
			"apply must reach the closed deal after committing the open deal",
		);
		assert.equal(observedFirstLock, true);
		assert.equal(observedSecondLock, true);
		const rows = async () =>
			(
				await fixture.db.query(
					"select id from space_need union all select id from next_step order by id",
				)
			).rows.map(({ id }) => id);
		assert.deepEqual(await rows(), [first.id, firstAction.id].sort());
		const keys = (space: typeof first, step: typeof firstAction) => [
			targetIdentity({ table: "space_need", key: { id: space.id } }),
			targetIdentity({ table: "next_step", key: { id: step.id } }),
		];
		const recovered = [
			{
				deal: open,
				status: "already_committed",
				keys: keys(first, firstAction),
			},
			{
				deal: closed,
				status: "already_committed",
				keys: keys(next, nextAction),
			},
		];
		assert.deepEqual(await applyReviewed(db, runner, report), [
			recovered[0],
			{ ...recovered[1], status: "committed" },
		]);
		const ids = [first.id, firstAction.id, next.id, nextAction.id].sort();
		assert.deepEqual(await rows(), ids);
		const audit = async () =>
			(
				await fixture.db.query(
					"select id, record, saved_in from change where table_name in ('space_need', 'next_step') order by id",
				)
			).rows;
		const saved = await audit();
		assert.deepEqual(saved.map(({ record }) => record.id).sort(), ids);
		assert.equal(saved[0]?.saved_in, saved[1]?.saved_in);
		assert.equal(saved[2]?.saved_in, saved[3]?.saved_in);
		assert.notEqual(saved[1]?.saved_in, saved[2]?.saved_in);
		assert.deepEqual(await applyReviewed(db, runner, report), recovered);
		assert.deepEqual(await rows(), ids);
		assert.deepEqual(await audit(), saved);
		assert.deepEqual(
			(await dryRun(db, runner)).candidates.map(({ state }) => state),
			Array(4).fill("already_present"),
		);
	});

	test("a newer partner save keeps its value and makes the reviewed deal stale", async (t) => {
		const { db, fixture, owner, closed, build } = await portfolioFixture(t);
		const fact = spaceFact(closed);
		const sibling = spaceFact(closed, "sample-sibling-row");
		const { runner } = await build([fact, sibling]);
		const report = await dryRun(db, runner);
		const name = "Partner reviewed layout";
		await fixture.db.query(`begin; set local engine.user_id = '${owner}';
		select id from deal where id = '${closed}' for update;
		insert into space_need (id, deal_id, name) values ('${fact.id}', '${closed}', '${name}');
		commit`);
		assert.deepEqual(await applyReviewed(db, runner, report), [
			{ deal: closed, status: "stale", keys: [] },
		]);
		assert.deepEqual(
			(
				await fixture.db.query(
					"select id, name, changed_by_user_id, changed_by_job from space_need",
				)
			).rows,
			[{ id: fact.id, name, changed_by_user_id: owner, changed_by_job: null }],
		);
		assert.deepEqual(
			report.candidates.map(({ state }) => state),
			["insert", "insert"],
		);
		const fresh = await dryRun(db, runner);
		assert.partialDeepStrictEqual(
			fresh.candidates.find(({ key }) => key.id === fact.id),
			{
				state: "protected",
				reason: "existing target differs",
				before: { name },
			},
		);
	});

	test("workflow, link and parse pin drift refuses both preview and apply before preparing any rows", async (t) => {
		const { db, fixture, open, build, startWorkflow } =
			await portfolioFixture(t);
		const { publish } = await startWorkflow();
		const { runner } = await build([spaceFact(open)]);
		const report = await dryRun(db, runner);
		assert.equal(report.candidates[0]?.state, "insert");
		for (const pin of ["link", "parse", "workflow"] as const) {
			if (pin === "workflow") await publish(2);
			const changedCode =
				pin === "workflow"
					? runner.code
					: { ...runner.code, [pin]: digest(`changed ${pin} rule`) };
			let prepares = 0;
			const mismatch = {
				...runner,
				code: changedCode,
				prepare: async (tx: Transaction<DB>, facts: unknown[]) => {
					prepares++;
					return runner.prepare(tx, facts);
				},
			};
			const auditBefore = await fixture.db.query(
				"select max(id) as id from change",
			);
			const preview = await Promise.allSettled([dryRun(db, mismatch)]);
			const apply = await Promise.allSettled([
				applyReviewed(db, mismatch, report),
			]);
			assert.deepEqual(
				(await fixture.db.query("select id from space_need")).rows,
				[],
				pin,
			);
			assert.equal(prepares, 0, `${pin} drift reached fact preparation`);
			assert.deepEqual(
				(await fixture.db.query("select max(id) as id from change")).rows,
				auditBefore.rows,
				pin,
			);
			for (const result of [...preview, ...apply]) {
				assert.equal(result.status, "rejected", pin);
				assert.ok(result.reason instanceof Error, pin);
				assert.equal(result.reason.message, "Pinned rules differ", pin);
			}
		}
	});

	test("publishing a workflow revision during apply leaves the next deal stale", async (t) => {
		const { db, fixture, open, parked, owner, build, startWorkflow } =
			await portfolioFixture(t);
		const { publish } = await startWorkflow();
		await fixture.db.query(`begin; set local engine.user_id = '${owner}';
		update deal set parking_reason = null where id = '${parked}'; commit`);
		const [first, next] = [open, parked]
			.sort((a, b) => a.localeCompare(b))
			.map((deal) => spaceFact(deal, deal));
		assert.ok(first && next);
		const { runner } = await build([first, next]);
		const report = await dryRun(db, runner);
		let moved = false;
		const outcomes = await applyReviewed(
			db,
			{
				...runner,
				preflight: async (tx) => {
					await runner.preflight(tx);
					const committed = await fixture.db.query(
						"select from space_need where id = $1",
						[first.id],
					);
					if (committed.rowCount === 1 && !moved) {
						await publish(2);
						moved = true;
					}
				},
			},
			report,
		);
		assert.equal(moved, true, "published after the first deal committed");
		assert.deepEqual(
			outcomes.map(({ deal, status }) => ({ deal, status })),
			[
				{ deal: first.deal, status: "committed" },
				{ deal: next.deal, status: "stale" },
			],
		);
		assert.deepEqual(
			(await fixture.db.query("select id from space_need")).rows,
			[{ id: first.id }],
		);
	});
}
