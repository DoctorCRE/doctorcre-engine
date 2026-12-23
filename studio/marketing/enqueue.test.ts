import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { intake as engineIntake } from "../../engine/post-intake.ts";
import { enqueueFile, enqueuePost } from "./enqueue.ts";
import { intakeClient } from "./intake.ts";
import { receipt, videoFrameFindings } from "./quality.ts";
import { slotDrafter } from "./runtime.ts";
import type { weeklyContent } from "./weekly.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const origin = "https://engine.example.invalid";
const env = {
	ENGINE_ORIGIN: origin,
	ENGINE_ACCESS_CLIENT_ID: "fixture-id",
	ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
};
const caption =
	"Find the renewal notice deadline in the lease before you compare a move. Ask the landlord for the new terms in writing.";

type Sent = { path: string; headers: Headers; body: Uint8Array | string };

const weekBrief = {
	posts: [],
	day_7: {},
	rotation: { locks: [] },
	cold: {},
	fuel: [],
	lessons: {
		revisions: [],
		edits: [],
		cancellations: [],
		recurring_detector_findings: [],
	},
	demand: { links: [] },
	stale_sources: [],
};
const engineReads: Record<string, unknown> = {
	"/intake/marketing-guidance": {
		hash: "f".repeat(64),
		shared: false,
		entries: [],
	},
	"/intake/marketing-week": weekBrief,
	"/intake/marketing-spikes": { spikes: [] },
	"/intake/territory-signals": { signals: [] },
	"/intake/posts": { posts: [] },
};

function engine(refusal?: string) {
	const sent: Sent[] = [];
	let documents = 0;
	const fetcher: typeof fetch = async (url, request) => {
		const path = String(url).replace(origin, "");
		if (!request?.method)
			return Response.json(engineReads[path.split("?")[0] ?? ""]);
		const body =
			typeof request.body === "string"
				? request.body
				: new Uint8Array(request.body as Uint8Array);
		sent.push({ path, headers: new Headers(request.headers), body });
		if (path.startsWith("/intake/media"))
			return Response.json(
				{ document_id: id(500 + ++documents), content_type: "image/jpeg" },
				{ status: 201 },
			);
		if (path.endsWith("/replace"))
			return Response.json({ post_id: id(1), status: "cancelled" });
		if (refusal) return Response.json({ error: refusal }, { status: 409 });
		const post = JSON.parse(String(body));
		return Response.json(
			{ id: post.id, status: "drafted", approval_mode: "explicit_required" },
			{ status: 201 },
		);
	};
	return { sent, intake: intakeClient(env, fetcher) };
}

type Adapters = Parameters<typeof weeklyContent>[2];

// The partner plan that drafts for the banked post's account, with local checks faked.
function drafter(overrides: Partial<Adapters> = {}) {
	return slotDrafter(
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
					id: id(90),
					social_account_id: id(2),
					scheduled_at: "2026-12-14T11:00:00-06:00",
					platform: "linkedin",
					format: "text",
				},
			],
			knowledge: [],
		},
		(): Adapters => ({
			signals: async () => [],
			doc: async () => assert.fail("a passing banked post needs no rewrite"),
			render: async (slot) => ({
				files: slot.media.map(({ file, content_type }) => ({
					name: basename(file),
					bytes: new Uint8Array(readFileSync(file)),
					contentType: content_type,
					origin: "local",
				})),
				slides: slot.media.map(() => ({
					clearance: 48,
					overflow: false,
					min_contrast: 6,
				})),
			}),
			detect: async () => [{ start: 0, end: 90, tokens: 90, score: 0.1 }],
			imageDetect: async () => assert.fail("local files skip Sightengine"),
			videoLayout: async () => [],
			critic: async () => ({ provider: "fixture-critic", findings: [] }),
			...overrides,
		}),
	);
}
const live = { drafter: drafter() };

// The Engine route validates the request before it needs its database.
async function engineAccepts({ path, headers, body }: Sent) {
	const response = await engineIntake.request(
		path.replace("/intake", ""),
		{ method: "POST", headers, body },
		{ POST_MEDIA: {} },
	);
	assert.deepEqual(
		[response.status, await response.json()],
		[503, { error: "database_unavailable" }],
		path,
	);
}

function bank() {
	const temp = mkdtempDisposableSync(join(tmpdir(), "marketing-enqueue-"));
	const file = (name: string, bytes: number) => {
		const path = join(temp.path, name);
		writeFileSync(path, new Uint8Array(bytes).fill(7));
		return path;
	};
	return { path: temp.path, file, [Symbol.dispose]: () => temp.remove() };
}

const spec = (updates: object = {}) => ({
	id: id(1),
	social_account_id: id(2),
	platform: "linkedin",
	format: "text",
	scheduled_at: "2026-12-14T11:00:00-06:00",
	text: caption,
	idea: {
		angle: "Renewal notice",
		hook: "The deadline comes first",
		pillar: "leases",
	},
	...updates,
});

test("Engine reads Studio findings as a list even for a single warning", async () => {
	const { sent, intake } = engine();
	await enqueuePost(intake, spec(), live);
	const [request] = sent;
	assert.ok(request);
	const post = JSON.parse(String(request.body));
	const check = receipt("writing_lint", 1, "studio/enqueue", ["Long setup"]);
	post.quality_checks[0] = check;
	await engineAccepts({ ...request, body: JSON.stringify(post) });
	post.quality_checks[0] = { ...check, findings: check.findings[0] };
	const refusal = await engineIntake.request(
		"/posts",
		{
			method: "POST",
			body: JSON.stringify(post),
		},
		{ POST_MEDIA: {} },
	);
	assert.equal(refusal.status, 400);
	assert.deepEqual(await refusal.json(), { error: "invalid_post" });
});

test("a dry run checks the bank entry and makes no requests", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const result = await enqueuePost(
		intake,
		spec({
			platform: "instagram",
			format: "photo_set",
			media_paths: [files.file("one.jpg", 10), files.file("two.JPEG", 15)],
		}),
		{ dryRun: true },
	);
	assert.deepEqual(sent, []);
	assert.deepEqual(result, {
		status: "dry_run",
		post_id: id(1),
		media_count: 2,
		bytes_total: 25,
		checks: [
			{
				check_kind: "writing_lint",
				attempt: 1,
				provider: "studio/enqueue",
				result: "passed",
				findings: [],
			},
			{
				check_kind: "compliance_firewall",
				attempt: 1,
				provider: "studio/enqueue",
				result: "passed",
				findings: [],
			},
		],
	});
});

test("writing tells are refused before any media upload", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const result = await enqueuePost(
		intake,
		spec({
			format: "photo",
			text: "In today's market, renewal notice deadlines matter — read the lease.",
			media_paths: [files.file("chart.png", 4)],
			voice: [{ banned_openers: ["In today's market"], banned_patterns: [] }],
		}),
	);
	assert.deepEqual(sent, []);
	assert.deepEqual(result, {
		status: "refused",
		findings: [
			"Caption: banned voice pattern —",
			"Caption: banned opener In today's market",
		],
	});
});

test("uncited figures and incomplete links are refused", async () => {
	const { sent, intake } = engine();
	const result = await enqueuePost(
		intake,
		spec({
			text: "Give 90 days of notice. Read more at http://example.invalid/lease",
		}),
	);
	assert.deepEqual(sent, []);
	assert.deepEqual(result, {
		status: "refused",
		findings: ["Caption: cite 90", "Use a complete HTTPS link"],
	});
	assert.equal(
		(
			await enqueuePost(
				intake,
				spec({
					text: "Give 90 days of notice before the renewal date.",
					citations: [{ number: "90", source: "Example lease" }],
				}),
				{ dryRun: true },
			)
		).status,
		"dry_run",
	);
});

test("a personal X post is refused for a brand term or more than 280 characters", async () => {
	const { sent, intake } = engine();
	const x = (text: string) =>
		enqueuePost(
			intake,
			spec({ platform: "x", text, brand_terms: ["Example Brokerage"] }),
		);
	assert.deepEqual(
		await x(
			"Check the renewal notice deadline before touring. example brokerage reads it first.",
		),
		{
			status: "refused",
			findings: ["Brand firewall: company_term:Example Brokerage"],
		},
	);
	assert.deepEqual(
		await x(
			`Check the renewal notice deadline. ${"Read it twice. ".repeat(20)}`,
		),
		{
			status: "refused",
			findings: [
				"X caption exceeds 280 characters",
				"Platform rule: text too long",
			],
		},
	);
	assert.deepEqual(sent, []);
});

test("media must exist and fit the platform and format", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const refused = async (updates: object) => {
		const result = await enqueuePost(intake, spec(updates));
		assert.equal(result.status, "refused");
		return "findings" in result ? result.findings : [];
	};
	assert.deepEqual(
		await refused({
			platform: "instagram",
			format: "photo",
			media_paths: [files.file("tour.png", 3)],
		}),
		["tour.png: Instagram photos must be JPEG"],
	);
	assert.deepEqual(
		await refused({
			format: "photo_set",
			media_paths: [files.file("only.jpg", 3)],
		}),
		["Platform rule: too few images", "A photo set needs at least two images"],
	);
	assert.deepEqual(
		await refused({
			format: "video",
			media_paths: [files.file("clip.mov", 3)],
		}),
		["clip.mov: use a .jpg, .jpeg, .png, .pdf or .mp4 file"],
	);
	assert.deepEqual(
		await refused({
			format: "document",
			media_paths: [files.file("empty.pdf", 0), join(files.path, "gone.pdf")],
		}),
		[
			"A document post needs exactly one file",
			"empty.pdf: file is empty",
			"gone.pdf: file not found",
		],
	);
	assert.deepEqual(
		await refused({
			platform: "x",
			format: "document",
			text: "Read the renewal notice deadline before touring.",
			media_paths: [files.file("brief.pdf", 3)],
		}),
		["x does not offer document posts"],
	);
	assert.deepEqual(await refused({ format: "text", text: " " }), [
		"text: Invalid string: must match pattern /\\S/",
	]);
	assert.deepEqual(sent, []);
});

test("a live enqueue earns every check, uploads each file with a stable key and submits no quality reason", async () => {
	using files = bank();
	const cases = [
		{
			platform: "linkedin",
			format: "document",
			media_paths: [files.file("brief.pdf", 12)],
			types: ["application/pdf"],
			reasons: [],
		},
		{
			platform: "instagram",
			format: "photo_set",
			media_paths: [files.file("a.jpg", 5), files.file("b.jpeg", 6)],
			types: ["image/jpeg", "image/jpeg"],
			reasons: [],
		},
		{
			platform: "facebook",
			format: "video",
			text: "Find the renewal notice deadline first. Then ask for new terms in writing.",
			media_paths: [files.file("walkthrough.mp4", 12)],
			types: ["video/mp4"],
			reasons: ["video"],
		},
	];
	for (const { types, reasons, ...updates } of cases) {
		const runs = [];
		for (let run = 0; run < 2; run += 1) {
			const { sent, intake } = engine();
			const input = spec({
				...updates,
				id: undefined,
				idea: {
					angle: "Renewal notice",
					hook: "The deadline comes first",
					pillar: "leases",
					scope: [{ practice_type: "dental" }],
				},
			});
			const result = await enqueuePost(intake, input, {
				videoLayout: async () => [],
				...live,
			});
			assert.equal(result.status, "enqueued");
			for (const request of sent) await engineAccepts(request);
			runs.push(sent);
		}
		const [first, second] = runs;
		assert.ok(first && second);
		const uploads = first.slice(0, -1);
		assert.deepEqual(
			uploads.map(({ path, headers }) => [
				path,
				headers.get("Content-Type"),
				headers.get("Content-Length"),
			]),
			updates.media_paths.map((path, index) => {
				const name = path.split("/").at(-1) ?? "";
				return [
					`/intake/media?name=${name}`,
					types[index],
					String(uploads[index]?.body.length),
				];
			}),
		);
		const keys = uploads.map(({ headers }) => headers.get("Idempotency-Key"));
		assert.equal(new Set(keys).size, keys.length);
		assert.deepEqual(
			second.slice(0, -1).map(({ headers }) => headers.get("Idempotency-Key")),
			keys,
		);
		const post = JSON.parse(String(first.at(-1)?.body));
		assert.equal(first.at(-1)?.path, "/intake/posts");
		assert.deepEqual(post, {
			...JSON.parse(String(second.at(-1)?.body)),
			media: uploads.map((_, index) => id(501 + index)),
		});
		assert.deepEqual(post.approval_reasons, reasons);
		assert.deepEqual(
			post.quality_checks.map(
				({ check_kind, result }: Record<string, string>) => [
					check_kind,
					result,
				],
			),
			[
				["writing_lint", "passed"],
				["compliance_firewall", "passed"],
				["ai_writing_detector", "not_scored_short"],
				["visual_layout", "passed"],
				["visual_critic", "passed"],
			],
		);
		assert.equal(post.idea.scope[0].practice_type, "dental");
		assert.equal(post.idea.is_exploration, true);
		assert.notEqual(post.idea.id, post.id);
	}
});

test("enqueue refuses a reel with a blank first frame and a covered closing card", async () => {
	using files = bank();
	const { intake, sent } = engine();
	const path = files.file("reel.mp4", 12);
	const width = 180;
	const height = 320;
	const blank = new Uint8Array(width * height);
	const covered = new Uint8Array(width * height);
	for (let y = 100; y < 120; y++)
		for (let x = 156; x < 174; x++) covered[y * width + x] = 255;
	assert.deepEqual(
		await enqueuePost(
			intake,
			spec({ platform: "instagram", format: "video", media_paths: [path] }),
			{
				videoLayout: async () => [
					...videoFrameFindings("Opening", blank, width, height),
					...videoFrameFindings("Closing", covered, width, height),
				],
			},
		),
		{
			status: "refused",
			findings: [
				"Opening frame is blank. Show the hook at 0 seconds.",
				"Closing frame has bright content in the right safe-zone margin",
			],
		},
	);
	assert.deepEqual(sent, []);
});

test("an idea outside the lineage rule is refused before any media upload", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const idea = {
		angle: "Renewal notice",
		hook: "Deadline first",
		pillar: "leases",
	};
	const ideaSpec = (updates: object) =>
		spec({
			format: "photo",
			media_paths: [files.file("chart.png", 4)],
			idea: { ...idea, ...updates },
		});
	for (const updates of [
		{ is_exploration: false },
		{ builds_on_idea_id: id(9) },
		{ builds_on_idea_id: id(9), what_changed: " " },
		{ id: id(9), builds_on_idea_id: id(9), what_changed: "New hook" },
	])
		assert.deepEqual(await enqueuePost(intake, ideaSpec(updates)), {
			status: "refused",
			findings: [
				"idea: An idea is an exploration or names another parent idea and what changed",
			],
		});
	assert.equal(sent.length, 0);
	await enqueuePost(
		intake,
		ideaSpec({ builds_on_idea_id: id(9), what_changed: "New hook" }),
		live,
	);
	const post = JSON.parse(String(sent.at(-1)?.body));
	assert.equal(post.idea.is_exploration, false);
	for (const request of sent) await engineAccepts(request);
});

test("the spec file resolves media beside it and refuses the batch before any upload", async () => {
	using files = bank();
	files.file("one.jpg", 4);
	files.file("two.jpg", 4);
	const path = join(files.path, "bank.json");
	const photo = spec({ format: "photo", media_paths: ["one.jpg"] });
	writeFileSync(
		path,
		JSON.stringify([photo, { ...photo, id: id(3), media_paths: ["two.jpg"] }]),
	);
	const { sent, intake } = engine();
	assert.deepEqual(
		(
			await enqueueFile(path, { dryRun: false, intake: () => intake, ...live })
		).map(({ status }) => status),
		["enqueued", "enqueued"],
	);
	assert.deepEqual(
		sent.map(({ path: sentPath }) => sentPath),
		[
			"/intake/media?name=one.jpg",
			"/intake/posts",
			"/intake/media?name=two.jpg",
			"/intake/posts",
		],
	);

	writeFileSync(
		path,
		JSON.stringify([photo, { ...photo, media_paths: ["missing.jpg"] }]),
	);
	const unused = () => assert.fail("a refused batch makes no requests");
	assert.deepEqual(
		(await enqueueFile(path, { dryRun: false, intake: unused })).map(
			({ status }) => status,
		),
		["dry_run", "refused"],
	);
});

test("an Engine refusal is reported per post", async () => {
	using files = bank();
	const path = join(files.path, "bank.json");
	writeFileSync(path, JSON.stringify(spec()));
	const { intake } = engine("post_exists");
	assert.deepEqual(
		await enqueueFile(path, { dryRun: false, intake: () => intake, ...live }),
		[{ status: "failed", error: "/intake/posts returned 409 post_exists" }],
	);
});

test("a banked post carries the guidance hash it was written against", async () => {
	const { sent, intake } = engine();
	const guidance_hash = "a".repeat(64);
	assert.equal(
		(await enqueuePost(intake, spec({ guidance_hash }), live)).status,
		"enqueued",
	);
	const [request] = sent;
	assert.ok(request);
	assert.equal(JSON.parse(String(request.body)).guidance_hash, guidance_hash);
	await engineAccepts(request);
});

test("structural AI writing patterns are refused at enqueue time without manual voice rules", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const photo = files.file("chart.png", 4);
	for (const [text, expected] of [
		[
			"It's not just a lease, it's a growth plan for your practice.",
			"Caption: AI writing pattern (contrast-reframe template)",
		],
		[
			"No fluff. No jargon. Just clear lease terms.",
			"Caption: AI writing pattern (slogan fragment triplet)",
		],
		[
			"Here's why: landlords rarely extend missed notice deadlines.",
			"Caption: AI writing pattern (teaser transition)",
		],
		[
			"Let's dive into renewal notice deadlines before you tour.",
			"Caption: AI writing pattern (generic AI opener)",
		],
		[
			"At the end of the day, location drives patient retention.",
			"Caption: AI writing pattern (filler signpost or chatbot ending)",
		],
		[
			"Before renewing:\n✅ Check the notice deadline\n✅ Audit CAM caps",
			"Caption: AI writing pattern (emoji-prefixed bullet line)",
		],
		[
			"A cutting-edge clinic buildout needs a seamless handover.",
			"Caption: AI-slop token (cutting-edge)",
		],
	] as const) {
		const result = await enqueuePost(
			intake,
			spec({ format: "photo", text, media_paths: [photo] }),
		);
		assert.equal(result.status, "refused", text);
		const finding =
			"findings" in result
				? result.findings.find((entry) => entry.startsWith(`${expected}. `))
				: undefined;
		assert.ok(finding, `Expected ${expected} for ${JSON.stringify(text)}`);
		assert.match(finding.slice(expected.length), /^\. “[^”]+” \p{L}/u);
	}
	assert.deepEqual(sent, []);
});

test("plainspoken healthcare CRE copy with domain terms and trailing emoji passes enqueue lint", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const photo = files.file("clinic.jpg", 8);
	for (const updates of [
		{
			platform: "linkedin",
			format: "text",
			text: "Tenant leverage starts early in a tight retail landscape. Ask for a robust HVAC inspection to navigate buildout risk. The lease covers not just base rent, but operating expenses.",
		},
		{
			platform: "facebook",
			format: "photo",
			media_paths: [photo],
			text: "Did the landlord share the CAM reconciliation? Check the renewal window before touring. 😊",
		},
		{
			platform: "instagram",
			format: "photo",
			media_paths: [photo],
			text: "Not only does the renewal window close early, it also sets your escalation. Happy to compare terms anytime! 🙌",
		},
	]) {
		const result = await enqueuePost(intake, spec(updates), { dryRun: true });
		assert.equal(result.status, "dry_run", updates.platform);
		assert.deepEqual(
			result.checks.find(({ check_kind }) => check_kind === "writing_lint"),
			{
				check_kind: "writing_lint",
				attempt: 1,
				provider: "studio/enqueue",
				result: "passed",
				findings: [],
			},
		);
	}
	assert.deepEqual(sent, []);
});

const machineCaption = `${caption} Then weigh the renewal against a move with the full cost of each option laid out side by side before you sign anything.`;
const scoreByLength: Adapters["detect"] = async (text) => [
	{ start: 0, end: 90, tokens: 90, score: text.length > 200 ? 0.9 : 0.1 },
];

test("a banked post the detector flags is rewritten, earns passing receipts and drops its old guidance hash", async () => {
	const { sent, intake } = engine();
	const rewrites: unknown[] = [];
	const result = await enqueuePost(
		intake,
		spec({ text: machineCaption, guidance_hash: "a".repeat(64) }),
		{
			drafter: drafter({
				detect: scoreByLength,
				doc: async ({ previous }) => {
					assert.ok(previous);
					rewrites.push(previous.findings);
					return {
						...previous.draft,
						caption: { text: caption, citations: [] },
					};
				},
			}),
		},
	);
	assert.deepEqual(result, { status: "enqueued", post_id: id(1) });
	assert.deepEqual(rewrites, [["Combined text tokens 1–90"]]);
	assert.deepEqual(
		sent.map(({ path }) => path),
		["/intake/posts"],
	);
	const post = JSON.parse(String(sent[0]?.body));
	assert.equal(post.text, caption);
	assert.deepEqual(post.approval_reasons, []);
	assert.equal(post.guidance_hash, "f".repeat(64));
	assert.deepEqual(
		post.quality_checks.map(
			({ check_kind, attempt, result }: Record<string, string>) => [
				check_kind,
				attempt,
				result,
			],
		),
		[
			["writing_lint", 1, "passed"],
			["compliance_firewall", 1, "passed"],
			["ai_writing_detector", 1, "flagged"],
			["writing_lint", 2, "passed"],
			["compliance_firewall", 2, "passed"],
			["ai_writing_detector", 2, "not_scored_short"],
		],
	);
	for (const request of sent) await engineAccepts(request);
});

test("a banked post that cannot pass in two ideas is not queued, and its slot stays cancelled with the findings", async () => {
	const { sent, intake } = engine();
	let rewrites = 0;
	const result = await enqueuePost(intake, spec({ text: machineCaption }), {
		drafter: drafter({
			detect: scoreByLength,
			doc: async () => {
				rewrites += 1;
				return {
					idea: {
						id: id(70),
						angle: "Renewal math",
						hook: "Price both paths",
						pillar: "leases",
						is_exploration: true,
						scope: [],
						sources: [],
					},
					caption: { text: machineCaption, citations: [] },
					slides: [],
					links: [],
				};
			},
		}),
	});
	assert.equal(rewrites, 5);
	assert.deepEqual(result, {
		status: "skipped",
		post_id: id(1),
		findings: ["Combined text tokens 1–90"],
	});
	assert.deepEqual(
		sent.map(({ path }) => path),
		["/intake/posts", `/intake/posts/${id(1)}/replace`],
	);
	const [record, settlement] = sent.map(({ body }) => JSON.parse(String(body)));
	assert.deepEqual(record.approval_reasons, ["ai_detector_warning"]);
	assert.notEqual(record.idea.id, id(70));
	assert.deepEqual(settlement.findings, ["Combined text tokens 1–90"]);
	for (const request of sent) await engineAccepts(request);
});

// Stands in for render.py, the detector, the critic and Doc, so slotDrafter runs its real adapters.
function runtimeDrafter(folder: string) {
	const runner = join(folder, "fixture-command");
	writeFileSync(
		runner,
		`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = path.basename(process.argv[2] ?? "");
const log = (name) => fs.appendFileSync(path.join(${JSON.stringify(folder)}, name), "x");
const count = (name) => { try { return fs.readFileSync(path.join(${JSON.stringify(folder)}, name), "utf8").length; } catch { return 0; } };
if (mode === "signals") console.log("[]");
else if (mode === "critic") console.log(JSON.stringify({ provider: "fixture-critic", findings: [] }));
else if (mode === "desklib.py") console.log(JSON.stringify([{ start: 0, end: 90, tokens: 90, score: 0.1 }]));
else if (mode === "render.py" && input.asset) {
	const overflow = path.basename(input.asset).startsWith("flagged");
	console.log(JSON.stringify({ clearance: 25, overflow, min_contrast: 21 }));
} else if (mode === "render.py") {
	const clearance = count("renders") ? 40 : 28;
	log("renders");
	fs.writeFileSync(path.join(input.output, "slide-001.jpg"), "rendered");
	console.log(JSON.stringify([{ clearance, overflow: false, min_contrast: 8 }]));
} else {
	log("rewrites");
	const base = input.previous?.draft ?? {
		idea: { id: ${JSON.stringify(id(71))}, angle: "Renewal math", hook: "Price both paths", pillar: "leases", is_exploration: true, scope: [], sources: [] },
		caption: { text: ${JSON.stringify(caption)}, citations: [] },
		slides: [],
		links: [],
	};
	const draft = input.slot.format === "document" ? base : {
		...base,
		slides: [],
		visual: {
			kind: "lease_redline",
			eyebrow: "Lease review",
			headline: "Check the assignment clause",
			source: "Source: example lease form",
			citations: [],
			clause_title: "Consent to assignment",
			trap_wording: "Consent rests solely with the landlord.",
			revised_wording: "Consent may be withheld only on reasonable grounds.",
			impact: "A future buyer may need landlord consent.",
		},
	};
	console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(draft) }));
}
`,
		{ mode: 0o700 },
	);
	return slotDrafter({
		python: runner,
		model_directory: "example-model",
		chromium: "fixture-browser",
		doc: { provider: "claude", binary: runner },
		external_signals: [runner, "signals"],
		visual_critic: [runner, "critic"],
		week: "auto",
		owner: "partner_a",
		slots: [
			{
				id: id(90),
				social_account_id: id(2),
				scheduled_at: "2026-12-14T11:00:00-06:00",
				platform: "linkedin",
				format: "text",
			},
		],
		knowledge: [],
	});
}

const visualLayout = (sent: Sent[]) =>
	JSON.parse(String(sent.at(-1)?.body))
		.quality_checks.filter(
			({ check_kind }: { check_kind: string }) =>
				check_kind === "visual_layout",
		)
		.map(({ result, findings }: { result: string; findings: string[] }) => [
			result,
			findings,
		]);

test("a banked PDF document passes its layout check when it is a PDF file", async () => {
	using files = bank();
	const pdf = join(files.path, "brief.pdf");
	writeFileSync(pdf, "%PDF-1.7\n%Example brief\n");
	const drafter = runtimeDrafter(files.path);
	const { sent, intake } = engine();
	const result = await enqueuePost(
		intake,
		spec({ format: "document", media_paths: [pdf] }),
		{ drafter },
	);
	assert.deepEqual(result, { status: "enqueued", post_id: id(1) });
	assert.deepEqual(visualLayout(sent), [["passed", []]]);

	writeFileSync(pdf, "Example brief\n");
	assert.deepEqual(
		await enqueuePost(
			engine().intake,
			spec({ format: "document", media_paths: [pdf] }),
			{ drafter },
		),
		{
			status: "skipped",
			post_id: id(1),
			findings: ["Slide 1: overflow or clipping"],
		},
	);
});

test("a visual rewrite of a banked photo replaces the photo and meets the generated safe zone", async () => {
	using files = bank();
	const { sent, intake } = engine();
	const result = await enqueuePost(
		intake,
		spec({
			format: "photo",
			media_paths: [files.file("flagged.jpg", 8)],
		}),
		{ drafter: runtimeDrafter(files.path) },
	);
	assert.deepEqual(result, { status: "enqueued", post_id: id(1) });
	assert.equal(readFileSync(join(files.path, "rewrites"), "utf8").length, 2);
	const uploads = sent.filter(({ path }) => path.startsWith("/intake/media"));
	assert.deepEqual(
		uploads.map(({ body }) => Buffer.from(body).toString()),
		["rendered"],
	);
	assert.equal(JSON.parse(String(sent.at(-1)?.body)).media.length, 1);
	assert.deepEqual(visualLayout(sent), [
		["flagged", ["Slide 1: overflow or clipping"]],
		["flagged", ["Slide 1: less than 32 px safe-zone clearance"]],
		["passed", []],
	]);
});
