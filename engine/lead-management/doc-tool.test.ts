import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { reservoirSearchInput, searchLeadReservoir } from "./doc-tool.ts";

test("Ask Doc counts the full match, caps results and keeps contact data private", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, kind, name) values ('00000000-0000-4000-8000-000000000201', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner)
		values ('00000000-0000-4000-8000-000000000201', 'example_partner', true);
		insert into candidate (source, source_key, source_row, name, qualification, created_at)
		select 'nppes-weekly', 'doc-' || n,
			jsonb_build_object('play_category', 'associate', 'vertical', 'dental', 'county', 'Example County',
				'practice_name', 'Example Practice', 'email', 'doc-' || n || '@example.test', 'phone', '850-555-0101'),
			'Example ' || n, 'Example', now() - make_interval(hours => n)
		from generate_series(1, 30) n
	`);
	assert.equal(
		reservoirSearchInput.safeParse({ since_days: 0 }).success,
		false,
	);
	assert.equal(reservoirSearchInput.safeParse({ limit: 1 }).success, false);
	await nextPartnerRead(
		database.connectionString,
		"example_partner",
		async (tx) => {
			const input = reservoirSearchInput.parse({
				play: "associate",
				vertical: "dental",
				county: "Example",
				query: "practice",
			});
			const result = await searchLeadReservoir(tx, input);
			assert.equal(result.total, 30);
			assert.equal(result.candidates.length, 25);
			assert.equal(result.candidates[0]?.name, "Example 1");
			assert.ok(
				result.candidates.every(
					({ id, open_url }) => open_url === `/leads/${id}`,
				),
			);
			assert.doesNotMatch(
				JSON.stringify(result),
				/@example\.test|850-555-0101/,
			);
			assert.deepEqual(
				await searchLeadReservoir(tx, { ...input, email_status: "verified" }),
				{ total: 0, candidates: [] },
			);
		},
	);
});

test("the opportunity brief keeps nearby material out of the case and offers research for a held practice", async (t) => {
	const { opportunityDatabase, weeklyFixture } = await import(
		"../opportunities/fixture.ts"
	);
	const { readOpportunityProfile } = await import("../opportunities/week.ts");
	const { briefOpportunity } = await import("./doc-tool.ts");
	const database = await opportunityDatabase(t);
	await nextPartnerRead(database.connectionString, "blake", async (tx) => {
		const { blake, bayou, week, at } = weeklyFixture;
		const profile = await readOpportunityProfile(tx, blake, bayou, week, at);
		assert.ok(profile);
		const brief = briefOpportunity(profile);
		assert.match(brief.next_step, /research/);
		assert.ok(brief.support.some(({ text }) => /PECOS/.test(text)));
		assert.doesNotMatch(
			JSON.stringify(brief),
			/Private spring wording|Navarre medical office permit/,
		);
	});
});
