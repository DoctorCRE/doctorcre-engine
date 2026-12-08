import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempDisposableSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { RADAR_CORRIDORS } from "../../shared/territory-radar.ts";
import {
	instagramCoverFindings,
	renderVisualHtml,
	visualCopyBlocks,
	visualSpec,
} from "./formats.ts";
import {
	geometry,
	layoutFindings,
	verticalSafeZone,
	writingFindings,
} from "./quality.ts";

const citation = "https://example.invalid/market";
const editorial = {
	eyebrow: "Example Metro",
	headline: "Where practice space is opening up",
	subtitle: "Projects with a site plan in review",
	source: "Source: public development bulletin",
};

const visuals = [
	visualSpec.parse({
		kind: "chart",
		...editorial,
		bars: [
			{
				label: "North Corridor",
				value: 12.5,
				display_value: "12.50%",
				highlight: true,
			},
			{ label: "South Corridor", value: -4 },
		],
		takeaway: "North Corridor leads the current review list.",
		citations: ["12.50", "4"].map((number) => ({ number, source: citation })),
	}),
	visualSpec.parse({
		kind: "corridor_map",
		...editorial,
		corridors: [
			{
				label: "North Corridor",
				count: 4,
				category: "Healthcare",
				stage: "Site review",
				highlight: true,
			},
			{
				label: "South Corridor",
				count: 2,
				category: "Retail",
				stage: "Permitting",
			},
		],
		takeaway: "Follow the corridors with permits in review.",
		citations: ["4", "2"].map((number) => ({ number, source: citation })),
	}),
	visualSpec.parse({
		kind: "lease_redline",
		...editorial,
		clause_title: "Operating expense cap",
		trap_wording: "The tenant pays all increases in operating expenses.",
		revised_wording: "Cap controllable expenses at 5% per year.",
		impact: "An annual cap limits exposure to rising controllable costs.",
		citations: [{ number: "5", source: citation }],
	}),
	visualSpec.parse({
		kind: "ledger",
		...editorial,
		headline: "Compare two leases over a decade",
		left_label: "Uncapped",
		right_label: "Capped",
		rows: [
			{ label: "Annual base rent", left: "$120,000", right: "$120,000" },
			{ label: "Controllable costs", left: "$52,000", right: "$40,000" },
		],
		total: {
			label: "Total operating cost savings",
			left: "$0",
			right: "$12,000",
		},
		citations: ["120,000", "52,000", "40,000", "0", "12,000"].map((number) => ({
			number,
			source: citation,
		})),
	}),
	visualSpec.parse({
		kind: "carousel",
		slides: [
			{
				tag: "Before signing",
				headline: "Review the renewal option",
				body: "Put the notice deadline on your calendar.",
				stat: "90 days",
				citations: [{ number: "90", source: citation }],
			},
			{
				tag: "Before renewing",
				headline: "Get new terms in writing",
				body: "Compare the proposed rent and operating expenses with the current lease.",
				source: editorial.source,
			},
		],
	}),
];

test("each editorial format emits 4:5 panels with distinct editorial structure", () => {
	const content = [
		/<svg[\s\S]+12\.50%/,
		/class="density"[\s\S]+Site review/,
		/<del>[\s\S]+<mark>/,
		/<table>[\s\S]+<tfoot>/,
		/1 \/ 2[\s\S]+2 \/ 2/,
	];
	for (const [index, spec] of visuals.entries()) {
		const html = renderVisualHtml(spec);
		assert.match(html, /width: 1080px; height: 1350px/);
		assert.match(html, /img-src data:/);
		assert.match(html, /<svg/);
		assert.doesNotMatch(html, /<img|<script|(?:src|href)="https?:|<link/);
		assert.equal(
			html.match(/data-marketing-slide/g)?.length,
			spec.kind === "carousel" ? 2 : 1,
		);
		assert.match(html, content[index] ?? /(?!) /);
		assert.deepEqual(
			writingFindings(
				[{ text: "Example caption", citations: [] }, ...visualCopyBlocks(spec)],
				[],
				new Set([citation]),
				[],
			),
			[],
		);
	}
});

const longestRadarCorridors = visualSpec.parse({
	kind: "corridor_map",
	...editorial,
	corridors: RADAR_CORRIDORS.map(({ label }) => label)
		.toSorted((a, b) => b.length - a.length)
		.slice(0, 6)
		.map((label, index) => ({
			label,
			count: 6 - index,
			category: "Healthcare",
			stage: "Site review",
			highlight: index === 0,
		})),
	takeaway: "Follow the corridors with permits in review.",
});

test("corridor maps accept every territory radar corridor label", () => {
	for (const { label } of RADAR_CORRIDORS)
		assert.equal(
			visualSpec.safeParse({
				kind: "corridor_map",
				...editorial,
				corridors: [
					{ label, count: 1, category: "Healthcare", stage: "Site review" },
				],
				takeaway: "Follow the corridors with permits in review.",
			}).success,
			true,
			label,
		);
});

test("visual specs reject unknown fields, malformed bars, invalid counts and carousel lengths", () => {
	for (const spec of visuals)
		assert.equal(
			visualSpec.safeParse({ ...spec, unrecognized: true }).success,
			false,
		);
	assert.equal(
		visualSpec.safeParse({
			kind: "chart",
			...editorial,
			takeaway: "Read this",
			bars: [{ label: "North Corridor", value: "4" }],
		}).success,
		false,
	);
	assert.equal(
		visualSpec.safeParse({
			kind: "corridor_map",
			...editorial,
			takeaway: "Read this",
			corridors: [
				{
					label: "North Corridor",
					count: -1,
					stage: "Permitting",
					category: "Retail",
				},
			],
		}).success,
		false,
	);
	const slide = {
		tag: "Review",
		headline: "Compare the lease",
		body: "Locate the renewal option.",
	};
	for (const size of [0, 1, 9])
		assert.equal(
			visualSpec.safeParse({
				kind: "carousel",
				slides: Array.from({ length: size }, () => slide),
			}).success,
			false,
		);
	assert.equal(
		visualSpec.safeParse({
			kind: "carousel",
			slides: Array.from({ length: 8 }, () => slide),
		}).success,
		true,
	);
});

test("visual rendering escapes every dynamic character and admits only image data URIs for marks", () => {
	const markup = `<&>"' <script>alert("fixture")</script>`;
	const spec = visualSpec.parse({
		kind: "lease_redline",
		...editorial,
		headline: markup,
		source: markup,
		clause_title: markup,
		trap_wording: markup,
		revised_wording: markup,
		impact: markup,
	});
	const uri = "data:image/svg+xml;base64,PHN2Zy8+";
	const html = renderVisualHtml(spec, {
		brandMarkDataUri: uri,
		brandLabel: markup,
	});
	assert.match(html, /&lt;&amp;&gt;&quot;&#39;/);
	assert.match(
		html,
		/<img src="data:image\/svg\+xml;base64,PHN2Zy8\+" alt="&lt;/,
	);
	assert.doesNotMatch(html, /<script>|alert\("fixture"\)/);
	for (const brandMarkDataUri of [
		"https://example.invalid/logo.png",
		"data:text/html;base64,PHN2Zy8+",
		`${uri}" onerror="alert(1)"`,
	])
		assert.doesNotMatch(renderVisualHtml(spec, { brandMarkDataUri }), /<img/);
});

test("portrait geometry uses its larger safe zone alongside previously measured assets", () => {
	const slide = { clearance: 26, overflow: false, min_contrast: 6 };
	assert.deepEqual(layoutFindings([slide, slide], 32, 1), [
		"Slide 2: less than 32 px safe-zone clearance",
	]);
});

test("Instagram slide two needs standalone copy, including when slide one uses different case and punctuation", () => {
	assert.deepEqual(instagramCoverFindings(["First slide"]), []);
	assert.deepEqual(
		instagramCoverFindings(["First slide", "Who pays for the buildout?"]),
		[],
	);
	assert.equal(instagramCoverFindings(["First slide", " \t "]).length, 1);
	assert.equal(
		instagramCoverFindings(["First slide", " FIRST slide!"]).length,
		1,
	);
});

test("9:16 safe zones accept each exact edge and reject a one-pixel breach on any side", () => {
	assert.deepEqual(verticalSafeZone, {
		width: 1080,
		height: 1920,
		x: { min: 140, max: 940 },
		y: { min: 270, max: 1240 },
	});
	const slide = { clearance: 100, overflow: false, min_contrast: 6 };
	const text_bounds = { left: 140, top: 270, right: 940, bottom: 1240 };
	const frame = { width: 1080, height: 1920, text_bounds };
	assert.deepEqual(layoutFindings([{ ...slide, frame }]), []);
	for (const breach of [
		{ left: 139 },
		{ top: 269 },
		{ right: 941 },
		{ bottom: 1241 },
	])
		assert.deepEqual(
			layoutFindings([
				{
					...slide,
					frame: { ...frame, text_bounds: { ...text_bounds, ...breach } },
				},
			]),
			["Slide 1: copy outside the universal 9:16 safe zone"],
		);
	assert.deepEqual(
		layoutFindings([{ ...slide, frame: { ...frame, height: 1350 } }]),
		[],
	);
	assert.equal(
		layoutFindings([
			{
				...slide,
				frame: {
					width: 540,
					height: 960,
					text_bounds: { left: 69, top: 135, right: 450, bottom: 600 },
				},
			},
		]).length,
		1,
	);
});

function jpegSize(bytes: Buffer) {
	assert.equal(bytes.readUInt16BE(0), 0xffd8);
	for (
		let index = 2;
		index < bytes.length;
		index += 2 + bytes.readUInt16BE(index + 2)
	) {
		const marker = bytes.readUInt16BE(index);
		if (marker === 0xffc0 || marker === 0xffc2)
			return {
				width: bytes.readUInt16BE(index + 7),
				height: bytes.readUInt16BE(index + 5),
			};
	}
	throw new Error("JPEG size marker missing");
}

test("offline Chromium renders each portrait visual and preserves legacy templates and asset measurement", (t) => {
	const python = process.env.MARKETING_TEST_PYTHON ?? "python3";
	const probe = spawnSync(
		python,
		[
			"-c",
			[
				"from playwright.sync_api import sync_playwright",
				"with sync_playwright() as playwright:",
				"    print(playwright.chromium.executable_path)",
			].join("\n"),
		],
		{ encoding: "utf8" },
	);
	const browser = process.env.MARKETING_TEST_CHROMIUM ?? probe.stdout?.trim();
	if (
		!process.env.MARKETING_TEST_PYTHON &&
		!process.env.MARKETING_TEST_CHROMIUM &&
		(probe.status !== 0 || !browser || !existsSync(browser))
	) {
		t.skip("Local Python Playwright and Chromium are unavailable");
		return;
	}
	assert.ifError(probe.error);
	assert.equal(probe.status, 0, probe.stderr);
	assert.ok(browser && existsSync(browser));

	using temp = mkdtempDisposableSync(join(tmpdir(), "marketing-formats-test-"));
	const render = (task: object): unknown => {
		const result = spawnSync(python, [join(import.meta.dirname, "render.py")], {
			encoding: "utf8",
			input: JSON.stringify({ ...task, browser, output: temp.path }),
			timeout: 30_000,
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		return JSON.parse(result.stdout);
	};
	for (const spec of visuals) {
		const html = renderVisualHtml(spec);
		const measurements = z
			.array(geometry)
			.parse(render({ html, format: "photo" }));
		assert.equal(measurements.length, spec.kind === "carousel" ? 2 : 1);
		assert.deepEqual(layoutFindings(measurements, 32), [], spec.kind);
		for (let index = 1; index <= measurements.length; index += 1)
			assert.deepEqual(
				jpegSize(
					readFileSync(
						join(temp.path, `slide-${String(index).padStart(3, "0")}.jpg`),
					),
				),
				{
					width: 1080,
					height: 1350,
				},
			);
	}
	assert.deepEqual(
		layoutFindings(
			z.array(geometry).parse(
				render({
					html: renderVisualHtml(longestRadarCorridors),
					format: "photo",
				}),
			),
			32,
		),
		[],
	);
	const carousel = visuals.find(({ kind }) => kind === "carousel");
	assert.ok(carousel);
	assert.equal(
		z.array(geometry).parse(
			render({
				html: renderVisualHtml(carousel),
				format: "document",
			}),
		).length,
		2,
	);
	const pdf = readFileSync(join(temp.path, "slides.pdf"), "latin1");
	assert.equal(pdf.match(/\/Type \/Page\b/g)?.length, 2);
	const boxes = [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
	assert.equal(boxes.length, 2);
	for (const [, width, height] of boxes) {
		assert.ok(Math.abs(Number(width) - 810) < 1, width);
		assert.ok(Math.abs(Number(height) - 1012.5) < 1, height);
	}

	const template = join(temp.path, "square.html");
	writeFileSync(
		template,
		"<style>body{margin:0}section{width:1080px;height:1080px;padding:50px;box-sizing:border-box}</style><main><section><p>Placeholder</p></section></main>",
	);
	assert.deepEqual(render({ template }), [1]);
	assert.deepEqual(
		layoutFindings(
			z.array(geometry).parse(
				render({
					template,
					slides: ["Example square"],
					format: "photo",
				}),
			),
		),
		[],
	);
	const asset = join(temp.path, "slide-001.jpg");
	assert.deepEqual(jpegSize(readFileSync(asset)), {
		width: 1080,
		height: 1080,
	});
	assert.deepEqual(render({ asset, content_type: "image/jpeg" }), {
		clearance: 25,
		overflow: false,
		min_contrast: 21,
	});
	for (const left of [100, 180]) {
		const html = `<main data-marketing-slide style="width:1080px;height:1920px;background:#fff;color:#000;position:relative"><span style="position:absolute;left:${left}px;top:300px">Example notice deadline</span></main>`;
		const measured = z
			.array(geometry)
			.parse(render({ html, width: 1080, height: 1920, format: "photo" }));
		assert.deepEqual(
			layoutFindings(measured),
			left === 100
				? ["Slide 1: copy outside the universal 9:16 safe zone"]
				: [],
		);
	}
	assert.deepEqual(readdirSync(temp.path).sort(), [
		"slide-001.jpg",
		"slide-002.jpg",
		"slides.pdf",
		"square.html",
	]);
});
