import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { CompiledQuery } from "kysely";
import { leadSopsSchema } from "../../shared/lead-management.ts";
import { LEAD_HUB_CATEGORIES_V2_VERSION } from "../../shared/lead-management-wire.ts";
import { nextTransaction } from "../next-connection.ts";
import type { WriterEnv } from "../save.ts";
import { copyTest } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { readWithPlans } from "../test-read-plan.ts";
import { candidateQuery, candidates, categories } from "./hub.ts";
import { leadManagement } from "./routes.ts";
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
		assert.deepEqual(
			first.candidates.map(({ do_not_contact }) => do_not_contact),
			[false, false],
		);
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

type Plan = {
	"Relation Name"?: string;
	"Actual Loops": number;
	"Actual Rows": number;
	"Rows Removed by Filter"?: number;
	"Rows Removed by Join Filter"?: number;
	Plans?: Plan[];
};

const nodes = (plan: Plan): Plan[] => [
	plan,
	...(plan.Plans ?? []).flatMap(nodes),
];
const examined = (node: Plan) =>
	node["Actual Loops"] *
	(node["Actual Rows"] +
		(node["Rows Removed by Filter"] ?? 0) +
		(node["Rows Removed by Join Filter"] ?? 0));
const contactLookups = new Set([
	"party_email",
	"party_phone",
	"marketing_inquiry",
]);

test("tiles and prospect pages read each prospect once however many emails were checked", async (t) => {
	const { db, setup, cleanup, readerUrl, connectionString } = doorTest();
	t.after(cleanup);
	await setup();
	const prospects = 120;
	const partner = "00000000-0000-4000-8000-000000000001";
	await db.query(`
		set engine.job = 'lead_radar';
		insert into party (id, name, kind) values ('${partner}', 'Example Partner', 'person');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'example_partner', true);
		insert into party_email (party_id, address, label) values ('${partner}', 'prospect-1@example.test', 'work');
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'fixture', 'prospect-' || n, jsonb_build_object('email', ' Prospect-' || n || '@example.test',
				'phone', '850-555-' || lpad(n::text, 4, '0'), 'practice_name', 'Example Practice'),
			'Example ' || n, 'Example'
		from generate_series(1, ${prospects}) n;
		insert into candidate_email_check (email, status, provider, checked_at)
		select 'prospect-' || n || '@example.test', 'verified', 'millionverifier', now()
		from generate_series(1, ${prospects}) n;
		-- Production plans from statistics; a fresh table hides the slow plan.
		analyze candidate, candidate_email_check;
	`);
	const { result, queries } = await readWithPlans(
		readerUrl,
		partner,
		async (tx) => ({
			tiles: await categories(tx, LEAD_HUB_CATEGORIES_V2_VERSION),
			page: await candidates(tx, candidateQuery.parse({})),
		}),
		() => false,
	);
	assert.equal(
		result.tiles.categories.reduce((total, tile) => total + tile.total, 0),
		prospects - 1,
	);
	assert.equal(
		result.tiles.categories.reduce(
			(total, tile) => total + tile.verified_email,
			0,
		),
		prospects - 1,
	);
	assert.equal(result.page.candidates.length, 50);
	assert.deepEqual(
		new Set(result.page.candidates.map(({ email_status }) => email_status)),
		new Set(["verified"]),
	);
	await nextTransaction(connectionString, "read", async (tx) => {
		for (const query of queries) {
			const { rows } = await tx.executeQuery<{
				"QUERY PLAN": [{ Plan: Plan }];
			}>(
				CompiledQuery.raw(
					`explain (analyze, timing off, format json) ${query.sql}`,
					[...query.parameters],
				),
			);
			const plan = rows[0]?.["QUERY PLAN"][0].Plan;
			assert.ok(plan);
			assert.ok(Math.max(...nodes(plan).map(examined)) <= prospects, query.sql);
			assert.deepEqual(
				nodes(plan)
					.filter(
						(node) =>
							contactLookups.has(node["Relation Name"] ?? "") &&
							node["Actual Loops"] > 1,
					)
					.map((node) => node["Relation Name"]),
				[],
			);
		}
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

async function prospectFixture(t: TestContext) {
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
	await nextTransaction(await prospectFixture(t), "job", async (tx) => {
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
	const connectionString = await prospectFixture(t);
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
