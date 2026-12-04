import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { DatabaseEnv } from "../reader.ts";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApi } from "../worker.ts";

const path = "/api/engine/marketing/templates";
const galleryBody = z.strictObject({
	as_of: z.string(),
	templates: z.array(
		z.looseObject({
			id: z.string(),
			preview: z.boolean(),
			fresh: z.boolean(),
			uses: z.json(),
			cooldowns: z.array(z.looseObject({ free_after: z.string() })),
			day_7: z.json(),
		}),
	),
});
const id = (n: number) =>
	`21341000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const previewPath = (template: string) => `${path}/${template}/preview`;

test("the gallery needs a database, and preview validates the UUID first", async () => {
	const app = new Hono<DatabaseEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "partner_a", display: "Example Partner A" });
		await next();
	});
	app.route("/", partnerApi);

	for (const url of [path, previewPath(id(10))]) {
		const response = await app.request(url, {}, {});
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), { error: "database_unavailable" });
	}
	const response = await app.request(
		previewPath("not-a-uuid"),
		{},
		{
			get DATABASE() {
				return assert.fail("invalid UUID opened DATABASE");
			},
		},
	);
	assert.equal(response.status, 404);
	assert.deepEqual(await response.json(), { error: "not_found" });
});

describe("template routes on the partner door", () => {
	const { db, setup, cleanup, request } = doorTest();
	const read = (url: string, bindings?: object, user = "partner_a") =>
		request({ user }, url, { method: "GET" }, bindings);
	const times: Record<string, { used_at: string; free_after: string }> = {};

	before(async () => {
		await setup();
		await useFixturePartners(db);
		await db.query(`
			begin;
			set local engine.job = 'intake';
			insert into party (id, kind, name) values
				('${id(1)}', 'person', 'Example Partner A'),
				('${id(2)}', 'person', 'Example Partner B'),
				('${id(3)}', 'company', 'Example Company'),
				('${id(4)}', 'person', 'Example Staff');
			insert into app_user (id, slug) values
				('${id(1)}', 'partner_a'), ('${id(2)}', 'partner_b'), ('${id(4)}', 'example_staff');
			insert into social_account (id, platform, handle, owner_party_id, engine_publishes_from) values
				('${id(5)}', 'linkedin', 'example-partner-a', '${id(1)}', '-infinity'),
				('${id(6)}', 'facebook', 'example-partner-b', '${id(2)}', '-infinity'),
				('${id(7)}', 'facebook', 'example-company', '${id(3)}', '-infinity'),
				('${id(8)}', 'linkedin', 'example-older', '${id(1)}', '-infinity');
			insert into document (id, name, r2_key, r2_bucket, content_type) values
				('${id(20)}', 'Example HTML', 'example/preview.html', 'post_media', 'text/html'),
				('${id(21)}', 'Example CSS', 'example/styles.css', 'post_media', 'text/css'),
				('${id(22)}', 'Example other bucket', 'example/other.html', 'deal_documents', 'text/html');
			insert into design_template (id, name, format, introduced_on, retired_on, document_id, is_approved)
			select template_id::uuid, name, 'document', knowledge_business_day() + introduced,
				knowledge_business_day() + retired, doc::uuid, approved
			from (values
				('${id(12)}', 'Example CSS', -20, 1, '${id(21)}', false),
				('${id(10)}', 'Example HTML', -20, null, '${id(20)}', true),
				('${id(11)}', 'Example Beta', -20, null, '${id(22)}', false),
				('${id(13)}', 'Example Boundary', -60, null, null, false),
				('${id(14)}', 'Example Older', -61, null, null, false),
				('${id(15)}', 'Example Retired', -30, 0, '${id(20)}', true)
			) as fixture(template_id, name, introduced, retired, doc, approved);

			insert into post (id, social_account_id, platform, format, scheduled_at, published_at,
				platform_post_id, status, reason, design_template_id, approval_reasons, rotation_override_note)
			select post_id::uuid, account_id::uuid, platform, 'text', now() + hours * interval '1 hour',
				case when status = 'published' then now() + hours * interval '1 hour' end,
				case when status = 'published' then 'example-published' end,
				status, case when status = 'failed' then 'Example failure' end, template_id::uuid,
				array['rotation_override', 'new_template'], 'Example rotation override'
			from (values
				('${id(30)}', '${id(5)}', 'linkedin', -240, 'published', '${id(10)}'),
				('${id(31)}', '${id(6)}', 'facebook', -192, 'drafted', '${id(10)}'),
				('${id(32)}', '${id(5)}', 'linkedin', 24, 'drafted', '${id(10)}'),
				('${id(33)}', '${id(7)}', 'facebook', 48, 'drafted', '${id(10)}'),
				('${id(34)}', '${id(8)}', 'linkedin', -505, 'drafted', '${id(10)}'),
				('${id(35)}', '${id(5)}', 'linkedin', 72, 'failed', '${id(10)}'),
				('${id(36)}', '${id(6)}', 'facebook', 72, 'drafted', '${id(10)}'),
				('${id(37)}', '${id(7)}', 'facebook', 96, 'drafted', '${id(13)}')
			) as fixture(post_id, account_id, platform, hours, status, template_id);
			update post set status = 'cancelled', reason = 'Example cancellation' where id = '${id(36)}';
			insert into measurement (post_id, platform, metric, taken_at, source, value)
			select p.id, p.platform, m.metric, p.published_at + interval '168 hours', 'example',
				case m.metric when 'views' then 100 when 'reactions' then 12 else 0 end
			from post p join platform_metric m on m.platform = p.platform where p.id = '${id(30)}';
			commit;
		`);
		const result = await db.query<{
			id: string;
			used_at: string;
			free_after: string;
		}>(`
			select id, to_jsonb(scheduled_at) as used_at, to_jsonb(scheduled_at + interval '504 hours') as free_after
			from post where id in ('${id(31)}', '${id(32)}', '${id(33)}', '${id(37)}') order by id
		`);
		for (const { id, ...timing } of result.rows) times[id] = timing;
	});
	after(async () => {
		await db.query("rollback");
		await cleanup();
	});

	test("the gallery orders active templates and reports freshness, uses, cooldowns and day 7", async () => {
		const response = await read(path);
		assert.equal(response.status, 200);
		const body = galleryBody.parse(await response.json());
		const { rows } = await db.query(`
			select (now() at time zone 'America/Chicago')::date::text as day,
				((now() at time zone 'America/Chicago')::date - 20)::text as introduced
		`);
		assert.equal(body.as_of, rows[0].day);
		assert.deepEqual(
			body.templates.map(({ id }) => id),
			[id(11), id(12), id(10), id(13), id(14)],
		);
		assert.deepEqual(
			body.templates.map(({ preview, fresh }) => [preview, fresh]),
			[
				[false, true],
				[false, true],
				[true, true],
				[false, true],
				[false, false],
			],
		);
		assert.deepEqual(body.templates[2], {
			id: id(10),
			name: "Example HTML",
			format: "document",
			is_approved: true,
			introduced_on: rows[0].introduced,
			retired_on: null,
			fresh: true,
			preview: true,
			uses: { total: 5, last_used_at: times[id(31)]?.used_at },
			cooldowns: [
				{
					social_account_id: id(7),
					platform: "facebook",
					handle: "example-company",
					owner: { id: id(3), slug: null, name: "Example Company" },
					last_used_at: times[id(33)]?.used_at,
					free_after: times[id(33)]?.free_after,
				},
				{
					social_account_id: id(6),
					platform: "facebook",
					handle: "example-partner-b",
					owner: { id: id(2), slug: "partner_b", name: "Example Partner B" },
					last_used_at: times[id(31)]?.used_at,
					free_after: times[id(31)]?.free_after,
				},
				{
					social_account_id: id(5),
					platform: "linkedin",
					handle: "example-partner-a",
					owner: { id: id(1), slug: "partner_a", name: "Example Partner A" },
					last_used_at: times[id(32)]?.used_at,
					free_after: times[id(32)]?.free_after,
				},
			],
			day_7: { posts: 1, engagement_per_view: 0.12 },
		});
		assert.deepEqual(body.templates[1]?.uses, { total: 0, last_used_at: null });
		assert.deepEqual(body.templates[1]?.cooldowns, []);
		assert.equal(body.templates[1]?.day_7, null);
		assert.deepEqual(body.templates[3]?.uses, { total: 1, last_used_at: null });
		assert.equal(
			body.templates[3]?.cooldowns[0]?.free_after,
			times[id(37)]?.free_after,
		);
	});

	test("the gallery refuses a signed-in non-partner", async () => {
		const response = await read(path, {}, "example_staff");
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "unknown_owner" });
	});

	test("preview refuses unknown, non-HTML, other-bucket and documentless templates before storage", async () => {
		const bindings = {
			POST_MEDIA: { get: () => assert.fail("ineligible template reached R2") },
		};
		for (const template of [id(99), id(12), id(11), id(13)]) {
			const response = await read(previewPath(template), bindings);
			assert.equal(response.status, 404);
			assert.deepEqual(await response.json(), { error: "not_found" });
		}
		const response = await read(previewPath(id(10)), bindings, "example_staff");
		assert.equal(response.status, 404);
		assert.deepEqual(await response.json(), { error: "not_found" });
	});

	test("preview distinguishes an unavailable binding from a missing object", async () => {
		const unavailable = await read(previewPath(id(10)));
		assert.equal(unavailable.status, 503);
		assert.deepEqual(await unavailable.json(), {
			error: "database_unavailable",
		});
		const missing = await read(previewPath(id(10)), {
			POST_MEDIA: { get: async () => null },
		});
		assert.equal(missing.status, 404);
		assert.deepEqual(await missing.json(), { error: "not_found" });
	});

	test("preview streams the stored bytes with exactly the four required headers", async () => {
		const bytes = Uint8Array.from([60, 112, 62, 195, 169, 60, 47, 112, 62, 10]);
		const response = await read(previewPath(id(10)), {
			POST_MEDIA: {
				get: async (key: string) =>
					key === "example/preview.html"
						? { body: new Response(bytes).body }
						: null,
			},
		});
		assert.equal(response.status, 200);
		assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
		assert.deepEqual(Object.fromEntries(response.headers), {
			"cache-control": "private, no-store",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; img-src data:",
			"content-type": "text/html; charset=utf-8",
			"x-content-type-options": "nosniff",
		});
	});
});
