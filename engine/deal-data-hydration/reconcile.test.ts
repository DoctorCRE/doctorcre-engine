import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import {
	candidateIdentity,
	hydrationUuid,
	survivor,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import {
	applyReviewed,
	type Build,
	dryRun,
} from "../../scripts/deal-data-hydration.ts";
import type { DB } from "../next-database.d.ts";
import { copyTest } from "../test-copy.ts";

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
		assert.match(
			hydrationUuid("next_step", source),
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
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

export async function seedHydration(connection: pg.Client) {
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
	] = Array.from({ length: 9 }, () => randomUUID());
	await connection.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${owner}', 'person', 'Sample Partner', null), ('${client}', 'company', 'Sample Practice', 'referral');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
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
		const build: Build = {
			manifest: {
				sourceSnapshot: "snapshot",
				destination: fixture.database,
				businessDate: "2031-05-06",
				deals: [deal, failing],
				facts: [],
			},
			sourceDigest: "snapshot",
			revision: "checked-head",
			preflight: async () => {},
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
		};
		const report = await dryRun(db, build);
		assert.equal(report.coverage[0]?.eligible, 2);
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
		assert.equal(again.coverage[0]?.covered, 1);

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
