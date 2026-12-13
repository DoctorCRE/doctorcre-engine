import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import type { DatabaseEnv } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`20920000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const week = "2025-01-20";
const partnerPath = "/api/engine/marketing/week";
const studioPath = "/intake/marketing-week";
const bindings = {
	DATABASE: { connectionString },
	DATABASE_WRITER: { connectionString },
	ACCESS_TEAM_DOMAIN: "https://example-access.invalid",
	INTAKE_ACCESS_AUD: "example-intake",
};

function partner(slug: string) {
	const authenticated = new Hono<DatabaseEnv>();
	authenticated.use("*", async (c, next) => {
		c.set("partner", { slug, display: "Example Partner" });
		await next();
	});
	authenticated.route("/", partnerApi);
	return (value = week) =>
		authenticated.request(`${partnerPath}?week=${value}`, {}, bindings);
}

const revision = z.looseObject({ item_id: z.string() });
const briefShape = z.strictObject({
	posts: z.array(
		z.looseObject({
			id: z.string(),
			day_7: z
				.record(
					z.string(),
					z.looseObject({ not_measured_reason: z.string().nullable() }),
				)
				.nullable(),
		}),
	),
	day_7: z.looseObject({
		ideas: z.array(z.json()),
		templates: z.array(z.json()),
	}),
	rotation: z.looseObject({
		locks: z.array(z.json()),
		targets: z.array(z.json()),
		fatigued_templates: z.array(z.string()),
	}),
	cold: z.looseObject({
		practice_types: z.array(z.string()),
		markets: z.array(z.json()),
	}),
	fuel: z.array(revision),
	lessons: z.looseObject({
		revisions: z.array(revision),
		cancellations: z.array(z.json()),
	}),
	demand: z.looseObject({
		links: z.array(z.looseObject({ human_clicks: z.number() })),
		attributions: z.array(z.json()),
		inquiries: z.array(
			z.strictObject({
				link_code: z.string(),
				post_id: z.uuid(),
				ad_id: z.uuid().nullable(),
				outcome: z.enum(["new_lead", "known_contact", "needs_review"]),
				received_at: z.string(),
			}),
		),
	}),
	stale_sources: z.array(z.string()),
});

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner A', null),
			('${id(2)}', 'person', 'Example Partner B', null),
			('${id(3)}', 'company', 'Example Dental', 'marketing_post');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true), ('${id(2)}', 'partner_b', true);
		insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
			('${id(4)}', 'linkedin', '${id(1)}', 'example-linkedin', '2024-01-01T00:00:00Z'),
			('${id(5)}', 'facebook', '${id(2)}', 'example-facebook', '-infinity'),
			('${id(6)}', 'facebook', '${id(3)}', 'example-company-facebook', '-infinity'),
			('${id(7)}', 'facebook', '${id(3)}', 'example-company-second-page', '-infinity');
		insert into idea (id, angle, hook, pillar, is_exploration)
		values ('${id(10)}', 'Example angle', 'Example hook', 'Example pillar', true);
		insert into market (id, name) values ('${id(11)}', 'Example Metro'), ('${id(12)}', 'Harbor City');
		insert into idea_scope (idea_id, practice_type, market_id)
		values ('${id(10)}', 'dental', null), ('${id(10)}', null, '${id(11)}');
		insert into design_template (id, name, format, introduced_on, is_approved)
		values ('${id(13)}', 'Example card', 'text', '2025-01-01', true);
		insert into post (id, social_account_id, platform, format, scheduled_at, published_at, platform_post_id,
			status, reason, idea_id, design_template_id)
		values
			('${id(20)}', '${id(4)}', 'linkedin', 'text', '2025-01-14', '2025-01-14', '20',
				'published', null, '${id(10)}', '${id(13)}'),
			('${id(21)}', '${id(5)}', 'facebook', 'text', '2025-01-15', '2025-01-15', '21',
				'published', null, '${id(10)}', '${id(13)}'),
			('${id(22)}', '${id(6)}', 'facebook', 'text', '2025-01-16', '2025-01-16', '22',
				'published', null, '${id(10)}', '${id(13)}'),
			('${id(23)}', '${id(5)}', 'facebook', 'text', '2025-01-17', null, null,
				'scheduled', null, null, null),
			('${id(24)}', '${id(7)}', 'facebook', 'text', '2025-01-21', '2025-01-21', '24',
				'published', null, null, '${id(13)}');
		update post set status = 'cancelled', reason = 'Example cancellation' where id = '${id(23)}';
		insert into measurement (post_id, platform, metric, taken_at, source, value, not_measured_reason)
		select p.id, p.platform, m.metric, p.published_at + interval '168 hours', 'example',
			case
				when m.metric = 'views' then 100
				when m.metric = 'reactions' then case p.id when '${id(20)}' then 10 when '${id(21)}' then 19 else 30 end
				when (p.id, m.metric) <> ('${id(21)}'::uuid, 'clicks') then 0
			end, case when (p.id, m.metric) = ('${id(21)}'::uuid, 'clicks') then 'not_shown' end
		from post p join platform_metric m on m.platform = p.platform where p.id in ('${id(20)}', '${id(21)}', '${id(22)}');
		insert into tracked_link (code, post_id, destination) values ('sample1', '${id(20)}', 'https://example.invalid/guide');
		insert into tracked_link (code, post_id, destination, offer)
		values ('aud0001', '${id(20)}', 'https://go.example.test/inquire/aud0001', 'lease_timeline_audit');
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, phone, outcome)
		select id, received_at, 'aud0001', '${id(20)}', 'lease_timeline_audit', 'Example Prospect',
			'prospect@example.test', '+12025550143', 'needs_review'
		from (values ('${id(70)}'::uuid, '2025-01-20T06:00:00Z'::timestamptz),
			('${id(71)}'::uuid, '2025-01-20T05:59:59Z'::timestamptz),
			('${id(72)}'::uuid, '2025-01-27T06:00:00Z'::timestamptz)) samples(id, received_at);
		insert into link_click (code, clicked_at, is_bot) values
			('sample1', now() - interval '1 hour', false),
			('sample1', now() - interval '1 hour', true),
			('sample1', now() - interval '721 hours', false);
		insert into marketing_attribution (party_id, post_id, how, link_code)
		values ('${id(3)}', '${id(20)}', 'tracked_link', 'sample1');
		insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read)
		values ('meta_insights', current_date, now() - interval '2 hours', now() - interval '1 hour', 'partial', 1),
			('linkedin_chrome', current_date - 2, now() - interval '49 hours', now() - interval '49 hours', 'ok', 1),
			('linkedin_chrome', current_date - 1, now() - interval '36 hours', now() - interval '36 hours', 'needs_sign_in', 0),
			('linkedin_chrome', current_date, now() - interval '4 hours', now() - interval '4 hours', 'needs_sign_in', 0);
		commit;
	`);
	for (const [owner, fuel, lesson] of [
		[id(1), 31, 41],
		[id(2), 32, 42],
	] as const) {
		await db.query(`
			begin;
			set local engine.user_id = '${owner}';
			insert into knowledge_item (id, kind, private_to_user_id) values
				('${id(fuel)}', 'playbook', '${owner}'), ('${id(lesson)}', 'lesson', '${owner}');
			insert into knowledge_revision (item_id, title, notes) values
				('${id(fuel)}', 'Example playbook ${fuel}', 'Example drafting guidance'),
				('${id(lesson)}', 'Example lesson ${lesson}', 'Example edit lesson');
			insert into knowledge_revision_topic (item_id, version, topic)
			values ('${id(fuel)}', 1, 'marketing_playbook'), ('${id(lesson)}', 1, 'marketing_voice');
			insert into knowledge_source (item_id, version, locator)
			values ('${id(fuel)}', 1, 'https://example.invalid/playbook');
			select decide_knowledge_revision('${id(fuel)}', 1, 'draft', 'proposed');
			select decide_knowledge_revision('${id(fuel)}', 1, 'proposed', 'approved', '2025-01-01', knowledge_business_day() - ${fuel === 31 ? 0 : 365});
			-- MK-14 produces these proposals when the review slice is integrated.
			set constraints all immediate;
			alter table knowledge_revision disable trigger guard_knowledge_revision;
			update knowledge_revision set status = 'proposed' where item_id = '${id(lesson)}';
			alter table knowledge_revision enable trigger guard_knowledge_revision;
			commit;
		`);
	}
});
after(cleanup);

test("the Studio and partner doors return the same brief and scope both private sections to the viewer", async (t) => {
	const path = (owner: string, day = week) =>
		`${studioPath}?owner=${owner}&week=${day}`;
	assert.equal(
		(await app.request(path("partner_a"), {}, bindings)).status,
		401,
	);
	assert.equal(
		(await app.request(`${partnerPath}?week=${week}`, {}, bindings)).status,
		401,
	);
	const { publicKey, privateKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			keys: [{ ...(await exportJWK(publicKey)), kid: "example-key" }],
		}),
	);
	const token = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: "example-key" })
		.setIssuer(bindings.ACCESS_TEAM_DOMAIN)
		.setAudience(bindings.INTAKE_ACCESS_AUD)
		.setExpirationTime("5 minutes")
		.sign(privateKey);
	const studio = (owner: string, day?: string) =>
		app.request(
			path(owner, day),
			{ headers: { "Cf-Access-Jwt-Assertion": token } },
			bindings,
		);

	for (const [slug, fuel, lesson] of [
		["partner_a", 31, 41],
		["partner_b", 32, 42],
	] as const) {
		const [studioResponse, partnerResponse] = await Promise.all([
			studio(slug),
			partner(slug)(),
		]);
		assert.equal(studioResponse.status, 200);
		assert.equal(partnerResponse.status, 200);
		const brief = briefShape.parse(await partnerResponse.json());
		assert.deepEqual(await studioResponse.json(), brief);
		assert.deepEqual(Object.keys(brief).sort(), [
			"cold",
			"day_7",
			"demand",
			"fuel",
			"lessons",
			"posts",
			"rotation",
			"stale_sources",
		]);
		assert.deepEqual(
			brief.fuel.map((row) => row.item_id),
			[id(fuel)],
		);
		assert.deepEqual(
			brief.lessons.revisions.map((row) => row.item_id),
			[id(lesson)],
		);
	}
	for (const [response, error] of [
		[await studio("partner_a", "2025-01-21"), "invalid_week"],
		[await studio("unknown"), "unknown_owner"],
		[await studio("partner_a&owner=partner_b"), "unknown_owner"],
		[await partner("partner_a")("2025-02-30"), "invalid_week"],
		[await partner("unknown")(), "unknown_owner"],
	] as const) {
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error });
	}
});

test("weekly results preserve missing reasons, count complete posts by platform, and exclude bots and old clicks", async () => {
	const response = await partner("partner_a")();
	assert.equal(response.status, 200);
	const brief = briefShape.parse(await response.json());
	assert.deepEqual(
		brief.posts.map((post) => post.id),
		[id(20), id(21), id(22), id(23)],
	);
	assert.deepEqual(
		brief.posts[1]?.day_7?.clicks?.not_measured_reason,
		"not_shown",
	);
	assert.equal(brief.posts[3]?.day_7, null);
	const average = {
		engagement_per_view: 0.2,
		posts: 2,
		platform_post_counts: { facebook: 1, linkedin: 1 },
	};
	assert.deepEqual(brief.day_7.ideas, [{ idea_id: id(10), ...average }]);
	assert.deepEqual(brief.day_7.templates, [
		{ design_template_id: id(13), ...average },
	]);
	assert.equal(brief.rotation.locks.length, 6);
	assert.deepEqual(brief.rotation.fatigued_templates, [id(13)]);
	assert.deepEqual(brief.rotation.targets, [
		{ rule_id: 7, target: 1, posts: 1, met: true },
		{
			rule_id: 8,
			target: 0.2,
			posts: 0,
			total_posts: 1,
			actual: 0,
			met: false,
		},
	]);
	assert.equal(brief.cold.practice_types.includes("dental"), false);
	assert.deepEqual(brief.cold.markets, [{ id: id(12), name: "Harbor City" }]);
	assert.deepEqual(brief.lessons.cancellations, [
		{ post_id: id(23), reason: "Example cancellation" },
	]);
	assert.deepEqual(
		brief.demand.links.map((row) => row.human_clicks),
		[0, 1],
	);
	assert.deepEqual(brief.demand.inquiries, [
		{
			link_code: "aud0001",
			post_id: id(20),
			ad_id: null,
			outcome: "needs_review",
			received_at: "2025-01-20T06:00:00+00:00",
		},
	]);
	assert.doesNotMatch(JSON.stringify(brief), /@|\+1/);
	assert.deepEqual(brief.demand.attributions, [
		{
			party_id: id(3),
			post_id: id(20),
			how: "tracked_link",
			link_code: "sample1",
		},
	]);
	assert.deepEqual(brief.stale_sources, ["linkedin_chrome"]);
});

test("an empty planned week has no exploration rate, and a never-run source is stale", async () => {
	await db.query("begin");
	try {
		await db.query("truncate metric_sync");
		await db.query("set local engine.job = 'intake'");
		const {
			rows: [result],
		} = await db.query("select marketing_week($1, '2025-01-06') as brief", [
			id(1),
		]);
		assert.deepEqual(result.brief.stale_sources, [
			"linkedin_chrome",
			"meta_insights",
		]);
		assert.deepEqual(result.brief.rotation.targets[1], {
			rule_id: 8,
			target: 0.2,
			posts: 0,
			total_posts: 0,
			actual: null,
			met: null,
		});
	} finally {
		await db.query("rollback");
	}
});

test("LinkedIn freshness is scoped to the partner, and only global Meta refreshes the brief", async () => {
	await db.query("begin");
	try {
		await db.query(`
			truncate metric_sync;
			set local engine.job = 'intake';
			insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read, owner_party_id)
			values
				('linkedin_chrome', current_date, now(), now(), 'ok', 1, '${id(1)}'),
				('meta_insights', current_date, now(), now(), 'ok', 1, '${id(2)}');
		`);
		const stale = async (owner: string) =>
			(
				await db.query(
					"select marketing_week($1, $2)->'stale_sources' as sources",
					[owner, week],
				)
			).rows[0].sources;
		assert.deepEqual(await stale(id(1)), ["meta_insights"]);
		assert.deepEqual(await stale(id(2)), ["linkedin_chrome", "meta_insights"]);
		await db.query(`
			insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read)
			values
				('linkedin_chrome', current_date, now(), now(), 'ok', 1),
				('meta_insights', current_date, now(), now(), 'ok', 1);
		`);
		assert.deepEqual(await stale(id(2)), []);
	} finally {
		await db.query("rollback");
	}
});

test("draft guidance is current for the exact social account and owner, independent of the requested week", async () => {
	const { intake } = await import("../post-intake.ts");
	const get = (account: number, owner = "partner_a") =>
		intake.request(
			`/marketing-guidance?owner=${owner}&account=${id(account)}&platform=${account === 4 ? "linkedin" : "facebook"}&format=text`,
			{},
			bindings,
		);
	const personal = await get(4);
	assert.equal(personal.status, 200);
	const result = z.object({
		entries: z.array(revision),
		shared: z.boolean(),
		hash: z.hash("sha256"),
	});
	const mine = result.parse(await personal.json());
	assert.deepEqual(
		mine.entries.map((entry) => entry.item_id),
		[id(31)],
	);
	assert.equal(mine.shared, false);
	assert.equal((await get(5)).status, 403);
	const overdue = result.parse(await (await get(5, "partner_b")).json());
	assert.deepEqual(overdue.entries, []);
	const company = result.parse(await (await get(6)).json());
	assert.deepEqual(company.entries, []);
	assert.equal(company.shared, true);
	assert.notEqual(company.hash, mine.hash);
});

test("intake needs the actual Studio fingerprint when approved guidance applies", async () => {
	const { intake } = await import("../post-intake.ts");
	const post = {
		id: id(997),
		social_account_id: id(4),
		format: "text",
		scheduled_at: "2030-02-06T15:00:00Z",
		media: [],
		text: "Check the lease before selecting a site.",
		approval_reasons: ["quality_warning"],
	};
	const save = (guidance_hash?: string) =>
		intake.request(
			"/posts",
			{
				method: "POST",
				body: JSON.stringify({ ...post, guidance_hash }),
				headers: { "Content-Type": "application/json" },
			},
			bindings,
		);
	for (const missing of [undefined, "a".repeat(64)]) {
		const response = await save(missing);
		assert.equal(response.status, 409, await response.clone().text());
		assert.deepEqual(await response.json(), { error: "guidance_changed" });
	}
	const response = await intake.request(
		`/marketing-guidance?owner=partner_a&account=${id(4)}&platform=linkedin&format=text`,
		{},
		bindings,
	);
	const { hash } = z
		.object({ hash: z.hash("sha256") })
		.parse(await response.json());
	const saved = await save(hash);
	assert.equal(saved.status, 201, await saved.clone().text());
	assert.deepEqual(
		(await db.query("select guidance_hash from post where id=$1", [post.id]))
			.rows,
		[{ guidance_hash: hash }],
	);
});

test("a draft saved with no applicable guidance goes stale when a rule is approved, unlike an older hashless draft", async () => {
	const { intake } = await import("../post-intake.ts");
	const [fresh, legacy] = [id(995), id(996)];
	await db.query(
		`begin; set local engine.job = 'intake';
		update social_account set engine_publishes_from = '2024-01-01T00:00:00Z' where id = '${id(5)}';
		commit`,
	);
	const saved = await intake.request(
		"/posts",
		{
			method: "POST",
			body: JSON.stringify({
				id: fresh,
				social_account_id: id(5),
				format: "text",
				scheduled_at: "2030-02-07T15:00:00Z",
				media: [],
				text: "Check the lease before selecting a site.",
				approval_reasons: ["quality_warning"],
			}),
			headers: { "Content-Type": "application/json" },
		},
		bindings,
	);
	assert.equal(saved.status, 201, await saved.clone().text());
	await db.query(
		`begin; set local engine.job = 'intake';
		insert into post (id, social_account_id, platform, format, status, approval_reasons, scheduled_at)
		values ('${legacy}', '${id(5)}', 'facebook', 'text', 'drafted', array['quality_warning'], '2030-02-08T15:00:00Z');
		commit`,
	);
	const read = async (post: string) =>
		(await intake.request(`/marketing-guidance?post_id=${post}`, {}, bindings))
			.status;
	assert.deepEqual([await read(fresh), await read(legacy)], [200, 200]);
	await db.query(`
		begin;
		set local engine.user_id = '${id(2)}';
		insert into knowledge_item (id, kind, private_to_user_id) values ('${id(33)}', 'playbook', '${id(2)}');
		insert into knowledge_revision (item_id, title, notes) values ('${id(33)}', 'Example playbook 33', 'Example drafting guidance');
		insert into knowledge_revision_topic (item_id, version, topic) values ('${id(33)}', 1, 'marketing_playbook');
		insert into knowledge_source (item_id, version, locator) values ('${id(33)}', 1, 'https://example.invalid/playbook');
		select decide_knowledge_revision('${id(33)}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${id(33)}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		commit;
	`);
	assert.deepEqual([await read(fresh), await read(legacy)], [409, 200]);
});
