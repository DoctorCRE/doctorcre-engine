import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { intakeClient } from "./intake.ts";
import {
	collectOpenRevisions,
	runVisualRevisions,
	visualProposal,
} from "./revisions.ts";
import { runRevisionsPlan } from "./runtime.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const weeks = ["2026-10-26", "2026-11-02", "2026-11-09"];
const scheduled_at = "2026-11-01T12:00:00.000002+00:00";
const annotations = [
	{ kind: "pin", id: "pin", x: 0, y: 0.75, comment: "Move this label up." },
	{
		kind: "box",
		id: "box",
		x: 0.125,
		y: 0.25,
		width: 0.25,
		height: 0.125,
		comment: "Give this more space.",
	},
	{
		kind: "path",
		id: "path",
		points: [
			{ x: 0.125, y: 0.375 },
			{ x: 0.75, y: 1 },
		],
		comment: "Simplify this area.",
	},
];
const revision = (n: number, position = 1) => ({
	id: id(100 + n),
	position,
	document_id: id(200 + n),
	note: "Lead with the renewal deadline.",
	annotations,
	requested_at: "2026-10-27T17:00:00.123456+00:00",
});
const post = (n: number, updates: object = {}) => ({
	id: id(n),
	social_account_id: id(90),
	platform: "linkedin",
	format: "photo",
	status: "drafted",
	scheduled_at,
	text: { version: 2, body: "Compare the notice periods in the lease." },
	media: [
		{
			position: 1,
			document_id: revision(n).document_id,
			content_type: "image/jpeg",
		},
	],
	visual_revisions: [revision(n)],
	reason: null,
	platform_post_id: null,
	approval_mode: "explicit_required",
	approval_reasons: ["quality_warning"],
	external_publisher: null,
	idea_id: null,
	published_at: null,
	paused_at: null,
	...updates,
});
const visual = visualProposal.parse({
	visual: {
		kind: "chart",
		eyebrow: "Lease renewal",
		headline: "Notice before renewal",
		subtitle: "Count backward from the renewal date",
		source: "Example lease",
		bars: [{ label: "Notice window", value: 90 }],
		takeaway: "Put the notice date on your calendar.",
	},
});
const jpeg = {
	bytes: new Uint8Array([255, 216, 255, 217]),
	name: "redrawn slide.jpg",
	contentType: "image/jpeg",
} satisfies Awaited<
	ReturnType<Parameters<typeof runVisualRevisions>[2]["renderVisual"]>
>["file"];
const clean = { clearance: 25, overflow: false, min_contrast: 4.5 };

function engine(
	byWeek: Record<string, ReturnType<typeof post>[]>,
	refusals: Record<string, [number, string]> = {},
) {
	const queried: string[] = [];
	const uploads: { name: string | null; body: unknown }[] = [];
	const attachments: {
		post_id: string;
		position: number;
		document_id: string;
	}[] = [];
	const intake = intakeClient(
		{
			ENGINE_ORIGIN: "https://example.invalid",
			ENGINE_ACCESS_CLIENT_ID: "fixture-id",
			ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
		},
		async (input, request) => {
			const url = new URL(String(input));
			if (url.pathname === "/intake/posts") {
				assert.equal(request?.method ?? "GET", "GET");
				const week = url.searchParams.get("week");
				assert.ok(week);
				queried.push(week);
				return Response.json({ posts: byWeek[week] ?? [] });
			}
			assert.equal(request?.method, "POST");
			if (url.pathname === "/intake/media") {
				const headers = new Headers(request.headers);
				assert.equal(headers.get("Content-Type"), "image/jpeg");
				assert.ok(request.body instanceof Uint8Array);
				assert.equal(
					headers.get("Content-Length"),
					String(request.body.byteLength),
				);
				uploads.push({
					name: url.searchParams.get("name"),
					body: request.body,
				});
				return Response.json(
					{ document_id: id(400 + uploads.length), content_type: "image/jpeg" },
					{ status: 201 },
				);
			}
			const postId = /^\/intake\/posts\/([^/]+)\/media$/.exec(
				url.pathname,
			)?.[1];
			assert.ok(postId, `Unexpected intake call ${url.pathname}`);
			assert.equal(
				new Headers(request.headers).get("Content-Type"),
				"application/json",
			);
			assert.equal(typeof request.body, "string");
			const body = JSON.parse(String(request.body));
			assert.deepEqual(Object.keys(body).sort(), ["document_id", "position"]);
			attachments.push({ post_id: postId, ...body });
			const refusal = refusals[postId];
			if (refusal)
				return Response.json({ error: refusal[1] }, { status: refusal[0] });
			return Response.json({
				...post(1),
				id: postId,
				media: [{ ...body, content_type: "image/jpeg" }],
				visual_revisions: [],
			});
		},
	);
	return { intake, queried, uploads, attachments };
}

test("collects drafted requests once in publication time, post ID, and slide order", async () => {
	const { intake, queried } = engine({
		"2026-10-26": [
			post(3, {
				format: "photo_set",
				visual_revisions: [revision(13, 3), revision(3)],
			}),
			post(7, { status: "scheduled" }),
			post(8, { visual_revisions: [], text: null }),
			post(2),
		],
		"2026-11-02": [
			post(9, { scheduled_at: "2026-11-01T07:00:00.000001-05:00" }),
			post(3),
		],
	});
	const tasks = await collectOpenRevisions(
		intake,
		[...weeks].reverse().concat("2026-11-02"),
	);
	assert.deepEqual(queried, weeks);
	assert.deepEqual(
		tasks.map(({ post, revision }) => [post.id, revision.position]),
		[
			[id(9), 1],
			[id(2), 1],
			[id(3), 1],
			[id(3), 3],
		],
	);
	await assert.rejects(
		collectOpenRevisions(intake, ["2026-11-03"]),
		/Expected a Monday/,
	);
	assert.deepEqual(queried, weeks);
});

test("rejects malformed normalized annotations at the intake boundary", async () => {
	const invalid = {
		...revision(1),
		annotations: [{ ...annotations[0], x: 1.1 }],
	};
	const { intake } = engine({
		"2026-10-26": [post(1, { visual_revisions: [invalid] })],
	});
	await assert.rejects(collectOpenRevisions(intake, weeks), /visual_revisions/);
});

test("passes measured prepared JPEGs through the critic and attaches just the requested slide", async () => {
	const { intake, uploads, attachments } = engine({
		"2026-10-26": [
			post(2, {
				format: "photo_set",
				media: [
					{
						position: 2,
						document_id: revision(2, 2).document_id,
						content_type: "image/jpeg",
					},
				],
				visual_revisions: [revision(2, 2)],
			}),
		],
	});
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			async revise(input) {
				assert.deepEqual(input.revision, revision(2, 2));
				assert.equal(input.brandMarkAvailable, false);
				return jpeg;
			},
			async renderVisual() {
				assert.fail("A prepared JPEG was rendered as an editorial spec");
			},
			async measurePrepared(file) {
				assert.deepEqual(file, jpeg);
				return clean;
			},
			async critic(file) {
				assert.deepEqual(file, jpeg);
				assert.equal(uploads.length, 0);
				return { provider: "fixture", findings: [] };
			},
		},
	);
	assert.deepEqual(result, { processed: 1, replaced: 1, failed: [] });
	assert.deepEqual(uploads, [{ name: jpeg.name, body: jpeg.bytes }]);
	assert.deepEqual(attachments, [
		{ post_id: id(2), position: 2, document_id: id(401) },
	]);
});

test("combines layout and critic findings for the next attempt and uploads only the clean redraw", async () => {
	const { intake, uploads, attachments } = engine({ "2026-10-26": [post(1)] });
	let attempt = 0;
	const criticism = "Place the renewal deadline above the bars.";
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			async revise({ previous, revision: requested }) {
				attempt += 1;
				assert.deepEqual(requested, revision(1));
				assert.deepEqual(
					previous,
					attempt === 1
						? undefined
						: {
								proposal: visual,
								findings: [
									"Slide 1: overflow or clipping",
									"Slide 1: less than 25 px safe-zone clearance",
									"Slide 1: text contrast below 4.5:1",
									criticism,
								],
							},
				);
				return visual;
			},
			async renderVisual() {
				return {
					file: jpeg,
					slides: [
						attempt === 1
							? { clearance: 24, overflow: true, min_contrast: 4.49 }
							: clean,
					],
				};
			},
			async critic() {
				assert.equal(uploads.length, 0);
				return {
					provider: "fixture",
					findings: attempt === 1 ? [criticism] : [],
				};
			},
		},
	);
	assert.equal(attempt, 2);
	assert.deepEqual(result, { processed: 1, replaced: 1, failed: [] });
	assert.equal(uploads.length, 1);
	assert.deepEqual(attachments, [
		{ post_id: id(1), position: 1, document_id: id(401) },
	]);
});

test("a clean critic cannot clear a prepared JPEG without measured geometry", async () => {
	const { intake, uploads, attachments } = engine({ "2026-10-26": [post(1)] });
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			async revise() {
				return jpeg;
			},
			async renderVisual() {
				assert.fail("A prepared JPEG was rendered as an editorial spec");
			},
			async critic() {
				return { provider: "fixture", findings: [] };
			},
		},
	);
	assert.deepEqual(result, {
		processed: 1,
		replaced: 0,
		failed: [
			{
				post_id: id(1),
				revision_id: revision(1).id,
				position: 1,
				stage: "quality",
				attempts: 3,
				findings: ["The replacement needs one slide geometry measurement"],
			},
		],
	});
	assert.deepEqual(uploads, []);
	assert.deepEqual(attachments, []);
});

test("isolates QA failures, adapter errors, and Engine refusals while completing later requests", async () => {
	const { intake, uploads, attachments } = engine(
		{ "2026-10-26": [post(1), post(2), post(3), post(4), post(5)] },
		{ [id(2)]: [422, "same_media"], [id(3)]: [409, "not_drafted"] },
	);
	const seen: string[] = [];
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			async revise({ post, previous }) {
				if (seen.includes(post.id)) {
					assert.equal(post.id, id(1));
					assert.deepEqual(previous?.findings, ["Still too crowded."]);
				}
				seen.push(post.id);
				if (post.id === id(4)) throw new Error("Doc Link unavailable");
				return visual;
			},
			async renderVisual(post) {
				return { file: { ...jpeg, name: `${post.id}.jpg` }, slides: [clean] };
			},
			async critic(file) {
				return {
					provider: "fixture",
					findings: file.name === `${id(1)}.jpg` ? ["Still too crowded."] : [],
				};
			},
		},
	);
	assert.deepEqual(seen, [id(1), id(1), id(1), id(2), id(3), id(4), id(5)]);
	assert.deepEqual(
		uploads.map(({ name }) => name),
		[2, 3, 5].map((n) => `${id(n)}.jpg`),
	);
	assert.deepEqual(
		attachments.map(({ post_id, document_id }) => [post_id, document_id]),
		[
			[id(2), id(401)],
			[id(3), id(402)],
			[id(5), id(403)],
		],
	);
	assert.deepEqual(result, {
		processed: 5,
		replaced: 1,
		failed: [
			{
				post_id: id(1),
				revision_id: revision(1).id,
				position: 1,
				stage: "quality",
				attempts: 3,
				findings: ["Still too crowded."],
			},
			{
				post_id: id(2),
				revision_id: revision(2).id,
				position: 1,
				stage: "attach",
				attempts: 1,
				findings: [`/intake/posts/${id(2)}/media returned 422 same_media`],
			},
			{
				post_id: id(3),
				revision_id: revision(3).id,
				position: 1,
				stage: "attach",
				attempts: 1,
				findings: [`/intake/posts/${id(3)}/media returned 409 not_drafted`],
			},
			{
				post_id: id(4),
				revision_id: revision(4).id,
				position: 1,
				stage: "quality",
				attempts: 1,
				findings: ["Doc Link unavailable"],
			},
		],
	});
});

test("the runtime queries three Central Mondays and redraws the selected slide with platform branding", async () => {
	using temp = mkdtempDisposableSync(
		join(tmpdir(), "marketing-revisions-test-"),
	);
	const runner = join(temp.path, "fixture-command");
	const mark = join(temp.path, "mark.svg");
	const capture = join(temp.path, "capture.jsonl");
	const platforms = ["linkedin", "instagram", "facebook", "x"];
	const posts = platforms.map((platform, index) =>
		post(index + 1, { platform }),
	);
	posts[0] = post(1, {
		format: "photo_set",
		media: [1, 2].map((position) => ({
			position,
			document_id: id(200 + position),
			content_type: "image/jpeg",
		})),
		visual_revisions: [revision(2, 2)],
	});
	const carousel = {
		visual: {
			kind: "carousel",
			slides: [
				{
					tag: "Renewal",
					headline: "Unselected slide",
					body: "Keep this slide intact.",
				},
				{
					tag: "Renewal",
					headline: "Selected slide",
					body: "Check the notice period.",
				},
			],
		},
		slide_index: 1,
	};
	const { intake, queried, attachments } = engine({ "2026-10-26": posts });
	writeFileSync(
		mark,
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
	);
	writeFileSync(
		runner,
		`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = process.argv.slice(2).includes("--system-prompt") ? "doc" : path.basename(process.argv[2]);
const record = (details) => fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify({ mode, ...details }) + "\\n");
const answer = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (mode === "doc") {
	record({ data, prompt: process.argv[process.argv.indexOf("--system-prompt") + 1] });
	const result = data.format === "photo_set" ? ${JSON.stringify(carousel)} : ${JSON.stringify(visual)};
	answer({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(result) });
} else if (mode === "render.py") {
	record({ data });
	fs.writeFileSync(path.join(data.output, "slide-001.jpg"), Buffer.from(${JSON.stringify([...jpeg.bytes])}));
	answer([${JSON.stringify(clean)}]);
} else if (mode === "critic") {
	record({ files: data.files.map((file) => ({ contentType: file.content_type, bytes: [...fs.readFileSync(file.path)] })) });
	answer({ provider: "fixture", findings: [] });
} else {
	process.exit(1);
}
`,
		{ mode: 0o700 },
	);
	const result = await runRevisionsPlan(
		intake,
		{
			python: runner,
			chromium: "fixture-browser",
			doc: { provider: "claude", binary: runner },
			visual_critic: [runner, "critic"],
			brand_mark: mark,
			brand_terms: ["Example Brokerage"],
		},
		undefined,
		new Date("2026-11-02T05:30:00Z"),
	);
	assert.deepEqual(queried, weeks);
	assert.deepEqual(result, { processed: 4, replaced: 4, failed: [] });
	assert.deepEqual(
		attachments.map(({ position, document_id }) => [position, document_id]),
		[
			[2, id(401)],
			[1, id(402)],
			[1, id(403)],
			[1, id(404)],
		],
	);
	const calls = readFileSync(capture, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		calls.map(({ mode }) => mode),
		platforms.flatMap(() => ["doc", "render.py", "critic"]),
	);
	for (const [index, platform] of platforms.entries()) {
		const [doc, render, critic] = calls.slice(index * 3, index * 3 + 3);
		assert.equal(doc.data.platform, platform);
		assert.equal(doc.data.caption, post(1).text.body);
		assert.equal(doc.data.position, index === 0 ? 2 : 1);
		assert.equal(doc.data.note, revision(1).note);
		assert.deepEqual(doc.data.annotations, annotations);
		assert.equal(doc.data.brand_mark_available, platform !== "x");
		assert.deepEqual(
			doc.data.brand_terms,
			platform === "x" ? ["Example Brokerage"] : [],
		);
		assert.match(doc.prompt, /normalized from the top left/);
		assert.deepEqual(
			[render.data.width, render.data.height, render.data.format],
			[1080, 1350, "photo"],
		);
		assert.equal(
			render.data.html.includes('<img src="data:image/svg+xml;base64,'),
			platform !== "x",
		);
		assert.equal(render.data.html.match(/data-marketing-slide/g)?.length, 1);
		assert.deepEqual(critic.files, [
			{ contentType: "image/jpeg", bytes: [...jpeg.bytes] },
		]);
	}
	assert.match(calls[1].data.html, /Selected slide.*2 \/ 2/s);
	assert.doesNotMatch(calls[1].data.html, /Unselected slide/);
});

test("personal X redraws retry brand terms and em dashes before rendering", async () => {
	const { intake, attachments } = engine({
		"2026-10-26": [post(1, { platform: "x" })],
	});
	const feedback: string[][] = [];
	const rendered: string[] = [];
	const result = await runVisualRevisions(
		intake,
		{ weeks: ["2026-10-26"], brandTerms: ["Example Brokerage"] },
		{
			revise: async ({ previous, brandMarkAvailable }) => {
				assert.equal(brandMarkAvailable, false);
				if (previous) feedback.push(previous.findings);
				return previous
					? visual
					: visualProposal.parse({
							visual: {
								...visual.visual,
								headline: "Example Brokerage — notice deadlines",
							},
						});
			},
			renderVisual: async (_post, proposal) => {
				assert.equal(proposal.visual.kind, "chart");
				rendered.push(proposal.visual.headline);
				return { file: jpeg, slides: [clean] };
			},
			critic: async () => ({ provider: "fixture", findings: [] }),
		},
	);
	assert.deepEqual(feedback, [
		[
			"X visual copy contains an em dash",
			"X visual copy contains a brand term: Example Brokerage",
		],
	]);
	assert.deepEqual(rendered, ["Notice before renewal"]);
	assert.equal(attachments.length, 1);
	assert.deepEqual(result, { processed: 1, replaced: 1, failed: [] });
});
