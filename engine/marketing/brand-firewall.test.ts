import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import { copyTest, useFixturePartners } from "../test-copy.ts";
import { brandFirewall, readBrandTerms } from "./brand-firewall.ts";

const brand = {
	company_terms: ["Café Example", "example.test", "Café Example"],
	x_handles: [
		"@example_field",
		"example_notes",
		"example_weekly",
		"example_field",
	],
};

test("X flags company terms in input order at Unicode letter and digit boundaries", () => {
	assert.deepEqual(
		brandFirewall({
			platform: "x",
			text: "See example.TEST: (CAFE\u0301 EXAMPLE), Café Example and @example_field.",
			brand,
		}),
		["company_term:Café Example", "company_term:example.test"],
	);
	assert.deepEqual(
		brandFirewall({
			platform: "x",
			text: "αcafé example, cafe\u0301 example２ and exampleXtest",
			brand,
		}),
		[],
	);
});

test("other platforms flag X mentions and profile links in handle order", () => {
	for (const platform of ["linkedin", "facebook", "instagram"]) {
		assert.deepEqual(
			brandFirewall({
				platform,
				text: "Find x.com/EXAMPLE_NOTES, (@Example_Field) and https://twitter.com/example_weekly.",
				brand,
			}),
			[
				"x_handle:example_field",
				"x_handle:example_notes",
				"x_handle:example_weekly",
			],
		);
		assert.deepEqual(
			brandFirewall({
				platform,
				text: "example_field, a@example_field, _@example_field, @example_field_2, x.com/example_notes2 and Café Example",
				brand,
			}),
			[],
		);
	}
});

test("brand terms precede company handles, with each group and all X handles sorted", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();
	await useFixturePartners(db);
	await db.query(`
		set engine.job = 'old_system';
		insert into brand_term (term) values ('Zest Example'), ('Moss Example');
		insert into party (id, kind, name) values
			('00000000-0000-4000-8000-000000000201', 'company', 'Example Firm'),
			('00000000-0000-4000-8000-000000000202', 'person', 'Example Partner');
		insert into app_user (id, slug) values
			('00000000-0000-4000-8000-000000000202', 'partner_a');
		insert into social_account (owner_party_id, handle, platform) values
			('00000000-0000-4000-8000-000000000201', 'example_z', 'linkedin'),
			('00000000-0000-4000-8000-000000000201', 'example_a', 'facebook'),
			('00000000-0000-4000-8000-000000000202', 'example_personal', 'linkedin'),
			('00000000-0000-4000-8000-000000000202', 'example_x_z', 'x'),
			('00000000-0000-4000-8000-000000000202', 'example_x_a', 'x');
	`);
	assert.deepEqual(
		await nextTransaction(connectionString, "job", readBrandTerms),
		{
			company_terms: ["Moss Example", "Zest Example", "example_a", "example_z"],
			x_handles: ["example_x_a", "example_x_z"],
		},
	);
});
