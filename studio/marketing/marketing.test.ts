import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { intakeClient } from "./intake.ts";
import { collectLinkedIn, linkedInSnapshot } from "./linkedin.ts";
import { linkFindings, writingDetector, writingFindings } from "./quality.ts";
import { runWeeklyPlan } from "./runtime.ts";
import { draft, slot, weeklyContent } from "./weekly.ts";

const origin = "https://example.invalid";
const instant = new Date("2026-12-03T12:30:00Z");
const id = (n: number) =>
	`20950000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = { published_at: "2026-12-01T12:30:00Z", checkpoint: "day_1" };
const env = {
	ENGINE_ORIGIN: origin,
	ENGINE_ACCESS_CLIENT_ID: "fixture-id",
	ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
};
const body = (request: RequestInit | undefined) =>
	z
		.record(z.string(), z.json())
		.parse(JSON.parse(z.string().parse(request?.body)));

const linkedin = "https://www.linkedin.com";
const feed = `${linkedin}/feed/`;
const analytics = (n: number) =>
	`${linkedin}/analytics/post-summary/urn:li:activity:${n}/`;
const due = [1, 2, 3].map((n) => ({
	...stamp,
	post_id: id(n),
	platform_post_id: `urn:li:activity:${n}`,
}));
const session = {
	url: feed,
	signedIn: true,
	summary: false,
	gate: false,
	values: {},
};
const postSummary = {
	url: analytics(1),
	signedIn: true,
	summary: true,
	gate: false,
	values: {
		impressions: "1,200",
		reactions: "0",
		comments: "4",
		reposts: "2",
		"link clicks": "9",
		"followers gained": "3",
	},
};
const signedOut = { ...session, url: `${linkedin}/login`, signedIn: false };
const verification = { ...signedOut, url: `${linkedin}/checkpoint/challenge` };
const captcha = { ...signedOut, url: analytics(2), gate: true };
const changed = {
	...postSummary,
	url: analytics(2),
	summary: false,
	values: {},
};

async function linkedInRun(posts: unknown[], ...pages: (typeof session)[]) {
	const loads: string[] = [];
	const submissions: ReturnType<typeof body>[] = [];
	const fetcher: typeof fetch = async (input, request) => {
		const url = new URL(String(input));
		assert.equal(url.origin, origin);
		if (url.pathname === "/intake/linkedin-due") {
			assert.equal(url.search, "?on=2026-12-03");
			return Response.json({ run_on: "2026-12-03", posts });
		}
		assert.equal(url.pathname, "/intake/linkedin-readings");
		assert.equal(request?.method, "POST");
		const posted = body(request);
		submissions.push(posted);
		return Response.json(
			{ outcome: posted.outcome, posts_read: 0 },
			{ status: 201 },
		);
	};
	await collectLinkedIn(
		intakeClient(env, fetcher),
		{
			async load(url) {
				loads.push(url);
				const page = pages.shift();
				assert.ok(page, "Unexpected page load");
				return page;
			},
		},
		() => instant,
	);
	assert.equal(submissions.length, 1);
	return { loads, submission: submissions[0] };
}

test("LinkedIn confirms a signed-in session even with no due posts", async () => {
	const { loads, submission } = await linkedInRun([], session);
	assert.deepEqual(loads, [feed]);
	assert.deepEqual(submission, {
		run_on: "2026-12-03",
		started_at: instant.toISOString(),
		finished_at: instant.toISOString(),
		outcome: "ok",
		error: null,
		readings: [],
	});
});

const absent = (reason: string) =>
	Object.fromEntries(
		["views", "reactions", "comments", "shares", "clicks", "follows"].map(
			(metric) => [metric, { not_measured_reason: reason }],
		),
	);
const observed = {
	views: 1200,
	reactions: 0,
	comments: 4,
	shares: 2,
	clicks: 9,
	follows: 3,
};
const rows = z.array(
	z.object({ post_id: z.uuid(), metrics: z.record(z.string(), z.json()) }),
);
function reported(
	posted: Awaited<ReturnType<typeof linkedInRun>>["submission"],
) {
	return rows.parse(posted?.readings);
}

test("LinkedIn reads six metrics, preserves a displayed zero and never makes up missing readings", async () => {
	const { loads, submission } = await linkedInRun(
		[due[0], { ...due[1], platform_post_id: "urn:li:share:2" }, due[2]],
		session,
		postSummary,
		{
			...postSummary,
			url: analytics(3),
			values: { impressions: "11", comments: "—", reposts: "1.2K" },
		},
	);
	assert.deepEqual(loads, [feed, analytics(1), analytics(3)]);
	assert.equal(submission?.outcome, "ok");
	assert.deepEqual(reported(submission), [
		{ post_id: id(1), metrics: observed },
		{ post_id: id(2), metrics: absent("no_activity_id") },
		{ post_id: id(3), metrics: { ...absent("not_shown"), views: 11 } },
	]);
});

for (const [label, page] of Object.entries({
	login: signedOut,
	verification,
	captcha,
	changed,
})) {
	test(`LinkedIn stops on ${label} and marks every unread post in one submission`, async () => {
		const { loads, submission } = await linkedInRun(
			due,
			session,
			postSummary,
			page,
		);
		assert.deepEqual(loads, [feed, analytics(1), analytics(2)]);
		const failed = label === "changed";
		assert.equal(submission?.outcome, failed ? "failed" : "needs_sign_in");
		assert.equal(submission?.error, failed ? "page_changed" : null);
		const unread = absent(failed ? "page_changed" : "needs_sign_in");
		assert.deepEqual(reported(submission), [
			{ post_id: id(1), metrics: observed },
			{ post_id: id(2), metrics: unread },
			{ post_id: id(3), metrics: unread },
		]);
	});
}

test("LinkedIn stops at the session check before loading any analytics pages", async () => {
	const { loads, submission } = await linkedInRun(due, signedOut);
	assert.deepEqual(loads, [feed]);
	assert.equal(submission?.outcome, "needs_sign_in");
	assert.deepEqual(
		reported(submission),
		due.map(({ post_id }) => ({
			post_id,
			metrics: absent("needs_sign_in"),
		})),
	);
});

test("an inline verification marker takes precedence over analytics content", () => {
	const page = linkedInSnapshot(
		{
			querySelector: (selectors) =>
				selectors.includes('iframe[src*="captcha"]') ? {} : null,
			querySelectorAll: () => [],
		},
		analytics(1),
	);
	assert.equal(page.gate, true);
	assert.deepEqual(page.values, {});
});

test("link lint treats dotted measurements and the brokerage name as prose", () => {
	assert.deepEqual(
		linkFindings([
			{
				text: "Dr.CRE compares sq.ft. and https://example.invalid.",
				citations: [],
			},
		]),
		[],
	);
	assert.deepEqual(
		linkFindings([{ text: "Use http://example.invalid.", citations: [] }]),
		["Use a complete HTTPS link"],
	);
});

test("numbers need a supplied citation and approved voice rules apply to each copy block", () => {
	const voice = [
		{ banned_openers: ["Unlock"], banned_patterns: ["revolution\\w+"] },
	];
	assert.deepEqual(
		writingFindings(
			[
				{
					text: "Unlock a revolutionary deal at 1,200 sq.ft.",
					citations: [{ number: "1,200", source: "invented" }],
				},
				{
					text: "Allow 35 days.",
					citations: [{ number: "35", source: "approved" }],
				},
			],
			voice,
			new Set(["approved"]),
			[],
		),
		[
			"Caption: cite 1,200",
			"Caption: banned opener Unlock",
			"Caption: banned voice pattern revolution\\w+",
		],
	);
});

test("the detector skips 39 words, scores 40 words, and uses the highest window", async () => {
	let inputs = 0;
	const text = (words: number) => Array(words).fill("example").join(" ");
	const inference = async () => {
		inputs += 1;
		return [
			{ start: 0, end: 766, tokens: 768, score: 0.4 },
			{ start: 638, end: 900, tokens: 264, score: 0.77 },
		];
	};
	const short = await writingDetector(text(39), 1, 0.5, inference);
	assert.deepEqual(
		[short.result, short.score, short.word_count, inputs],
		["not_scored_short", null, 39, 0],
	);
	const boundary = await writingDetector(text(40), 1, 0.77, inference);
	assert.deepEqual(
		[boundary.result, boundary.score, boundary.word_count],
		["passed", 0.77, 40],
	);
	const long = await writingDetector(text(900), 2, 0.5, inference);
	assert.deepEqual(
		[long.result, long.score, long.findings, inputs],
		["flagged", 0.77, ["Combined text tokens 639–900"], 2],
	);
	await assert.rejects(
		writingDetector(text(900), 3, 0.5, async () => [
			{ start: 0, end: 767, tokens: 769, score: 0.77 },
		]),
	);
});

for (const scenario of [
	"offline model loading",
	"unbatched tensors",
	"batched tensors",
]) {
	test(`Desklib scores text with ${scenario}`, () => {
		const fixtures = join(import.meta.dirname, "fixtures");
		const result = spawnSync(
			"python3",
			[
				"-IBS",
				join(fixtures, "desklib_stub.py"),
				join(import.meta.dirname, "desklib.py"),
				scenario,
			],
			{
				encoding: "utf8",
				input: JSON.stringify({
					model: fixtures,
					text: "Example office lease",
				}),
			},
		);
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout), [
			{ start: 0, end: 3, tokens: 5, score: 0.75 },
		]);
	});
}

const spike = {
	spike_key: "a".repeat(64),
	kind: "deal_milestone",
	practice_type: "dental",
	practice_stage: null,
	market: "Example Metro",
	size_band: "under_2000_sf",
	money_band: "under_250000_usd",
	month: "2026-12",
	signal: "negotiation",
};
const brief = {
	posts: [],
	day_7: {},
	rotation: { locks: [] },
	cold: {},
	fuel: [],
	lessons: {
		revisions: [
			{
				item_id: id(12),
				version: 1,
				title: "Unapproved",
				notes: null,
				status: "proposed",
			},
		],
		edits: [],
		cancellations: [],
		recurring_detector_findings: [],
	},
	demand: { links: [], attributions: [{ party_id: id(999) }] },
	stale_sources: [],
};
const copy = draft.parse({
	idea: {
		id: id(6),
		angle: "Renewal costs",
		hook: "What changes at renewal?",
		pillar: "Negotiation",
		is_exploration: true,
		scope: [{ practice_type: "dental" }],
		sources: [{ spike_key: spike.spike_key }],
	},
	caption: {
		text: "A renewal starts with the existing lease. Find the option and the notice deadline. Learn what changes at renewal and what the landlord keeps. Ask for the new terms in writing before comparing them with a move.",
		citations: [],
	},
	slides: [{ text: "Read the option", citations: [] }],
	links: [],
});
const planned = slot.parse({
	id: id(7),
	social_account_id: id(8),
	scheduled_at: "2026-12-04T17:00:00Z",
	platform: "linkedin",
	format: "document",
	template: { id: id(9), file: "example.html", approved: true },
});

test("weekly workflow preserves all attempts and submits unresolved AI and layout findings once", async () => {
	const requests: string[] = [];
	let submitted: ReturnType<typeof body> | undefined;
	const fetcher: typeof fetch = async (url, request) => {
		const path = String(url).replace(origin, "");
		requests.push(path);
		assert.equal(
			new Headers(request?.headers).get("CF-Access-Client-Id"),
			"fixture-id",
		);
		assert.equal(request?.redirect, "error");
		switch (path) {
			case "/intake/marketing-week?owner=partner_a&week=2026-11-30":
				return Response.json(brief);
			case "/intake/marketing-spikes?since=2026-11-19":
				return Response.json({ spikes: [spike] });
			case "/intake/media?name=slides.pdf":
				return Response.json({ document_id: id(11) }, { status: 201 });
			case "/intake/posts":
				submitted = body(request);
				return Response.json(
					{ id: id(7), status: "drafted", approval_mode: "explicit_required" },
					{ status: 201 },
				);
			default:
				throw new Error(path);
		}
	};
	let attempts = 0;
	let scans = 0;
	const posts = await weeklyContent(
		intakeClient(env, fetcher),
		{
			owner: "partner_a",
			week: "2026-11-30",
			slots: [planned],
			knowledge: [
				{
					item_id: id(13),
					version: 1,
					title: "Private",
					notes: "Example",
					status: "approved",
					owner: "partner_b",
				},
			],
			voice: [],
			threshold: 0.5,
		},
		{
			signals: async () => [
				{
					title: "Harbor City",
					notes: "Public example",
					url: "https://example.invalid/harbor",
				},
			],
			doc: async (input) => {
				assert.deepEqual(input.context.spikes, [spike]);
				assert.deepEqual(input.context.knowledge, []);
				assert.deepEqual(input.context.brief.demand, { links: [] });
				assert.deepEqual(input.context.brief.lessons.revisions, []);
				assert.equal(input.context.external.length, 1);
				if (attempts)
					assert.deepEqual(input.previous?.findings, [
						"Combined text tokens 1–70",
						"Slide 1: overflow or clipping",
						"Slide 1: less than 25 px safe-zone clearance",
					]);
				attempts += 1;
				return copy;
			},
			render: async () => ({
				files: [
					{
						name: "slides.pdf",
						contentType: "application/pdf",
						bytes: new Uint8Array([1, 2]),
						origin: "template",
					},
				],
				slides: [{ clearance: 20, overflow: true, min_contrast: 5 }],
			}),
			detect: async (text) => {
				assert.ok(text.endsWith("\nRead the option"));
				return [{ start: 0, end: 70, tokens: 72, score: 0.9 }];
			},
			imageDetect: async () => {
				scans += 1;
				throw new Error("Template output must skip Sightengine");
			},
			critic: async () => ({ provider: "example-vision", findings: [] }),
		},
		instant,
	);
	assert.equal(attempts, 3);
	assert.equal(scans, 0);
	assert.deepEqual(requests, [
		"/intake/marketing-week?owner=partner_a&week=2026-11-30",
		"/intake/marketing-spikes?since=2026-11-19",
		"/intake/media?name=slides.pdf",
		"/intake/posts",
	]);
	assert.deepEqual(posts, [
		{ id: id(7), status: "drafted", approval_mode: "explicit_required" },
	]);
	assert.deepEqual(submitted?.approval_reasons, [
		"ai_detector_warning",
		"quality_warning",
	]);
	assert.deepEqual(submitted?.media, [id(11)]);
	const checks = z
		.array(
			z.object({
				attempt: z.number(),
				check_kind: z.string(),
				result: z.string(),
			}),
		)
		.parse(submitted?.quality_checks);
	assert.deepEqual(
		checks,
		[1, 2, 3].flatMap((attempt) => [
			{ attempt, check_kind: "writing_lint", result: "passed" },
			{ attempt, check_kind: "compliance_firewall", result: "passed" },
			{ attempt, check_kind: "ai_writing_detector", result: "flagged" },
			{ attempt, check_kind: "visual_layout", result: "flagged" },
			{ attempt, check_kind: "visual_critic", result: "passed" },
		]),
	);
});

test("a short caption with a declared numbered link passes writing checks and auto-schedules", async () => {
	const caption =
		"Read the renewal clause before you plan an office move. Check when notice is due and ask your landlord to put the new lease terms in writing for your review.";
	const links = [
		{
			placeholder: "{{link1}}",
			destination: "https://example.invalid/renewal",
		},
	];
	const text = `${caption} {{link1}}`;
	const fetcher: typeof fetch = async (url, request) => {
		switch (new URL(String(url)).pathname) {
			case "/intake/marketing-week":
				return Response.json(brief);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike] });
			case "/intake/posts": {
				const submitted = body(request);
				assert.equal(Object.hasOwn(submitted, "external_publisher"), false);
				assert.equal(submitted.text, text);
				assert.deepEqual(submitted.links, links);
				assert.deepEqual(submitted.approval_reasons, []);
				assert.deepEqual(submitted.quality_checks, [
					{
						check_kind: "writing_lint",
						attempt: 1,
						provider: "studio/lint",
						result: "passed",
						findings: [],
					},
					{
						check_kind: "compliance_firewall",
						attempt: 1,
						provider: "studio/firewall",
						result: "passed",
						findings: [],
					},
					{
						check_kind: "ai_writing_detector",
						attempt: 1,
						provider: "desklib/ai-text-detector-v1.01",
						result: "not_scored_short",
						score: null,
						threshold: 0.5,
						word_count: 30,
						findings: [],
					},
				]);
				return Response.json(
					{ id: planned.id, status: "scheduled", approval_mode: "auto_window" },
					{ status: 201 },
				);
			}
		}
		throw new Error(`Unexpected intake request ${url}`);
	};
	const unexpectedCheck = async () => {
		throw new Error("A short text post needs no detector or visual checks");
	};
	const posts = await weeklyContent(
		intakeClient(env, fetcher),
		{
			owner: "partner_a",
			week: "2026-11-30",
			slots: [
				{
					...planned,
					platform: "facebook",
					format: "text",
					template: undefined,
				},
			],
			knowledge: [],
			voice: [],
			threshold: 0.5,
		},
		{
			signals: async () => [],
			doc: async () => ({
				...copy,
				caption: { text, citations: [] },
				slides: [],
				links,
			}),
			render: async () => ({ files: [], slides: [] }),
			detect: unexpectedCheck,
			imageDetect: unexpectedCheck,
			critic: unexpectedCheck,
		},
		instant,
	);
	assert.deepEqual(posts, [
		{ id: planned.id, status: "scheduled", approval_mode: "auto_window" },
	]);
});

test("LinkedIn reads a metric only from its own value field", () => {
	type Element = {
		tagName: string;
		textContent: string;
		children: [];
		nextElementSibling: Element | null;
		previousElementSibling: Element | null;
		parentElement: Element | null;
	};
	const element = (tagName: string, textContent: string): Element => ({
		tagName,
		textContent,
		children: [],
		nextElementSibling: null,
		previousElementSibling: null,
		parentElement: null,
	});
	const reactions = element("DT", "Reactions");
	const reactionValue = element("DD", "5");
	const comments = element("DT", "Comments");
	const commentValue = element("DD", "—");
	reactions.nextElementSibling = reactionValue;
	comments.previousElementSibling = reactionValue;
	comments.nextElementSibling = commentValue;
	const page = linkedInSnapshot(
		{
			querySelector: () => null,
			querySelectorAll: (selectors) =>
				selectors.startsWith("main h1")
					? [element("H1", "Post analytics")]
					: [reactions, comments],
		},
		analytics(1),
	);
	assert.equal(page.summary, true);
	assert.deepEqual(page.values, { reactions: "5", comments: "—" });
});

test("the LinkedIn collector sends its partner through both intake requests", async () => {
	await collectLinkedIn(
		intakeClient(env, async (input, request) => {
			const url = new URL(String(input));
			if (url.pathname === "/intake/linkedin-due") {
				assert.equal(url.searchParams.get("owner"), "fixture+partner");
				return Response.json({ run_on: "2026-12-03", posts: [] });
			}
			assert.equal(url.pathname, "/intake/linkedin-readings");
			assert.equal(body(request).owner, "fixture+partner");
			return Response.json({ outcome: "ok", posts_read: 0 });
		}),
		{ load: async () => session },
		() => instant,
		"fixture+partner",
	);
});

test("a weekly roster drafts with isolated knowledge and reports all failed partners", async () => {
	const knowledge = (n: number, owner?: string) => ({
		item_id: id(n),
		title: `Fixture ${n}`,
		version: 1,
		notes: null,
		status: "approved",
		topic: "marketing_playbook",
		owner,
	});
	const settings = {
		python: "python",
		model_directory: "example-model",
		chromium: "chromium",
		doc: { provider: "codex", binary: "codex" },
		external_signals: ["fixture-signals"],
		visual_critic: ["fixture-critic"],
	};
	const configs = {
		...settings,
		week: "auto",
		knowledge: [knowledge(30), knowledge(31, "partner_a")],
		partners: [
			{ owner: "partner_a", slots: [planned], knowledge: [knowledge(32)] },
			{
				owner: "partner_b",
				slots: [planned],
				knowledge: [knowledge(33), knowledge(34, "partner_a")],
			},
			{ owner: "partner_c", slots: [planned], knowledge: [knowledge(35)] },
		],
	};
	const weekCalls: string[] = [];
	const submissions: unknown[] = [];
	const intake = intakeClient(env, async (input, request) => {
		const url = new URL(String(input));
		switch (url.pathname) {
			case "/intake/marketing-week":
				weekCalls.push(url.search);
				return Response.json(brief);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike] });
			case "/intake/posts":
				submissions.push(body(request));
				return Response.json(
					{
						id: planned.id,
						status: "drafted",
						approval_mode: "explicit_required",
					},
					{ status: 201 },
				);
			default:
				throw new Error(url.pathname);
		}
	});
	const bySlot = new Map([
		[id(41), [id(30), id(31), id(32)]],
		[id(42), [id(30), id(33)]],
		[id(43), [id(30), id(35)]],
	]);
	const roster = {
		...configs,
		partners: configs.partners.map((partner, index) => ({
			...partner,
			slots: [
				{ ...planned, id: id(41 + index), format: "text", template: undefined },
			],
		})),
	};
	const seen: string[] = [];
	const makeAdapters = (): Parameters<typeof weeklyContent>[2] => ({
		signals: async () => [],
		doc: async ({ slot, context }) => {
			seen.push(slot.id);
			assert.deepEqual(
				context.knowledge.map(({ item_id }) => item_id),
				bySlot.get(slot.id),
			);
			if (slot.id !== id(42)) throw new Error("Fixture drafting unavailable");
			return {
				...copy,
				slides: [],
				caption: { text: "Read the renewal clause.", citations: [] },
			};
		},
		render: async () => ({ files: [], slides: [] }),
		detect: async () => [],
		imageDetect: async () => ({ score: 0, threshold: 0.5 }),
		critic: async () => ({ provider: "fixture", findings: [] }),
	});
	await assert.rejects(
		() =>
			runWeeklyPlan(
				intake,
				roster,
				new Date("2027-03-15T04:59:00Z"),
				makeAdapters,
			),
		(error: unknown) => {
			assert.ok(error instanceof AggregateError);
			assert.match(error.message, /partner_a.*partner_c/);
			assert.equal(error.errors.length, 2);
			return true;
		},
	);
	assert.deepEqual(seen.sort(), [id(41), id(42), id(43)]);
	assert.equal(submissions.length, 1);
	assert.deepEqual(
		weekCalls.sort(),
		["partner_a", "partner_b", "partner_c"].map(
			(owner) => `?owner=${owner}&week=2027-03-15`,
		),
	);
	weekCalls.length = 0;
	const single = { ...settings, owner: "partner_a", slots: [], knowledge: [] };
	await runWeeklyPlan(
		intake,
		{ ...single, week: "auto" },
		new Date("2027-03-15T05:00:00Z"),
		makeAdapters,
	);
	await runWeeklyPlan(
		intake,
		{ ...single, week: "auto" },
		new Date("2027-03-16T05:00:00Z"),
		makeAdapters,
	);
	await runWeeklyPlan(
		intake,
		{ ...single, week: "2027-03-29" },
		instant,
		makeAdapters,
	);
	assert.deepEqual(weekCalls, [
		"?owner=partner_a&week=2027-03-15",
		"?owner=partner_a&week=2027-03-22",
		"?owner=partner_a&week=2027-03-29",
	]);
});
