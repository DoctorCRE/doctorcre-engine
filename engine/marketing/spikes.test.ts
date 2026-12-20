import assert from "node:assert/strict";
import { after, before, type TestContext, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { centralDate, intakeClient } from "../../studio/marketing/intake.ts";
import { collectLinkedIn } from "../../studio/marketing/linkedin.ts";
import "../../studio/marketing/marketing.test.ts";
import { draft, slot, weeklyContent } from "../../studio/marketing/weekly.ts";
import { copyTest } from "../test-copy.ts";
import app from "../worker.ts";
import { marketingSpikes } from "./spikes.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`20950000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const today = centralDate.format(new Date());
const daysAgo = (days: number) =>
	new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
const writer = { connectionString };
const env = {
	DATABASE: writer,
	DATABASE_WRITER: writer,
	ACCESS_TEAM_DOMAIN: "https://2095-access.example.invalid",
	INTAKE_ACCESS_AUD: "example-intake-2095",
};

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Owner', null),
			('${id(2)}', 'company', 'Example Dental', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true);
		insert into social_account (id, owner_party_id, platform, handle)
			values ('${id(3)}', '${id(1)}', 'linkedin', 'partner_a');
		insert into role values ('client', 'Client');
		insert into practice_stage (slug, label) values ('example_planning', 'Example planning');
		insert into party_role (party_id, role, practice_stage) values ('${id(2)}', 'client', 'example_planning');
		insert into client_vertical (party_id, vertical) values ('${id(2)}', 'Dental');
		insert into market (id, name) values ('${id(4)}', 'Example Metro'), ('${id(5)}', 'Example Dental');
		insert into census_county values ('99999', 'Harbor', 'ZZ');
		insert into market_county (market_id, county_fips) values ('${id(4)}', '99999'), ('${id(5)}', '99999');
		insert into phase (slug, label) values ('research', 'Research'), ('negotiation', 'Negotiation');
		insert into deal (id, name, owner_user_id, market_id, closed_value)
			values ('${id(6)}', 'Example Dental renewal details', '${id(1)}', '${id(4)}', 327901.42),
				('${id(7)}', 'Example Dental hidden notes', '${id(1)}', '${id(5)}', null);
		insert into deal_party (deal_id, party_id, role) values
			('${id(6)}', '${id(2)}', 'client'), ('${id(7)}', '${id(2)}', 'client');
		insert into space_need (id, deal_id, created_at, name, min_sf, max_sf, max_rate_sf_yr, must_haves)
			values ('${id(8)}', '${id(6)}', '${daysAgo(2)}T18:00:00Z', 'Example Dental private', 1573.6, 2398.3, 38.27,
				'Client email fixture@example.invalid. Phone 202-555-0147. Address 123 Example Road.');
		insert into property (id, address) values ('${id(9)}', '123 Example Road');
		insert into deal_property (deal_id, property_id) values ('${id(6)}', '${id(9)}');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role,
			offered_at, rent_per_sf_yr, submarket_condition, other_terms)
		values ('${id(12)}', '${id(6)}', '${id(9)}', 1, '${id(2)}', 'client',
			'${daysAgo(2)}T19:00:00Z', 38.27, 'tight', 'Example Dental private');
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${id(6)}', '${daysAgo(32)}T18:00:00Z', 'research'),
				('${id(6)}', '${daysAgo(1)}T18:00:00Z', 'negotiation'),
				('${id(7)}', '${daysAgo(1)}T18:00:00Z', 'research');
		commit;
	`);
});
after(cleanup);

async function studio(t: TestContext) {
	const team = `https://${crypto.randomUUID()}.example.invalid`;
	const { publicKey, privateKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			keys: [{ ...(await exportJWK(publicKey)), kid: "example-spike-key" }],
		}),
	);
	const token = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: "example-spike-key" })
		.setIssuer(team)
		.setAudience(env.INTAKE_ACCESS_AUD)
		.setExpirationTime("5 minutes")
		.sign(privateKey);
	return intakeClient(
		{
			ENGINE_ORIGIN: "https://example.invalid",
			ENGINE_ACCESS_CLIENT_ID: "fixture-id",
			ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
		},
		async (url, request) => {
			const headers = new Headers(request?.headers);
			headers.set("Cf-Access-Jwt-Assertion", token);
			return app.fetch(new Request(url, { ...request, headers }), {
				...env,
				ACCESS_TEAM_DOMAIN: team,
			});
		},
	);
}

test("spike dates refuse invalid, future and older lookbacks before contacting the database", async () => {
	for (const date of [
		"",
		"2026-02-30",
		"2026-2-03",
		daysAgo(-1),
		daysAgo(32),
	]) {
		const response = await marketingSpikes.request(
			`/marketing-spikes?since=${date}`,
		);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "invalid_since" });
	}
	assert.equal(
		(
			await marketingSpikes.request(
				`/marketing-spikes?since=${daysAgo(31)}`,
				{},
				{ DATABASE: writer },
			)
		).status,
		200,
	);
	assert.equal(
		(await marketingSpikes.request(`/marketing-spikes?since=${today}`, {}, env))
			.status,
		200,
	);
});

test("spikes behind Access return only nine typed, generalized fields", async (t) => {
	const url = `/intake/marketing-spikes?since=${daysAgo(14)}` as const;
	assert.equal((await app.request(url, {}, env)).status, 401);
	const request = await studio(t);
	const shape = z.strictObject({
		spikes: z.array(
			z.strictObject({
				spike_key: z.string().regex(/^[a-f0-9]{64}$/),
				kind: z.string(),
				practice_type: z.string().nullable(),
				practice_stage: z.string().nullable(),
				market: z.string().nullable(),
				size_band: z.string().nullable(),
				money_band: z.string().nullable(),
				month: z.string().regex(/^\d{4}-\d{2}$/),
				signal: z.string(),
			}),
		),
	});
	const result = await request(url, shape);
	const known = result.spikes.map(({ spike_key: _key, ...fields }) => fields);
	assert.deepEqual(known, [
		{
			kind: "space_need",
			practice_type: "dental",
			practice_stage: "example_planning",
			market: "Example Metro",
			size_band: "2000_to_under_5000_sf",
			money_band: "25_to_under_50_usd_per_sf_yr",
			month: daysAgo(2).slice(0, 7),
			signal: "space_sought",
		},
		{
			kind: "market_observation",
			practice_type: "dental",
			practice_stage: "example_planning",
			market: "Example Metro",
			size_band: null,
			money_band: "25_to_under_50_usd_per_sf_yr",
			month: daysAgo(2).slice(0, 7),
			signal: "tight",
		},
		{
			kind: "deal_milestone",
			practice_type: "dental",
			practice_stage: "example_planning",
			market: "Example Metro",
			size_band: "2000_to_under_5000_sf",
			money_band: "250000_to_under_1000000_usd",
			month: daysAgo(1).slice(0, 7),
			signal: "negotiation",
		},
		{
			kind: "deal_milestone",
			practice_type: "dental",
			practice_stage: "example_planning",
			market: null,
			size_band: null,
			money_band: null,
			month: daysAgo(1).slice(0, 7),
			signal: "research",
		},
	]);
	assert.deepEqual(result, await request(url, shape));
	assert.equal(
		new Set(result.spikes.map(({ spike_key }) => spike_key)).size,
		4,
	);
	assert.doesNotMatch(
		JSON.stringify(result),
		/Example Dental|Example Owner|@|202-555|123 Example Road|must_haves|327901|2398.3|38.27|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,
	);
});

test("a slot that fails in two ideas is saved with its last idea's detector attempts and cancelled with the findings by the real intake", async (t) => {
	const request = await studio(t);
	const day = new Date(`${today}T00:00:00Z`);
	const week = daysAgo((day.getUTCDay() + 6) % 7);
	const plan = slot.parse({
		id: id(10),
		social_account_id: id(3),
		platform: "linkedin",
		format: "text",
		scheduled_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
	});
	const result = await weeklyContent(
		request,
		{
			owner: "partner_a",
			week,
			slots: [plan],
			knowledge: [],
			voice: [],
			threshold: 0.5,
		},
		{
			signals: async () => [],
			doc: async ({ context }) =>
				draft.parse({
					idea: {
						id: id(11),
						angle: "What to ask at renewal",
						hook: "Start with the lease",
						pillar: "Renewals",
						is_exploration: true,
						scope: [{ practice_type: "dental" }],
						sources: [{ spike_key: context.spikes[0]?.spike_key }],
					},
					caption: { text: Array(42).fill("lease").join(" "), citations: [] },
					slides: [],
					links: [],
				}),
			render: async () => ({ files: [], slides: [] }),
			detect: async () => [{ score: 0.9, start: 0, end: 43, tokens: 45 }],
			imageDetect: async () => assert.fail("Text has no images"),
			critic: async () => assert.fail("Text has no media"),
		},
	);
	const findings = ["Combined text tokens 1–43"];
	assert.deepEqual(result, {
		posts: [],
		skipped: [
			{
				slot_id: id(10),
				social_account_id: id(3),
				scheduled_at: plan.scheduled_at,
				findings,
			},
		],
	});
	const { rows } = await db.query(
		`
		select p.status, p.reason, p.approval_reasons, p.idea_id <> $2 as fresh_idea,
			q.text_version, q.attempt, q.result
		from post p join post_quality_check q on q.post_id = p.id
		where p.id = $1 and q.check_kind = 'ai_writing_detector'
		order by q.attempt
	`,
		[id(10), id(11)],
	);
	assert.deepEqual(
		rows,
		[1, 2, 3].map((attempt) => ({
			status: "cancelled",
			reason: `Quality checks failed: ${findings[0]}`,
			approval_reasons: ["ai_detector_warning"],
			fresh_idea: true,
			text_version: 1,
			attempt,
			result: "flagged",
		})),
	);
});

test("a signed-in LinkedIn collector with an empty due list saves a real ok run", async (t) => {
	const request = await studio(t);
	const result = await collectLinkedIn(
		request,
		{
			load: async (url) => ({
				url,
				signedIn: true,
				summary: false,
				gate: false,
				values: {},
			}),
		},
		() => new Date(`${today}T12:30:00Z`),
	);
	assert.deepEqual(result, { outcome: "ok", posts_read: 0 });
	const { rows } = await db.query(
		"select outcome, posts_read from metric_sync where source = 'linkedin_chrome'",
	);
	assert.deepEqual(rows, [{ outcome: "ok", posts_read: 0 }]);
});
