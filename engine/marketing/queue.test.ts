import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { DatabaseEnv } from "../reader.ts";
import type { WriterEnv } from "../save.ts";
import { copyTest } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";
import { runWeeklyDetectorLessons } from "./lessons.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`20970000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const week = "2025-03-03";
const path = "/api/engine/marketing/queue";
const mediaPath = (document: string) =>
	`/api/engine/marketing/media/${document}`;
const samplePng = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=",
	"base64",
);
const bindings = {
	DATABASE: { connectionString },
	DATABASE_WRITER: { connectionString },
};
const metrics = [
	"clicks",
	"comments",
	"follows",
	"reactions",
	"shares",
	"views",
];
const caption = "Example Dental lease tip. ".repeat(7).trim();

function partner(slug: string, env = bindings) {
	const authenticated = new Hono<DatabaseEnv & WriterEnv>();
	authenticated.use("*", async (c, next) => {
		c.set("partner", { slug, display: "Example Partner" });
		await next();
	});
	authenticated.route("/", partnerApi);
	return (path: string, request?: RequestInit) =>
		authenticated.request(path, request, env);
}

const owner = z.strictObject({
	id: z.string(),
	slug: z.string().nullable(),
	name: z.string(),
});
const queueShape = z.strictObject({
	week_start: z.string(),
	partners: z.array(owner.extend({ is_self: z.boolean() })),
	accounts: z.array(
		z.strictObject({
			id: z.string(),
			platform: z.string(),
			handle: z.string(),
			owner,
		}),
	),
	posts: z.array(
		z.looseObject({ id: z.string(), can_review: z.boolean(), owner }),
	),
	linkedin_day_7: z.array(
		z.looseObject({
			post_id: z.string(),
			can_review: z.boolean(),
			owner,
			readings: z.array(z.looseObject({ metric: z.string() })),
		}),
	),
	detector_summary: z.json(),
});

async function queue(slug = "partner_a", date = week) {
	const response = await partner(slug)(`${path}?week=${date}`);
	assert.equal(response.status, 200);
	return queueShape.parse(await response.json());
}

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner A'),
			('${id(2)}', 'person', 'Example Partner B'),
			('${id(3)}', 'company', 'Example Dental'),
			('${id(4)}', 'person', 'Example Nonpartner'),
			('${id(14)}', 'person', 'Example Partner C');
		insert into app_user (id, slug, is_account_partner) values
			('${id(1)}', 'partner_a', true), ('${id(2)}', 'partner_b', true), ('${id(4)}', 'example_nonpartner', default),
			('${id(14)}', 'partner_c', true);
		insert into social_account (id, platform, owner_party_id, handle) values
			('${id(5)}', 'linkedin', '${id(1)}', 'example-linkedin-a'),
			('${id(6)}', 'linkedin', '${id(2)}', 'example-linkedin-b'),
			('${id(7)}', 'facebook', '${id(3)}', 'example-company-facebook'),
			('${id(15)}', 'linkedin', '${id(14)}', 'example-linkedin-c'),
			('${id(16)}', 'linkedin', '${id(3)}', 'example-company-linkedin');
		insert into design_template (id, name, format) values
			('${id(8)}', 'Example card', 'photo_set');
		insert into idea (id, angle, hook, pillar, is_exploration) values
			('${id(9)}', 'Example angle', 'Example hook', 'Example pillar', true);
		insert into idea (id, angle, hook, pillar, builds_on_idea_id, what_changed) values
			('${id(10)}', 'Example Metro angle', 'Harbor City hook', 'Example pillar', '${id(9)}', 'Example revision');
		insert into idea_source (idea_id, spike_key) values
			('${id(10)}', 'example-z'), ('${id(10)}', 'example-a');
		insert into document (id, name, content_type, r2_key) values
			('${id(11)}', 'example-1.jpg', 'image/jpeg', 'example-1.jpg'),
			('${id(12)}', 'example-2.png', 'image/png', '${id(12)}'),
			('${id(13)}', 'example-unattached.png', 'image/png', '${id(13)}');

		insert into post (id, social_account_id, platform, format, scheduled_at, status,
			approval_reasons, rotation_override_note, external_publisher, design_template_id, idea_id)
		values
			('${id(21)}', '${id(6)}', 'linkedin', 'text', 'infinity', 'drafted',
				array['ai_detector_warning'], null, null, null, null),
			('${id(20)}', '${id(5)}', 'linkedin', 'photo_set', 'infinity', 'drafted',
				array['new_template', 'rotation_override'], 'Example override', 'blotato', '${id(8)}', '${id(10)}');
		insert into post_text (post_id, version, body) values
			('${id(20)}', 1, 'Example original'), ('${id(21)}', 1, 'Example draft');
		set local engine.job = '';
		set local engine.user_id = '${id(1)}';
		insert into post_text (post_id, version, body) values ('${id(20)}', 2, 'Example revision');
		set local engine.user_id = '${id(2)}';
		insert into post_text (post_id, version, body) values ('${id(21)}', 2, 'Example edit');
		set local engine.user_id = '';
		set local engine.job = 'intake';
		update post set scheduled_at = '2025-03-03 06:00:00+00' where id in ('${id(20)}', '${id(21)}');
		insert into post_media (post_id, format, position, document_id, content_type) values
			('${id(20)}', 'photo_set', 2, '${id(12)}', 'image/png'),
			('${id(20)}', 'photo_set', 1, '${id(11)}', 'image/jpeg');

		insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at) values
			('${id(22)}', '${id(7)}', 'facebook', 'text', '2025-03-10 04:59:59+00', 'published', '22', '2025-03-10 04:59:59+00'),
			('${id(23)}', '${id(7)}', 'facebook', 'text', '2025-03-10 05:00:00+00', 'published', '23', '2025-03-10 05:00:00+00'),
			('${id(24)}', '${id(7)}', 'facebook', 'text', '2025-03-03 05:59:59+00', 'published', '24', '2025-03-03 05:00:00+00'),
			('${id(28)}', '${id(15)}', 'linkedin', 'text', '2025-03-05 13:00:00+00', 'published', '28', '2025-03-05 13:00:00+00'),
			('${id(25)}', '${id(7)}', 'facebook', 'text', '2025-02-08 04:59:59+00', 'published', '25', '2025-02-08 04:59:59+00'),
			('${id(26)}', '${id(7)}', 'facebook', 'text', '2025-02-08 05:00:00+00', 'published', '26', '2025-02-08 05:00:00+00'),
			('${id(27)}', '${id(7)}', 'facebook', 'text', '2025-03-05 12:00:00+00', 'published', '27', '2025-03-05 12:00:00+00'),
			('${id(31)}', '${id(6)}', 'linkedin', 'text', '2025-03-03 05:00:00+00', 'published', '31', '2025-03-03 05:00:00+00'),
			('${id(37)}', '${id(15)}', 'linkedin', 'text', '2025-03-02 05:00:00+00', 'published', '37', '2025-03-02 05:00:00+00'),
			('${id(30)}', '${id(5)}', 'linkedin', 'text', '2025-03-03 05:00:00+00', 'published', '30', '2025-03-03 05:00:00+00'),
			('${id(32)}', '${id(5)}', 'linkedin', 'text', '2025-02-10 05:00:00+00', 'published', '32', '2025-02-10 05:00:00+00'),
			('${id(33)}', '${id(5)}', 'linkedin', 'text', '2025-02-10 04:59:59+00', 'published', '33', '2025-02-10 04:59:59+00'),
			('${id(34)}', '${id(5)}', 'linkedin', 'text', '2025-03-03 05:00:01+00', 'published', '34', '2025-03-03 05:00:01+00');
		insert into post_text (post_id, version, body)
		select id, 1, '${caption}' from post where id in (
			'${id(22)}', '${id(23)}', '${id(25)}', '${id(26)}', '${id(30)}', '${id(31)}', '${id(32)}');

		insert into post_quality_check
			(post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count, findings)
		values
			('${id(20)}', 1, 'ai_writing_detector', 'example-detector', 1, 'flagged', 0.9, 0.5, 60, '[null]'),
			('${id(20)}', 1, 'ai_writing_detector', 'example-detector', 2, 'passed', 0.2, 0.5, 60, '[]'),
			('${id(20)}', 2, 'ai_writing_detector', 'example-detector', 1, 'flagged', 0.7, 0.5, 52, '[]'),
			('${id(20)}', 2, 'writing_lint', 'example-lint', 1, 'passed', null, null, 52, '[]'),
			('${id(20)}', 2, 'writing_lint', 'example-lint', 2, 'flagged', 0.8, 0.5, 52,
				'["Long setup",{"pattern":"Generic opener","span":"An example."}]'),
			('${id(20)}', 1, 'compliance_firewall', 'example-firewall', 1, 'passed', null, null, 60, '[]'),
			('${id(21)}', 1, 'ai_writing_detector', 'example-detector', 1, 'flagged', 0.9, 0.5, 60, '[]'),
			('${id(22)}', 1, 'ai_writing_detector', 'example-detector', 1, 'not_scored_short', null, null, 32, '[]'),
			('${id(23)}', 1, 'ai_writing_detector', 'example-detector', 1, 'passed', 0.1, 0.5, 60, '[]'),
			('${id(25)}', 1, 'ai_writing_detector', 'example-detector', 1, 'passed', 0.1, 0.5, 60, '[]'),
			('${id(26)}', 1, 'ai_writing_detector', 'example-detector', 1, 'passed', 0.1, 0.5, 60, '[]');

		insert into measurement (post_id, platform, metric, taken_at, source, value)
		select p.id, p.platform, m.metric, p.published_at + interval '168 hours', 'entered_by_hand',
			case m.metric when 'views' then 120 else 0 end
		from post p join platform_metric m on m.platform = p.platform where p.id = '${id(30)}';
		insert into measurement (post_id, platform, metric, taken_at, source, value) values
			('${id(30)}', 'linkedin', 'views', '2025-03-09 11:00:00+00', 'linkedin_chrome', 100),
			('${id(30)}', 'linkedin', 'views', '2025-03-10 05:00:00+00', 'linkedin_chrome', 110),
			('${id(30)}', 'linkedin', 'views', '2025-03-10 06:00:00+00', 'linkedin_chrome', 200),
			('${id(31)}', 'linkedin', 'views', '2025-03-09 11:00:00+00', 'linkedin_chrome', 100);

		set local engine.job = '';
		set local engine.user_id = '${id(2)}';
		insert into knowledge_item (id, kind, private_to_user_id) values
			('${id(41)}', 'playbook', null), ('${id(42)}', 'playbook', '${id(2)}');
		insert into knowledge_revision (item_id, title, notes) values
			('${id(41)}', 'Example original title', 'Example guidance'),
			('${id(42)}', 'Example private title', 'Example private guidance');
		insert into knowledge_revision_topic (item_id, version, topic) values
			('${id(41)}', 1, 'marketing_playbook'), ('${id(42)}', 1, 'marketing_playbook');
		insert into knowledge_source (item_id, version, locator) values
			('${id(41)}', 1, 'Example source'), ('${id(42)}', 1, 'Example private source');
		select decide_knowledge_revision('${id(41)}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${id(42)}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${id(41)}', 1, 'proposed', 'approved', '2025-01-01', '2025-01-01');
		select decide_knowledge_revision('${id(42)}', 1, 'proposed', 'approved', '2025-01-01', '2025-01-01');
		insert into knowledge_revision (item_id, title, notes) values
			('${id(41)}', 'Example retired title', 'Example retired guidance'),
			('${id(42)}', 'Example proposed title', 'Example proposed guidance');
		insert into knowledge_revision_topic (item_id, version, topic) values
			('${id(41)}', 2, 'marketing_playbook');
		insert into knowledge_source (item_id, version, locator) values
			('${id(41)}', 2, 'Example retirement source');
		select decide_knowledge_revision('${id(41)}', 2, 'draft', 'proposed');
		select decide_knowledge_revision('${id(41)}', 2, 'proposed', 'retired', '2025-02-01', '2025-02-01');
		select decide_knowledge_revision('${id(42)}', 2, 'draft', 'proposed');
		insert into knowledge_revision (item_id, title, notes) values
			('${id(41)}', 'Example draft title', 'Example draft guidance');
		insert into idea_source (idea_id, item_id) values
			('${id(10)}', '${id(42)}'), ('${id(10)}', '${id(41)}');
		commit;
	`);
});
after(cleanup);

test("weekly lessons surface malformed findings on earlier flagged attempts", async () => {
	await assert.rejects(
		runWeeklyDetectorLessons(
			connectionString,
			new Date("2025-03-10T05:00:00Z"),
		),
		z.ZodError,
	);
});

test("the database rejects non-array findings even outside intake", async () => {
	for (const findings of ['{"pattern":"Long setup"}', "null"]) {
		await assert.rejects(
			db.query(
				`insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, findings)
				values ($1, 1, 'writing_lint', 'example-lint', 3, 'passed', $2)`,
				[id(20), findings],
			),
			{ constraint: "post_quality_check_findings_array" },
		);
	}
});

test("the queue requires partner access and a Monday calendar date", async () => {
	assert.equal(
		(await app.request(`${path}?week=${week}`, {}, bindings)).status,
		401,
	);
	const unreadableBindings = new Proxy(bindings, {
		get(_target, binding) {
			assert.fail(`Read ${String(binding)} before rejecting an invalid week`);
		},
	});
	const request = partner("partner_a", unreadableBindings);
	for (const suffix of [
		"",
		"?week=2025-03-04",
		"?week=2025-02-30",
		"?week=0000-01-03",
		"?week=2026-12-01",
	]) {
		const response = await request(`${path}${suffix}`);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "invalid_week" });
	}
	const response = await partner("example_nonpartner")(`${path}?week=${week}`);
	assert.equal(response.status, 400);
	assert.deepEqual(await response.json(), { error: "unknown_owner" });
});

const ownerA = { id: id(1), slug: "partner_a", name: "Example Partner A" };
const ownerB = { id: id(2), slug: "partner_b", name: "Example Partner B" };
const ownerC = { id: id(14), slug: "partner_c", name: "Example Partner C" };
const company = { id: id(3), slug: null, name: "Example Dental" };

test("the weekly queue omits an attribution-only anchor while its inquiry link still redirects", async () => {
	const week = "2099-03-02";
	const destination = "https://example.test/inquire/anchor1";
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into post (id, social_account_id, platform, format, scheduled_at, status)
		values ('${id(101)}', '${id(5)}', 'linkedin', 'text', '${week} 18:00+00', 'drafted'),
			('${id(102)}', '${id(5)}', 'linkedin', 'text', '${week} 18:00+00', 'drafted'),
			('${id(103)}', '${id(5)}', 'linkedin', 'photo_set', '${week} 18:00+00', 'drafted'),
			('${id(104)}', '${id(5)}', 'linkedin', 'text', '${week} 18:00+00', 'drafted'),
			('${id(105)}', '${id(5)}', 'linkedin', 'text', '${week} 18:00+00', 'drafted');
		insert into post_text (post_id, version, body) values ('${id(102)}', 1, 'Example caption');
		insert into document (id, name, content_type, r2_key)
		values ('${id(106)}', 'example-cancelled.png', 'image/png', '${id(106)}');
		insert into post_media (post_id, format, position, document_id, content_type)
		values ('${id(103)}', 'photo_set', 1, '${id(106)}', 'image/png');
		update post set status = 'cancelled', reason = 'Example cancellation'
		where id in ('${id(101)}', '${id(102)}', '${id(103)}', '${id(104)}', '${id(105)}');
		set local engine.job = '';
		set local engine.user_id = '${id(1)}';
		insert into post_review (post_id, outcome) values ('${id(104)}', 'cancelled');
		insert into tracked_link (code, post_id, destination, offer)
		values ('anchor1', '${id(101)}', '${destination}', 'lease_timeline_audit'),
			('anchor2', '${id(102)}', 'https://example.test/inquire/anchor2', 'lease_timeline_audit'),
			('anchor3', '${id(103)}', 'https://example.test/inquire/anchor3', 'lease_timeline_audit'),
			('anchor4', '${id(104)}', 'https://example.test/inquire/anchor4', 'lease_timeline_audit');
		commit;
	`);
	const { posts } = await queue("partner_a", week);
	assert.deepEqual(
		posts.map(({ id }) => id),
		[102, 103, 104, 105].map(id),
	);
	const link = await app.request("/go/anchor1", {}, bindings);
	assert.equal(link.status, 302);
	assert.equal(link.headers.get("location"), destination);
});

test("the queue names three partners and the shared company, with the signed-in partner first", async () => {
	const { partners, accounts, posts, linkedin_day_7 } =
		await queue("partner_c");
	assert.deepEqual(partners, [
		{ ...ownerC, is_self: true },
		{ ...ownerA, is_self: false },
		{ ...ownerB, is_self: false },
		{ ...company, is_self: false },
	]);
	assert.deepEqual(accounts, [
		{
			id: id(7),
			platform: "facebook",
			handle: "example-company-facebook",
			owner: company,
		},
		{
			id: id(16),
			platform: "linkedin",
			handle: "example-company-linkedin",
			owner: company,
		},
		{
			id: id(5),
			platform: "linkedin",
			handle: "example-linkedin-a",
			owner: ownerA,
		},
		{
			id: id(6),
			platform: "linkedin",
			handle: "example-linkedin-b",
			owner: ownerB,
		},
		{
			id: id(15),
			platform: "linkedin",
			handle: "example-linkedin-c",
			owner: ownerC,
		},
	]);
	assert.deepEqual(
		posts.map(({ owner, can_review }) => [owner, can_review]),
		[
			[ownerA, false],
			[ownerB, false],
			[company, true],
			[ownerC, true],
			[company, true],
		],
	);
	assert.deepEqual(
		linkedin_day_7.map(({ owner, can_review }) => [owner, can_review]),
		[
			[ownerA, false],
			[ownerB, false],
			[ownerC, true],
			[ownerA, false],
		],
	);
});

test("the queue uses Central midnights across a clock change and reports each partner's review access", async () => {
	const a = await queue();
	const b = await queue("partner_b");
	assert.equal(a.week_start, week);
	assert.deepEqual(
		a.posts.map((post) => post.id),
		[id(20), id(21), id(27), id(28), id(22)],
	);
	assert.deepEqual(
		b.posts.map((post) => post.id),
		[id(20), id(21), id(27), id(28), id(22)],
	);
	assert.deepEqual(
		a.posts.map((post) => post.can_review),
		[true, false, true, false, true],
	);
	assert.deepEqual(
		b.posts.map((post) => post.can_review),
		[false, true, true, false, true],
	);
	assert.equal(a.posts.find((post) => post.id === id(27))?.text, null);
});

test("a queue entry expands the latest text, checks, media, template and idea", async () => {
	const { posts } = await queue();
	const idea = {
		id: id(10),
		angle: "Example Metro angle",
		hook: "Harbor City hook",
		pillar: "Example pillar",
		is_exploration: false,
		builds_on_idea_id: id(9),
		what_changed: "Example revision",
		sources: [
			{ item_id: id(41), spike_key: null, title: "Example retired title" },
			{ item_id: id(42), spike_key: null, title: null },
			{ item_id: null, spike_key: "example-a", title: null },
			{ item_id: null, spike_key: "example-z", title: null },
		],
	};
	assert.deepEqual(posts[0], {
		id: id(20),
		social_account_id: id(5),
		account_handle: "example-linkedin-a",
		owner: ownerA,
		platform: "linkedin",
		format: "photo_set",
		scheduled_at: "2025-03-03T06:00:00+00:00",
		published_at: null,
		paused_at: null,
		approved_latest: false,
		visual_revisions: [],
		status: "drafted",
		reason: null,
		approval_mode: "explicit_required",
		approval_reasons: ["new_template", "rotation_override"],
		rotation_override_note: "Example override",
		external_publisher: "blotato",
		can_review: true,
		text: { version: 2, body: "Example revision" },
		media: [
			{
				position: 1,
				document_id: id(11),
				media_type: "image/jpeg",
				filename: "example-1.jpg",
			},
			{
				position: 2,
				document_id: id(12),
				media_type: "image/png",
				filename: "example-2.png",
			},
		],
		template: {
			id: id(8),
			name: "Example card",
			format: "photo_set",
			is_approved: false,
		},
		idea,
		quality_checks: [
			{
				check_kind: "ai_writing_detector",
				provider: "example-detector",
				attempt: 1,
				result: "flagged",
				score: 0.7,
				threshold: 0.5,
				word_count: 52,
				findings: [],
			},
			{
				check_kind: "writing_lint",
				provider: "example-lint",
				attempt: 2,
				result: "flagged",
				score: 0.8,
				threshold: 0.5,
				word_count: 52,
				findings: [
					"Long setup",
					{ pattern: "Generic opener", span: "An example." },
				],
			},
		],
	});
	assert.deepEqual((await queue("partner_b")).posts[0]?.idea, {
		...idea,
		sources: idea.sources.map((source) =>
			source.item_id === id(42)
				? { ...source, title: "Example private title" }
				: source,
		),
	});
	assert.partialDeepStrictEqual(posts[1], {
		text: { version: 2, body: "Example edit" },
		media: [],
		template: null,
		idea: null,
		quality_checks: [
			{
				check_kind: "ai_writing_detector",
				provider: "example-detector",
				attempt: 1,
				result: "flagged",
				score: 0.9,
				threshold: 0.5,
				word_count: 60,
				findings: [],
			},
		],
	});
});

// Serves explicit ranges the way R2 does.
function mediaBucket(bytes: Uint8Array, calls: string[] = []) {
	return {
		async head(key: string) {
			calls.push(`head ${key}`);
			return { size: bytes.length };
		},
		async get(
			key: string,
			options?: { range: { offset: number; length: number } },
		) {
			calls.push(key);
			const start = options?.range.offset ?? 0;
			const end = start + (options?.range.length ?? bytes.length);
			return {
				size: bytes.length,
				body: new Blob([bytes.subarray(start, end)]).stream(),
			};
		},
	};
}

test("only signed-in partners can stream stored post media", async () => {
	const keys: string[] = [];
	const env = { ...bindings, POST_MEDIA: mediaBucket(samplePng, keys) };
	assert.equal((await app.request(mediaPath(id(12)), {}, env)).status, 401);
	assert.equal(
		(await partner("example_nonpartner", env)(mediaPath(id(12)))).status,
		404,
	);
	assert.equal(
		(await partner("partner_a", env)(mediaPath(id(13)))).status,
		404,
	);
	const response = await partner("partner_b", env)(mediaPath(id(12)));
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Content-Type"), "image/png");
	assert.equal(response.headers.get("Cache-Control"), "private, no-store");
	assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
	assert.equal(response.headers.get("Accept-Ranges"), "bytes");
	assert.equal(response.headers.get("Content-Length"), `${samplePng.length}`);
	assert.deepEqual(Buffer.from(await response.arrayBuffer()), samplePng);
	assert.deepEqual(keys, [id(12)]);
});

test("post media answers byte ranges so a phone can play and seek video", async () => {
	const calls: string[] = [];
	const size = samplePng.length;
	const read = (range: string, bytes: Uint8Array = samplePng) => {
		const env = { ...bindings, POST_MEDIA: mediaBucket(bytes, calls) };
		return partner("partner_b", env)(mediaPath(id(12)), {
			headers: { Range: range },
		});
	};
	for (const [range, start, end] of [
		["bytes=0-1", 0, 1],
		["bytes=5-", 5, size - 1],
		["bytes=-3", size - 3, size - 1],
		["bytes=4-999999", 4, size - 1],
	] as const) {
		const response = await read(range);
		assert.equal(response.status, 206, range);
		assert.equal(
			response.headers.get("Content-Range"),
			`bytes ${start}-${end}/${size}`,
		);
		assert.equal(response.headers.get("Content-Length"), `${end - start + 1}`);
		assert.equal(response.headers.get("Accept-Ranges"), "bytes");
		assert.equal(response.headers.get("Content-Type"), "image/png");
		assert.equal(response.headers.get("Cache-Control"), "private, no-store");
		assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
		assert.deepEqual(
			Buffer.from(await response.arrayBuffer()),
			samplePng.subarray(start, end + 1),
		);
	}

	calls.length = 0;
	for (const [range, bytes] of [
		["bytes=999999-", samplePng],
		["bytes=-0", samplePng],
		["bytes=0-1", new Uint8Array()],
		["bytes=-1", new Uint8Array()],
	] as const) {
		const response = await read(range, bytes);
		assert.equal(response.status, 416, range);
		assert.equal(
			response.headers.get("Content-Range"),
			`bytes */${bytes.length}`,
		);
		assert.equal(response.headers.get("Cache-Control"), "private, no-store");
		assert.equal(await response.text(), "");
	}
	assert.deepEqual(calls, Array(4).fill(`head ${id(12)}`));

	// A malformed or multi-part range is ignored and the whole file is sent.
	for (const range of ["items=0-1", "bytes=3-1", "bytes=0-1,4-5"]) {
		const response = await read(range);
		assert.equal(response.status, 200, range);
		assert.equal(response.headers.get("Content-Length"), `${size}`);
		assert.equal(response.headers.get("Content-Range"), null);
		assert.deepEqual(Buffer.from(await response.arrayBuffer()), samplePng);
	}

	const ranged = { headers: { Range: "bytes=0-1" } };
	const gone = {
		...bindings,
		POST_MEDIA: { ...mediaBucket(samplePng), head: async () => null },
	};
	assert.equal(
		(await partner("partner_b", gone)(mediaPath(id(12)), ranged)).status,
		404,
	);
	const stored = { ...bindings, POST_MEDIA: mediaBucket(samplePng) };
	assert.equal(
		(await partner("partner_a", stored)(mediaPath(id(13)), ranged)).status,
		404,
	);
});

test("LinkedIn day 7 uses the current age of a post while a selected week is still open", async () => {
	const {
		rows: [dates],
	} = await db.query<{ current_week: string; following_week: string }>(`
		select monday::text as current_week, (monday + 7)::text as following_week
		from (select date_trunc('week', now() at time zone 'America/Chicago')::date as monday) weeks
	`);
	assert.ok(dates);
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
		select id, '${id(5)}', 'linkedin', 'text', now() - age, 'published', id::text, now() - age
		from (values ('${id(35)}'::uuid, interval '150 hours'), ('${id(36)}'::uuid, interval '169 hours')) p(id, age);
		commit;
	`);
	for (const selected of [dates.current_week, dates.following_week]) {
		const { linkedin_day_7 } = await queue("partner_a", selected);
		assert.deepEqual(
			linkedin_day_7.map((post) => post.post_id),
			[id(36)],
		);
	}
});

test("LinkedIn day 7 includes both age boundaries and picks effective hand readings over Chrome", async () => {
	const { linkedin_day_7: linkedin } = await queue();
	assert.deepEqual(
		linkedin.map((post) => post.post_id),
		[id(30), id(31), id(37), id(32)],
	);
	assert.deepEqual(linkedin[0], {
		post_id: id(30),
		account_handle: "example-linkedin-a",
		owner: ownerA,
		published_at: "2025-03-03T05:00:00+00:00",
		text_preview: caption.slice(0, 140),
		can_review: true,
		has_hand_entry: true,
		day_7_complete: true,
		readings: metrics.map((metric) => ({
			metric,
			value: metric === "views" ? 120 : 0,
			not_measured_reason: null,
			source: "entered_by_hand",
			taken_at: "2025-03-10T05:00:00+00:00",
		})),
	});
	assert.partialDeepStrictEqual(linkedin[1], { can_review: false });
	assert.partialDeepStrictEqual(linkedin[2], {
		has_hand_entry: false,
		day_7_complete: false,
		readings: metrics.map((metric) => ({
			metric,
			value: null,
			not_measured_reason: null,
			source: null,
			taken_at: null,
		})),
	});
});

test("a reason-only hand entry appears in the queue and leaves day 7 incomplete", async () => {
	const getPost = async () =>
		(await queue("partner_b")).linkedin_day_7.find(
			(post) => post.post_id === id(31),
		);
	const before = await getPost();
	assert.partialDeepStrictEqual(before, { has_hand_entry: false });
	assert.deepEqual(
		before?.readings.find(({ metric }) => metric === "views"),
		{
			metric: "views",
			value: 100,
			not_measured_reason: null,
			source: "linkedin_chrome",
			taken_at: "2025-03-09T11:00:00+00:00",
		},
	);
	const response = await partner("partner_b")(
		`/api/engine/marketing/posts/${id(31)}/day-7-readings`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: id(40),
				readings: Object.fromEntries(
					metrics.map((metric) => [
						metric,
						{ not_measured_reason: "not_shown" },
					]),
				),
			}),
		},
	);
	assert.equal(response.status, 201);
	assert.partialDeepStrictEqual(await getPost(), {
		can_review: true,
		has_hand_entry: true,
		day_7_complete: false,
		readings: metrics.map((metric) => ({
			metric,
			value: null,
			not_measured_reason: "not_shown",
			source: "entered_by_hand",
			taken_at: "2025-03-10T05:00:00+00:00",
		})),
	});
});

test("the detector summary counts only the last version-one attempt in the preceding 30 days", async () => {
	assert.deepEqual((await queue()).detector_summary, {
		total_checked: 4,
		passed: 2,
		flagged: 1,
		not_scored_short: 1,
	});
	assert.partialDeepStrictEqual(await queue("partner_a", "2025-01-06"), {
		week_start: "2025-01-06",
		posts: [],
		linkedin_day_7: [],
		detector_summary: {
			total_checked: 0,
			passed: 0,
			flagged: 0,
			not_scored_short: 0,
		},
	});
});
