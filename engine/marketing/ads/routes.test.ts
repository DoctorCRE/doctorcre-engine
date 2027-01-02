import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import { copyTest } from "../../test-copy.ts";
import { recordInquiry } from "../inquiries/record.ts";
import { runGuard } from "./guard.ts";
import { paidAds } from "./routes.ts";

type Bindings = {
	DATABASE?: { connectionString: string };
	DATABASE_WRITER?: { connectionString: string };
	META_ADS_TOKEN?: string;
	META_AD_ACCOUNT_ID?: string;
	MARKETING_INQUIRY_ORIGIN?: string;
};

const api = new Hono<{
	Bindings: Bindings;
	Variables: { stamp: { user: string } };
}>();
api.use("*", async (c, next) => {
	const user = c.req.header("Test-User");
	if (user) c.set("stamp", { user });
	await next();
});
api.route("/api/engine", paidAds);

const base = "https://engine.example.test/api/engine/marketing/ads";
const id = (n: number) =>
	`22000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const postId = id(20);
const key = (n: number) => ({ idempotency_key: id(100 + n) });

function call(
	suffix: string,
	body: object | string | undefined,
	env: Bindings,
	user = "partner_a",
) {
	return api.request(
		base + suffix,
		{
			method: body === undefined ? "GET" : "POST",
			headers: { "content-type": "application/json", "Test-User": user },
			...(body === undefined
				? {}
				: { body: typeof body === "string" ? body : JSON.stringify(body) }),
		},
		env,
	);
}

async function answer(response: Response, status: number, expected: object) {
	const body: unknown = await response.json();
	assert.equal(response.status, status, JSON.stringify(body));
	assert.deepEqual(body, expected);
}

test("the replay's early refusals happen before a connection or session is needed", async () => {
	const expected = new Map<string, [number, string]>([
		["list_unavailable", [503, "database_unavailable"]],
		["approval_bad_id", [404, "not_found"]],
		["scorecard_bad_month", [400, "invalid_month"]],
	]);
	const cases = replay.events.filter(({ stage }) => stage === "ads");
	assert.equal(cases.length, expected.size);
	for (const { step, inputs } of cases) {
		const result = expected.get(step);
		if (!result || typeof inputs.url !== "string")
			assert.fail(`Unexpected route replay step ${step}`);
		const response = await paidAds.request(
			inputs.url,
			{
				method: inputs.method,
				...(inputs.body && { body: JSON.stringify(inputs.body) }),
			},
			{},
		);
		await answer(response, result[0], { error: result[1] });
	}

	const env = {
		get DATABASE(): never {
			throw new Error("unexpected reader binding");
		},
		get DATABASE_WRITER(): never {
			throw new Error("unexpected writer binding");
		},
	};
	for (const path of ["versions", "approval", "discard"])
		await answer(await call(`/invalid/${path}`, "{", env, ""), 404, {
			error: "not_found",
		});
	for (const month of ["", "2027-00", "2027-1", "2027-13"])
		await answer(
			await call(`/scorecard?month=${month}`, undefined, env, ""),
			400,
			{ error: "invalid_month" },
		);
	for (const path of ["", "versions", "approval", "discard"])
		await answer(
			await call(path ? `/${id(90)}/${path}` : "", "{", {}, ""),
			503,
			{ error: "database_unavailable" },
		);
	await answer(await call("/scorecard?month=2027-01", undefined, {}, ""), 503, {
		error: "database_unavailable",
	});

	const bindings = {
		DATABASE: { connectionString: "" },
		DATABASE_WRITER: { connectionString: "" },
	};
	await answer(await call("", undefined, bindings, ""), 422, {
		error: "unauthenticated",
	});
	await answer(
		await call("/scorecard?month=2027-01", undefined, bindings, ""),
		422,
		{ error: "unauthenticated" },
	);
	for (const [suffix, invalid] of [
		["", "invalid_ad"],
		[`/${id(90)}/versions`, "invalid_ad"],
		[`/${id(90)}/approval`, "invalid_approval"],
		[`/${id(90)}/discard`, "invalid_ad"],
	] as const) {
		await answer(await call(suffix, "{", bindings, ""), 422, {
			error: "unauthenticated",
		});
		await answer(await call(suffix, "{", bindings), 400, { error: invalid });
	}
});

async function withDatabase(
	run: (fixture: ReturnType<typeof copyTest>, env: Bindings) => Promise<void>,
) {
	const fixture = copyTest();
	try {
		await fixture.setup();
		await fixture.db.query(`
			set engine.job = 'old_system';
			insert into party (id, kind, name) values
				('${id(1)}', 'person', 'Example Partner'), ('${id(2)}', 'person', 'Example Teammate');
			insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true), ('${id(2)}', 'teammate', default);
			insert into social_account (id, owner_party_id, platform, handle)
			values ('${id(3)}', '${id(1)}', 'facebook', 'Example Page'),
				('${id(4)}', '${id(1)}', 'linkedin', 'Example LinkedIn');
			insert into post (id, social_account_id, platform, format, scheduled_at, status, external_publisher)
			values ('${postId}', '${id(3)}', 'facebook', 'photo', now() + interval '1 day', 'drafted', 'blotato'),
				('${id(21)}', '${id(3)}', 'facebook', 'text', now() + interval '1 day', 'scheduled', 'blotato');
			insert into post_text (post_id, version, body) values
				('${postId}', 1, 'Earlier creative'), ('${id(21)}', 1, 'Scheduled creative');
			set engine.job = '';
			set engine.user_id = '${id(1)}';
			insert into post_text (post_id, version, body) values ('${postId}', 2, 'Final creative');
			set engine.user_id = '';
			set engine.job = 'old_system';
			insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
			select p, 1, k, 'example', 1,
				case k when 'ai_writing_detector' then 'not_scored_short' else 'passed' end, 2
			from unnest(array['${postId}', '${id(21)}']::uuid[]) p
			cross join unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector']) k;
			update post set status = 'scheduled' where id = '${postId}';
			update post set status = 'publishing' where id = '${postId}';
			update post set status = 'published', platform_post_id = 'example-photo', published_at = now() - interval '1 hour'
			where id = '${postId}';
			insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
			values ('${id(22)}', '${id(4)}', 'linkedin', 'text', now(), 'published', 'example-linkedin', now()),
				('${id(23)}', '${id(3)}', 'facebook', 'text', now(), 'published', 'example-text', now());
			insert into post_text (post_id, version, body)
			values ('${id(22)}', 1, 'LinkedIn creative'), ('${id(23)}', 1, 'Text creative');
		`);
		const binding = { connectionString: fixture.connectionString };
		await run(fixture, { DATABASE: binding, DATABASE_WRITER: binding });
	} finally {
		await fixture.cleanup();
	}
}

const draftResponse = z.strictObject({
	ad_id: z.uuid(),
	version: z.literal(1),
	tracked_link: z
		.string()
		.regex(/^https:\/\/engine\.example\.test\/go\/[a-z0-9]{7}$/),
});

test("ad drafts refuse clinical destination URLs and save neutral ones", () =>
	withDatabase(async ({ db }, env) => {
		const draft = {
			...key(1),
			post_id: postId,
			name: "Example ad",
			version: {
				...state.version,
				starts_at: new Date(Date.now() + 2 * 86400000).toISOString(),
				ends_at: new Date(Date.now() + 5 * 86400000).toISOString(),
			},
		};
		await answer(
			await call(
				"",
				{
					...draft,
					destination:
						"https://example.test/new-patient-special?utm_campaign=patients",
				},
				env,
			),
			422,
			{ error: "ad_rules", codes: ["destination_not_neutral"] },
		);
		const destination = "https://example.test/inquire/lease-review";
		const response = await call("", { ...draft, destination }, env);
		assert.equal(response.status, 201);
		const saved = draftResponse.parse(await response.json());
		assert.deepEqual(
			(await db.query("select ad_id, destination from tracked_link")).rows,
			[{ ad_id: saved.ad_id, destination }],
		);
	}));

test("active offers are available for ad drafts and a minted offer link counts a paid lead", () =>
	withDatabase(async ({ db, connectionString }, env) => {
		const offer = "lease_timeline_audit";
		const origin = "https://go.example.test";
		const draft = {
			...key(1),
			post_id: postId,
			name: "Harbor City dental suites",
			version: {
				...state.version,
				starts_at: new Date(Date.now() + 2 * 86400000).toISOString(),
				ends_at: new Date(Date.now() + 5 * 86400000).toISOString(),
			},
		};
		await db.query(
			`update inquiry_offer set active = false where slug not in ('lease_timeline_audit', 'own_vs_lease_model');
			insert into role (slug, label) values ('lead', 'Lead');
			insert into stage (role, slug, label) values ('lead', 'new', 'New');`,
		);
		const list = await call("", undefined, env);
		assert.equal(list.status, 200);
		const { inquiry_offers } = z
			.object({ inquiry_offers: z.unknown() })
			.parse(await list.json());
		assert.deepEqual(inquiry_offers, [
			{ slug: offer, label: "Lease timeline audit" },
			{ slug: "own_vs_lease_model", label: "Own-versus-lease model" },
		]);
		for (const [target, inquiryOrigin, status, error] of [
			[{ offer: "missing_offer" }, origin, 422, "unknown_offer"],
			[{ offer: "lease_math_review" }, origin, 422, "unknown_offer"],
			[{ offer }, undefined, 503, "inquiry_origin_unavailable"],
			[{ offer }, "http://go.example.test", 503, "inquiry_origin_unavailable"],
			[{ offer, destination: origin }, origin, 400, "invalid_ad"],
			[{}, origin, 400, "invalid_ad"],
		] as const) {
			await answer(
				await call(
					"",
					{ ...draft, ...target },
					{
						...env,
						...(inquiryOrigin && { MARKETING_INQUIRY_ORIGIN: inquiryOrigin }),
					},
				),
				status,
				{ error },
			);
		}
		for (const table of ["ad", "ad_version", "tracked_link", "save_receipt"]) {
			assert.deepEqual((await db.query(`select * from ${table}`)).rows, []);
		}
		const response = await call(
			"",
			{ ...draft, offer },
			{ ...env, MARKETING_INQUIRY_ORIGIN: origin },
		);
		assert.equal(response.status, 201);
		const saved = draftResponse.parse(await response.json());
		await answer(await call("", { ...draft, offer }, env), 201, saved);
		const code = saved.tracked_link.split("/").at(-1);
		assert.ok(code);
		assert.deepEqual(
			(
				await db.query(
					"select code, post_id, destination, offer from tracked_link where ad_id = $1",
					[saved.ad_id],
				)
			).rows,
			[
				{
					code,
					post_id: postId,
					offer,
					destination: `${origin}/inquire/${code}`,
				},
			],
		);
		assert.equal(
			await recordInquiry(
				connectionString,
				{
					submission_id: id(80),
					code,
					input: { name: "Example Prospect", email: "prospect@example.test" },
				},
				null,
			),
			"recorded",
		);
		const {
			rows: [inquiry],
		} = await db.query<{ month: string }>(
			"select to_char(received_at at time zone 'America/Chicago', 'YYYY-MM') as month from marketing_inquiry where id = $1",
			[id(80)],
		);
		assert.ok(inquiry);
		const scorecard = await call(
			`/scorecard?month=${inquiry.month}`,
			undefined,
			env,
		);
		assert.equal(scorecard.status, 200);
		assert.partialDeepStrictEqual(await scorecard.json(), {
			paid: { leads: 1 },
			organic: { leads: 0 },
			ads: [{ ad_id: saved.ad_id, leads: 1 }],
		});
	}));

test("draft, edit, approve and discard use a single receipt and preserve refusal order", async (t) => {
	const fetcher = t.mock.method(globalThis, "fetch", () =>
		assert.fail("The paid ads router must not call the network"),
	);
	await withDatabase(async ({ db }, env) => {
		const {
			rows: [flight],
		} = await db.query<{
			starts_at: string;
			ends_at: string;
			across_months: string;
			month: string;
			following: string;
		}>(`
			with calendar as (
				select date_trunc('month', now() at time zone 'America/Chicago') + interval '1 month' as start
			)
			select to_char(start, 'YYYY-MM') as month, to_char(start + interval '1 month', 'YYYY-MM') as following,
				to_char(start + interval '10 days', 'YYYY-MM-DD') || 'T14:00:00Z' as starts_at,
				to_char(start + interval '15 days', 'YYYY-MM-DD') || 'T14:00:00Z' as ends_at,
				to_char(start + interval '1 month 10 days', 'YYYY-MM-DD') || 'T14:00:00Z' as across_months
			from calendar
		`);
		assert.ok(flight);
		const version = {
			...state.version,
			starts_at: flight.starts_at,
			ends_at: flight.ends_at,
		};
		const draft = {
			...key(1),
			post_id: postId,
			name: "Example ad",
			destination: "https://www.example.test/listing",
			version,
		};
		const first = await call("", draft, env);
		assert.equal(first.status, 201);
		const saved = draftResponse.parse(await first.json());
		const ad = `/${saved.ad_id}`;
		await answer(await call("", draft, env), 201, saved);
		await answer(await call("", { ...draft, name: "Other" }, env), 409, {
			error: "key_reuse",
		});
		for (const n of [21, 22]) {
			await answer(
				await call(
					"",
					{
						...draft,
						...key(n),
						post_id: id(n),
						version: { ...version, daily_cap_cents: 90000 },
					},
					env,
				),
				422,
				{ error: "post_not_promotable" },
			);
		}
		await answer(
			await call("", { ...draft, ...key(23), post_id: id(23) }, env),
			422,
			{
				error: "ad_rules",
				codes: ["instagram_needs_photo"],
			},
		);
		await answer(
			await call("", { ...draft, ...key(24), post_id: id(999) }, env),
			404,
			{ error: "not_found" },
		);
		for (const cents of ["5e3", "5000.5", '"5000"', "5000.0000000000000001"]) {
			await answer(
				await call(
					"",
					JSON.stringify(draft).replace(
						'"daily_cap_cents":5000',
						`"daily_cap_cents":${cents}`,
					),
					env,
				),
				400,
				{ error: "invalid_ad" },
			);
		}
		await answer(
			await call("", { ...draft, destination: "http://example.test" }, env),
			400,
			{ error: "invalid_ad" },
		);

		const noAd = `/${id(999)}`;
		await answer(
			await call(`${noAd}/versions`, { ...key(2), version }, env),
			404,
			{ error: "not_found" },
		);
		const housing = {
			...version,
			special_ad_category: "housing",
			audience: {
				...version.audience,
				age_min: 18,
				age_max: 65,
				interests: [],
			},
		};
		await answer(
			await call(
				`${ad}/versions`,
				{ ...key(2), version: { ...version, special_ad_category: "housing" } },
				env,
			),
			422,
			{
				error: "ad_rules",
				codes: ["housing_requires_full_age_range", "housing_forbids_interests"],
			},
		);
		await answer(
			await call(`${ad}/versions`, { ...key(2), version: housing }, env),
			201,
			{ ad_id: saved.ad_id, version: 2 },
		);
		const pinned = await db.query(
			"select version, text_version, special_ad_category from ad_version where ad_id = $1 order by version",
			[saved.ad_id],
		);
		assert.deepEqual(pinned.rows, [
			{ version: 1, text_version: 2, special_ad_category: "none" },
			{ version: 2, text_version: 2, special_ad_category: "housing" },
		]);
		assert.deepEqual(
			(
				await db.query(
					"select code, post_id, destination from tracked_link where ad_id = $1",
					[saved.ad_id],
				)
			).rows,
			[
				{
					code: saved.tracked_link.split("/").at(-1),
					post_id: postId,
					destination: draft.destination,
				},
			],
		);

		const approved = { ad_id: saved.ad_id, status: "approved", version: 2 };
		await answer(
			await call(
				`${noAd}/approval`,
				{ ...key(3), version: 1 },
				env,
				"teammate",
			),
			404,
			{ error: "not_found" },
		);
		await answer(
			await call(`${ad}/approval`, { ...key(3), version: 1 }, env, "teammate"),
			403,
			{ error: "not_account_partner" },
		);
		await answer(
			await call(`${ad}/approval`, { ...key(3), version: 1 }, env),
			409,
			{ error: "stale_version" },
		);
		await answer(
			await call(`${ad}/approval`, { ...key(3), version: 2 }, env),
			422,
			{ error: "no_monthly_ceiling", months: [flight.month] },
		);
		assert.equal(
			(
				await db.query(
					"select count(*) from save_receipt where idempotency_key = $1",
					[key(3).idempotency_key],
				)
			).rows[0].count,
			"0",
		);
		await db.query("insert into ad_spend_ceiling values ($1, 50000)", [
			`${flight.month}-01`,
		]);
		await answer(
			await call(`${ad}/approval`, { ...key(3), version: 2 }, env),
			200,
			approved,
		);
		await answer(
			await call(`${ad}/approval`, { ...key(3), version: 2 }, env),
			200,
			approved,
		);
		await answer(
			await call(`${ad}/versions`, { ...key(4), version: housing }, env),
			422,
			{ error: "ad_not_draft" },
		);
		await answer(
			await call(`${ad}/approval`, { ...key(4), version: 1 }, env),
			422,
			{ error: "ad_not_draft" },
		);

		await db.query(`
			insert into ad (id, created_by_user_id, post_id, name)
			values ('${id(95)}', '${id(1)}', '${postId}', 'Example past flight');
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version,
				headline, call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			select '${id(95)}', 1, created_by_user_id, post_id, 2, headline, call_to_action, audience,
				placements, now() - interval '1 day', now() + interval '1 day', daily_cap_cents, lifetime_cap_cents
			from ad_version where ad_id = '${saved.ad_id}' and version = 1;
		`);
		await answer(
			await call(`/${id(95)}/approval`, { ...key(10), version: 1 }, env),
			422,
			{ error: "ad_rules", codes: ["starts_in_past"] },
		);

		const another = await call(
			"",
			{
				...draft,
				...key(5),
				version: { ...version, ends_at: flight.across_months },
			},
			env,
		);
		assert.equal(another.status, 201);
		const second = draftResponse.parse(await another.json());
		const secondAd = `/${second.ad_id}`;
		await answer(
			await call(`${secondAd}/approval`, { ...key(6), version: 1 }, env),
			422,
			{ error: "no_monthly_ceiling", months: [flight.following] },
		);
		await db.query("insert into ad_spend_ceiling values ($1, 50000)", [
			`${flight.following}-01`,
		]);
		await answer(
			await call(`${secondAd}/approval`, { ...key(6), version: 1 }, env),
			422,
			{ error: "over_monthly_ceiling", months: [flight.month] },
		);

		await answer(await call(`${noAd}/discard`, key(7), env), 404, {
			error: "not_found",
		});
		await db.query(
			"insert into ad_handoff (ad_id, step, external_id) values ($1, 'campaign', 'example-campaign')",
			[saved.ad_id],
		);
		await answer(await call(`${ad}/discard`, key(7), env), 422, {
			error: "ad_not_discardable",
		});
		await db.query(
			"update ad_spend_ceiling set ceiling_cents = 100000 where month = $1",
			[`${flight.month}-01`],
		);
		await answer(
			await call(`${secondAd}/approval`, { ...key(6), version: 1 }, env),
			200,
			{ ad_id: second.ad_id, status: "approved", version: 1 },
		);
		const discarded = { ad_id: second.ad_id, status: "discarded" };
		await answer(
			await call(`${secondAd}/discard`, key(7), env),
			200,
			discarded,
		);
		await answer(
			await call(`${secondAd}/discard`, key(7), env),
			200,
			discarded,
		);
		await answer(await call(`${secondAd}/discard`, key(8), env), 422, {
			error: "ad_not_discardable",
		});
	});
	assert.equal(fetcher.mock.callCount(), 0);
});

const boardResponse = z.object({
	month: z.unknown(),
	can_approve: z.boolean(),
	ads_connection: z.enum(["ready", "missing"]),
	promotable_posts: z.array(z.object({ id: z.string(), text: z.string() })),
	ads: z.array(
		z.looseObject({
			id: z.string(),
			approved: z.looseObject({ at: z.string() }).nullable(),
			version: z.looseObject({ starts_at: z.string(), ends_at: z.string() }),
			pending_control: z.looseObject({ requested_at: z.string() }).nullable(),
		}),
	),
});

function addScorecardInquiries(db: ReturnType<typeof copyTest>["db"]) {
	return db.query(`
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified');
		insert into party_role (party_id, role, stage) values
			('${id(60)}', 'lead', 'qualified'), ('${id(62)}', 'lead', 'new'), ('${id(63)}', 'lead', 'qualified');
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, party_id)
		select id, (first_day + time_shift) at time zone 'America/Chicago', code, '${postId}',
			'lease_timeline_audit', 'Example Prospect', 'prospect@example.test', outcome, party_id
		from month_fixture cross join (values
			('${id(70)}'::uuid, interval '0 seconds', 'paid001', 'known_contact', '${id(60)}'::uuid),
			('${id(71)}', interval '1 hour', 'organic', 'new_lead', '${id(62)}'),
			('${id(72)}', interval '2 hours', 'organic', 'needs_review', null),
			('${id(73)}', interval '-1 second', 'paid001', 'needs_review', null),
			('${id(74)}', interval '1 month', 'paid001', 'needs_review', null)
		) samples(id, time_shift, code, outcome, party_id);
		insert into inquiry_page_view (link_code, viewed_at, is_bot)
		select code, (first_day + time_shift) at time zone 'America/Chicago', is_bot
		from month_fixture cross join (values
			('paid001', interval '-1 second', false), ('paid001', interval '0 seconds', false),
			('paid001', interval '1 hour', true), ('paid001', interval '2 hours', false),
			('organic', interval '1 hour', false), ('organic', interval '1 month', false),
			(null, interval '-1 second', false), (null, interval '0 seconds', false),
			(null, interval '1 hour', true), (null, interval '1 month', false)
		) views(code, time_shift, is_bot);
	`);
}

const noInquiries = { new_lead: 0, known_contact: 0, needs_review: 0 };
const noAttributionCounts = {
	unique_inquiries: 0,
	actual_responses: 0,
	qualified_conversations: 0,
	engagements: 0,
	executed_representation: 0,
	wins: 0,
	collected_revenue_cents: 0,
	first_touches: 0,
	subsequent_touches: 0,
};
const noAnswers = { answers: [], other: 0, unanswered: 0 };
const noConversations = {
	page_views: 0,
	qualified_conversations: 0,
	cost_per_qualified_conversation_cents: null,
};

test("the board and Scorecard report latest readings, Central month attribution and approved Housing details", () =>
	withDatabase(async ({ db }, env) => {
		const {
			rows: [dates],
		} = await db.query<{ month: string }>(
			"select to_char(now() at time zone 'America/Chicago', 'YYYY-MM') as month",
		);
		assert.ok(dates);
		const read = await call("", undefined, env, "teammate");
		assert.equal(read.status, 200);
		const empty = boardResponse.parse(await read.json());
		assert.deepEqual(empty.month, {
			month: dates.month,
			ceiling_cents: null,
			committed_cents: 0,
			spent_cents: 0,
		});
		assert.equal(empty.can_approve, false);
		assert.equal(empty.ads_connection, "missing");
		assert.deepEqual(empty.ads, []);
		assert.deepEqual(
			empty.promotable_posts.map(
				({ id, text }: { id: string; text: string }) => ({ id, text }),
			),
			[
				{ id: id(23), text: "Text creative" },
				{ id: postId, text: "Final creative" },
			],
		);
		await answer(await call("", undefined, env, "unknown"), 422, {
			error: "unauthenticated",
		});
		await answer(
			await call(`/scorecard?month=${dates.month}`, undefined, env, "unknown"),
			422,
			{ error: "unauthenticated" },
		);

		const a = id(50);
		const b = id(51);
		const c = id(52);
		const audience = {
			places: [
				{ kind: "city", key: "100", name: "Example City", radius_miles: 15 },
			],
			age_min: 18,
			age_max: 65,
			interests: [],
		};
		await db.query(`
			create temp table month_fixture as
			select date_trunc('month', now() at time zone 'America/Chicago') as first_day,
				(now() at time zone 'America/Chicago')::date as today;
			insert into ad_spend_ceiling select first_day, 100000 from month_fixture;
			insert into ad (id, created_by_user_id, post_id, name, created_at) values
				('${a}', '${id(1)}', '${postId}', 'Example active', '2025-01-01'),
				('${b}', '${id(1)}', '${postId}', 'Example results', '2025-01-02'),
				('${c}', '${id(1)}', '${postId}', 'Example click', '2025-01-02');
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, special_ad_category, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			select id, 1, created_by_user_id, post_id, 2, 'Example headline', 'LEARN_MORE', 'housing',
				'${JSON.stringify(audience)}', array['facebook', 'instagram'],
				first_day::timestamp at time zone 'America/Chicago',
				(first_day + interval '15 days')::timestamp at time zone 'America/Chicago', 5000, 50000
			from ad cross join month_fixture;
			insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
			select '${a}', 1, '${id(1)}', first_day - interval '1 day' from month_fixture;
			update ad set status = 'approved' where id = '${a}';
			update ad set status = 'launching' where id = '${a}';
			update ad set status = 'live' where id = '${a}';
			insert into tracked_link (code, post_id, destination, ad_id, offer) values
				('paid001', '${postId}', 'https://go.example.test/inquire/paid001', '${a}', 'lease_timeline_audit'),
				('paid002', '${postId}', 'https://example.test', '${b}', null),
				('paid003', '${postId}', 'https://example.test', '${c}', null),
				('organic', '${postId}', 'https://go.example.test/inquire/organic', null, 'lease_timeline_audit');
			insert into ad_control (ad_id, action, guard_reason) values ('${a}', 'pause', 'daily_cap');
			insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			select '${a}'::uuid, today, today + interval '1 hour', 15000, 19000, 240 from month_fixture
			union all select '${a}'::uuid, today, today + interval '2 hours', 14001, 18000, 200 from month_fixture
			union all select '${a}'::uuid, first_day::date - 1, first_day - interval '1 hour', 999, 7, 7 from month_fixture
			union all select '${b}'::uuid, today, today + interval '1 hour', 1000, 200, 40 from month_fixture;
			insert into link_click (code, clicked_at, is_bot)
			select code, (first_day at time zone 'America/Chicago') + time_shift, is_bot
			from month_fixture cross join (values
				('paid001', interval '0 seconds', false), ('paid001', interval '1 hour', false),
				('paid001', interval '2 hours', true), ('paid001', interval '-1 second', false),
				('paid003', interval '1 hour', true), ('organic', interval '2 hours', false),
				('organic', interval '1 month', false)
			) clicks(code, time_shift, is_bot);
			insert into party (id, kind, name, how_found, created_at)
			select who, 'person', 'Example Lead', 'marketing_post',
				(first_day at time zone 'America/Chicago') + time_shift
			from month_fixture cross join (values
				('${id(60)}'::uuid, interval '0 seconds'), ('${id(61)}', interval '1 hour'),
				('${id(62)}', interval '2 hours'), ('${id(63)}', interval '3 hours'),
				('${id(64)}', interval '4 hours'), ('${id(65)}', interval '-1 second')
			) lead(who, time_shift);
			insert into marketing_attribution (party_id, post_id, how, link_code) values
				('${id(60)}', '${postId}', 'tracked_link', 'paid001'), ('${id(61)}', '${postId}', 'tracked_link', 'paid001'),
				('${id(62)}', '${postId}', 'tracked_link', 'organic'), ('${id(63)}', '${postId}', 'lead_said', null),
				('${id(64)}', '${postId}', 'partner_judgment', null), ('${id(65)}', '${postId}', 'tracked_link', 'paid001');
		`);
		await addScorecardInquiries(db);
		const bindingReady = {
			...env,
			META_ADS_TOKEN: "example-token",
			META_AD_ACCOUNT_ID: "example-account",
			OWN_CLAUDE_RESOURCE: "https://redirects.example.test/mcp",
		};
		const listed = await call("", undefined, bindingReady);
		assert.equal(listed.status, 200);
		const list = boardResponse.parse(await listed.json());
		assert.ok(
			list.ads.every(
				({ tracked_link }) =>
					typeof tracked_link === "string" &&
					tracked_link.startsWith("https://redirects.example.test/go/"),
			),
		);
		assert.deepEqual(list.month, {
			month: dates.month,
			ceiling_cents: 100000,
			committed_cents: 50000,
			spent_cents: 15001,
		});
		assert.equal(list.ads_connection, "ready");
		assert.equal(list.can_approve, true);
		assert.deepEqual(
			list.ads.map(({ id }: { id: string }) => id),
			[b, c, a],
		);
		const active = list.ads[2];
		assert.ok(active?.approved && active.pending_control);
		assert.deepEqual(active, {
			id: a,
			name: "Example active",
			status: "live",
			reason: null,
			post: { id: postId, social_account_id: id(3), handle: "Example Page" },
			tracked_link: "https://redirects.example.test/go/paid001",
			latest_version: 1,
			approved: {
				version: 1,
				by: { slug: "partner_a", name: "Example Partner" },
				at: active.approved.at,
			},
			version: {
				headline: "Example headline",
				call_to_action: "LEARN_MORE",
				special_ad_category: "housing",
				audience,
				placements: ["facebook", "instagram"],
				starts_at: active.version.starts_at,
				ends_at: active.version.ends_at,
				daily_cap_cents: 5000,
				lifetime_cap_cents: 50000,
				meta_daily_budget_cents: 2857,
			},
			spend: {
				today_cents: 14001,
				total_cents: 15000,
				measure: { state: "not_running" },
			},
			pending_control: {
				action: "pause",
				requested_at: active.pending_control.requested_at,
				by: "guard",
			},
		});
		assert.ok(active.approved.at < active.version.starts_at);
		assert.ok(active.version.starts_at < active.version.ends_at);
		assert.equal(list.ads[0]?.approved, null);
		assert.equal(list.ads[0]?.pending_control, null);

		await answer(
			await call(`/scorecard?month=${dates.month}`, undefined, env),
			200,
			{
				month: dates.month,
				ceiling_cents: 100000,
				hub_views: 1,
				paid: {
					spend_cents: 15001,
					impressions: 18200,
					link_clicks: 240,
					human_clicks: 2,
					leads: 2,
					cost_per_lead_cents: 7501,
					page_views: 2,
					qualified_conversations: 1,
					cost_per_qualified_conversation_cents: 15001,
					inquiries: { ...noInquiries, known_contact: 1 },
					spend_complete: true,
				},
				organic: {
					human_clicks: 1,
					leads: 3,
					page_views: 1,
					qualified_conversations: 1,
					cost_per_qualified_conversation_cents: null,
					inquiries: { ...noInquiries, new_lead: 1, needs_review: 1 },
				},
				heard_about: { ...noAnswers, unanswered: 3 },
				attribution: {
					totals: {
						...noAttributionCounts,
						unique_inquiries: 3,
						first_touches: 2,
					},
					sources: [
						{
							...noAttributionCounts,
							unique_inquiries: 1,
							first_touches: 1,
							origin: "tracked",
							channel: "meta_ads",
							ad_id: a,
							ad_name: "Example active",
							campaign_id: null,
						},
						{
							...noAttributionCounts,
							unique_inquiries: 1,
							first_touches: 1,
							origin: "tracked",
							channel: "facebook",
							ad_id: null,
							ad_name: null,
							campaign_id: null,
						},
						{
							...noAttributionCounts,
							unique_inquiries: 1,
							origin: "disputed",
							channel: "facebook",
							ad_id: null,
							ad_name: null,
							campaign_id: null,
						},
					],
				},
				ads: [
					{
						ad_id: a,
						name: "Example active",
						status: "live",
						spend_cents: 14001,
						impressions: 18000,
						link_clicks: 200,
						human_clicks: 2,
						leads: 2,
						cost_per_lead_cents: 7001,
						page_views: 2,
						qualified_conversations: 1,
						cost_per_qualified_conversation_cents: 14001,
						spend_complete: true,
						diagnosis: null,
					},
					{
						ad_id: b,
						name: "Example results",
						status: "draft",
						spend_cents: 1000,
						impressions: 200,
						link_clicks: 40,
						human_clicks: 0,
						leads: 0,
						cost_per_lead_cents: null,
						...noConversations,
						spend_complete: true,
						diagnosis: null,
					},
					{
						ad_id: c,
						name: "Example click",
						status: "draft",
						spend_cents: 0,
						impressions: 0,
						link_clicks: 0,
						human_clicks: 0,
						leads: 0,
						cost_per_lead_cents: null,
						...noConversations,
						spend_complete: true,
						diagnosis: null,
					},
				],
			},
		);
		await answer(await call("/scorecard?month=2001-01", undefined, env), 200, {
			month: "2001-01",
			ceiling_cents: null,
			hub_views: 0,
			paid: {
				spend_cents: 0,
				impressions: 0,
				link_clicks: 0,
				human_clicks: 0,
				leads: 0,
				cost_per_lead_cents: null,
				...noConversations,
				inquiries: noInquiries,
				spend_complete: true,
			},
			organic: {
				human_clicks: 0,
				leads: 0,
				...noConversations,
				inquiries: noInquiries,
			},
			heard_about: noAnswers,
			attribution: { totals: noAttributionCounts, sources: [] },
			ads: [],
		});
	}));

test("the board says when spend is unread instead of reporting $0", () =>
	withDatabase(async ({ db }, env) => {
		const draft = id(70);
		const fresh = id(71);
		const stale = id(72);
		const starting = id(73);
		const stopped = id(74);
		const yesterdayOnly = id(75);
		const stopDayMissed = id(76);
		const stopPending = id(77);
		const audience = {
			places: [{ kind: "region", key: "100", name: "Example Region" }],
			age_min: 30,
			age_max: 60,
			interests: [],
		};
		await db.query(`
			insert into ad_spend_ceiling
			select month::date, 100000
			from generate_series(date_trunc('month', now() at time zone 'America/Chicago') - interval '1 month',
				date_trunc('month', now() at time zone 'America/Chicago') + interval '1 month', interval '1 month') month;
			insert into ad (id, created_by_user_id, post_id, name, created_at)
			select ad, '${id(1)}', '${postId}', 'Example ' || ad, now() - interval '1 day'
			from unnest(array['${draft}', '${fresh}', '${stale}', '${starting}', '${stopped}', '${yesterdayOnly}',
				'${stopDayMissed}', '${stopPending}']::uuid[]) ad;
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			select id, 1, created_by_user_id, post_id, 2, 'Example headline', 'LEARN_MORE',
				'${JSON.stringify(audience)}', array['facebook'], now() - interval '2 days', now() + interval '5 days', 1000, 10000
			from ad;
			insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
			select id, 1, '${id(1)}', now() - interval '3 days' from ad where id <> '${draft}';
			update ad set status = 'approved' where id <> '${draft}';
			update ad set status = 'launching' where id <> '${draft}';
			update ad set status = 'live' where id <> '${draft}';
			update ad set status = 'stopped', reason = 'partner_stop', final_at = now() - interval '6 hours'
			where id in ('${stopped}', '${stopDayMissed}', '${stopPending}');
			insert into ad_control (ad_id, action, requested_by_user_id) values ('${stopPending}', 'stop', '${id(1)}');
			insert into tracked_link (code, post_id, destination, ad_id)
			select 'unread' || right(id::text, 1), post_id, 'https://example.test', id from ad;
			insert into ad_handoff (ad_id, step, external_id, recorded_at) values
				('${fresh}', 'activated', '9001', now() - interval '1 day'),
				('${stale}', 'activated', '9002', now() - interval '1 day'),
				('${starting}', 'activated', '9003', now() - interval '5 minutes'),
				('${stopped}', 'activated', '9004', now() - interval '1 day'),
				('${yesterdayOnly}', 'activated', '9005', now() - interval '2 days'),
				('${stopDayMissed}', 'activated', '9006', now() - interval '1 day'),
				('${stopPending}', 'activated', '9007', now() - interval '1 day');
			insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks) values
				('${fresh}', (now() at time zone 'America/Chicago')::date, now() - interval '10 minutes', 0, 0, 0),
				('${stale}', (now() at time zone 'America/Chicago')::date, now() - interval '3 hours', 2500, 900, 9),
				('${stopped}', ((now() - interval '6 hours') at time zone 'America/Chicago')::date, now() - interval '5 hours', 4000, 1500, 12),
				('${stopDayMissed}', ((now() - interval '6 hours') at time zone 'America/Chicago')::date - 1, now() - interval '5 hours', 0, 0, 0),
				('${stopPending}', ((now() - interval '6 hours') at time zone 'America/Chicago')::date, now() - interval '5 hours', 0, 0, 0),
				('${yesterdayOnly}', (now() at time zone 'America/Chicago')::date - 1, now() - interval '5 minutes', 3000, 800, 8);
		`);
		const {
			rows: [staleRead],
		} = await db.query<{ at: string }>(
			"select to_jsonb(read_at)#>>'{}' as at from ad_spend_reading where ad_id = $1",
			[stale],
		);
		const listed = await call("", undefined, env);
		assert.equal(listed.status, 200);
		const { ads } = z
			.object({
				ads: z.array(
					z.object({
						id: z.string(),
						spend: z.object({
							total_cents: z.int(),
							measure: z.looseObject({ state: z.string() }),
						}),
					}),
				),
			})
			.parse(await listed.json());
		const spend = new Map(ads.map((ad) => [ad.id, ad.spend]));
		assert.deepEqual(spend.get(draft)?.measure, { state: "not_running" });
		assert.equal(spend.get(fresh)?.measure.state, "measured");
		assert.deepEqual(spend.get(stale), {
			total_cents: 2500,
			measure: { state: "unavailable", since: staleRead?.at },
		});
		assert.equal(spend.get(starting)?.measure.state, "first_read_due");
		assert.equal(spend.get(stopped)?.measure.state, "measured");
		for (const unresolved of [stopDayMissed, stopPending])
			assert.equal(
				spend.get(unresolved)?.measure.state,
				"unavailable",
				"a stopped ad's spend is final only once Meta confirms the stop and a reading covers that day",
			);
		assert.equal(
			spend.get(yesterdayOnly)?.measure.state,
			"unavailable",
			"a fresh reading of yesterday alone says nothing about today",
		);

		const {
			rows: [current],
		} = await db.query<{ month: string }>(
			"select to_char(now() at time zone 'America/Chicago', 'YYYY-MM') as month",
		);
		const scorecard = await call(
			`/scorecard?month=${current?.month}`,
			undefined,
			env,
		);
		const results = z
			.object({
				paid: z.object({ spend_complete: z.boolean() }),
				ads: z.array(
					z.object({ ad_id: z.string(), spend_complete: z.boolean() }),
				),
			})
			.parse(await scorecard.json());
		assert.equal(results.paid.spend_complete, false);
		const complete = new Map(
			results.ads.map(({ ad_id, spend_complete }) => [ad_id, spend_complete]),
		);
		assert.equal(complete.get(fresh), true);
		assert.equal(complete.get(stale), false);
	}));

test("an ad stopped before any reading keeps its total cap committed until a reading after the stop", () =>
	withDatabase(async ({ db }, env) => {
		const stopped = id(80);
		await db.query(`
			insert into ad_spend_ceiling
			select month::date, 50000
			from generate_series(date_trunc('month', now() at time zone 'America/Chicago') - interval '1 month',
				date_trunc('month', now() at time zone 'America/Chicago') + interval '2 months', interval '1 month') month;
			insert into ad (id, created_by_user_id, post_id, name, created_at)
			values ('${stopped}', '${id(1)}', '${postId}', 'Example stopped unread', now() - interval '1 day');
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			values ('${stopped}', 1, '${id(1)}', '${postId}', 2, 'Example headline', 'LEARN_MORE',
				'${JSON.stringify(state.version.audience)}', array['facebook'], now() - interval '2 days', now() + interval '6 days', 5000, 50000);
			insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
			values ('${stopped}', 1, '${id(1)}', now() - interval '3 days');
			update ad set status = 'approved' where id = '${stopped}';
			update ad set status = 'launching' where id = '${stopped}';
			update ad set status = 'live' where id = '${stopped}';
			update ad set status = 'stopped', reason = 'partner_stop', final_at = now() - interval '1 hour' where id = '${stopped}';
			insert into tracked_link (code, post_id, destination, ad_id)
			values ('stopped', '${postId}', 'https://example.test', '${stopped}');
			insert into ad_handoff (ad_id, step, external_id, recorded_at)
			values ('${stopped}', 'activated', '9101', now() - interval '1 day');
		`);
		const board = z.object({
			month: z.object({ committed_cents: z.number() }),
		});
		const listed = board.parse(await (await call("", undefined, env)).json());
		assert.equal(listed.month.committed_cents, 50000);

		const drafted = await call(
			"",
			{
				...key(1),
				post_id: postId,
				name: "Example next ad",
				destination: "https://example.test/inquire/lease-review",
				version: {
					...state.version,
					starts_at: new Date(Date.now() + 2 * 86400000).toISOString(),
					ends_at: new Date(Date.now() + 5 * 86400000).toISOString(),
				},
			},
			env,
		);
		assert.equal(drafted.status, 201);
		const next = draftResponse.parse(await drafted.json()).ad_id;
		const refused = await call(
			`/${next}/approval`,
			{ ...key(2), version: 1 },
			env,
		);
		assert.equal(refused.status, 422);
		const { error } = z
			.object({ error: z.string(), months: z.array(z.string()).min(1) })
			.parse(await refused.json());
		assert.equal(error, "over_monthly_ceiling");

		const stopDay =
			"((now() - interval '1 hour') at time zone 'America/Chicago')::date";
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, ${stopDay} - 1, now(), 0, 0, 0)`,
			[stopped],
		);
		const earlierDay = await call(
			`/${next}/approval`,
			{ ...key(3), version: 1 },
			env,
		);
		assert.equal(
			earlierDay.status,
			422,
			"a later reading of an earlier day says nothing about the stop day",
		);
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, ${stopDay}, now(), 0, 0, 0)`,
			[stopped],
		);
		await answer(
			await call(`/${next}/approval`, { ...key(4), version: 1 }, env),
			200,
			{ ad_id: next, status: "approved", version: 1 },
		);
	}));

// Activity statistics are a snapshot per transaction, so each look clears it first.
async function lockWaiters(db: ReturnType<typeof copyTest>["db"]) {
	await db.query("select pg_stat_clear_snapshot()");
	const { rows } = await db.query<{ count: string }>(
		`select count(*) from pg_stat_activity
		where datname = current_database() and wait_event_type = 'Lock'`,
	);
	return Number(rows[0]?.count);
}

test("two approvals at once count each other and a stopped ad's unread cap", () =>
	withDatabase(async ({ db }, env) => {
		const stopped = id(81);
		await db.query(`
			insert into ad_spend_ceiling
			select month::date, 100000
			from generate_series(date_trunc('month', now() at time zone 'America/Chicago') - interval '1 month',
				date_trunc('month', now() at time zone 'America/Chicago') + interval '2 months', interval '1 month') month;
			insert into ad (id, created_by_user_id, post_id, name, created_at)
			values ('${stopped}', '${id(1)}', '${postId}', 'Example stopped unread', now() - interval '1 day');
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			values ('${stopped}', 1, '${id(1)}', '${postId}', 2, 'Example headline', 'LEARN_MORE',
				'${JSON.stringify(state.version.audience)}', array['facebook'], now() - interval '2 days', now() + interval '6 days', 5000, 50000);
			insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
			values ('${stopped}', 1, '${id(1)}', now() - interval '3 days');
			update ad set status = 'approved' where id = '${stopped}';
			update ad set status = 'launching' where id = '${stopped}';
			update ad set status = 'live' where id = '${stopped}';
			update ad set status = 'stopped', reason = 'partner_stop', final_at = now() - interval '1 hour' where id = '${stopped}';
			insert into tracked_link (code, post_id, destination, ad_id)
			values ('stopped', '${postId}', 'https://example.test', '${stopped}');
			insert into ad_handoff (ad_id, step, external_id, recorded_at)
			values ('${stopped}', 'activated', '9102', now() - interval '1 day');
		`);
		const drafts: string[] = [];
		for (const n of [1, 2]) {
			const drafted = await call(
				"",
				{
					...key(n),
					post_id: postId,
					name: `Example competing ad ${n}`,
					destination: "https://example.test/inquire/lease-review",
					version: {
						...state.version,
						starts_at: new Date(Date.now() + 2 * 86400000).toISOString(),
						ends_at: new Date(Date.now() + 5 * 86400000).toISOString(),
					},
				},
				env,
			);
			drafts.push(draftResponse.parse(await drafted.json()).ad_id);
		}
		// Holding the ceiling rows keeps each approval open until both have reached their check.
		await db.query("begin; select from ad_spend_ceiling for update");
		const approvals = drafts.map((ad, n) =>
			call(`/${ad}/approval`, { ...key(10 + n), version: 1 }, env),
		);
		while ((await lockWaiters(db)) < 2);
		await db.query("commit");
		const statuses = (await Promise.all(approvals)).map(({ status }) => status);
		assert.deepEqual(statuses.toSorted(), [200, 422]);
		const board = z
			.object({ month: z.object({ committed_cents: z.number() }) })
			.parse(await (await call("", undefined, env)).json());
		assert.ok(board.month.committed_cents <= 100000);
	}));

// The instant of a Central wall-clock time `offset` after the first of the month `months` from now's month.
const central = (months: number, offset = "0 days") =>
	`(date_trunc('month', now() at time zone 'America/Chicago') + interval '${months} months' + interval '${offset}') at time zone 'America/Chicago'`;

// An ad Meta has delivered since its flight started; times are SQL expressions.
async function activatedAd(
	db: ReturnType<typeof copyTest>["db"],
	ad: string,
	flight: {
		starts_at: string;
		ends_at: string;
		cap_cents: number;
		activated_at?: string;
	},
) {
	await db.query(`
		insert into ad_spend_ceiling
		select month::date, 1000000
		from generate_series(date_trunc('month', (${flight.starts_at}) at time zone 'America/Chicago'),
			(${flight.ends_at}) at time zone 'America/Chicago', interval '1 month') month
		on conflict do nothing;
		insert into ad (id, created_by_user_id, post_id, name)
		values ('${ad}', '${id(1)}', '${postId}', 'Example ' || '${ad}');
		insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
			call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
		values ('${ad}', 1, '${id(1)}', '${postId}', 2, 'Example headline', 'LEARN_MORE',
			'${JSON.stringify(state.version.audience)}', array['facebook'], ${flight.starts_at}, ${flight.ends_at},
			${flight.cap_cents / 10}, ${flight.cap_cents});
		insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
		values ('${ad}', 1, '${id(1)}', least(now(), ${flight.activated_at ?? flight.starts_at}) - interval '1 day');
		update ad set status = 'approved' where id = '${ad}';
		update ad set status = 'launching' where id = '${ad}';
		update ad set status = 'live' where id = '${ad}';
		insert into tracked_link (code, post_id, destination, ad_id)
		values ('exam' || right('${ad}', 3), '${postId}', 'https://example.test', '${ad}');
		insert into ad_handoff (ad_id, step, external_id, recorded_at)
		values ('${ad}', 'activated', right('${ad}', 4), ${flight.activated_at ?? flight.starts_at});
	`);
}

async function monthComplete(
	db: ReturnType<typeof copyTest>["db"],
	env: Bindings,
	months: number,
	ad: string,
) {
	const {
		rows: [month],
	} = await db.query<{ at: string }>(
		`select to_char(${central(months)} at time zone 'America/Chicago', 'YYYY-MM') as at`,
	);
	const scorecard = z
		.object({
			paid: z.object({ spend_complete: z.boolean() }),
			ads: z.array(
				z.object({ ad_id: z.string(), spend_complete: z.boolean() }),
			),
		})
		.parse(
			await (
				await call(`/scorecard?month=${month?.at}`, undefined, env)
			).json(),
		);
	const shown = scorecard.ads.find(({ ad_id }) => ad_id === ad);
	assert.ok(shown, "the ad has spend in the month");
	assert.equal(scorecard.paid.spend_complete, shown.spend_complete);
	return shown.spend_complete;
}

test("a flight across five months locks and checks the fifth month's ceiling", () =>
	withDatabase(async ({ db }, env) => {
		const year = new Date().getUTCFullYear() + 1;
		// Jan 31 to May 1 at noon Central is 90 days less the daylight-saving hour only outside a leap year.
		const flightYear = year % 4 ? year : year + 1;
		const flight = {
			starts_at: `${flightYear}-01-31T18:00:00Z`,
			ends_at: `${flightYear}-05-01T17:00:00Z`,
		};
		const stopping = id(82);
		await db.query(`
			insert into ad_spend_ceiling
			select month::date, case when extract(month from month) = 5 then 100000 else 200000 end
			from generate_series('${flightYear}-01-01'::date, '${flightYear}-05-01'::date, interval '1 month') month;
		`);
		await activatedAd(db, stopping, {
			starts_at: `'${flight.starts_at}'::timestamptz`,
			ends_at: `'${flight.ends_at}'::timestamptz`,
			cap_cents: 50000,
		});
		await db.query(`
			update ad set status = 'stopped', reason = 'partner_stop', final_at = now() where id = '${stopping}';
			insert into ad_control (ad_id, action, requested_by_user_id) values ('${stopping}', 'stop', '${id(1)}');
		`);
		const drafts: string[] = [];
		for (const n of [1, 2]) {
			const drafted = await call(
				"",
				{
					...key(20 + n),
					post_id: postId,
					name: `Example five-month ad ${n}`,
					destination: "https://example.test/inquire/lease-review",
					version: {
						...state.version,
						...flight,
						daily_cap_cents: 5000,
						lifetime_cap_cents: 50000,
					},
				},
				env,
			);
			assert.equal(drafted.status, 201);
			drafts.push(draftResponse.parse(await drafted.json()).ad_id);
		}
		await db.query("begin; select from ad_spend_ceiling for update");
		const approvals = drafts.map((ad, n) =>
			call(`/${ad}/approval`, { ...key(30 + n), version: 1 }, env),
		);
		while ((await lockWaiters(db)) < 2);
		await db.query("commit");
		const answers = await Promise.all(
			(await Promise.all(approvals)).map(async (response) => ({
				status: response.status,
				body: await response.json(),
			})),
		);
		assert.deepEqual(
			answers.map(({ status }) => status).toSorted(),
			[200, 422],
		);
		assert.deepEqual(answers.find(({ status }) => status === 422)?.body, {
			error: "over_monthly_ceiling",
			months: [`${flightYear}-05`],
		});
	}));

test("an ad the guard ends after its flight is measured by its last delivery day", () =>
	withDatabase(async ({ db }, env) => {
		const ended = id(83);
		const starts_at = central(2, "1 day 12 hours");
		const ends_at = central(2, "5 days 12 hours");
		await db.query(`
			insert into ad_spend_ceiling values ((${central(2)} at time zone 'America/Chicago')::date, 50000);
		`);
		await activatedAd(db, ended, { starts_at, ends_at, cap_cents: 50000 });
		const {
			rows: [end],
		} = await db.query<{ at: string }>(
			`select to_jsonb(${ends_at})#>>'{}' as at`,
		);
		const guardAt = new Date(Date.parse(String(end?.at)) + 25 * 3600_000);
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, ((${ends_at}) at time zone 'America/Chicago')::date, $2, 1000, 400, 4)`,
			[ended, guardAt.toISOString()],
		);
		await runGuard(env, guardAt, new Map(), () =>
			Promise.reject(new Error("Ending an ad sends nothing to Meta")),
		);

		const listed = z
			.object({
				ads: z.array(
					z.object({
						id: z.string(),
						status: z.string(),
						spend: z.object({
							total_cents: z.int(),
							measure: z.looseObject({ state: z.string() }),
						}),
					}),
				),
			})
			.parse(await (await call("", undefined, env)).json());
		const card = listed.ads.find((ad) => ad.id === ended);
		assert.equal(card?.status, "ended");
		assert.equal(card?.spend.total_cents, 1000);
		assert.equal(card?.spend.measure.state, "measured");

		const {
			rows: [next],
		} = await db.query<{ starts_at: string; ends_at: string }>(
			`select to_jsonb(${central(2, "10 days 12 hours")})#>>'{}' as starts_at,
				to_jsonb(${central(2, "12 days 12 hours")})#>>'{}' as ends_at`,
		);
		const drafted = await call(
			"",
			{
				...key(40),
				post_id: postId,
				name: "Example next month ad",
				destination: "https://example.test/inquire/lease-review",
				version: {
					...state.version,
					starts_at: new Date(String(next?.starts_at)).toISOString(),
					ends_at: new Date(String(next?.ends_at)).toISOString(),
					daily_cap_cents: 5000,
					lifetime_cap_cents: 40000,
				},
			},
			env,
		);
		const ad = draftResponse.parse(await drafted.json()).ad_id;
		await answer(
			await call(`/${ad}/approval`, { ...key(41), version: 1 }, env),
			200,
			{ ad_id: ad, status: "approved", version: 1 },
		);
	}));

test("a stop Meta confirms after midnight leaves both months unread until each last day is read after it", () =>
	withDatabase(async ({ db }, env) => {
		const stopped = id(84);
		await activatedAd(db, stopped, {
			starts_at: central(-2, "10 days"),
			ends_at: central(-1, "20 days"),
			cap_cents: 50000,
		});
		const reading = (day: string, read_at: string, cents: number) => `
			insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ('${stopped}', (${day} at time zone 'America/Chicago')::date, ${read_at}, ${cents}, 10, 1);`;
		await db.query(`
			update ad set status = 'stopped', reason = 'partner_stop', final_at = ${central(-1, "-2 minutes")}
			where id = '${stopped}';
			insert into ad_control (ad_id, action, requested_by_user_id, requested_at, outcome, settled_at)
			values ('${stopped}', 'stop', '${id(1)}', ${central(-1, "-2 minutes")}, 'applied', ${central(-1, "3 minutes")});
			${reading(central(-1, "-1 day"), central(-1, "-1 hour"), 500)}
			${reading(central(-1), central(-1), 0)}
		`);
		assert.equal(await monthComplete(db, env, -2, stopped), false);
		assert.equal(await monthComplete(db, env, -1, stopped), false);

		await db.query(`
			${reading(central(-1, "-1 day"), central(-1, "5 minutes"), 500)}
			${reading(central(-1), central(-1, "5 minutes"), 0)}
		`);
		assert.equal(await monthComplete(db, env, -2, stopped), true);
		assert.equal(await monthComplete(db, env, -1, stopped), true);
	}));

test("a closed month needs its last day read after it ends, whichever day a later fetch covered", () =>
	withDatabase(async ({ db }, env) => {
		const running = id(85);
		await activatedAd(db, running, {
			starts_at: central(-2, "20 days"),
			ends_at: "now() + interval '1 day'",
			cap_cents: 50000,
		});
		await activatedAd(db, id(86), {
			activated_at: central(-1, "-3 days"),
			starts_at: central(-1, "2 days"),
			ends_at: "now() + interval '1 day'",
			cap_cents: 50000,
		});
		const reading = (day: string) => `
			insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ('${running}', (${day} at time zone 'America/Chicago')::date, ${central(-1, "30 minutes")}, 0, 0, 0);`;
		await db.query(reading(central(-1, "-2 days")));
		assert.equal(await monthComplete(db, env, -2, running), false);

		await db.query(reading(central(-1, "-1 day")));
		assert.equal(await monthComplete(db, env, -2, running), true);
	}));

test("the Scorecard totals how inquiries heard about us inside the Central month", () =>
	withDatabase(async ({ db }, env) => {
		await db.query(`
			insert into tracked_link (code, post_id, destination, offer) values
				('organic', '${postId}', 'https://go.example.test/inquire/organic', 'lease_timeline_audit');
			insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, heard_about)
			select gen_random_uuid(), ('2027-02-01'::timestamp + shift) at time zone 'America/Chicago', 'organic',
				'${postId}', 'lease_timeline_audit', 'Example Prospect', 'prospect@example.test', 'needs_review', answer
			from (values
				('Instagram', interval '0 seconds'), ('Instagram', interval '1 day'), (' instagram ', interval '2 days'),
				('podcast', interval '1 day'), ('Podcast', interval '1 day'),
				('Saw a Reel', interval '3 days'), ('saw a reel', interval '3 days'),
				('Radio', interval '4 days'), ('Newsletter', interval '4 days'), ('LinkedIn', interval '4 days'),
				('Google', interval '4 days'), ('Conference', interval '4 days'), ('Billboard', interval '4 days'),
				('A friend', interval '4 days'),
				(null, interval '5 days'), ('', interval '5 days'), (E'  \t', interval '5 days'),
				('Instagram', interval '-1 second'), (null, interval '-1 second'),
				('Instagram', interval '1 month'), ('', interval '1 month')
			) answers(answer, shift);
		`);
		const response = await call("/scorecard?month=2027-02", undefined, env);
		assert.equal(response.status, 200);
		const { heard_about } = z
			.object({ heard_about: z.json() })
			.parse(await response.json());
		assert.deepEqual(heard_about, {
			answers: [
				{ answer: "Instagram", inquiries: 3 },
				{ answer: "Podcast", inquiries: 2 },
				{ answer: "Saw a Reel", inquiries: 2 },
				{ answer: "A friend", inquiries: 1 },
				{ answer: "Billboard", inquiries: 1 },
				{ answer: "Conference", inquiries: 1 },
				{ answer: "Google", inquiries: 1 },
				{ answer: "LinkedIn", inquiries: 1 },
			],
			other: 2,
			unanswered: 3,
		});
	}));

test("the Scorecard diagnoses an inquiry ad using human clicks, page views and submits", () =>
	withDatabase(async ({ db }, env) => {
		const ad = id(90);
		const secondAd = id(91);
		const client = id(92);
		await db.query(`
			insert into role (slug, label) values ('client', 'Client');
			insert into party (id, kind, name, how_found)
			values ('${client}', 'person', 'Example Client', 'marketing_post');
			insert into party_role (party_id, role) values ('${client}', 'client');
			insert into ad (id, created_by_user_id, post_id, name)
			values ('${ad}', '${id(1)}', '${postId}', 'Example offer ad'),
				('${secondAd}', '${id(1)}', '${postId}', 'Example second offer ad');
			insert into ad_handoff (ad_id, step, external_id, recorded_at)
			values ('${ad}', 'activated', 'example-activation', '2025-02-01T08:00:00Z');
			insert into tracked_link (code, post_id, destination, ad_id, offer)
			values ('offer01', '${postId}', 'https://go.example.test/inquire/offer01', '${ad}', 'lease_timeline_audit'),
				('offer02', '${postId}', 'https://go.example.test/inquire/offer02', '${secondAd}', 'lease_timeline_audit');
			insert into ad_spend_reading (ad_id, day, spend_cents, impressions, link_clicks)
			values ('${ad}', '2025-02-09', 10000, 10000, 1200);
			insert into link_click (code, clicked_at, is_bot)
			select 'offer01', '2025-02-09T12:00:00Z', n > 850 from generate_series(1, 900) n;
			insert into inquiry_page_view (link_code, viewed_at, is_bot)
			select 'offer01', '2025-02-09T12:00:00Z', n > 610 from generate_series(1, 800) n;
			insert into inquiry_page_view (link_code, viewed_at) values ('offer02', '2025-02-09T12:00:00Z');
			insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome)
			select gen_random_uuid(), '2025-02-09T12:00:00Z', 'offer01', '${postId}', 'lease_timeline_audit',
				'Example Prospect', 'prospect@example.test', 'needs_review' from generate_series(1, 19);
		`);
		await db.query(`
			insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, party_id)
			select gen_random_uuid(), '2025-02-09T12:00:00Z', code, '${postId}', 'lease_timeline_audit',
				'Example Client', 'client@example.test', 'known_contact', '${client}'
			from (values ('offer01'), ('offer02')) links(code);
		`);
		const response = await call("/scorecard?month=2025-02", undefined, env);
		assert.equal(response.status, 200);
		const {
			paid,
			ads: [results, second],
		} = z
			.object({
				paid: z.object({ qualified_conversations: z.number() }),
				ads: z.array(
					z.object({
						page_views: z.number(),
						qualified_conversations: z.number(),
						diagnosis: z
							.object({
								primary_flag: z.string(),
								action: z.string(),
								ratios: z.object({
									landing_cvr: z.number(),
									lpv_rate: z.number(),
									thumbstop_rate: z.null(),
								}),
							})
							.nullable(),
					}),
				),
			})
			.parse(await response.json());
		assert.deepEqual(results, {
			page_views: 610,
			qualified_conversations: 1,
			diagnosis: {
				primary_flag: "fix_landing_page",
				action: "Change only the landing page.",
				ratios: {
					landing_cvr: 20 / 610,
					lpv_rate: 610 / 850,
					thumbstop_rate: null,
				},
			},
		});
		assert.deepEqual(second, {
			page_views: 1,
			qualified_conversations: 1,
			diagnosis: null,
		});
		assert.equal(paid.qualified_conversations, 1);
	}));

test("paid ads reads cap each list with deterministic ties and aggregate every qualifying result", () =>
	withDatabase(async ({ db }, env) => {
		const all = Array.from({ length: 205 }, (_, n) => id(1000 + n));
		const posts = Array.from({ length: 55 }, (_, n) => id(2000 + n));
		await db.query(
			`
			insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
			select p, '${id(3)}', 'facebook', 'text', now(), 'published', 'example-' || p, now()
			from unnest($1::uuid[]) p
		`,
			[posts],
		);
		await db.query(
			"insert into post_text (post_id, version, body) select p, 1, 'Example' from unnest($1::uuid[]) p",
			[posts],
		);
		await db.query(
			`
			insert into ad (id, created_by_user_id, post_id, name)
			select a, '${id(1)}', '${postId}', 'Example ad' from unnest($1::uuid[]) a
		`,
			[all],
		);
		await db.query(`
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			select id, 1, created_by_user_id, post_id, 2, 'Example', 'LEARN_MORE',
				'{}', array['facebook'], '2027-01-11T14:00Z', '2027-01-25T14:00Z', 5000, 50000 from ad;
			insert into tracked_link (code, post_id, destination, ad_id)
			select 'ad' || right(id::text, 5), post_id, 'https://example.test', id from ad;
			insert into ad_spend_reading (ad_id, day, spend_cents, impressions, link_clicks)
			select id, '2027-01-11', 100, 10, 1 from ad;
			update ad set status = 'discarded', final_at = now() where id = '${all[0]}';
		`);
		const listResponse = await call("", undefined, env);
		assert.equal(listResponse.status, 200);
		const list = boardResponse.parse(await listResponse.json());
		assert.deepEqual(
			list.ads.map(({ id }: { id: string }) => id),
			all.slice(1, 101),
		);
		assert.deepEqual(
			list.promotable_posts.map(({ id }: { id: string }) => id),
			posts.slice(0, 50),
		);
		const cardResponse = await call("/scorecard?month=2027-01", undefined, env);
		assert.equal(cardResponse.status, 200);
		const card = z
			.object({
				ads: z.array(z.object({ ad_id: z.string() })),
				paid: z.object({ spend_cents: z.number() }),
			})
			.parse(await cardResponse.json());
		assert.deepEqual(
			card.ads.map(({ ad_id }: { ad_id: string }) => ad_id),
			all.slice(0, 200),
		);
		assert.equal(card.paid.spend_cents, 20500);
	}));

test("a meeting without a stage move does not count as an engagement", () =>
	withDatabase(async ({ db }, env) => {
		await db.query(`
			insert into party (id, kind, name) values ('${id(302)}', 'person', 'Example Prospect');
			insert into tracked_link (code, post_id, destination, offer)
				values ('meet319', '${postId}', 'https://go.example.test/inquire/meet319', 'lease_timeline_audit');
		`);
		await db.query(`
			insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, party_id)
				values ('${id(305)}', '2025-02-01T14:00:00Z', 'meet319', '${postId}', 'lease_timeline_audit',
					'Example Prospect', 'prospect@example.test', 'known_contact', '${id(302)}');
			insert into activity (id, kind, happened_at) values ('${id(310)}', 'meeting', '2025-02-02T14:00:00Z');
			insert into activity_about (activity_id, party_id) values ('${id(310)}', '${id(302)}');
		`);

		const response = await call("/scorecard?month=2025-02", undefined, env);
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			attribution: {
				totals: {
					actual_responses: 1,
					qualified_conversations: 0,
					engagements: 0,
				},
			},
		});
	}));

test("verified marketing results follow recorded outcomes and collect each paid installment once", () =>
	withDatabase(async ({ db }, env) => {
		await db.query(`
			insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client'), ('client_contact', 'Client contact') on conflict do nothing;
			insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified'), ('lead', 'engaged', 'Engaged'), ('lead', 'archived', 'Archived') on conflict do nothing;
			insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
			insert into ad (id, created_by_user_id, post_id, name)
				values ('${id(301)}', '${id(1)}', '${postId}', 'Example campaign ad');
			insert into ad_handoff (ad_id, step, external_id)
				values ('${id(301)}', 'campaign', 'example-campaign');
			insert into tracked_link (code, post_id, destination, ad_id, offer) values
				('paid319', '${postId}', 'https://go.example.test/inquire/paid319', '${id(301)}', 'lease_timeline_audit'),
				('more319', '${postId}', 'https://go.example.test/inquire/more319', null, 'lease_timeline_audit');
			insert into link_click (code, clicked_at, is_bot) values
				('paid319', '2025-02-01T12:00:00Z', false), ('paid319', '2025-02-01T13:00:00Z', false);
			insert into party (id, kind, name, how_found, created_at) values
				('${id(302)}', 'person', 'Example Inquiry', 'marketing_post', '2025-02-01T14:00:00Z'),
				('${id(303)}', 'person', 'Example Unknown', null, '2025-02-01T14:00:00Z'),
				('${id(304)}', 'person', 'Example Stage Only', 'marketing_post', '2025-02-01T14:00:00Z');
			insert into party_role (party_id, role, stage) values
				('${id(302)}', 'lead', 'new'), ('${id(304)}', 'lead', 'new');
			insert into marketing_attribution (party_id, post_id, how, link_code)
				values ('${id(302)}', '${postId}', 'tracked_link', 'paid319');
		`);
		await db.query(`
			insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, party_id, heard_about) values
				('${id(305)}', '2025-02-01T14:00:00Z', 'paid319', '${postId}', 'lease_timeline_audit',
					'Example Inquiry', 'inquiry@example.test', 'new_lead', '${id(302)}', 'A friend'),
				('${id(306)}', '2025-02-02T14:00:00Z', 'more319', '${postId}', 'lease_timeline_audit',
					'Example Inquiry', 'inquiry@example.test', 'known_contact', '${id(302)}', null),
				('${id(307)}', '2025-02-03T14:00:00Z', 'more319', '${postId}', 'lease_timeline_audit',
					'Example Unknown', 'unknown@example.test', 'known_contact', '${id(303)}', null),
				('${id(308)}', '2025-02-03T14:00:00Z', 'more319', '${postId}', 'lease_timeline_audit',
					'Example Unresolved', 'unresolved@example.test', 'needs_review', null, null),
				('${id(309)}', '2025-02-04T14:00:00Z', 'more319', '${postId}', 'lease_timeline_audit',
					'Example Stage Only', 'stage-only@example.test', 'known_contact', '${id(304)}', null);
		`);
		await db.query(`
			insert into marketing_inquiry_response (inquiry_id, revision, responder_id, action, recorded_at) values
				('${id(305)}', 1, '${id(1)}', 'claim', '2025-02-01T15:00:00Z'),
				('${id(305)}', 2, '${id(1)}', 'opt_out', '2025-02-01T16:00:00Z'),
				('${id(306)}', 1, '${id(1)}', 'claim', '2025-02-02T15:00:00Z'),
				('${id(306)}', 2, '${id(1)}', 'replied', '2025-02-02T16:00:00Z'),
				('${id(306)}', 3, '${id(1)}', 'reached', '2025-02-02T17:00:00Z');
			set engine.job = '';
			set engine.user_id = '${id(1)}';
			update party_role set stage = 'qualified' where role = 'lead' and party_id in ('${id(302)}', '${id(304)}');
			insert into activity (id, kind, happened_at) values ('${id(310)}', 'meeting', '2025-02-05T14:00:00Z');
			insert into activity_about (activity_id, party_id) values ('${id(310)}', '${id(302)}');
			insert into lead_stage_move (party_id, from_stage, to_stage, activity_id, evidence_ref, strength)
				values ('${id(302)}', 'qualified', 'engaged', '${id(310)}', 'Example meeting evidence', 'strong');
			insert into party_role (party_id, role) values ('${id(302)}', 'client');
			insert into deal (id, name, owner_user_id, created_at)
				values ('${id(311)}', 'Example Won', '${id(1)}', '2025-02-06T14:00:00Z');
			insert into deal_party (deal_id, party_id, role) values
				('${id(311)}', '${id(302)}', 'client'), ('${id(311)}', '${id(302)}', 'client_contact'),
				('${id(311)}', '${id(303)}', 'client_contact');
			insert into deal_phase_change (deal_id, happened_at, phase) values ('${id(311)}', '2025-02-07T14:00:00Z', 'closed');
			insert into document_kind (slug, label) values ('signed_representation_agreement', 'Signed representation agreement') on conflict do nothing;
			insert into document (deal_id, name, kind, r2_key, r2_bucket, content_type, sha256, bytes, created_at)
				values ('${id(311)}', 'Example agreement', 'signed_representation_agreement', 'example-agreement',
					'deal_documents', 'application/pdf', repeat('a', 64), 1, '2025-02-06T15:00:00Z');
			insert into commission (deal_id) values ('${id(311)}');
			insert into commission_payment (deal_id, amount, invoiced_on, received_on) values
				('${id(311)}', 125, '2025-02-08', '2025-02-09'), ('${id(311)}', 125, '2025-02-10', '2025-02-11'),
				('${id(311)}', 100, '2025-02-12', null);
		`);

		const response = await call("/scorecard?month=2025-02", undefined, env);
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			paid: { human_clicks: 2 },
			heard_about: { answers: [{ answer: "A friend", inquiries: 1 }] },
			attribution: {
				totals: {
					unique_inquiries: 5,
					actual_responses: 2,
					qualified_conversations: 1,
					engagements: 1,
					executed_representation: 1,
					wins: 1,
					collected_revenue_cents: 25000,
				},
				sources: [
					{
						origin: "tracked",
						channel: "meta_ads",
						campaign_id: "example-campaign",
						ad_id: id(301),
						first_touches: 1,
						subsequent_touches: 0,
						unique_inquiries: 1,
						actual_responses: 1,
						qualified_conversations: 0,
						engagements: 0,
						wins: 1,
						collected_revenue_cents: 25000,
					},
					{
						origin: "tracked",
						channel: "facebook",
						ad_id: null,
						first_touches: 0,
						subsequent_touches: 1,
						unique_inquiries: 1,
						actual_responses: 1,
						qualified_conversations: 1,
						engagements: 1,
					},
					{
						origin: "unknown",
						channel: "facebook",
						unique_inquiries: 2,
						actual_responses: 0,
						qualified_conversations: 0,
					},
					{
						origin: "disputed",
						channel: "facebook",
						unique_inquiries: 1,
						actual_responses: 0,
						wins: 0,
					},
				],
			},
		});

		await db.query(`
			insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
			update party set how_found = 'referral' where id = '${id(303)}';
			insert into commission_payment (deal_id, amount, invoiced_on, received_on)
				values ('${id(311)}', 100, '2025-02-13', '2025-03-01');
		`);
		const march = await call("/scorecard?month=2025-03", undefined, env);
		assert.equal(march.status, 200);
		assert.partialDeepStrictEqual(await march.json(), {
			attribution: {
				totals: {
					unique_inquiries: 0,
					executed_representation: 0,
					wins: 0,
					collected_revenue_cents: 10000,
				},
				sources: [
					{
						origin: "disputed",
						channel: null,
						ad_id: null,
						collected_revenue_cents: 10000,
					},
				],
			},
		});
		await db.query(`
			update party set how_found = null where id = '${id(303)}';
			update party set how_found = 'referral' where id = '${id(302)}';
		`);
		const corrected = await call("/scorecard?month=2025-03", undefined, env);
		assert.equal(corrected.status, 200);
		assert.partialDeepStrictEqual(await corrected.json(), {
			attribution: {
				sources: [
					{
						origin: "disputed",
						channel: null,
						ad_id: null,
						collected_revenue_cents: 10000,
					},
				],
			},
		});
	}));
