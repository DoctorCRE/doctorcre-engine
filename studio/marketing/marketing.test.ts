import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { scopeKnowledgeForSlot } from "../../shared/marketing-guidance.ts";
import { intakeClient } from "./intake.ts";
import {
	classifyBrowserError,
	collectLinkedIn,
	linkedInSnapshot,
} from "./linkedin.ts";
import {
	checkBeatOneRedundancy,
	facebookHookFindings,
	linkFindings,
	writingDetector,
	writingFindings,
	xQualityFindings,
} from "./quality.ts";
import { runRecheckPlan, runWeeklyPlan, slotDrafter } from "./runtime.ts";
import {
	externalSignal,
	hookArchetype,
	rankFreshSignals,
	type SlotTicket,
	selectPresentationFormat,
	type TerritorySignal,
	territorySignal,
} from "./signals.ts";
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

async function linkedInRun(
	posts: unknown[],
	...pages: (typeof session | Error)[]
) {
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
				if (page instanceof Error) throw page;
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

const osascriptFailure = (detail: object) =>
	Object.assign(
		new Error(
			'Command failed: osascript -e if message does not contain "AppleScript is turned off" and message does not contain "Allow JavaScript from Apple Events" then error message',
		),
		detail,
	);
const jsDisabled = osascriptFailure({
	code: 1,
	stderr:
		"execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. To turn it on, from the menu bar, go to View > Developer > Allow JavaScript from Apple Events. (12)",
});
const timedOut = osascriptFailure({
	killed: true,
	signal: "SIGTERM",
	code: null,
	stderr: "",
});
const notRunning = osascriptFailure({
	code: 1,
	stderr: "execution error: Chrome is not open (-2700)",
});

test("browser failures name what went wrong in Chrome", () => {
	assert.equal(classifyBrowserError(jsDisabled), "chrome_js_disabled");
	assert.equal(
		classifyBrowserError(
			Object.assign(
				new Error("Executing JavaScript through AppleScript is turned off."),
				{ stderr: " " },
			),
		),
		"chrome_js_disabled",
	);
	assert.equal(
		classifyBrowserError(
			new Error(
				"Turn on View > Developer > Allow JavaScript from Apple Events",
			),
		),
		"chrome_js_disabled",
	);
	assert.equal(classifyBrowserError(timedOut), "chrome_timeout");
	for (const timeout of [
		{ killed: true },
		{ signal: "SIGTERM" },
		{ code: "ETIMEDOUT" },
		{ stderr: "execution error: AppleEvent timed out. (-1712)" },
	])
		assert.equal(
			classifyBrowserError(Object.assign(new Error("Command failed"), timeout)),
			"chrome_timeout",
		);
	assert.equal(classifyBrowserError(notRunning), "chrome_unavailable");
	assert.equal(
		classifyBrowserError(new Error("Chrome needs a normal window")),
		"chrome_unavailable",
	);
	assert.equal(
		classifyBrowserError("osascript vanished"),
		"chrome_unavailable",
	);
	assert.equal(
		classifyBrowserError(new SyntaxError("Unexpected token")),
		"page_changed",
	);
});

for (const [stop, failure] of Object.entries({
	chrome_js_disabled: jsDisabled,
	chrome_timeout: timedOut,
	chrome_unavailable: notRunning,
	page_changed: new SyntaxError("Unexpected end of JSON input"),
})) {
	test(`LinkedIn reports ${stop} when Chrome fails at the session check`, async () => {
		const empty = await linkedInRun([], failure);
		assert.equal(empty.submission?.outcome, "failed");
		assert.equal(empty.submission?.error, stop);
		assert.deepEqual(empty.submission?.readings, []);

		const { loads, submission } = await linkedInRun(due, failure);
		assert.deepEqual(loads, [feed]);
		assert.equal(submission?.outcome, "failed");
		assert.equal(submission?.error, stop);
		assert.deepEqual(
			reported(submission),
			due.map(({ post_id }) => ({ post_id, metrics: absent(stop) })),
		);
	});

	test(`LinkedIn keeps earlier readings when Chrome reports ${stop} mid-run`, async () => {
		const { loads, submission } = await linkedInRun(
			due,
			session,
			postSummary,
			failure,
		);
		assert.deepEqual(loads, [feed, analytics(1), analytics(2)]);
		assert.equal(submission?.outcome, "failed");
		assert.equal(submission?.error, stop);
		assert.deepEqual(reported(submission), [
			{ post_id: id(1), metrics: observed },
			{ post_id: id(2), metrics: absent(stop) },
			{ post_id: id(3), metrics: absent(stop) },
		]);
	});
}

test("a changed session page fails as page_changed with no due posts", async () => {
	const { submission } = await linkedInRun([], { ...session, signedIn: false });
	assert.equal(submission?.outcome, "failed");
	assert.equal(submission?.error, "page_changed");
});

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
const guidance = (entries: unknown[] = [], shared = false) =>
	Response.json({ hash: "f".repeat(64), shared, entries });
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

test("a draft flagged three times gives way to a fresh idea, and two failed ideas leave the slot cancelled with the findings", async () => {
	const requests: string[] = [];
	let submitted: ReturnType<typeof body> | undefined;
	let settlement: ReturnType<typeof body> | undefined;
	const fetcher: typeof fetch = async (url, request) => {
		const path = String(url).replace(origin, "");
		requests.push(path);
		assert.equal(
			new Headers(request?.headers).get("CF-Access-Client-Id"),
			"fixture-id",
		);
		assert.equal(request?.redirect, "error");
		switch (path) {
			case `/intake/marketing-guidance?owner=partner_a&account=${planned.social_account_id}&platform=linkedin&format=document`:
				return guidance();
			case "/intake/marketing-week?owner=partner_a&week=2026-11-30":
				return Response.json(brief);
			case "/intake/marketing-week?owner=partner_a&week=2026-11-23":
				return Response.json({ error: "unavailable" }, { status: 503 });
			case "/intake/marketing-spikes?since=2026-11-19":
				return Response.json({ spikes: [spike] });
			case "/intake/territory-signals?since=2026-11-19&owner=partner_a":
				return Response.json({ signals: [] });
			case "/intake/media?name=slides.pdf":
				return Response.json({ document_id: id(11) }, { status: 201 });
			case "/intake/posts":
				submitted = body(request);
				return Response.json(
					{ id: id(7), status: "drafted", approval_mode: "explicit_required" },
					{ status: 201 },
				);
			case `/intake/posts/${id(7)}/replace`:
				settlement = body(request);
				return Response.json(
					{ post_id: id(7), status: "cancelled", reason: "example" },
					{ status: 201 },
				);
			default:
				throw new Error(path);
		}
	};
	const docCalls: {
		previous: string[] | undefined;
		rejected: unknown;
		lead: string | undefined;
	}[] = [];
	const findings = [
		"Combined text tokens 1–70",
		"Slide 1: overflow or clipping",
		"Slide 1: less than 25 px safe-zone clearance",
	];
	const result = await weeklyContent(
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
				assert.deepEqual(input.context.knowledge, []);
				docCalls.push({
					previous: input.previous?.findings,
					rejected: input.context.rejected_ideas,
					lead: input.slot.slot_ticket.primary_signal_id,
				});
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
				throw new Error("Template output must skip Sightengine");
			},
			critic: async () => ({ provider: "example-vision", findings: [] }),
		},
		instant,
	);
	const firstLead = docCalls[0]?.lead;
	const rejected = [{ angle: copy.idea.angle, hook: copy.idea.hook }];
	assert.deepEqual(docCalls, [
		{ previous: undefined, rejected: undefined, lead: firstLead },
		{ previous: findings, rejected: undefined, lead: firstLead },
		{ previous: findings, rejected: undefined, lead: firstLead },
		{ previous: undefined, rejected, lead: docCalls[3]?.lead },
		{ previous: findings, rejected, lead: docCalls[3]?.lead },
		{ previous: findings, rejected, lead: docCalls[3]?.lead },
	]);
	assert.notEqual(docCalls[3]?.lead, firstLead);
	assert.deepEqual(result, {
		posts: [],
		skipped: [
			{
				slot_id: id(7),
				social_account_id: planned.social_account_id,
				scheduled_at: planned.scheduled_at,
				findings,
			},
		],
	});
	assert.deepEqual(requests.slice(-3), [
		"/intake/media?name=slides.pdf",
		"/intake/posts",
		`/intake/posts/${id(7)}/replace`,
	]);
	assert.deepEqual(submitted?.approval_reasons, [
		"ai_detector_warning",
		"quality_warning",
	]);
	assert.notEqual(
		z.object({ id: z.uuid() }).parse(submitted?.idea).id,
		copy.idea.id,
	);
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
	assert.deepEqual(settlement?.findings, findings);
	assert.match(String(settlement?.idempotency_key), /^[0-9a-f-]{36}$/);
});

test("a fresh idea that passes is submitted with no quality reason and only its own receipts", async () => {
	const { intake, submissions } = draftingIntake();
	let calls = 0;
	const result = await weeklyContent(
		intake,
		{
			...weeklyPlan,
			slots: [
				{
					...planned,
					platform: "facebook",
					format: "text",
					template: undefined,
				},
			],
		},
		{
			...cleanAdapters,
			doc: async ({ previous }) => {
				calls += 1;
				if (calls <= 3)
					return {
						...copy,
						caption: {
							text: `${copy.caption.text} Then decide with the full picture in front of you.`,
							citations: [],
						},
						slides: [],
					};
				assert.equal(previous, undefined);
				return shortDraft;
			},
			detect: async () => [{ start: 0, end: 90, tokens: 90, score: 0.9 }],
		},
		instant,
	);
	assert.equal(calls, 4);
	assert.deepEqual(result.skipped, []);
	assert.equal(submissions.length, 1);
	const [post] = submissions;
	assert.deepEqual(post?.approval_reasons, []);
	assert.equal(post?.text, shortDraft.caption.text);
	assert.notEqual(
		z.object({ id: z.uuid() }).parse(post?.idea).id,
		copy.idea.id,
	);
	assert.deepEqual(
		z
			.array(z.object({ attempt: z.number(), result: z.string() }))
			.parse(post?.quality_checks),
		[
			{ attempt: 1, result: "passed" },
			{ attempt: 1, result: "passed" },
			{ attempt: 1, result: "not_scored_short" },
		],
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
			case "/intake/marketing-guidance":
				return guidance();
			case "/intake/marketing-week":
				return Response.json(brief);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike] });
			case "/intake/territory-signals":
				return Response.json({ signals: [] });
			case "/intake/posts": {
				if (!request?.body) return Response.json({ posts: [] });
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
	assert.deepEqual(posts, {
		posts: [
			{ id: planned.id, status: "scheduled", approval_mode: "auto_window" },
		],
		skipped: [],
	});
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
			case "/intake/marketing-guidance":
				return guidance(
					[
						...configs.knowledge,
						...configs.partners.flatMap((p) =>
							p.owner === url.searchParams.get("owner") ? p.knowledge : [],
						),
					].filter(
						(item) =>
							!item.owner || item.owner === url.searchParams.get("owner"),
					),
				);
			case "/intake/marketing-week":
				weekCalls.push(url.search);
				if (url.searchParams.get("week") === "2027-03-08")
					return Response.json({
						...brief,
						demand: { ...brief.demand, inquiries: [] },
					});
				return Response.json(brief);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike] });
			case "/intake/territory-signals":
				return Response.json({ signals: [] });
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
			assert.equal("inquiry_results" in context, false);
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
		["partner_a", "partner_b", "partner_c"].flatMap((owner) =>
			["2027-03-01", "2027-03-15"].map(
				(week) => `?owner=${owner}&week=${week}`,
			),
		),
	);
	weekCalls.length = 0;
	await runWeeklyPlan(
		intake,
		{
			...settings,
			week: "auto",
			...roster.partners[1],
			knowledge: [knowledge(30), knowledge(33)],
		},
		new Date("2027-03-15T05:00:00Z"),
		makeAdapters,
	);
	assert.deepEqual(weekCalls.splice(0).sort(), [
		"?owner=partner_b&week=2027-03-08",
		"?owner=partner_b&week=2027-03-15",
	]);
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

const radarSignal = territorySignal.parse({
	corridor: "North Corridor",
	category: "healthcare",
	stage: "Permitting",
	confidence: "official",
	relevance: 80,
	title: "New practice suites enter permitting",
	summary: "The permit packet lists 4 practice suites.",
	source_url: `${origin}/permit-packet`,
	detected_at: "2026-12-02T12:30:00Z",
});

test("Territory Radar and external signals enforce their private command contracts", () => {
	for (const patch of [
		{ relevance: -1 },
		{ relevance: 101 },
		{ confidence: "unknown" },
		{ detected_at: "2026-12-02" },
		{ source_url: "ftp://example.invalid" },
		{ signal_tier: 6 },
		{ corridor: " " },
		{ extra: true },
	])
		assert.equal(
			territorySignal.safeParse({ ...radarSignal, ...patch }).success,
			false,
		);
	for (const patch of [
		{ detected_at: "2026-12-02T06:30:00-06:00" },
		{ source_url: "http://example.invalid/filing" },
		{
			corridor_label: "Example Corridor",
			jurisdiction: "Example County",
			source_name: "Example County meetings",
			story_key: "a".repeat(64),
			signal_tier: 1,
		},
	])
		assert.equal(
			territorySignal.safeParse({ ...radarSignal, ...patch }).success,
			true,
		);
	const external = {
		title: "Example report",
		notes: "Permit count",
		url: origin,
	};
	assert.equal(externalSignal.safeParse(external).success, true);
	assert.equal(
		externalSignal.safeParse({
			...external,
			category: "retail",
			published_at: "2026-12-02",
		}).success,
		true,
	);
	for (const patch of [
		{ url: "javascript:alert(1)" },
		{ published_at: "this week" },
		{ unknown: true },
	])
		assert.equal(
			externalSignal.safeParse({ ...external, ...patch }).success,
			false,
		);
});

test("fresh signal ranking favors official and recent relevant news and summarizes deduplicated corridors", () => {
	const row = (slug: string, patch: Partial<typeof radarSignal>) => ({
		...radarSignal,
		title: slug,
		source_url: `${origin}/${slug}`,
		...patch,
	});
	const territory = [
		row("rumor", {
			confidence: "rumor",
			relevance: 82,
			category: "office",
			stage: "Reported",
		}),
		row("official rumor", { stage: "rumored", relevance: 100 }),
		row("withdrawn", { stage: "withdrawn", relevance: 100 }),
		row("old official", { detected_at: "2026-10-01T12:30:00Z" }),
		radarSignal,
		row("already covered", { corridor: "Other Corridor" }),
		row("duplicate source", { corridor: "Other Corridor" }),
		row("mixed use", {
			confidence: "reported",
			category: "mixed_use",
			relevance: 70,
			stage: "Planning",
		}),
	];
	const { fresh_signals, corridor_summary } = rankFreshSignals({
		territory,
		external: [
			{
				title: "New practice suites enter permitting",
				url: `${origin}/second-copy`,
				notes: "Reprint",
			},
			{
				title: "Example industry report",
				url: `${origin}/industry`,
				notes: "Project data",
				category: "retail",
				published_at: "2026-12-02",
			},
		],
		spikes: [spike, spike],
		recentPosts: [
			{ idea: { angle: "Already covered!" } },
			{ text: `Read ${origin}/duplicate%20source/?utm_medium=draft#section.` },
		],
		now: instant,
	});
	assert.deepEqual(
		fresh_signals.map((signal) =>
			"title" in signal ? signal.title : signal.spike_key,
		),
		[
			radarSignal.title,
			"old official",
			"mixed use",
			"Example industry report",
			spike.spike_key,
		],
	);
	assert.deepEqual(corridor_summary, [
		{
			corridor: "North Corridor",
			count: 3,
			top_category: "healthcare",
			top_stage: "Permitting",
			highest_relevance: 80,
		},
	]);
});

test("medical filings rank like healthcare, and one story or http source appears once", () => {
	const row = (slug: string, patch: Partial<TerritorySignal>) => ({
		...radarSignal,
		confidence: "reported" as const,
		relevance: 60,
		title: slug,
		source_url: `http://records.example.test/${slug}`,
		...patch,
	});
	const { fresh_signals, corridor_summary } = rankFreshSignals({
		territory: [
			row("office", { category: "office" }),
			row("retail", { category: "retail" }),
			row("medical", {
				category: "medical",
				corridor: "pensacola",
				corridor_label: "Example Corridor",
				story_key: "a".repeat(64),
			}),
			row("medical follow-up", {
				category: "medical",
				corridor: "pensacola",
				story_key: "a".repeat(64),
			}),
			row("covered", { category: "medical" }),
		],
		external: [],
		spikes: [],
		recentPosts: [
			{ links: ["http://records.example.test/covered?utm_source=x"] },
		],
		now: instant,
	});
	assert.deepEqual(
		fresh_signals.map((signal) => ("title" in signal ? signal.title : "")),
		["medical", "retail", "office"],
	);
	assert.deepEqual(
		corridor_summary.map(({ corridor, count }) => [corridor, count]),
		[
			["Example Corridor", 1],
			["North Corridor", 2],
		],
	);
});

test("weekly drafting reads the owner's live radar unless a local command overrides it", async () => {
	const live = {
		...radarSignal,
		category: "medical",
		corridor: "pensacola",
		corridor_label: "Example Corridor",
		story_key: "a".repeat(64),
		source_url: "http://records.example.test/clinic",
	};
	const plan = {
		...weeklyPlan,
		slots: [
			slot.parse({
				id: id(240),
				social_account_id: id(8),
				scheduled_at: "2026-12-08T17:00:00Z",
				platform: "linkedin",
				format: "text",
			}),
		],
	};
	const leads: unknown[] = [];
	const adapters = {
		...cleanAdapters,
		doc: async ({ context }: { context: { fresh_signals: unknown[] } }) => {
			leads.push(context.fresh_signals[0]);
			return shortDraft;
		},
	};
	const fromEngine = draftingIntake(brief, [], [live]);
	await weeklyContent(fromEngine.intake, plan, adapters, instant);
	assert.deepEqual(fromEngine.radarReads, [
		"?since=2026-11-19&owner=partner_a",
	]);
	const local = draftingIntake(brief, [], [live]);
	await weeklyContent(
		local.intake,
		plan,
		{ ...adapters, territorySignals: async () => [radarSignal] },
		instant,
	);
	assert.deepEqual(local.radarReads, []);
	assert.deepEqual(leads, [
		{ ...live, source_type: "territory" },
		{ ...radarSignal, source_type: "territory" },
	]);
});

test("photo recommendations rotate through all four layouts with and without fresh corridors", () => {
	assert.equal(
		slot.safeParse({ ...planned, format: "text", presentation: "chart" })
			.success,
		false,
	);
	const settings = { platform: "linkedin", hasVideoMedia: false } as const;
	for (const territory of [false, true]) {
		const recentFormats: NonNullable<
			ReturnType<typeof selectPresentationFormat>
		>[] = [];
		for (let i = 0; i < 8; i += 1) {
			const choice = selectPresentationFormat({
				...settings,
				recentFormats,
				format: "photo",
				hasTerritorySignals: territory,
			});
			assert.ok(choice);
			recentFormats.push(choice);
		}
		assert.deepEqual(
			recentFormats.slice(0, 4),
			territory
				? ["corridor_map", "lease_redline", "ledger", "chart"]
				: ["chart", "corridor_map", "lease_redline", "ledger"],
		);
		assert.deepEqual(recentFormats.slice(4), recentFormats.slice(0, 4));
	}
	for (const [format, expected] of [
		["text", undefined],
		["document", "carousel"],
		["photo_set", "carousel"],
		["video", "video"],
	] as const)
		assert.equal(
			selectPresentationFormat({
				...settings,
				recentFormats: ["video", "carousel"],
				format,
				hasTerritorySignals: true,
			}),
			expected,
		);
	assert.equal(
		selectPresentationFormat({
			...settings,
			recentFormats: ["carousel", "video"],
			format: "photo",
			hasTerritorySignals: true,
		}),
		"corridor_map",
	);
});

test("X checks weighted length, declared links, em dashes, whole brand words and concrete copy", () => {
	const caption = "Read the renewal option. ";
	const limit = caption.padEnd(280, "a");
	assert.deepEqual(xQualityFindings({ text: limit }), []);
	assert.match(xQualityFindings({ text: `${limit}a` }).join(), /280/);
	assert.deepEqual(
		xQualityFindings({ text: `${limit}a`, longPosts: true }),
		[],
	);
	const placeholder = "{{read-more}}";
	const withLink = `${caption.padEnd(256, "a")} ${placeholder}`;
	assert.deepEqual(
		xQualityFindings({ text: withLink, placeholders: [placeholder] }),
		[],
	);
	assert.match(
		xQualityFindings({
			text: `${withLink}a`,
			placeholders: [placeholder],
		}).join(),
		/280/,
	);
	assert.deepEqual(
		xQualityFindings({
			text: "EXAMPLE BROKERAGE diScusses spaces — keep looking.",
			brandTerms: ["Example Brokerage"],
		}),
		[
			"X copy contains an em dash",
			"X copy contains a brand term: Example Brokerage",
			"X copy needs a concrete figure, timeframe, or operational or lease mechanism",
		],
	);
	for (const text of [
		"Example Brokerages use a renewal clause.",
		"Ask about the site plan approval.",
		"Budget four business days.",
		"Leave space for 12 chairs.",
		"Controllable costs rose 2.5%.",
	])
		assert.deepEqual(
			xQualityFindings({ text, brandTerms: ["Example Brokerage"] }),
			[],
		);
	assert.match(
		xQualityFindings({
			text: `Make a smart move soon. ${origin}/renewal-90-days`,
		}).join(),
		/concrete/,
	);
});

test("weekly X photo drafts use fresh radar, partner feedback and cited visuals, then rotate within the run", async () => {
	const photo = slot.parse({
		...planned,
		platform: "x",
		format: "photo",
		template: undefined,
		brand_terms: ["Example Brokerage"],
	});
	const second = { ...photo, id: id(74), scheduled_at: "2026-12-05T17:00:00Z" };
	const saved: ReturnType<typeof body>[] = [];
	const intake = intakeClient(env, async (input, request) => {
		switch (new URL(String(input)).pathname) {
			case "/intake/marketing-guidance":
				return guidance();
			case "/intake/marketing-week":
				return Response.json({
					...brief,
					posts: [
						{
							id: id(70),
							social_account_id: photo.social_account_id,
							format: "photo",
							presentation: "chart",
						},
					],
					rotation: {
						locks: [
							{ rule_id: 1, locked: [] },
							{
								rule_id: 5,
								locked: [{ post_id: id(70), hook: "Previously covered" }],
							},
						],
					},
					lessons: {
						...brief.lessons,
						edits: [
							{
								before: "Review the lease.",
								after: "Find the renewal option.",
							},
							{ before: 7 },
						],
						visual_revisions: [
							{ status: "open", note: "Label the axis.", position: 1 },
							{ status: "resolved", note: "Shorten the headline." },
							{ status: "resolved", note: null },
						],
					},
				});
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike] });
			case "/intake/media":
				return Response.json({ document_id: id(75) });
			case "/intake/posts": {
				saved.push(body(request));
				return Response.json({
					id: saved.length === 1 ? photo.id : second.id,
					status: "scheduled",
					approval_mode: "auto_window",
				});
			}
			default:
				throw new Error(String(input));
		}
	});
	const visual = {
		kind: "corridor_map",
		eyebrow: "Example Metro",
		headline: "Track permitting progress",
		source: "Source: development bulletin",
		takeaway: "Follow public permitting documents.",
		corridors: [
			{
				label: radarSignal.corridor,
				count: 4,
				stage: radarSignal.stage,
				category: radarSignal.category,
			},
		],
	} as const;
	let attempts = 0;
	await weeklyContent(
		intake,
		{
			owner: "partner_a",
			week: "2026-11-30",
			slots: [photo, second],
			voice: [],
			knowledge: [],
			threshold: 0.5,
			brand_terms: ["Example Practice"],
		},
		{
			signals: async () => [],
			territorySignals: async () => [
				radarSignal,
				{
					...radarSignal,
					title: "Previously covered",
					source_url: `${origin}/covered`,
				},
			],
			doc: async ({ slot, context, previous }) => {
				attempts += 1;
				assert.deepEqual(context.recent_edits, [
					{ before: "Review the lease.", after: "Find the renewal option." },
				]);
				assert.deepEqual(context.visual_revision_notes, [
					{ note: "Label the axis.", status: "open", position: 1 },
					{ note: "Shorten the headline.", status: "resolved" },
				]);
				assert.deepEqual(slot.brand_terms, [
					"Example Practice",
					"Example Brokerage",
				]);
				if (slot.id === second.id) {
					assert.deepEqual(context.fresh_signals, []);
					assert.equal(context.recommended_presentation, "lease_redline");
					return draft.parse({
						...copy,
						slides: [],
						caption: {
							text: "Check the assignment clause before signing.",
							citations: [],
						},
						visual: {
							kind: "lease_redline",
							eyebrow: "Lease review",
							headline: "Check the assignment clause",
							source: "Source: example lease form",
							clause_title: "Consent to assignment",
							trap_wording: "Consent rests solely with the landlord.",
							revised_wording:
								"Consent may be withheld only on reasonable grounds.",
							impact: "A future buyer may need landlord consent.",
						},
					});
				}
				assert.equal(context.fresh_signals[0]?.source_type, "territory");
				assert.equal(context.corridor_summary[0]?.count, 1);
				assert.equal(context.recommended_presentation, "corridor_map");
				if (!previous)
					return draft.parse({
						...copy,
						slides: [],
						caption: {
							text: "EXAMPLE PRACTICE can help — explore options.",
							citations: [],
						},
						visual: {
							...visual,
							source: "Example Brokerage development bulletin",
						},
					});
				assert.ok(previous.findings.includes("Slide 1: cite 4"));
				assert.ok(previous.findings.includes("X copy contains an em dash"));
				assert.ok(
					previous.findings.includes(
						"X copy contains a brand term: Example Practice",
					),
				);
				assert.ok(
					previous.findings.includes(
						"X visual copy contains a brand term: Example Brokerage",
					),
				);
				return draft.parse({
					...copy,
					idea: { ...copy.idea, angle: radarSignal.title },
					slides: [],
					caption: {
						text: "The permit packet lists 4 practice suites.",
						citations: [{ number: "4", source: radarSignal.source_url }],
					},
					visual: {
						...visual,
						citations: [{ number: "4", source: radarSignal.source_url }],
					},
				});
			},
			render: async (_slot, output) => {
				assert.ok(output.visual);
				return {
					files: [
						{
							name: "slide-001.jpg",
							bytes: new Uint8Array([1]),
							contentType: "image/jpeg",
							origin: "template",
						},
					],
					slides: [{ clearance: 38, overflow: false, min_contrast: 5 }],
				};
			},
			detect: async () => [{ start: 0, end: 60, tokens: 62, score: 0.1 }],
			imageDetect: async () => {
				throw new Error("Unexpected scan for generated media");
			},
			critic: async () => ({ provider: "fixture", findings: [] }),
		},
		instant,
	);
	assert.equal(attempts, 3);
	assert.deepEqual(
		saved.map(({ approval_reasons }) => approval_reasons),
		[[], []],
	);
	assert.equal(
		saved.every(
			(post) =>
				!Object.hasOwn(post, "visual") &&
				!Object.hasOwn(post, "design_template_id"),
		),
		true,
	);
});

test("later weekly drafts skip signals cited by a paraphrased earlier draft", async () => {
	const second = {
		...planned,
		id: id(74),
		scheduled_at: "2026-12-05T17:00:00Z",
	};
	const external = [
		"Industry opening report",
		"Agency project census",
		"Parking survey announcement",
	].map((title, index) => ({
		title,
		notes: "Public finding",
		url: `${origin}/report-${index}`,
	}));
	const [slideSignal, visualSignal, unusedSignal] = external;
	assert.ok(slideSignal && visualSignal && unusedSignal);
	const citedSpike = {
		...spike,
		signal: "Lease signed",
		spike_key: "b".repeat(64),
	};
	const intake = intakeClient(env, async (input, request) => {
		switch (new URL(String(input)).pathname) {
			case "/intake/marketing-guidance":
				return guidance();
			case "/intake/marketing-week":
				return Response.json(brief);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [spike, citedSpike] });
			case "/intake/media":
				return Response.json({ document_id: id(75) });
			case "/intake/posts":
				return Response.json({
					id: body(request).id,
					status: "scheduled",
					approval_mode: "auto_window",
				});
			default:
				throw new Error(String(input));
		}
	});
	const firstDraft = draft.parse({
		idea: {
			...copy.idea,
			angle: "More room for your next move",
			hook: "Where could you expand?",
		},
		caption: {
			text: "Look for 4 options and ask about the 2 available terms.",
			citations: [
				{ number: "4", source: radarSignal.source_url },
				{ number: "2", source: citedSpike.spike_key },
			],
		},
		slides: [
			{
				text: "Mark the 3 options worth a visit.",
				citations: [{ number: "3", source: slideSignal.url }],
			},
		],
		visual: {
			kind: "carousel",
			slides: [
				{
					tag: "Compare",
					headline: "Bring a checklist",
					body: "Look at access and layout.",
				},
				{
					tag: "Tour",
					headline: "Confirm the details",
					body: "Ask about 5 possible updates.",
					citations: [{ number: "5", source: visualSignal.url }],
				},
			],
		},
	});
	const posts = await weeklyContent(
		intake,
		{
			owner: "partner_a",
			week: "2026-11-30",
			slots: [planned, second],
			knowledge: [],
			voice: [],
			threshold: 0.5,
		},
		{
			signals: async () => external,
			territorySignals: async () => [radarSignal],
			doc: async ({ slot, context }) => {
				if (slot.id === planned.id) {
					assert.equal(context.fresh_signals.length, 6);
					return firstDraft;
				}
				assert.deepEqual(context.fresh_signals, [
					{ ...unusedSignal, source_type: "external" },
				]);
				assert.deepEqual(context.corridor_summary, []);
				return {
					...copy,
					caption: { text: "Ask about parking access.", citations: [] },
				};
			},
			render: async () => ({
				files: [
					{
						name: "slides.pdf",
						bytes: new Uint8Array([1]),
						contentType: "application/pdf",
						origin: "template",
					},
				],
				slides: [{ clearance: 38, overflow: false, min_contrast: 5 }],
			}),
			detect: async () => [{ start: 0, end: 60, tokens: 62, score: 0.1 }],
			imageDetect: async () => {
				throw new Error("Unexpected scan for generated media");
			},
			critic: async () => ({ provider: "fixture", findings: [] }),
		},
		instant,
	);
	assert.equal(posts.posts.length, 2);
});

test("a later slot in the same weekly run skips another filing of an already drafted story", async () => {
	const filing = (slug: string) => ({
		...radarSignal,
		category: "medical",
		story_key: "b".repeat(64),
		title: `Clinic ${slug}`,
		source_url: `https://records.example.test/clinic-${slug}`,
	});
	const filings = [filing("site plan"), filing("permit")];
	const plan = {
		...weeklyPlan,
		slots: ["2026-12-08T17:00:00Z", "2026-12-10T17:00:00Z"].map(
			(scheduled_at, index) =>
				slot.parse({
					id: id(250 + index),
					social_account_id: id(8),
					scheduled_at,
					platform: "linkedin",
					format: "text",
				}),
		),
	};
	const leads: unknown[] = [];
	await weeklyContent(
		draftingIntake(brief, [], []).intake,
		plan,
		{
			...cleanAdapters,
			territorySignals: async () => filings,
			doc: async ({ context }: { context: { fresh_signals: unknown[] } }) => {
				leads.push(context.fresh_signals[0]);
				return shortDraft;
			},
		},
		instant,
	);
	assert.deepEqual(leads, [
		{ ...filings[0], source_type: "territory" },
		undefined,
	]);
});

test("runtime sends radar and account inquiry totals to Doc and marks brokerage visuals only", async () => {
	const platforms = ["linkedin", "instagram", "facebook", "x"];
	const published = (post: number, account = 91) => ({
		id: id(post),
		social_account_id: id(account),
		status: "published",
		published_at: "2026-11-20T17:00:00Z",
		text: "private history fixture",
	});
	const inquiry = (post: number, outcome: string, link = post) => ({
		post_id: id(post),
		link_code: `fixture-code-${link}`,
		ad_id: null,
		outcome,
		received_at: "2026-11-24T15:03:04Z",
		email: "example-inquirer@example.invalid",
	});
	const inquiryWeek = {
		...brief,
		posts: [published(101, 92)],
		demand: {
			attributions: [{ party_id: id(998) }],
			links: [100, 101, 102, 103, 104, 106, 107, 108, 109].map((post) => ({
				code: `fixture-code-${post}`,
				post_id: id(post),
				ad_id: post === 108 ? id(410) : null,
			})),
			inquiries: [
				inquiry(100, "new_lead"),
				inquiry(100, "new_lead"),
				inquiry(100, "known_contact"),
				inquiry(100, "needs_review"),
				inquiry(101, "needs_review"),
				inquiry(102, "new_lead"), // Another account.
				{ ...inquiry(103, "new_lead"), ad_id: id(409) },
				inquiry(104, "new_lead"), // Unpublished.
				inquiry(100, "new_lead", 105), // Missing link.
				inquiry(100, "new_lead", 106), // Link belongs to another post.
				inquiry(107, "new_lead"), // Missing post identity.
				inquiry(108, "new_lead"), // Paid link.
				inquiry(109, "new_lead"), // Received before publication.
				inquiry(100, "unknown_outcome"),
			],
		},
	};
	const expectedInquiries = {
		linkedin: {
			week: "2026-11-23",
			posts: [
				{
					post_id: id(100),
					submissions: { new_lead: 2, known_contact: 1, needs_review: 1 },
				},
			],
		},
		instagram: {
			week: "2026-11-23",
			posts: [{ post_id: id(101), submissions: { needs_review: 1 } }],
		},
	};
	const exemplars = platforms.map((platform) => ({
		platform,
		post: `Example ${platform} post`,
		edits: [
			{
				before: "Check the terms.",
				after: "Read the renewal clause.",
				note: "Name the clause.",
			},
		],
	}));
	const territory = platforms.map((platform) => ({
		...radarSignal,
		title: `${radarSignal.title} ${platform}`,
		source_url: `${radarSignal.source_url}/${platform}`,
	}));
	using temp = mkdtempDisposableSync(join(tmpdir(), "marketing-runtime-test-"));
	const runner = join(temp.path, "fixture-command");
	const mark = join(temp.path, "mark.svg");
	writeFileSync(
		mark,
		'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
	);
	writeFileSync(
		runner,
		`#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = path.basename(process.argv[2] ?? "");
if (mode === "external" || mode === "territory") {
	assert.deepEqual(input, {});
	console.log(JSON.stringify(mode === "territory" ? ${JSON.stringify(territory)} : []));
} else if (mode === "critic") {
	assert.equal(input.files.length, 1);
	assert.equal(input.files[0].content_type, "image/jpeg");
	console.log(JSON.stringify({ provider: "example-critic", findings: [] }));
} else if (mode === "copy-critic") {
	assert.ok(input.slot_ticket.primary_signal_id);
	assert.equal(input.draft.caption.text, "Check the renewal option.");
	console.log(JSON.stringify(${JSON.stringify(goodCritique)}));
} else if (mode === "render.py") {
	const brokerage = input.html.includes("Brokerage comparison");
	assert.equal(input.html.includes('<img src="data:image/svg+xml;base64,'), brokerage);
	assert.equal(input.format, "photo");
	fs.writeFileSync(path.join(input.output, "slide-001.jpg"), Buffer.from([1]));
	console.log(JSON.stringify([{ clearance: 50, overflow: false, min_contrast: 8 }]));
} else {
	assert.equal(input.context.recommended_presentation, "corridor_map");
	assert.deepEqual(input.context.exemplars, ${JSON.stringify(exemplars)}.filter(({ platform }) => platform === input.slot.platform));
	const signal = input.context.fresh_signals[0];
	assert.equal(input.slot.slot_ticket.primary_signal_id, signal.source_url);
	assert.equal(signal.title, ${JSON.stringify(radarSignal.title)} + " " + input.slot.platform);
	assert.equal(input.context.corridor_summary[0].corridor, "North Corridor");
	assert.ok(input.visual_schema.oneOf || input.visual_schema.anyOf);
	assert.deepEqual(input.slot.brand_terms, ["Example Brokerage"]);
	const prompt = process.argv[process.argv.indexOf("--system-prompt") + 1];
	fs.writeFileSync(path.join(path.dirname(process.argv[1]), input.slot.platform + ".json"), JSON.stringify({ prompt, input }));
	const headline = input.slot.platform === "x" ? "Personal comparison" : "Brokerage comparison";
	const draft = {
		...(${JSON.stringify(copy)}),
		caption: { text: "Check the renewal option.", citations: [] },
		slides: [],
		visual: {
			kind: "corridor_map", eyebrow: "Example Metro", headline, source: "Public bulletin",
			corridors: [{ label: "North Corridor", count: 1, stage: "Permitting", category: "Healthcare" }],
			takeaway: "Read the permit packet.",
			citations: [{ number: "1", source: signal.source_url }],
		},
	};
	console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(draft) }));
}
`,
		{ mode: 0o700 },
	);
	const submitted: ReturnType<typeof body>[] = [];
	const weekCalls: string[] = [];
	const intake = intakeClient(env, async (input, request) => {
		const url = new URL(String(input));
		switch (url.pathname) {
			case "/intake/marketing-guidance":
				return guidance();
			case "/intake/marketing-week": {
				const week = url.searchParams.get("week") ?? "";
				weekCalls.push(week);
				if (week === "2026-11-23") return Response.json(inquiryWeek);
				if (week === "2026-11-30")
					return Response.json({
						...brief,
						posts: [
							published(100),
							published(102, 95),
							published(103),
							{ ...published(104), status: "scheduled" },
							{ ...published(107), id: undefined },
							published(108),
							{ ...published(109), published_at: "2026-11-25T17:00:00Z" },
						],
					});
				assert.equal(week, "2026-12-14");
				return Response.json({
					...brief,
					demand: {
						...brief.demand,
						inquiries: [inquiry(100, "needs_review")],
					},
				});
			}
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [] });
			case "/intake/media":
				return Response.json({ document_id: id(80) });
			case "/intake/posts": {
				if (!request?.body) return Response.json({ posts: [] });
				const post = body(request);
				submitted.push(post);
				return Response.json({
					id: post.id,
					status: "scheduled",
					approval_mode: "auto_window",
				});
			}
			default:
				throw new Error(String(input));
		}
	});
	await runWeeklyPlan(
		intake,
		{
			owner: "partner_a",
			week: "2026-12-14",
			knowledge: [],
			slots: platforms.map((platform, index) => ({
				...planned,
				id: id(81 + index),
				social_account_id: id(91 + index),
				scheduled_at: "2026-12-15T17:00:00Z",
				platform,
				format: "photo",
				template: undefined,
			})),
			chromium: "fixture-browser",
			python: runner,
			model_directory: "fixture-model",
			doc: { provider: "claude", binary: runner },
			external_signals: [runner, "external"],
			territory_signals: [runner, "territory"],
			copy_critic: [runner, "copy-critic"],
			exemplars,
			visual_critic: [runner, "critic"],
			brand_mark: mark,
			brand_terms: ["Example Brokerage"],
		},
		instant,
	);
	for (const platform of platforms) {
		const captured = readFileSync(join(temp.path, `${platform}.json`), "utf8");
		const { prompt, input } = z
			.object({
				prompt: z.string(),
				input: z.object({
					context: z.object({ inquiry_results: z.json().optional() }),
				}),
			})
			.parse(JSON.parse(captured));
		assert.deepEqual(
			input.context.inquiry_results,
			Object.entries(expectedInquiries).find(([key]) => key === platform)?.[1],
		);
		assert.doesNotMatch(
			captured,
			/fixture-code-|private history fixture|example-inquirer|2026-11-24T15:03:04Z/,
		);
		assert.ok(!captured.includes(id(998)));
		assert.match(prompt, /inquiry_results/);
		assert.match(prompt, /qualified conversations/);
	}
	assert.deepEqual(weekCalls.sort(), [
		"2026-11-23",
		"2026-11-30",
		"2026-12-14",
	]);
	assert.deepEqual(
		submitted.map(({ id: postId, approval_reasons }) => [
			postId,
			approval_reasons,
		]),
		platforms.map((_, index) => [id(81 + index), []]),
	);
});

const shortDraft = {
	...copy,
	caption: { text: "Check the renewal clause today.", citations: [] },
	slides: [],
};
const weeklyPlan = {
	owner: "partner_a",
	week: "2026-12-07",
	knowledge: [],
	voice: [],
	threshold: 0.5,
};
const cleanAdapters = {
	signals: async () => [],
	render: async () => ({ files: [], slides: [] }),
	detect: async () => [{ start: 0, end: 90, tokens: 90, score: 0.1 }],
	imageDetect: async () => ({ score: 0, threshold: 0.5 }),
	critic: async () => ({ provider: "fixture", findings: [] }),
};
function draftingIntake(
	weekly: object = brief,
	monthHistory: unknown[] = [],
	radar: TerritorySignal[] = [],
	entries: unknown[] = [],
	shared = false,
) {
	const submissions: ReturnType<typeof body>[] = [];
	const settlements: ReturnType<typeof body>[] = [];
	const radarReads: string[] = [];
	const intake = intakeClient(env, async (input, request) => {
		const url = new URL(String(input));
		const replaced = url.pathname.match(
			/^\/intake\/posts\/([^/]+)\/replace$/,
		)?.[1];
		if (replaced) {
			settlements.push({ post_id: replaced, ...body(request) });
			return Response.json({ post_id: replaced, status: "cancelled" });
		}
		switch (url.pathname) {
			case "/intake/marketing-guidance":
				return guidance(entries, shared);
			case "/intake/marketing-week":
				return Response.json(weekly);
			case "/intake/marketing-spikes":
				return Response.json({ spikes: [] });
			case "/intake/territory-signals":
				radarReads.push(url.search);
				return Response.json({ signals: radar });
			case "/intake/media":
				return Response.json({ document_id: id(800) });
			case "/intake/posts": {
				if (!request?.body) return Response.json({ posts: monthHistory });
				const post = body(request);
				submissions.push(post);
				return Response.json({
					id: post.id,
					status: "drafted",
					approval_mode: "explicit_required",
				});
			}
		}
		throw new Error(String(input));
	});
	return { intake, submissions, settlements, radarReads };
}

test("slot tickets rotate by account and use Central quarters, scoped signals, and non-sales memory", async () => {
	const first = new Date("2026-10-01T04:50:00Z");
	const slots = Array.from({ length: 22 }, (_, index) =>
		slot.parse({
			id: id(100 + index),
			social_account_id: id(index === 1 ? 9 : 8),
			scheduled_at: new Date(first.getTime() + index * 60_000).toISOString(),
			platform: index === 1 ? "linkedin" : "x",
			format: "text",
		}),
	);
	const history = [
		{
			social_account_id: id(8),
			scheduled_at: "2026-09-30T17:00:00Z",
			hook_archetype: "self_selection",
			offer_rung: "rung_1_diagnostic",
		},
	];
	const source = {
		title: "Example zoning notice",
		notes: "A public hearing has been announced.",
		url: `${origin}/zoning`,
	};
	const tickets: SlotTicket[] = [];
	await weeklyContent(
		draftingIntake({ ...brief, posts: history }).intake,
		{ ...weeklyPlan, slots: slots.toReversed() },
		{
			...cleanAdapters,
			signals: async () => [source],
			doc: async ({ slot }) => {
				tickets.push(slot.slot_ticket);
				return shortDraft;
			},
		},
		instant,
	);
	const account = tickets.filter(({ platform }) => platform === "x");
	const [firstX, secondX] = account;
	const linkedin = tickets[1];
	assert.ok(firstX && secondX && linkedin);
	assert.equal(firstX.seasonal_quarter, "Q3");
	assert.match(firstX.quarter_trigger_hint, /Fall/);
	assert.equal(account.at(-1)?.seasonal_quarter, "Q4");
	assert.equal(firstX.primary_signal_id, source.url);
	assert.equal(secondX.primary_signal_id, undefined);
	assert.equal(firstX.presentation_format, "text");
	assert.equal(linkedin.vertical, "referral_partner");
	assert.ok(new Set(account.map(({ vertical }) => vertical)).size > 1);
	assert.deepEqual(
		new Set(account.map(({ awareness_stage }) => awareness_stage)),
		new Set(["unaware", "problem_aware", "solution_aware", "offer_aware"]),
	);
	const hooks = [
		"self_selection",
		...account.map(({ hook_archetype }) => hook_archetype),
	];
	assert.deepEqual(new Set(hooks), new Set(hookArchetype.options));
	for (let index = 1; index < hooks.length; index++) {
		assert.notEqual(hooks[index], hooks[index - 1]);
		assert.ok(
			hooks
				.slice(Math.max(0, index - 4), index + 1)
				.filter((hook) => hook === "self_selection").length <= 1,
		);
	}
	const offers = [
		"rung_1_diagnostic",
		...account.map(({ offer_rung }) => offer_rung),
	];
	assert.deepEqual(
		new Set(offers),
		new Set(["none", "rung_1_diagnostic", "rung_2_review", "rung_3_call"]),
	);
	for (let index = 3; index < offers.length; index++)
		assert.ok(
			offers.slice(index - 3, index + 1).filter((offer) => offer !== "none")
				.length <= 1,
		);
});

for (const cadence of [1, 2, 3]) {
	test(`slot tickets rotate across weeks with ${cadence} weekly posts per account and Engine history`, async () => {
		const accounts = [id(230), id(231)];
		const tickets = new Map<string, SlotTicket[]>();
		const history = [];
		for (let weekIndex = 0; weekIndex < 8; weekIndex++) {
			const monday = Date.UTC(2026, 11, 14 + weekIndex * 7);
			const week = new Date(monday).toISOString().slice(0, 10);
			const slots = accounts.flatMap((social_account_id, accountIndex) =>
				[15, 89, 173.5].slice(0, cadence).map((hours, position) =>
					slot.parse({
						id: id(1_000 + weekIndex * 6 + accountIndex * 3 + position),
						social_account_id,
						scheduled_at: new Date(monday + hours * 3_600_000).toISOString(),
						platform: "linkedin",
						format: "text",
					}),
				),
			);
			await weeklyContent(
				draftingIntake({
					...brief,
					posts: history.slice(-4 * cadence * accounts.length),
				}).intake,
				{ ...weeklyPlan, week, slots: slots.toReversed() },
				{
					...cleanAdapters,
					doc: async ({ slot: { social_account_id, slot_ticket } }) => {
						const accountTickets = tickets.get(social_account_id) ?? [];
						accountTickets.push(slot_ticket);
						tickets.set(social_account_id, accountTickets);
						return shortDraft;
					},
				},
				new Date(monday),
			);
			history.push(
				...slots.map(
					({ id, social_account_id, scheduled_at, platform, format }) => ({
						id,
						social_account_id,
						scheduled_at,
						platform,
						format,
						status: "published",
						text: { body: shortDraft.caption.text },
					}),
				),
			);
		}

		assert.notEqual(
			tickets.get(id(230))?.[0]?.hook_archetype,
			tickets.get(id(231))?.[0]?.hook_archetype,
		);
		for (const accountTickets of tickets.values()) {
			assert.equal(accountTickets.length, 8 * cadence);
			const hooks = accountTickets.map(({ hook_archetype }) => hook_archetype);
			assert.deepEqual(new Set(hooks), new Set(hookArchetype.options));
			assert.ok(hooks.every((hook, index) => hook !== hooks[index - 1]));
			assert.ok(
				hooks.filter((hook) => hook === "self_selection").length <=
					hooks.length * 0.2,
			);

			const offers = accountTickets.map(({ offer_rung }) => offer_rung);
			assert.ok(
				offers.filter((offer) => offer === "none").length >=
					offers.length * 0.7,
			);
			assert.ok(offers.some((offer) => offer !== "none"));
			assert.ok(
				offers.every(
					(offer, index) =>
						offer === "none" ||
						offers
							.slice(Math.max(0, index - 3), index)
							.every((prior) => prior === "none"),
				),
			);
		}
	});
}

test("approved knowledge is sliced by job, channel, media, and partner before Doc sees it", async () => {
	const entry = (
		n: number,
		title: string,
		fields?: Partial<Parameters<typeof scopeKnowledgeForSlot>[0][number]>,
	) => ({
		item_id: id(n),
		title,
		version: 1,
		notes: null,
		status: "approved" as const,
		...fields,
	});
	const claims = entry(201, "Claims", { topic: "marketing_claims" });
	const voice = entry(202, "Example Voice", {
		topic: "marketing_voice",
		owner: weeklyPlan.owner,
	});
	const visuals = entry(203, "Visual rubric", { topic: "marketing_visuals" });
	const instagram = entry(204, "Instagram playbook", {
		topic: "marketing_playbook",
	});
	const linkedin = entry(205, "Professional feed", { platforms: ["linkedin"] });
	const general = entry(206, "Organic hook playbook");
	const paid = entry(207, "Paid ads playbook");
	const dm = entry(208, "Message playbook", { jobs: ["dm"] });
	const gbp = entry(209, "GBP playbook");
	const conversion = entry(210, "Conversion handbook");
	const other = entry(211, "Team voice", {
		topic: "marketing_voice",
		owner: "partner_b",
	});
	const learning = { topic: "marketing_learning" } as const;
	const generalLearning = entry(212, "Renewal examples", learning);
	const instagramLearning = entry(213, "Instagram opening lesson", learning);
	const xLearning = entry(214, "Short openings", {
		...learning,
		platforms: ["x"],
		jobs: ["organic"],
	});
	const paidLearning = entry(215, "Paid ads lesson", learning);
	const paidOnlyLearning = entry(216, "Budget lesson", {
		...learning,
		jobs: ["paid_ads"],
	});
	const learnings = [
		generalLearning,
		instagramLearning,
		xLearning,
		paidLearning,
		paidOnlyLearning,
	];
	assert.deepEqual(
		scopeKnowledgeForSlot(learnings, { platform: "instagram", job: "organic" }),
		[generalLearning, instagramLearning],
	);
	assert.deepEqual(
		scopeKnowledgeForSlot(learnings, { platform: "x", job: "organic" }),
		[generalLearning, xLearning],
	);
	const fuel = [instagram, linkedin, paid, gbp, conversion];
	const knowledge = [claims, voice, visuals, general, dm, other];
	assert.deepEqual(
		scopeKnowledgeForSlot([...fuel, ...knowledge], {
			platform: "x",
			job: "paid_ads",
			hasMedia: true,
		}),
		[paid, claims, voice, visuals, general, other],
	);
	assert.deepEqual(
		scopeKnowledgeForSlot([dm, gbp, conversion], {
			platform: "instagram",
			job: "dm",
		}),
		[dm],
	);
	const { intake } = draftingIntake(
		{
			...brief,
			fuel,
			lessons: { ...brief.lessons, revisions: [paid, general, ...learnings] },
		},
		[],
		[],
		[...fuel, ...knowledge, ...learnings],
	);
	await weeklyContent(
		intake,
		{
			...weeklyPlan,
			knowledge,
			slots: [
				{
					...planned,
					id: id(220),
					platform: "instagram",
					format: "photo",
					template: undefined,
				},
				{
					...planned,
					id: id(221),
					platform: "x",
					format: "text",
					template: undefined,
				},
			],
		},
		{
			...cleanAdapters,
			doc: async ({ context, slot }) => {
				const isInstagram = slot.platform === "instagram";
				assert.deepEqual(context.brief.fuel, isInstagram ? [instagram] : []);
				const activeLearning = isInstagram ? instagramLearning : xLearning;
				assert.deepEqual(context.brief.lessons.revisions, [
					general,
					generalLearning,
					activeLearning,
				]);
				assert.deepEqual(
					new Set(context.knowledge),
					new Set([
						general,
						generalLearning,
						activeLearning,
						claims,
						voice,
						...(isInstagram ? [instagram, visuals] : []),
					]),
				);
				return shortDraft;
			},
			render: async (slot) =>
				slot.format === "text"
					? { files: [], slides: [] }
					: {
							files: [
								{
									name: "example.jpg",
									bytes: new Uint8Array([1]),
									contentType: "image/jpeg",
									origin: "local",
								},
							],
							slides: [{ clearance: 48, overflow: false, min_contrast: 6 }],
						},
		},
		instant,
	);
});

const goodCritique = {
	passed: true,
	checks: {
		scroll_stop: true,
		rule_of_one: true,
		specificity: true,
		platform_native: true,
		counterpart_respect: true,
	},
	findings: [],
};

test("the copy critic waits for lint, retries binary failures, and records them in the writing receipt", async () => {
	const { intake, submissions } = draftingIntake();
	let attempts = 0;
	let critiques = 0;
	await weeklyContent(
		intake,
		{
			...weeklyPlan,
			slots: [{ ...planned, format: "text", template: undefined }],
		},
		{
			...cleanAdapters,
			doc: async ({ previous }) => {
				attempts++;
				if (attempts === 1)
					return {
						...shortDraft,
						caption: { text: "Read clause 7.", citations: [] },
					};
				assert.deepEqual(
					previous?.findings,
					attempts === 2 ? ["Caption: cite 7"] : ["Make one argument"],
				);
				return shortDraft;
			},
			copyCritic: async ({ slot_ticket, draft }) => {
				assert.equal(slot_ticket.platform, "linkedin");
				assert.deepEqual(draft.caption, shortDraft.caption);
				critiques++;
				return critiques === 1
					? {
							...goodCritique,
							checks: { ...goodCritique.checks, rule_of_one: false },
							findings: ["Make one argument"],
						}
					: goodCritique;
			},
		},
		instant,
	);
	assert.equal(attempts, 3);
	assert.equal(critiques, 2);
	const saved = submissions[0];
	assert.ok(saved);
	assert.deepEqual(saved.approval_reasons, []);
	const checks = z
		.array(
			z.object({
				check_kind: z.string(),
				attempt: z.number(),
				provider: z.string(),
				result: z.string(),
			}),
		)
		.parse(saved.quality_checks);
	assert.deepEqual(
		checks.filter(({ check_kind }) => check_kind === "writing_lint"),
		[
			{
				check_kind: "writing_lint",
				attempt: 1,
				provider: "studio/lint",
				result: "flagged",
			},
			{
				check_kind: "writing_lint",
				attempt: 2,
				provider: "studio/lint+copy-critic",
				result: "flagged",
			},
			{
				check_kind: "writing_lint",
				attempt: 3,
				provider: "studio/lint+copy-critic",
				result: "passed",
			},
		],
	);
});

test("beat-one token overlap flags at exactly 0.55 and ignores case, punctuation, and repetitions", () => {
	const headline = "a b c d e f g h i j k";
	assert.equal(
		checkBeatOneRedundancy(
			headline,
			"A, a! B c d e f g h i j k l m n o p q r s t",
		),
		true,
	);
	assert.equal(
		checkBeatOneRedundancy(headline, "A B C D E F G H I J l m n o p q r s t"),
		false,
	);
	assert.equal(checkBeatOneRedundancy("...", ""), false);
});

test("Facebook checks the visible lead before the mobile cutoff", () => {
	assert.deepEqual(
		facebookHookFindings(
			`Who pays for the buildout? ${"Body copy follows. ".repeat(12)}`,
		),
		[],
	);
	assert.deepEqual(facebookHookFindings("Check the renewal clause"), []);
	assert.equal(
		facebookHookFindings(
			"This opening keeps going without a stopping point ".repeat(3),
		).length,
		1,
	);
	assert.equal(facebookHookFindings("Wow! {{link}}", ["{{link}}"]).length, 1);
	assert.equal(
		facebookHookFindings("https://example.invalid/longer-path").length,
		1,
	);
});

test("Facebook counts distinct active link posts across the Central month and blocks a third after retries", async () => {
	const facebook = slot.parse({
		...planned,
		platform: "facebook",
		format: "text",
		template: undefined,
	});
	const scheduled = (
		n: number,
		at: string,
		account = facebook.social_account_id,
	) => ({
		...facebook,
		id: id(n),
		scheduled_at: at,
		social_account_id: account,
	});
	const linked = {
		...shortDraft,
		caption: {
			text: "Check how the renewal clause works. {{link}}",
			citations: [],
		},
		links: [{ placeholder: "{{link}}", destination: `${origin}/guide` }],
	};
	const existing = {
		...scheduled(300, "2026-12-02T19:00:00Z"),
		text: { body: "Read the guide https://example.invalid/guide" },
	};
	const offerCode = "a123456";
	const alreadySaved = [
		existing,
		{ ...existing, id: id(301), status: "cancelled" },
		{
			...existing,
			id: id(302),
			text: { body: `Read the offer ${origin}/go/${offerCode}` },
		},
		{ ...existing, id: id(303), social_account_id: id(803) },
		{ ...existing, id: id(304), scheduled_at: "2026-12-01T05:30:00Z" },
	];
	const weekly = {
		...brief,
		posts: [existing],
		demand: {
			links: [
				{
					post_id: id(302),
					code: offerCode,
					destination: `${origin}/inquire/${offerCode}`,
				},
			],
		},
	};
	const slots = [
		scheduled(310, "2026-12-08T17:00:00Z"),
		scheduled(311, "2027-01-01T05:30:00Z"),
		scheduled(312, "2027-01-01T06:00:00Z"),
		scheduled(313, "2027-01-01T06:05:00Z", id(804)),
	];
	const { intake, submissions } = draftingIntake(weekly, alreadySaved);
	let corrected = false;
	await weeklyContent(
		intake,
		{ ...weeklyPlan, slots },
		{
			...cleanAdapters,
			doc: async ({ slot, previous }) => {
				if (!previous) return linked;
				assert.equal(slot.id, id(311));
				assert.match(previous.findings.join(), /two external-link posts/);
				corrected = true;
				return shortDraft;
			},
		},
		instant,
	);
	assert.equal(corrected, true);
	assert.deepEqual(
		submissions.map(({ links }) => links),
		[linked.links, [], linked.links, linked.links],
	);
	assert.deepEqual(
		submissions.map(({ approval_reasons }) => approval_reasons),
		[[], [], [], []],
	);

	const capped = draftingIntake({
		...weekly,
		posts: [
			existing,
			{
				...existing,
				id: id(305),
				text: linked.caption.text,
				links: linked.links,
			},
		],
	});
	let attempts = 0;
	const cappedRun = await weeklyContent(
		capped.intake,
		{ ...weeklyPlan, slots: slots.slice(0, 1) },
		{
			...cleanAdapters,
			doc: async () => {
				attempts++;
				return linked;
			},
		},
		instant,
	);
	assert.equal(attempts, 6);
	assert.deepEqual(cappedRun.posts, []);
	assert.match(
		String(cappedRun.skipped[0]?.findings),
		/two external-link posts/,
	);
	assert.deepEqual(
		capped.submissions.map(({ approval_reasons }) => approval_reasons),
		[["quality_warning"]],
	);
	assert.deepEqual(
		capped.settlements.map(({ post_id, findings }) => [post_id, findings]),
		[[slots[0]?.id, cappedRun.skipped[0]?.findings]],
	);
});

for (const scenario of [
	{
		planned: slot.parse({
			...planned,
			platform: "instagram",
			format: "photo_set",
		}),
		slides: [
			"Read the renewal clause.",
			" READ the renewal clause!\nNegotiate timing.",
		],
		fixed: ["Read the renewal clause.", "Who controls the notice date?"],
		contentType: "image/jpeg",
		finding: "Instagram slide 2 needs its own standalone headline",
	},
	{
		planned: slot.parse({
			...planned,
			platform: "instagram",
			format: "video",
			template: undefined,
		}),
		slides: ["Check the renewal clause today"],
		fixed: ["Start with the landlord's deadline"],
		contentType: "video/mp4",
		finding: "Video beat one repeats the caption opener in on-screen text",
	},
]) {
	test(`weekly drafting retries: ${scenario.finding}`, async () => {
		const { intake, submissions } = draftingIntake();
		const revised: string[] = [];
		const bytes = new Uint8Array([1]);
		await weeklyContent(
			intake,
			{ ...weeklyPlan, slots: [scenario.planned] },
			{
				...cleanAdapters,
				videoLayout: async () => [],
				doc: async ({ previous }) => {
					if (previous) revised.push(...previous.findings);
					return {
						...shortDraft,
						slides: (previous ? scenario.fixed : scenario.slides).map(
							(text) => ({ text, citations: [] }),
						),
					};
				},
				render: async (_slot, draft) => ({
					files: draft.slides.map((_, index) => ({
						name: `example-${index}`,
						bytes,
						contentType: scenario.contentType,
						origin: "local",
					})),
					slides: draft.slides.map(() => ({
						clearance: 48,
						overflow: false,
						min_contrast: 6,
					})),
				}),
			},
			instant,
		);
		assert.deepEqual(revised, [scenario.finding]);
		assert.equal(submissions.length, 1);
	});
}

test("prepared Instagram carousels save without slide headline findings", async () => {
	const { intake, submissions } = draftingIntake();
	const media = ["first.jpg", "second.jpg"].map((file) => ({
		file,
		content_type: "image/jpeg",
		origin: "local",
	}));
	const carousel = slot.parse({
		...planned,
		platform: "instagram",
		format: "photo_set",
		media,
	});
	let attempts = 0;
	await weeklyContent(
		intake,
		{ ...weeklyPlan, slots: [carousel] },
		{
			...cleanAdapters,
			doc: async () => {
				attempts++;
				return shortDraft;
			},
			render: async ({ media }) => ({
				files: media.map(({ file, content_type, origin }) => ({
					name: file,
					bytes: new Uint8Array([1]),
					contentType: content_type,
					origin,
				})),
				slides: media.map(() => ({
					clearance: 48,
					overflow: false,
					min_contrast: 6,
				})),
			}),
		},
		instant,
	);
	assert.equal(attempts, 1);
	assert.equal(submissions.length, 1);
	assert.deepEqual(submissions[0]?.approval_reasons, []);
});

test("stale owner plan entries and old lessons cannot override the current account guidance", async () => {
	const current = {
		item_id: id(456),
		title: "Current claim",
		notes: "Use a sourced claim.",
		version: 2,
		status: "approved" as const,
		topic: "marketing_claims" as const,
	};
	const stale = { ...current, version: 1, notes: "Past direction" };
	const removed = { ...stale, item_id: id(457) };
	const { intake, submissions } = draftingIntake(
		{
			...brief,
			fuel: [stale, removed],
			lessons: { ...brief.lessons, revisions: [removed, stale] },
		},
		[],
		[],
		[current],
	);
	await weeklyContent(
		intake,
		{
			...weeklyPlan,
			slots: [{ ...planned, format: "text", template: undefined }],
			knowledge: [stale, removed],
		},
		{
			...cleanAdapters,
			doc: async ({ context }) => {
				assert.deepEqual(context.knowledge, [current]);
				assert.deepEqual(context.brief.fuel, []);
				assert.deepEqual(context.brief.lessons.revisions, []);
				return shortDraft;
			},
		},
	);
	assert.equal(submissions[0]?.guidance_hash, "f".repeat(64));
});

test("company drafting excludes the weekly owner's private editing and voice history", async () => {
	const { intake } = draftingIntake(
		{
			...brief,
			lessons: {
				...brief.lessons,
				edits: [{ before: "Previous", after: "Private" }],
				visual_revision_notes: ["Private revision"],
			},
		},
		[],
		[],
		[],
		true,
	);
	await weeklyContent(
		intake,
		{
			...weeklyPlan,
			slots: [{ ...planned, format: "text", template: undefined }],
			exemplars: [{ platform: "linkedin", post: "Private exemplar" }],
		},
		{
			...cleanAdapters,
			doc: async ({ context }) => {
				assert.deepEqual(context.exemplars, []);
				assert.deepEqual(context.voice, []);
				assert.deepEqual(context.recent_edits, []);
				assert.deepEqual(context.visual_revision_notes, []);
				assert.deepEqual(context.brief.lessons.edits, []);
				return shortDraft;
			},
		},
	);
});

test("the recheck replaces a flagged draft that passes and cancels one that cannot, once even when runs overlap", async () => {
	const week = "2026-11-30";
	const account = id(8);
	const draftOf = (n: number, text: string) => ({
		id: id(n),
		social_account_id: account,
		platform: "facebook",
		format: "text",
		scheduled_at: `2026-12-0${n - 60}T17:00:00Z`,
		text: { version: 1, body: text },
		media: [],
		idea: { ...copy.idea, id: id(n + 10) },
	});
	const passing = draftOf(61, shortDraft.caption.text);
	const longText = `${copy.caption.text} Then decide with the full picture in front of you.`;
	const failing = draftOf(62, longText);
	const listed = [
		{
			id: passing.id,
			status: "drafted",
			approval_reasons: ["quality_warning"],
		},
		{
			id: failing.id,
			status: "drafted",
			approval_reasons: ["ai_detector_warning"],
		},
		{ id: id(63), status: "cancelled", approval_reasons: ["quality_warning"] },
		{ id: id(64), status: "scheduled", approval_reasons: [] },
	];
	const run = async (replaceStatus: 201 | 409) => {
		const reads: string[] = [];
		const settlements: ReturnType<typeof body>[] = [];
		const intake = intakeClient(env, async (input, request) => {
			const url = new URL(String(input));
			const replaced = url.pathname.match(
				/^\/intake\/posts\/([^/]+)\/replace$/,
			)?.[1];
			if (replaced) {
				settlements.push({ post_id: replaced, ...body(request) });
				return replaceStatus === 201
					? Response.json({ post_id: replaced, status: "cancelled" })
					: Response.json({ error: "not_flagged_draft" }, { status: 409 });
			}
			const detail = url.pathname.match(/^\/intake\/posts\/([^/]+)$/)?.[1];
			if (detail) {
				reads.push(detail);
				return Response.json(detail === passing.id ? passing : failing);
			}
			switch (url.pathname) {
				case "/intake/posts":
					assert.equal(request?.body, undefined, "recheck never adds a post");
					return Response.json({
						posts: url.searchParams.get("week") === week ? listed : [],
					});
				case "/intake/marketing-guidance":
					return guidance();
				case "/intake/marketing-week":
					return Response.json(brief);
				case "/intake/marketing-spikes":
					return Response.json({ spikes: [] });
				case "/intake/territory-signals":
					return Response.json({ signals: [] });
			}
			throw new Error(url.pathname);
		});
		const rewrites: string[] = [];
		const drafter = slotDrafter(
			{
				python: "python",
				model_directory: "example-model",
				chromium: "chromium",
				doc: { provider: "codex", binary: "codex" },
				external_signals: ["fixture-signals"],
				visual_critic: ["fixture-critic"],
				week: "auto",
				owner: "partner_a",
				slots: [
					{
						...planned,
						platform: "facebook",
						format: "text",
						template: undefined,
					},
				],
				knowledge: [],
			},
			() => ({
				...cleanAdapters,
				detect: async () => [{ start: 0, end: 90, tokens: 90, score: 0.9 }],
				doc: async ({ slot }) => {
					rewrites.push(slot.id);
					return { ...copy, caption: { text: longText, citations: [] } };
				},
			}),
		);
		const summary = await runRecheckPlan(
			intake,
			drafter,
			async () => {
				throw new Error("Text drafts download no media");
			},
			[week],
			instant,
		);
		return { summary, reads, settlements, rewrites };
	};

	const { summary, reads, settlements, rewrites } = await run(201);
	assert.deepEqual(summary, { replaced: 1, cancelled: 1, failed: [] });
	assert.deepEqual(reads, [passing.id, failing.id]);
	assert.deepEqual(rewrites, Array(5).fill(failing.id));
	const [replacement, cancellation] = settlements;
	assert.equal(replacement?.post_id, passing.id);
	const post = z.record(z.string(), z.unknown()).parse(replacement?.post);
	assert.equal(
		Object.hasOwn(post, "idea"),
		false,
		"the rewrite keeps its idea",
	);
	assert.notEqual(post.id, passing.id);
	assert.partialDeepStrictEqual(replacement?.post, {
		text: passing.text.body,
		approval_reasons: [],
		quality_checks: [
			{ result: "passed" },
			{ result: "passed" },
			{ result: "not_scored_short" },
		],
	});
	assert.notEqual(
		z.object({ id: z.string() }).parse(replacement?.post).id,
		passing.id,
	);
	assert.deepEqual(cancellation?.post_id, failing.id);
	assert.match(String(cancellation?.findings), /Combined text tokens/);

	const overlapping = await run(409);
	assert.deepEqual(overlapping.summary, {
		replaced: 1,
		cancelled: 1,
		failed: [],
	});
});

test("weekly drafting sends short canned copy back with an actionable cue", async () => {
	const { intake, submissions } = draftingIntake();
	let attempts = 0;
	await weeklyContent(
		intake,
		{
			...weeklyPlan,
			slots: [{ ...planned, format: "text", template: undefined }],
		},
		{
			...cleanAdapters,
			doc: async ({ previous }) => {
				attempts++;
				if (!previous)
					return {
						...shortDraft,
						caption: { text: "Unlock new opportunities.", citations: [] },
					};
				assert.match(
					previous.findings.join("\n"),
					/Unlock new opportunities.*concrete/i,
				);
				return shortDraft;
			},
		},
		instant,
	);
	assert.equal(attempts, 2);
	assert.deepEqual(submissions[0]?.approval_reasons, []);
});
