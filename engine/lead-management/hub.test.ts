import assert from "node:assert/strict";
import { test } from "node:test";
import { leadSopsSchema } from "../../shared/lead-management.ts";
import { nextTransaction } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { candidateQuery, candidates, categories } from "./hub.ts";
import { leadSops } from "./sops.ts";

test("stored reservoir filters page deterministically and group over the unreviewed rows", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (source, source_key, source_row, name, qualification, status, reason)
		select 'nppes-weekly', 'candidate-' || x,
			jsonb_build_object('play_category', 'associate', 'vertical', 'dental', 'county', 'Example County',
				'practice_name', 'Example Practice', 'email', 'candidate-' || x || '@example.test'),
			'Example ' || x, 'Example', case when x = 4 then 'suppressed' else 'unreviewed' end, case when x = 4 then 'existing_party' end
		from generate_series(1, 4) x;
		insert into candidate_email_check (email, status, provider, checked_at)
		values ('candidate-1@example.test', 'verified', 'millionverifier', now()),
			('candidate-2@example.test', 'mx_ok', 'local-mx', now());
	`);
	await nextTransaction(database.connectionString, "job", async (tx) => {
		const tiles = await categories(tx);
		assert.partialDeepStrictEqual(
			tiles.categories.find((tile) => tile.play_category === "associate"),
			{
				total: 3,
				verified_email: 1,
				email_ready: 2,
			},
		);
		assert.partialDeepStrictEqual(
			tiles.associate_verticals.find((tile) => tile.vertical === "dental"),
			{ total: 3 },
		);
		const filters = {
			play: "associate",
			vertical: "dental",
			county: "Example County",
			q: "example practice",
			limit: 2,
		};
		const first = await candidates(tx, candidateQuery.parse(filters));
		assert.equal(first.candidates.length, 2);
		assert.ok(first.next_cursor);
		const second = await candidates(
			tx,
			candidateQuery.parse({ ...filters, cursor: first.next_cursor }),
		);
		assert.equal(second.candidates.length, 1);
		assert.equal(second.next_cursor, null);
		assert.equal(
			new Set([...first.candidates, ...second.candidates].map(({ id }) => id))
				.size,
			3,
		);
		const verified = await candidates(
			tx,
			candidateQuery.parse({ ...filters, email_status: "verified" }),
		);
		assert.deepEqual(
			verified.candidates.map(({ name }) => name),
			["Example 1"],
		);
	});
});

test("candidate pages accept the approved filters and cap the page at 50", () => {
	assert.equal(
		candidateQuery.parse({
			play: "associate",
			vertical: "medical",
			email_status: "verified",
		}).limit,
		50,
	);
	assert.equal(candidateQuery.safeParse({ limit: "51" }).success, false);
	assert.equal(
		candidateQuery.safeParse({ action_channel: "cold_phone" }).success,
		false,
	);
});

test("SOPs have valid, reachable decision and instruction steps", () => {
	for (const sop of leadSopsSchema.parse(leadSops).sops) {
		const steps = new Map(sop.steps.map((step) => [step.id, step]));
		const pending = [sop.entry_step_id];
		const visited = new Set<string>();
		while (pending.length) {
			const id = pending.pop();
			if (!id || visited.has(id)) continue;
			const step = steps.get(id);
			assert.ok(step, id);
			visited.add(id);
			if (step.kind === "decision")
				pending.push(...step.choices.map(({ next_step_id }) => next_step_id));
			else if (step.next_step_id) pending.push(step.next_step_id);
		}
		assert.equal(visited.size, sop.steps.length);
	}
});
