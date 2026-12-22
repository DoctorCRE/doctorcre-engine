import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { intakeClient, intakeMediaReader } from "./intake.ts";
import {
	annotatedSlideHtml,
	collectOpenRevisions,
	runVisualRevisions,
	visualProposal,
} from "./revisions.ts";
import { runRevisionsPlan } from "./runtime.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const weeks = ["2026-10-26", "2026-11-02", "2026-11-09"];
const scheduled_at = "2026-11-01T12:00:00.000002+00:00";
const annotations: Parameters<typeof annotatedSlideHtml>[1]["annotations"] = [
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
const guidance = {
	item_id: id(501),
	version: 2,
	title: "Keep the chart legible",
	notes: "Label the scale",
	topic: "marketing_visuals",
	status: "approved",
};
const clean = { clearance: 25, overflow: false, min_contrast: 4.5 };

function engine(
	byWeek: Record<string, ReturnType<typeof post>[]>,
	refusals: Record<string, [number, string]> = {},
	entries: object[] = [guidance],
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
			if (url.pathname === "/intake/marketing-guidance") {
				assert.ok(url.searchParams.get("post_id"));
				return Response.json({
					hash: "f".repeat(64),
					shared: false,
					entries,
				});
			}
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
			const { guidance_hash, ...body } = JSON.parse(String(request.body));
			assert.equal(guidance_hash, "f".repeat(64));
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
				assert.deepEqual(input.knowledge, [guidance]);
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
	assert.deepEqual(result, {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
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
	assert.deepEqual(result, {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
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
		paused: [],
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
		paused: [],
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
	assert.deepEqual(result, {
		processed: 4,
		replaced: 4,
		failed: [],
		paused: [],
	});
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
	assert.deepEqual(result, {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
});

const original = {
	bytes: new Uint8Array([255, 216, 255, 224, 1]),
	contentType: "image/jpeg",
};
const overlay = { ...jpeg, name: "overlay.jpg", bytes: new Uint8Array([7]) };
const passing = {
	revise: async () => visual,
	renderVisual: async () => ({ file: jpeg, slides: [clean] as [typeof clean] }),
	critic: async () => ({ provider: "fixture", findings: [] }),
};

test("Doc gets the current slide and the partner's numbered marks, and the files are removed after the redraw", async () => {
	const { intake, attachments } = engine({ "2026-10-26": [post(1)] });
	const downloads: string[] = [];
	const overlays: string[] = [];
	const seen: { path: string; bytes: number[] }[][] = [];
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			...passing,
			async downloadMedia(documentId) {
				downloads.push(documentId);
				return original;
			},
			async renderOverlay(html) {
				overlays.push(html);
				return overlay;
			},
			async revise({ reference }) {
				assert.ok(reference && !reference.reference_unavailable);
				const { original_image, annotated_image } = reference;
				assert.match(original_image?.path ?? "", /original\.jpg$/);
				assert.match(annotated_image?.path ?? "", /annotated\.jpg$/);
				assert.deepEqual(
					[original_image?.contentType, annotated_image?.contentType],
					["image/jpeg", "image/jpeg"],
				);
				seen.push(
					[original_image, annotated_image].map((image) => ({
						path: image?.path ?? "",
						bytes: [...readFileSync(image?.path ?? "")],
					})),
				);
				return visual;
			},
		},
	);
	assert.deepEqual(result, {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
	assert.deepEqual(downloads, [revision(1).document_id]);
	assert.equal(attachments.length, 1);
	assert.equal(seen.length, 1);
	const files = seen[0] ?? [];
	assert.deepEqual(
		files.map(({ bytes }) => bytes),
		[[...original.bytes], [...overlay.bytes]],
	);
	for (const { path } of files) assert.equal(existsSync(path), false, path);
	assert.deepEqual(overlays, [annotatedSlideHtml(original, revision(1))]);
});

test("the overlay numbers each mark in annotation order and escapes the partner's words", () => {
	const html = annotatedSlideHtml(original, {
		...revision(1),
		annotations: [
			...annotations,
			{
				kind: "pin",
				id: "quote",
				x: 0.5,
				y: 0.5,
				comment: 'Say "<b>less</b>" & stop',
			},
		],
	});
	assert.equal(html.match(/<div data-marketing-slide>/g)?.length, 1);
	assert.ok(
		html.includes(
			`src="data:image/jpeg;base64,${Buffer.from(original.bytes).toString("base64")}"`,
		),
	);
	assert.deepEqual(
		[
			...html.matchAll(/<b style="left:([\d.]+)%;top:([\d.]+)%">(\d)<\/b>/g),
		].map(([, left, top, label]) => [Number(left), Number(top), label]),
		[
			[0, 75, "1"],
			[12.5, 25, "2"],
			[12.5, 37.5, "3"],
			[50, 50, "4"],
		],
	);
	assert.match(html, /<rect x="0.125" y="0.25" width="0.25" height="0.125"\/>/);
	assert.match(html, /<polyline points="0.125,0.375 0.75,1"\/>/);
	assert.match(html, /<li>Move this label up.<\/li>/);
	assert.ok(
		html.includes(
			"<li>Say &#34;&#60;b&#62;less&#60;/b&#62;&#34; &#38; stop</li>",
		),
	);
});

test("a slide the Engine cannot return, or a non-image slide, still gets redrawn with the reason", async () => {
	const video = post(2, {
		format: "video",
		media: [
			{
				position: 1,
				document_id: revision(2).document_id,
				content_type: "video/mp4",
			},
		],
		visual_revisions: [revision(2)],
	});
	const { intake } = engine({ "2026-10-26": [post(1), video, post(3)] });
	const requested: string[] = [];
	const read = intakeMediaReader(
		{
			ENGINE_ORIGIN: "https://example.invalid",
			ENGINE_ACCESS_CLIENT_ID: "fixture-id",
			ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
		},
		async (input, request) => {
			const headers = new Headers(request?.headers);
			assert.equal(headers.get("CF-Access-Client-Id"), "fixture-id");
			assert.equal(headers.get("CF-Access-Client-Secret"), "fixture-secret");
			assert.equal(request?.redirect, "error");
			const path = new URL(String(input)).pathname;
			requested.push(path);
			return path.endsWith(revision(1).document_id)
				? Response.json({ error: "not_found" }, { status: 404 })
				: new Response(original.bytes, {
						headers: { "Content-Type": "image/jpeg" },
					});
		},
	);
	const references: unknown[] = [];
	const result = await runVisualRevisions(
		intake,
		{ weeks },
		{
			...passing,
			downloadMedia: read,
			async renderOverlay() {
				throw new Error("Chromium unavailable");
			},
			async revise({ reference }) {
				references.push(reference);
				return visual;
			},
		},
	);
	assert.deepEqual(result, {
		processed: 3,
		replaced: 3,
		failed: [],
		paused: [],
	});
	assert.deepEqual(requested, [
		`/intake/media/${revision(1).document_id}`,
		`/intake/media/${revision(3).document_id}`,
	]);
	assert.deepEqual(references.slice(0, 2), [
		{
			reference_unavailable: `The current slide could not be read: /intake/media/${revision(1).document_id} returned 404 not_found`,
		},
		{ reference_unavailable: "The current slide is not a still image" },
	]);
	const [, , drawn] = references as { original_image?: { path: string } }[];
	assert.match(drawn?.original_image?.path ?? "", /original\.jpg$/);
	assert.deepEqual(
		{
			...drawn,
			original_image: { ...drawn?.original_image, path: "original" },
		},
		{
			original_image: { path: "original", contentType: "image/jpeg" },
			reference_unavailable:
				"The marked-up slide could not be drawn: Chromium unavailable",
		},
	);
});

test("a request that fails three runs in a row pauses until it changes, and a success clears its count", async () => {
	let counts: Record<string, number> = {};
	const failures = {
		read: async () => counts,
		write: async (next: Record<string, number>) => {
			counts = next;
		},
	};
	let calls = 0;
	const run = (requests: ReturnType<typeof revision>[], fail: boolean) =>
		runVisualRevisions(
			engine({ "2026-10-26": [post(1, { visual_revisions: requests })] })
				.intake,
			{ weeks, failures },
			{
				...passing,
				async revise() {
					calls += 1;
					if (fail) throw new Error("Doc Link unavailable");
					return visual;
				},
			},
		);
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		const summary = await run([revision(1)], true);
		assert.equal(summary.failed.length, 1);
		assert.deepEqual(Object.values(counts), [attempt]);
	}
	assert.equal(calls, 3);
	const paused = await run([revision(1)], false);
	assert.equal(calls, 3);
	assert.deepEqual(paused, {
		processed: 1,
		replaced: 0,
		failed: [],
		paused: [
			{
				post_id: id(1),
				revision_id: revision(1).id,
				position: 1,
				status: "paused_after_failures",
				failures: 3,
			},
		],
	});
	assert.deepEqual(Object.values(counts), [3]);

	const edited = { ...revision(1), note: "Lead with the notice date." };
	assert.deepEqual(
		await run([edited], true).then(({ failed }) => failed.length),
		1,
	);
	assert.equal(calls, 4);
	assert.deepEqual(Object.values(counts), [1]);
	assert.deepEqual(await run([edited], false), {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
	assert.deepEqual(counts, {});

	const fresh = { ...revision(1), id: id(150) };
	counts = { [`${revision(1).id}:stale`]: 3 };
	assert.equal((await run([fresh], false)).replaced, 1);
	assert.deepEqual(counts, {});
});

test("the runtime renders the marked-up slide and attaches both images to Doc's request", async () => {
	using temp = mkdtempDisposableSync(
		join(tmpdir(), "marketing-revisions-test-"),
	);
	const runner = join(temp.path, "fixture-command");
	const capture = join(temp.path, "capture.jsonl");
	const failures = join(temp.path, "failures.json");
	writeFileSync(failures, JSON.stringify({ [`${id(999)}:old`]: 3 }));
	writeFileSync(
		runner,
		`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const stdin = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = process.argv.slice(2).includes("--system-prompt") ? "doc" : path.basename(process.argv[2]);
const data = mode === "doc" ? JSON.parse(stdin.message.content.at(-1).text) : stdin;
const record = (details) => fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify({ mode, ...details }) + "\\n");
const answer = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (mode === "doc") {
	const images = stdin.message.content.slice(0, -1).map(({ source }) => ({ type: source.media_type, bytes: [...Buffer.from(source.data, "base64")] }));
	record({ data, images, prompt: process.argv[process.argv.indexOf("--system-prompt") + 1] });
	answer({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(${JSON.stringify(visual)}) });
} else if (mode === "render.py") {
	const overlay = data.html.includes("<ol>");
	record({ overlay });
	fs.writeFileSync(path.join(data.output, "slide-001.jpg"), Buffer.from(overlay ? [9, 9] : ${JSON.stringify([...jpeg.bytes])}));
	answer([${JSON.stringify(clean)}]);
} else if (mode === "critic") {
	answer({ provider: "fixture", findings: [] });
} else {
	process.exit(1);
}
`,
		{ mode: 0o700 },
	);
	const { intake, attachments } = engine({ "2026-10-26": [post(1)] });
	const result = await runRevisionsPlan(
		intake,
		{
			python: runner,
			chromium: "fixture-browser",
			doc: { provider: "claude", binary: runner },
			visual_critic: [runner, "critic"],
			revision_failures: failures,
		},
		["2026-10-26"],
		undefined,
		async (documentId) => {
			assert.equal(documentId, revision(1).document_id);
			return original;
		},
	);
	assert.deepEqual(result, {
		processed: 1,
		replaced: 1,
		failed: [],
		paused: [],
	});
	assert.equal(attachments.length, 1);
	const [overlayRender, doc, redraw] = readFileSync(capture, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		[overlayRender.mode, overlayRender.overlay, doc.mode, redraw.overlay],
		["render.py", true, "doc", false],
	);
	assert.deepEqual(doc.images, [
		{ type: "image/jpeg", bytes: [...original.bytes] },
		{ type: "image/jpeg", bytes: [9, 9] },
	]);
	assert.match(doc.prompt, /Attached image 2, when present, is the same slide/);
	assert.equal(doc.data.position, revision(1).position);
	assert.equal("original_image" in doc.data, false);
	assert.equal(readFileSync(failures, "utf8"), "{}\n");
});

const instagramOnly = {
	item_id: id(502),
	version: 1,
	title: "Open with a swipe hook",
	notes: "Tease the next slide",
	topic: "marketing_playbook",
	status: "approved",
};
const linkedinSlot = (n: number) => ({
	id: id(n),
	social_account_id: id(90),
	scheduled_at,
	platform: "linkedin",
	format: "photo",
});

async function redrawKnowledge(plan: object) {
	using temp = mkdtempDisposableSync(
		join(tmpdir(), "marketing-revisions-test-"),
	);
	const runner = join(temp.path, "fixture-command");
	const capture = join(temp.path, "capture.jsonl");
	const { intake, attachments } = engine({ "2026-10-26": [post(1)] }, {}, [
		guidance,
		instagramOnly,
	]);
	writeFileSync(
		runner,
		`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = process.argv.slice(2).includes("--system-prompt") ? "doc" : path.basename(process.argv[2]);
const answer = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (mode === "doc") {
	fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify(data) + "\\n");
	answer({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(${JSON.stringify(visual)}) });
} else if (mode === "render.py") {
	fs.writeFileSync(path.join(data.output, "slide-001.jpg"), Buffer.from(${JSON.stringify([...jpeg.bytes])}));
	answer([${JSON.stringify(clean)}]);
} else {
	answer({ provider: "fixture", findings: [] });
}
`,
		{ mode: 0o700 },
	);
	const result = await runRevisionsPlan(
		intake,
		{
			week: "auto",
			python: runner,
			model_directory: "fixture-model",
			chromium: "fixture-browser",
			doc: { provider: "claude", binary: runner },
			external_signals: [runner, "signals"],
			visual_critic: [runner, "critic"],
			...plan,
		},
		undefined,
		new Date("2026-11-02T05:30:00Z"),
	);
	assert.equal(result.replaced, 1);
	assert.equal(attachments.length, 1);
	const [doc] = readFileSync(capture, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	return doc.knowledge;
}

test("a redraw leaves out guidance the plan narrows to another platform and keeps the drafted hash", async () => {
	for (const slot of [linkedinSlot(1), linkedinSlot(3)])
		assert.deepEqual(
			await redrawKnowledge({
				owner: "partner_a",
				slots: [slot],
				knowledge: [{ ...instagramOnly, platforms: ["instagram"] }],
			}),
			[guidance],
		);
});

test("a redraw on a shared account narrows with the plan that drafted that post, whatever the roster order", async () => {
	const drafter = {
		owner: "partner_a",
		slots: [linkedinSlot(1)],
		knowledge: [{ ...instagramOnly, platforms: ["instagram"] }],
	};
	const other = { owner: "partner_b", slots: [linkedinSlot(2)], knowledge: [] };
	for (const partners of [
		[drafter, other],
		[other, drafter],
	])
		assert.deepEqual(await redrawKnowledge({ partners }), [guidance]);
});
