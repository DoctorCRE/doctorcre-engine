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
import { type TestContext, test } from "node:test";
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

function offlineChromium(t: TestContext) {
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
	return (task: object, output: string): unknown => {
		const result = spawnSync(python, [join(import.meta.dirname, "render.py")], {
			encoding: "utf8",
			input: JSON.stringify({ ...task, browser, output }),
			timeout: 30_000,
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stderr);
		return JSON.parse(result.stdout);
	};
}

test("offline Chromium renders each portrait visual and preserves legacy templates and asset measurement", (t) => {
	const chromium = offlineChromium(t);
	if (!chromium) return;
	using temp = mkdtempDisposableSync(join(tmpdir(), "marketing-formats-test-"));
	const render = (task: object) => chromium(task, temp.path);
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

const cite = (...numbers: string[]) =>
	numbers.map((number) => ({ number, source: citation }));
const years = Array.from({ length: 10 }, (_, i) => `Year ${i + 1}`);
const thousands = (values: number[]) => values.map((value) => value * 1000);
const curve = visualSpec.parse({
	kind: "curve_chart",
	...editorial,
	headline: "A capped lease saves more every year it runs",
	x_labels: years,
	series: [
		{
			label: "Uncapped expenses",
			values: thousands([52, 55, 58, 62, 66, 70, 75, 79, 84, 89]),
			display_value: "$89,000",
			accent: "orange",
		},
		{
			label: "Capped expenses",
			values: thousands([52, 53, 55, 56, 57, 59, 60, 62, 64, 65]),
			display_value: "$65,000",
			accent: "cyan",
		},
	],
	gap_callout: { label: "Ten-year difference", value: "$106,946" },
	takeaway:
		"The cap turns an open-ended cost into a number you can plan around.",
	citations: cite(
		...years.map((_, i) => String(i + 1)),
		"89,000",
		"65,000",
		"106,946",
	),
});
const quarters = Array.from({ length: 12 }, (_, i) => `Quarter ${i + 1}`);
const singleCurve = visualSpec.parse({
	kind: "curve_chart",
	...editorial,
	headline: "Rent climbs on a fixed escalator",
	x_labels: quarters,
	series: [
		{
			label: "Monthly base rent",
			values: [10, 10, 10, 10.3, 10.3, 10.3, 10.6, 10.6, 10.6, 10.9, 10.9, 11],
			accent: "emerald",
		},
	],
	takeaway: "Escalators compound quietly across the term.",
	citations: cite(...quarters.map((_, i) => String(i + 1)), "11"),
});
const diverging = visualSpec.parse({
	kind: "curve_chart",
	...editorial,
	headline: "One cost climbs while the other falls away",
	x_labels: ["Start", "Middle", "End"],
	series: [
		{ label: "Climbing cost", values: [10, 50, 100], accent: "parchment" },
		{ label: "Falling cost", values: [50, 20, 0], accent: "cyan" },
	],
	takeaway: "The spread widens every year the terms stay open.",
});
const pixel =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const photo = visualSpec.parse({
	kind: "photo_frame",
	...editorial,
	headline: "The entry sets the patient's first impression",
	image_data_uri: pixel,
	image_alt: "Single-story medical office with a covered entry",
	stat_badge: { label: "Parking ratio", value: "6 per 1,000" },
	takeaway: "Ask for the parking ratio before you tour the space.",
	citations: cite("6", "1,000"),
});
const plainSlides = [
	{
		tag: "Before signing",
		headline: "Five lease terms decide your next decade",
		body: "Most practices negotiate rent and miss the clauses that move the real cost.",
	},
	{
		tag: "Start here",
		headline: "Rent is rarely the number that hurts",
		body: "Operating expenses and renewal deadlines decide what you pay over the term.",
	},
	{
		tag: "By the numbers",
		headline: "Uncapped expenses compound",
		body: "A cap keeps controllable cost increases predictable.",
		stat: "$106,946",
		citations: cite("106,946"),
	},
	{
		tag: "Ask early",
		headline: "Raise the terms at the letter of intent",
		body: "Landlords concede more before the lease draft circulates.",
	},
	{
		tag: "Next step",
		headline: "Get a second read on your lease",
		body: "Send the draft and we will mark the clauses worth negotiating.",
	},
];
const checklistItems = [
	"Cap controllable operating expenses",
	"Put the renewal notice deadline on your calendar",
	"Confirm the tenant improvement allowance in writing",
	"Limit the personal guaranty to a fixed term",
];
const roles = visualSpec.parse({
	kind: "carousel",
	slides: plainSlides.map((slide, index) =>
		index === 3
			? {
					...slide,
					tag: "Checklist",
					headline: "Ask for these before you sign",
					role: "checklist",
					items: checklistItems,
				}
			: {
					...slide,
					role: (["cover", "hook", "data", "checklist", "cta"] as const)[index],
				},
	),
});
const sixLongCorridors = visualSpec.parse({
	kind: "corridor_map",
	...editorial,
	corridors: [
		"North Harbor Medical District and Bayfront Parkway Corridor",
		"Eastern Lakeside Commons and Old Mill Road Retail Spine West",
		"Westgate Professional Park and County Route Interchange Area",
		"Southern Pines Village Center and Riverside Boulevard Segment",
		"Upper Ridge Health Campus and Industrial Way Redevelopment Z",
		"Central Station Mixed Use Core and Market Street Transit Spine",
	].map((label, index) => ({
		label: label.slice(0, 60),
		count: 6 - index,
		category: "Healthcare",
		stage: "Site review",
		highlight: index === 0,
	})),
	takeaway: "Follow the corridors with permits in review.",
});
const sections = (html: string) => html.split("<section").slice(1);

test("new editorial formats publish linted, cited copy and a JSON schema for drafting", () => {
	for (const spec of [curve, singleCurve, photo, roles]) {
		assert.equal(
			visualSpec.safeParse({ ...spec, unrecognized: true }).success,
			false,
		);
		assert.deepEqual(
			writingFindings(
				[{ text: "Example caption", citations: [] }, ...visualCopyBlocks(spec)],
				[],
				new Set([citation]),
				[],
			),
			[],
			spec.kind,
		);
	}
	const schema = JSON.stringify(z.toJSONSchema(visualSpec));
	for (const kind of ["curve_chart", "photo_frame", "checklist"])
		assert.match(schema, new RegExp(kind));
	assert.match(
		visualCopyBlocks(roles)[3]?.text ?? "",
		/Cap controllable[\s\S]+fixed term/,
	);
});

test("curve charts refuse series that do not line up with their x labels", () => {
	const valid = visualSpec.parse(curve);
	assert.equal(valid.kind, "curve_chart");
	if (valid.kind !== "curve_chart") return;
	const [first, second] = valid.series;
	assert.ok(first && second);
	for (const series of [
		[{ ...first, values: first.values.slice(1) }, second],
		[first, { ...second, values: [...second.values, 1] }],
		[first, { ...second, accent: first.accent }],
		[first, second, { ...second, accent: "emerald" }],
		[],
		[{ ...first, accent: "red" }],
		[{ ...first, values: first.values.map(String) }],
	])
		assert.equal(visualSpec.safeParse({ ...valid, series }).success, false);
	for (const x_labels of [years.slice(0, 2), [...years, "Y11", "Y12", "Y13"]])
		assert.equal(
			visualSpec.safeParse({
				...valid,
				x_labels,
				series: [{ ...first, values: x_labels.map(() => 1) }],
			}).success,
			false,
		);
});

function curveNumbers(path: string) {
	return [...path.matchAll(/-?[\d.]+/g)].map(([value]) => Number(value));
}

test("curve charts draw smooth monotone series, a shaded gap and direct end labels", () => {
	const html = renderVisualHtml(curve);
	const strokes = [
		...html.matchAll(
			/<path d="(M[^"]+)" fill="none" stroke="#[0-9A-F]{6}" stroke-width="5"/g,
		),
	];
	assert.equal(strokes.length, 2);
	assert.match(html, /<path d="M[^"]+Z" fill="#FFFAF0" fill-opacity=".14"/);
	assert.match(html, /stroke-dasharray="6 6"/);
	assert.match(
		html,
		/class="gap"><span>Ten-year difference<\/span><strong>\$106,946/,
	);
	assert.match(
		html,
		/class="ends">[\s\S]*\$89,000[\s\S]*Uncapped expenses[\s\S]*\$65,000/,
	);
	assert.match(html, /color:#F57F29"><strong>\$89,000/);
	assert.doesNotMatch(html, /legend/);
	const ticks = [...html.matchAll(/<li style="left:[\d.]+px">([^<]+)</g)].map(
		([, label]) => label,
	);
	assert.deepEqual(ticks, ["Year 1", "Year 4", "Year 7", "Year 10"]);
	assert.deepEqual(
		[
			...renderVisualHtml(singleCurve).matchAll(
				/<li style="left:[\d.]+px">([^<]+)</g,
			),
		].map(([, label]) => label),
		["Quarter 1", "Quarter 4", "Quarter 7", "Quarter 12"],
	);

	const steps = visualSpec.parse({
		...singleCurve,
		x_labels: ["Start", "Early", "Middle", "Late", "End"],
		series: [
			{
				label: "Jump, plateau, jump",
				values: [0, 40, 42, 44, 100],
				accent: "orange",
			},
		],
		citations: undefined,
	});
	const path = renderVisualHtml(steps).match(
		/<path d="(M[^"]+)" fill="none" stroke="#F57F29" stroke-width="5"/,
	)?.[1];
	assert.ok(path);
	const [, startY = 0, ...rest] = curveNumbers(path);
	let previous = startY;
	for (let i = 0; i < rest.length; i += 6) {
		const [, c1, , c2, , end = 0] = rest.slice(i, i + 6);
		for (const control of [c1, c2])
			assert.ok(
				control !== undefined &&
					control >= Math.min(previous, end) - 0.1 &&
					control <= Math.max(previous, end) + 0.1,
				`control ${control} overshoots ${previous}..${end}`,
			);
		previous = end;
	}

	const close = renderVisualHtml(
		visualSpec.parse({
			...curve,
			series:
				curve.kind === "curve_chart"
					? curve.series.map((series) => ({
							...series,
							values: years.map(() => 5),
						}))
					: [],
		}),
	);
	const tops = [...close.matchAll(/<li style="top:(-?[\d.]+)px/g)].map(
		([, top]) => Number(top),
	);
	assert.equal(tops.length, 2);
	assert.ok(Math.abs((tops[0] ?? 0) - (tops[1] ?? 0)) >= 92, String(tops));
	for (const top of tops) assert.ok(top >= 0 && top <= 216, String(top));

	const apart = [
		...renderVisualHtml(diverging).matchAll(/<li style="top:(-?[\d.]+)px/g),
	].map(([, top]) => Number(top));
	assert.equal(apart.length, 2);
	assert.ok(Math.abs((apart[0] ?? 0) - (apart[1] ?? 0)) >= 92, String(apart));
	for (const top of apart) assert.ok(top >= 0 && top <= 216, String(top));

	const markup = `<&>"'<b>`;
	const escaped = renderVisualHtml(
		visualSpec.parse({
			...singleCurve,
			x_labels: [markup, "Middle", "End"],
			series: [
				{
					label: markup,
					values: [1, 2, 3],
					display_value: markup,
					accent: "parchment",
				},
			],
			gap_callout: { label: markup, value: markup },
			takeaway: markup,
			citations: undefined,
		}),
	);
	assert.equal(escaped.match(/&lt;&amp;&gt;&quot;&#39;&lt;b&gt;/g)?.length, 6);
	assert.doesNotMatch(escaped, /<b>/);
});

test("corridor maps draw a numbered route map with highlighted pins and no place names", () => {
	const spec = visuals[1];
	assert.ok(spec);
	const html = renderVisualHtml(spec);
	const map = html.match(/<div class="map">([\s\S]+?)<\/div>/)?.[1] ?? "";
	assert.match(map, /<svg width="956" height="150" aria-hidden="true">/);
	assert.doesNotMatch(map, /<text|Corridor|Healthcare/);
	assert.deepEqual(
		[...map.matchAll(/<li class="(pin(?: hot)?)"[^>]*>(\d)</g)].map(
			([, kind, n]) => `${kind} ${n}`,
		),
		["pin hot 1", "pin 2"],
	);
	assert.match(
		html,
		/<li><span class="pin hot">1<\/span><strong>North Corridor/,
	);
	assert.match(html, /<li><span class="pin">2<\/span><strong>South Corridor/);
	assert.equal(sixLongCorridors.kind, "corridor_map");
	assert.equal(
		renderVisualHtml(sixLongCorridors).match(/class="pin/g)?.length,
		12,
	);
});

test("photo frames accept only offline base64 photos and keep copy on opaque bands", () => {
	assert.equal(photo.kind, "photo_frame");
	for (const image_data_uri of [
		"https://example.invalid/photo.jpg",
		"javascript:alert(1)",
		"data:image/svg+xml;base64,PHN2Zy8+",
		"data:image/gif;base64,R0lGODlhAQABAAAAACw=",
		"data:text/html;base64,PHN2Zy8+",
		"data:image/png,raw",
		"data:image/png;base64,",
		`${pixel}" onerror="alert(1)`,
		` ${pixel}`,
	])
		assert.equal(
			visualSpec.safeParse({ ...photo, image_data_uri }).success,
			false,
			image_data_uri,
		);
	for (const image_alt of [undefined, " "])
		assert.equal(visualSpec.safeParse({ ...photo, image_alt }).success, false);
	for (const image_data_uri of [
		pixel,
		"data:image/jpeg;base64,/9j/4AAQ",
		"data:image/webp;base64,UklGRg==",
	])
		assert.equal(
			visualSpec.safeParse({ ...photo, image_data_uri }).success,
			true,
		);

	const html = renderVisualHtml(photo);
	assert.match(html, /img-src data:/);
	assert.match(
		html,
		/<div class="viewport"><img src="data:image\/png;base64,[^"]+" alt="Single-story medical office with a covered entry"><p class="badge"><span>Parking ratio<\/span><strong>6 per 1,000<\/strong><\/p><\/div>/,
	);
	assert.match(html, /<figcaption>Ask for the parking ratio/);
	assert.match(html, /\.viewport img \{[^}]*object-fit: cover/);
	assert.match(html, /\.badge \{[^}]*background: #00224D/);
	assert.match(html, /figcaption \{ background: #00224D/);
	assert.doesNotMatch(html, /(?:src|href)="https?:|<script|<link/);

	const markup = `<&>"' <script>alert("fixture")</script>`;
	const escaped = renderVisualHtml(
		visualSpec.parse({
			...photo,
			image_alt: markup,
			takeaway: markup,
			stat_badge: { label: `<&>"'`, value: `<&>"'` },
			citations: undefined,
		}),
	);
	assert.match(escaped, /alt="&lt;&amp;&gt;&quot;&#39; &lt;script&gt;/);
	assert.equal(escaped.match(/&lt;&amp;&gt;&quot;&#39;/g)?.length, 4);
	assert.doesNotMatch(escaped, /<script>|alert\("fixture"\)/);
});

test("carousel slides render distinct roles, infer them for legacy drafts and show progress", () => {
	const roleOf = (html: string) =>
		sections(html).map((section) => section.match(/role-(\w+)/)?.[1]);
	assert.deepEqual(roleOf(renderVisualHtml(roles)), [
		"cover",
		"hook",
		"data",
		"checklist",
		"cta",
	]);
	const legacy = visualSpec.parse({ kind: "carousel", slides: plainSlides });
	assert.deepEqual(roleOf(renderVisualHtml(legacy)), [
		"cover",
		"hook",
		"data",
		"story",
		"cta",
	]);
	const carousel = visuals[4];
	assert.ok(carousel);
	assert.deepEqual(roleOf(renderVisualHtml(carousel)), ["cover", "hook"]);

	const html = renderVisualHtml(roles);
	const [cover, hook, data, checklist, cta] = sections(html);
	assert.match(cover ?? "", /<h1>Five lease terms/);
	assert.match(hook ?? "", /<div class="story"><p>Operating expenses/);
	assert.match(
		data ?? "",
		/<div class="hero"><p class="stat">\$106,946<\/p><\/div><div class="commentary">/,
	);
	assert.deepEqual(
		[...(checklist ?? "").matchAll(/<li>([^<]+)<\/li>/g)].map(
			([, item]) => item,
		),
		checklistItems,
	);
	assert.match(
		cta ?? "",
		/<div class="close"><p class="eyebrow">Next step<\/p><h1>Get a second read/,
	);
	assert.match(html, /\.carousel\.role-hook \{ background: #00224D/);
	assert.match(html, /\.role-cover h1 \{ font-size: 88px/);
	for (const [index, section] of sections(html).entries()) {
		assert.match(section, new RegExp(`${index + 1} / 5</span>`));
		assert.equal(section.match(/<circle /g)?.length, 5);
		assert.equal(section.match(/<circle [^>]*fill="#F57F29"/g)?.length, 1);
	}
	const single = renderVisualHtml(roles, { slideIndex: 4 });
	assert.deepEqual(roleOf(single), ["cta"]);
	assert.match(single, /5 \/ 5/);

	const slide = plainSlides[0];
	for (const invalid of [
		{ ...slide, items: checklistItems },
		{ ...slide, role: "checklist" },
		{ ...slide, role: "checklist", items: checklistItems.slice(0, 1) },
		{ ...slide, role: "checklist", items: [...checklistItems, "Six", "Seven"] },
		{ ...slide, role: "checklist", items: ["x".repeat(121), "Second"] },
		{ ...slide, role: "closing" },
	])
		assert.equal(
			visualSpec.safeParse({ kind: "carousel", slides: [invalid, slide] })
				.success,
			false,
			JSON.stringify(invalid).slice(0, 80),
		);
});

test("offline Chromium lays out the new editorial formats inside the portrait safe zone", (t) => {
	const chromium = offlineChromium(t);
	if (!chromium) return;
	for (const spec of [
		curve,
		singleCurve,
		diverging,
		sixLongCorridors,
		photo,
		roles,
	]) {
		using temp = mkdtempDisposableSync(
			join(tmpdir(), "marketing-formats-test-"),
		);
		const measurements = z
			.array(geometry)
			.parse(
				chromium({ html: renderVisualHtml(spec), format: "photo" }, temp.path),
			);
		assert.equal(measurements.length, spec.kind === "carousel" ? 5 : 1);
		assert.deepEqual(layoutFindings(measurements, 32), [], spec.kind);
		assert.deepEqual(jpegSize(readFileSync(join(temp.path, "slide-001.jpg"))), {
			width: 1080,
			height: 1350,
		});
	}
});
