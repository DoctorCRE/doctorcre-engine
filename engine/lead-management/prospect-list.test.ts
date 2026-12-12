import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { nextTransaction } from "../next-connection.ts";
import type { WriterEnv } from "../save.ts";
import { copyTest } from "../test-copy.ts";
import { candidateQuery, candidates, categories } from "./hub.ts";
import { leadManagement } from "./routes.ts";

async function fixture(t: TestContext) {
	const database = copyTest();
	t.after(database.cleanup);
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-01T12:00:00Z"),
	});
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		select 'costar-lease-csv', name,
			jsonb_build_object('play_category', play, 'vertical', 'dental', 'county', county, 'email', email),
			name, 'Example', estimate::date, case when estimate is not null then 'Example source' end
		from (values
			('Juniper', 'lease_renewal', 'Example County', 'juniper@example.test', '2026-12-01'),
			('Alder', 'lease_renewal', 'Example County', 'alder@example.test', '2028-11-30'),
			('Birch', 'lease_renewal', 'Example County', null, '2027-12-01'),
			('Cedar', 'lease_renewal', 'Example County', 'cedar@example.test', '2028-12-01'),
			('Spruce', 'lease_renewal', 'Other County', null, '2026-11-30'),
			('Fir', 'lease_renewal', 'Other County', null, null),
			('Magnolia', 'associate', 'Other County', null, '2027-01-01')
		) data(name, play, county, email, estimate);
		insert into candidate_email_check (email, status, provider, checked_at) values
			('juniper@example.test', 'verified', 'millionverifier', now()),
			('alder@example.test', 'mx_ok', 'local-mx', now()),
			('cedar@example.test', 'verified', 'millionverifier', now());
		insert into party (id, name, kind)
			values ('00000000-0000-4000-8000-000000000274', 'Example Partner', 'person');
		insert into app_user (id, slug, is_account_partner)
			values ('00000000-0000-4000-8000-000000000274', 'example_partner', true);
		insert into lead_sequence (id, slug, name, play_category)
			values ('00000000-0000-4000-8000-000000000275', 'example-renewal', 'Example Renewal', 'lease_renewal');
		insert into lead_sequence_enrollment (sequence_id, candidate_id, owner_user_id, recipient_email,
			status, approved_by_user_id, approved_at, batch_id)
		select '00000000-0000-4000-8000-000000000275', id, '00000000-0000-4000-8000-000000000274',
			source_row->>'email', 'active', '00000000-0000-4000-8000-000000000274', now(), gen_random_uuid()
		from candidate where name in ('Juniper', 'Cedar');
	`);
	return database.connectionString;
}

test("every renewal tile count uses the same window as its list while the reservoir includes other dates", async (t) => {
	await nextTransaction(await fixture(t), "job", async (tx) => {
		const all = await candidates(tx, candidateQuery.parse({}));
		const renewals = await candidates(
			tx,
			candidateQuery.parse({ play: "lease_renewal", lease_window: "24m" }),
		);
		const tiles = await categories(tx, "lead-hub-categories.v2");
		const legacy = await categories(tx);
		assert.deepEqual(renewals.candidates.map(({ name }) => name).sort(), [
			"Alder",
			"Birch",
			"Juniper",
		]);
		assert.equal(
			tiles.categories.reduce((total, tile) => total + tile.total, 0),
			all.candidates.length,
		);
		assert.deepEqual(tiles.lease_renewal_24m, {
			total: renewals.candidates.length,
			email_ready: 2,
			verified_email: 1,
			walk_in: 1,
			in_sequence: 1,
			lease_24m: 3,
		});
		assert.deepEqual(legacy.categories, tiles.categories);
		assert.equal(
			legacy.categories.find(
				({ play_category }) => play_category === "lease_renewal",
			)?.total,
			6,
		);
		assert.equal("lease_renewal_24m" in legacy, false);
	});
});

test("prospect search matches county and composes with exact county, specialty and email checks", async (t) => {
	const connectionString = await fixture(t);
	const router = new Hono<WriterEnv>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: "example_partner", display: "Example Partner" });
		await next();
	});
	router.route("/", leadManagement);
	const path = "/lead-management/candidates/search";
	const request = {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			q: "Example County",
			county: " EXAMPLE County ",
			vertical: "dental",
			email_status: "mx_ok",
		}),
	};
	assert.equal((await leadManagement.request(path, request)).status, 403);
	const response = await router.request(path, request, {
		DATABASE: { connectionString },
	});
	assert.equal(response.status, 200, await response.clone().text());
	const result = await response.json<{
		candidates: { name: string; email_status: string }[];
	}>();
	assert.deepEqual(
		result.candidates.map(({ name, email_status }) => [name, email_status]),
		[["Alder", "mx_ok"]],
	);
});
