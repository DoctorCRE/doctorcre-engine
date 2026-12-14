import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { z } from "zod";
import { doorTest } from "../test-door.ts";

const { db, request, setup, cleanup } = doorTest();
const path = "/api/engine/marketing/brain";
const joe = "49000000-0000-4000-8000-000000000001";
const dell = "49000000-0000-4000-8000-000000000002";

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Joe'), ('${dell}', 'person', 'Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into social_account (owner_party_id, platform, handle)
		values ('${joe}', 'linkedin', 'joe-example'), ('${dell}', 'facebook', 'dell-example');
	`);
});
after(cleanup);

async function cohort(
	start: string,
	scenario: "viral" | "missing" | "audience" | "platform" | "early" | "win",
) {
	await db.query(
		`
			with ideas as (
				insert into idea (angle, hook, pillar, is_exploration)
				values ('Example dental post', 'Example hook', 'Example topic', true),
					('Example vet post', 'Example hook', 'Example topic', true)
				returning id, angle
			), scopes as (
				insert into idea_scope (idea_id, practice_type)
				select id, case when angle = 'Example dental post' then 'dental' else 'veterinary' end from ideas
				returning idea_id
			)
			insert into post (social_account_id, platform, format, scheduled_at, status, idea_id,
				platform_post_id, published_at, external_publisher)
			select a.id, a.platform, case when n <= 5 then 'photo' else 'text' end,
				$1::timestamptz, 'published', i.id, $1 || '-' || n,
				$1::timestamptz, 'blotato'
			from generate_series(1, 10) as posts(n)
			join social_account a on a.platform = case when $2 = 'platform' and n <= 5 then 'facebook' else 'linkedin' end
			join ideas i on i.angle = case when $2 = 'audience' and n >= 6 then 'Example vet post' else 'Example dental post' end
			join scopes s on s.idea_id = i.id
		`,
		[start, scenario],
	);
	await db.query(
		`
			insert into measurement (post_id, platform, metric, taken_at, source, value)
			select p.id, p.platform, m.metric, p.published_at +
				case when $2 = 'early' and part.n = 5 then interval '72 hours' else interval '168 hours' end,
				'linkedin_chrome',
				case m.metric when 'views' then 1000 when 'reactions' then
					case
						when $2 = 'viral' and part.n = 1 then 600
						when $2 = 'viral' and part.n <= 5 then 31
						when part.n <= 4 then 90
						when part.n = 5 then 0
						else 30
					end
				else 0 end
			from post p join platform_metric m on m.platform = p.platform
			cross join lateral (select substring(p.platform_post_id from '-([0-9]+)$')::int as n) part
			where p.published_at = $1::timestamptz
				and not ($2 = 'missing' and part.n = 5 and m.metric = 'reactions')
		`,
		[start, scenario],
	);
}

const body = z.object({ result: z.string() });
async function check(week: string, user = "joe") {
	const response = await request({ user }, `${path}/performance-lessons`, {
		method: "POST",
		body: JSON.stringify({ week, idempotency_key: crypto.randomUUID() }),
	});
	assert.equal(response.status, 200);
	return body.parse(await response.json()).result;
}

const pendingBody = z.object({
	knowledge: z.array(z.object({ title: z.string(), notes: z.string() })),
	pending: z.array(
		z.object({
			item_id: z.string(),
			version: z.number(),
			title: z.string(),
			notes: z.string(),
		}),
	),
});
async function read(user = "joe") {
	const response = await request({ user }, `${path}?week=2026-01-19`, {
		method: "GET",
	});
	assert.equal(response.status, 200);
	return pendingBody.parse(await response.json());
}

test("a viral post cannot turn a weak format into a proposed lesson", async () => {
	await cohort("2025-12-22T15:00:00Z", "viral");
	assert.equal(await check("2026-01-05"), "no_clear_result");
});

test("a missing day-seven metric cannot stand in for a measured zero", async () => {
	await cohort("2025-12-29T15:00:00Z", "missing");
	assert.equal(await check("2026-01-12"), "missing_readings");
});

test("a day-three snapshot cannot stand in for day seven", async () => {
	await cohort("2026-01-26T15:00:00Z", "early");
	assert.equal(await check("2026-02-09"), "missing_readings");
});

test("different channels cannot complete a format's comparison", async () => {
	await cohort("2026-01-19T15:00:00Z", "platform");
	assert.equal(await check("2026-02-02"), "no_clear_result");
});

test("different audiences cannot complete a format's comparison", async () => {
	await cohort("2026-02-02T15:00:00Z", "audience");
	assert.equal(await check("2026-02-16"), "no_clear_result");
});

test("partners get one testable lesson, can decline it, and can check a later cohort", async () => {
	const week = "2026-01-19";
	await cohort("2026-01-05T15:00:00Z", "win");
	const voice = await request({ user: "joe" }, `${path}/rules`, {
		method: "POST",
		body: JSON.stringify({
			idempotency_key: crypto.randomUUID(),
			topic: "marketing_voice",
			title: "Example voice",
			notes: "Use short sentences.",
		}),
	});
	assert.equal(voice.status, 201);
	const before = await read();
	const currentGuidance = async () => {
		await db.query(
			`begin; set local engine.user_id = '${joe}'; set local engine.job = ''`,
		);
		try {
			const {
				rows: [current],
			} = await db.query(
				`select marketing_week($1, $2) -> 'rotation' as rotation,
					marketing_guidance(id) as guidance from social_account where owner_party_id = $1`,
				[joe, week],
			);
			assert.ok(current.rotation);
			return current;
		} finally {
			await db.query("rollback");
		}
	};
	const current = await currentGuidance();
	assert.ok(
		current.guidance.some(
			(entry: { title: string }) => entry.title === "Example voice",
		),
	);

	assert.deepEqual(
		(await Promise.all([check(week), check(week, "dell")])).sort(),
		["already_checked", "proposed"],
	);
	const after = await read("dell");
	assert.equal(after.pending.length, 1);
	const [lesson] = after.pending;
	assert.ok(lesson);
	assert.match(lesson.title, /LinkedIn.*Dental/);
	assert.match(lesson.notes, /Try photo posts/i);
	assert.match(lesson.notes, /5 photo posts.*5 text posts/);
	assert.match(lesson.notes, /Counterexamples.*1 of 5/s);
	assert.match(lesson.notes, /0\.0%/);
	const {
		rows: [saved],
	} = await db.query(
		`select status, expires_on::text, expires_on - knowledge_business_day() as days,
			(select count(*)::int from knowledge_source s where s.item_id = r.item_id) as sources
		from knowledge_revision r where item_id = $1`,
		[lesson.item_id],
	);
	assert.equal(saved.status, "proposed");
	assert.equal(saved.days, 90);
	assert.equal(saved.sources, 10);
	assert.ok(lesson.notes.includes(saved.expires_on));
	assert.equal(await check(week), "already_checked");
	assert.deepEqual((await read()).knowledge, before.knowledge);
	assert.deepEqual(await currentGuidance(), current);

	const decide = async (item: string, decision: "decline" | "approve") => {
		const response = await request(
			{ user: "joe" },
			`${path}/${item}/1/decision`,
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: crypto.randomUUID(),
					decision,
				}),
			},
		);
		assert.equal(response.status, 200);
	};
	await decide(lesson.item_id, "decline");
	assert.equal(await check(week), "already_checked");
	assert.deepEqual(await read(), before);
	assert.deepEqual(await currentGuidance(), current);

	await cohort("2026-01-12T15:00:00Z", "win");
	const laterGuidance = await currentGuidance();
	assert.equal(await check("2026-01-26"), "proposed");
	assert.equal(await check("2026-01-26"), "already_checked");
	const later = await read();
	assert.equal(later.pending.length, 1);
	const [next] = later.pending;
	assert.ok(next);
	assert.notEqual(next.item_id, lesson.item_id);
	assert.match(next.notes, /2026-01-12/);
	assert.deepEqual(later.knowledge, before.knowledge);
	assert.deepEqual(await currentGuidance(), laterGuidance);
	await decide(next.item_id, "approve");
	const approved = await currentGuidance();
	assert.deepEqual(approved.rotation, laterGuidance.rotation);
	assert.ok(
		approved.guidance.some(
			(entry: { item_id: string }) => entry.item_id === next.item_id,
		),
	);
});
