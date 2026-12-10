import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { copyTest } from "../test-copy.ts";
import app from "../worker.ts";
import { linkedinSync } from "./linkedin-sync.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const publish = "2027-01-01T06:30:00Z";
const on = "2027-01-07";
const at = `${on}T12:30:00Z`;
const metrics = {
	views: 20,
	reactions: 0,
	comments: 3,
	shares: 4,
	clicks: 5,
	follows: 6,
};
const reading = { post_id: id(10), taken_at: at, metrics };
const received = {
	run_on: on,
	started_at: at,
	finished_at: at,
	outcome: "ok",
	error: null,
	readings: [reading],
};
const bindings = { DATABASE_WRITER: { connectionString } };

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name) values ('${id(1)}', 'person', 'Example Owner');
		insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
			('${id(2)}', 'linkedin', '${id(1)}', 'example-linkedin', '-infinity'),
			('${id(3)}', 'facebook', '${id(1)}', 'example-facebook', '-infinity');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
		values
			('${id(10)}', '${id(2)}', 'linkedin', 'text', '${publish}', 'published', 'urn:li:activity:100', '${publish}'),
			('${id(11)}', '${id(2)}', 'linkedin', 'text', '2027-01-07', 'scheduled', null, null),
			('${id(12)}', '${id(3)}', 'facebook', 'text', '${publish}', 'published', '200_201', '${publish}'),
			('${id(13)}', '${id(2)}', 'linkedin', 'text', '2026-12-01', 'published', 'urn:li:activity:101', '2026-12-01'),
			('${id(14)}', '${id(2)}', 'linkedin', 'text', '2027-01-06T16:00:00Z', 'published', 'urn:li:activity:102', '2027-01-06T16:00:00Z');
		insert into post_text (post_id, version, body) values ('${id(11)}', 1, 'Scheduled LinkedIn post fixture text.');
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count) values
			('${id(11)}', 1, 'writing_lint', 'local-lint', 1, 'passed', null, null, null),
			('${id(11)}', 1, 'compliance_firewall', 'local-firewall', 1, 'passed', null, null, null),
			('${id(11)}', 1, 'ai_writing_detector', 'desklib/ai-text-detector-v1.01', 1, 'not_scored_short', null, 0.30, 5);
		commit;
	`);
});
after(cleanup);

const submit = (body: unknown) =>
	linkedinSync.request(
		"/linkedin-readings",
		{ method: "POST", body: JSON.stringify(body) },
		bindings,
	);
const due = (date: string) =>
	linkedinSync.request(`/linkedin-due?on=${date}`, {}, bindings);

test("the intake door serves the latest passed checkpoint and a saved value clears it", async (t) => {
	const team = "https://example-access.invalid";
	const audience = "example-intake";
	const env = {
		...bindings,
		ACCESS_TEAM_DOMAIN: team,
		INTAKE_ACCESS_AUD: audience,
	};
	const path = `/intake/linkedin-due?on=${on}`;
	assert.equal((await app.request(path, {}, env)).status, 401);

	const { publicKey, privateKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	const jwk = { ...(await exportJWK(publicKey)), kid: "example-key" };
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ keys: [jwk] }),
	);
	const token = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: jwk.kid })
		.setIssuer(team)
		.setAudience(audience)
		.setExpirationTime("5 minutes")
		.sign(privateKey);
	const headers = { "Cf-Access-Jwt-Assertion": token };
	assert.deepEqual(await (await app.request(path, { headers }, env)).json(), {
		run_on: on,
		posts: [
			{
				post_id: id(10),
				platform_post_id: "urn:li:activity:100",
				published_at: "2027-01-01T06:30:00+00:00",
				checkpoint: "day_7",
			},
		],
	});
	const post = () =>
		app.request(
			"/intake/linkedin-readings",
			{
				method: "POST",
				headers,
				body: JSON.stringify(received),
			},
			env,
		);
	const replies = await Promise.all([post(), post()]);
	assert.deepEqual(replies.map(({ status }) => status).sort(), [201, 409]);
	const duplicate = replies.find(({ status }) => status === 409);
	assert.deepEqual(await duplicate?.json(), { error: "already_synced" });
	assert.deepEqual(await (await due(on)).json(), { run_on: on, posts: [] });
	const { rows } = await db.query(
		`
		select metric, value, source, changed_by_job from measurement
		where post_id = $1 and taken_at = $2 order by metric, source
	`,
		[id(10), at],
	);
	assert.deepEqual(
		rows,
		Object.entries(metrics)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([metric, value]) => ({
				metric,
				value: String(value),
				source: "linkedin_chrome",
				changed_by_job: "intake",
			})),
	);
});

test("a sign-in stop writes six reasons and leaves the post due for catch-up", async () => {
	const runOn = "2027-01-20";
	const takenAt = `${runOn}T12:30:00Z`;
	const response = await submit({
		run_on: runOn,
		started_at: takenAt,
		finished_at: takenAt,
		outcome: "needs_sign_in",
		readings: [
			{
				post_id: id(14),
				taken_at: takenAt,
				metrics: Object.fromEntries(
					Object.keys(metrics).map((metric) => [
						metric,
						{ not_measured_reason: "needs_sign_in" },
					]),
				),
			},
		],
	});
	assert.equal(response.status, 201);
	const { rows: runs } = await db.query(
		`
		select outcome, posts_read from metric_sync where source = 'linkedin_chrome' and run_on = $1 order by source, run_on
	`,
		[runOn],
	);
	assert.deepEqual(runs, [{ outcome: "needs_sign_in", posts_read: 0 }]);
	const { rows } = await db.query(
		`
		select metric, value, not_measured_reason from measurement
		where post_id = $1 and taken_at = $2 order by metric, source
	`,
		[id(14), takenAt],
	);
	assert.deepEqual(
		rows,
		Object.keys(metrics)
			.sort()
			.map((metric) => ({
				metric,
				value: null,
				not_measured_reason: "needs_sign_in",
			})),
	);
	const nextDay = "2027-01-21";
	const result = z
		.object({
			posts: z.array(z.object({ post_id: z.string(), checkpoint: z.string() })),
		})
		.parse(await (await due(nextDay)).json());
	const catchUp = result.posts.find((post) => post.post_id === id(14));
	assert.equal(catchUp?.checkpoint, "day_7");
});

for (const [day, stop] of [
	["2027-01-22", "chrome_js_disabled"],
	["2027-01-23", "chrome_unavailable"],
	["2027-01-24", "chrome_timeout"],
] as const) {
	test(`a ${stop} failure saves the run and six reasons`, async () => {
		const takenAt = `${day}T12:30:00Z`;
		const response = await submit({
			run_on: day,
			started_at: takenAt,
			finished_at: takenAt,
			outcome: "failed",
			error: stop,
			readings: [
				{
					post_id: id(14),
					taken_at: takenAt,
					metrics: Object.fromEntries(
						Object.keys(metrics).map((metric) => [
							metric,
							{ not_measured_reason: stop },
						]),
					),
				},
			],
		});
		assert.equal(response.status, 201);
		const { rows: runs } = await db.query(
			"select outcome, error, posts_read from metric_sync where source = 'linkedin_chrome' and run_on = $1",
			[day],
		);
		assert.deepEqual(runs, [{ outcome: "failed", error: stop, posts_read: 0 }]);
		const { rows } = await db.query(
			"select distinct not_measured_reason from measurement where post_id = $1 and taken_at = $2",
			[id(14), takenAt],
		);
		assert.deepEqual(rows, [{ not_measured_reason: stop }]);
	});
}

test("invalid LinkedIn runs leave both the sync log and readings untouched", async () => {
	const runOn = "2027-01-15";
	const takenAt = `${runOn}T12:30:00Z`;
	const good = { ...reading, taken_at: takenAt };
	const base = {
		...received,
		run_on: runOn,
		started_at: takenAt,
		finished_at: takenAt,
		readings: [good],
	};
	const { follows: _follows, ...incomplete } = metrics;
	assert.equal((await due("2027-02-30")).status, 400);
	assert.equal((await due("0000-01-01")).status, 400);
	const ambiguous = await due("2027-01-15&owner=partner_a&owner=partner_b");
	assert.equal(ambiguous.status, 400);
	assert.deepEqual(await ambiguous.json(), { error: "unknown_owner" });
	for (const [status, error, overrides] of [
		[400, "invalid_run", { finished_at: "2027-01-15T12:00:00Z" }],
		[400, "invalid_run", { source: "entered_by_hand" }],
		[
			400,
			"invalid_run",
			{ readings: [{ ...good, taken_at: "0000-01-01T12:30:00Z" }] },
		],
		[
			400,
			"invalid_run",
			{
				readings: [
					{
						...good,
						metrics: {
							...metrics,
							views: { value: 10, not_measured_reason: "not_shown" },
						},
					},
				],
			},
		],
		[422, "not_linkedin", { readings: [good, { ...good, post_id: id(12) }] }],
		[422, "not_published", { readings: [{ ...good, post_id: id(11) }] }],
		[422, "too_old", { readings: [{ ...good, post_id: id(13) }] }],
		[
			422,
			"metrics_incomplete",
			{ readings: [{ ...good, metrics: incomplete }] },
		],
		[422, "outcome_mismatch", { outcome: "failed" }],
		[
			422,
			"outcome_mismatch",
			{
				readings: [
					{
						...good,
						metrics: {
							...metrics,
							views: { not_measured_reason: "needs_sign_in" },
						},
					},
				],
			},
		],
		[
			422,
			"outcome_mismatch",
			{
				readings: [
					{
						...good,
						metrics: {
							...metrics,
							views: { not_measured_reason: "page_changed" },
						},
					},
				],
			},
		],
		...(
			["chrome_js_disabled", "chrome_unavailable", "chrome_timeout"] as const
		).map(
			(stop) =>
				[
					422,
					"outcome_mismatch",
					{
						readings: [
							{
								...good,
								metrics: {
									...metrics,
									views: { not_measured_reason: stop },
								},
							},
						],
					},
				] as const,
		),
		[
			422,
			"measurement_after_publishing",
			{ readings: [{ ...good, taken_at: "2027-01-01T06:29:59Z" }] },
		],
		[400, "invalid_run", { readings: [good, good] }],
	] as const) {
		const response = await submit({ ...base, ...overrides });
		assert.equal(response.status, status, error);
		assert.deepEqual(await response.json(), { error });
		assert.equal(
			(await db.query("select 1 from metric_sync where run_on = $1", [runOn]))
				.rowCount,
			0,
		);
		assert.equal(
			(
				await db.query("select 1 from measurement where taken_at = $1", [
					takenAt,
				])
			).rowCount,
			0,
		);
	}
});

test("three partners collect only their own posts and can save on the same date", async () => {
	const day = "2027-02-05";
	const takenAt = `${day}T12:30:00Z`;
	const owners = ["partner_a", "partner_b", "partner_c"];
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name) values ('${id(70)}', 'person', 'Example Staff');
		insert into app_user (id, slug) values ('${id(70)}', 'staff');
	`);
	try {
		for (const [index, owner] of owners.entries()) {
			const person = id(30 + index);
			await db.query(
				"insert into party (id, kind, name) values ($1, 'person', $2)",
				[person, owner],
			);
			await db.query(
				"insert into app_user (id, slug, is_account_partner) values ($1, $2, true)",
				[person, owner],
			);
			await db.query(
				"insert into social_account (id, platform, owner_party_id, handle) values ($1, 'linkedin', $2, $3)",
				[id(40 + index), person, owner],
			);
			await db.query(
				`
				insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
				values ($1, $2, 'linkedin', 'text', '2027-02-01', 'published', $3, '2027-02-01')
			`,
				[id(50 + index), id(40 + index), `urn:li:activity:${50 + index}`],
			);
		}
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const dueShape = z.object({
		posts: z.array(z.object({ post_id: z.string() })),
	});
	const list = (owner?: string) =>
		linkedinSync.request(
			`/linkedin-due?${new URLSearchParams({ on: day, ...(owner === undefined ? {} : { owner }) })}`,
			{},
			bindings,
		);
	const run = (owner: string, postId: string) =>
		submit({
			...received,
			owner,
			run_on: day,
			started_at: takenAt,
			finished_at: takenAt,
			readings: [{ ...reading, post_id: postId, taken_at: takenAt }],
		});
	for (const [index, owner] of owners.entries()) {
		const response = await list(owner);
		assert.equal(response.status, 200);
		assert.deepEqual(
			dueShape.parse(await response.json()).posts.map(({ post_id }) => post_id),
			[id(50 + index)],
		);
	}
	const all = await list();
	const allPosts = dueShape
		.parse(await all.json())
		.posts.map(({ post_id }) => post_id);
	assert.ok(owners.every((_, index) => allPosts.includes(id(50 + index))));
	for (const owner of ["unknown", "staff", ""]) {
		for (const response of [await list(owner), await run(owner, id(50))]) {
			assert.equal(response.status, 400);
			assert.deepEqual(await response.json(), { error: "unknown_owner" });
		}
	}
	const refused = await run("partner_a", id(51));
	assert.equal(refused.status, 422);
	assert.deepEqual(await refused.json(), { error: "wrong_owner" });
	const replies = await Promise.all(
		owners.map((owner, index) => run(owner, id(50 + index))),
	);
	assert.deepEqual(
		replies.map(({ status }) => status),
		[201, 201, 201],
	);
	assert.equal((await run("partner_b", id(51))).status, 409);
	const refusedAfterSave = await run("partner_b", id(50));
	assert.equal(refusedAfterSave.status, 422);
	assert.deepEqual(await refusedAfterSave.json(), { error: "wrong_owner" });
	const { rows } = await db.query(
		`
		select owner_party_id, posts_read from metric_sync where run_on = $1 order by owner_party_id
	`,
		[day],
	);
	assert.deepEqual(
		rows,
		owners.map((_, index) => ({
			owner_party_id: id(30 + index),
			posts_read: 1,
		})),
	);
});
