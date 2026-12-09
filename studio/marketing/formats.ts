import { z } from "zod";
import { copyBlock, normalizedCopy } from "./quality.ts";

const line = z.string().trim().min(1);
const eyebrow = line.max(55);
const headline = line.max(100);
const source = line.max(180);
const citations = copyBlock.shape.citations.optional();
const editorial = {
	eyebrow,
	headline,
	subtitle: line.max(150).optional(),
	source,
	citations,
};
const comparison = z.strictObject({
	label: line.max(50),
	left: line.max(24),
	right: line.max(24),
});
const carouselSlide = z
	.strictObject({
		tag: eyebrow,
		headline,
		body: line.max(380),
		stat: line.max(36).optional(),
		role: z.enum(["cover", "hook", "data", "checklist", "cta"]).optional(),
		items: z.array(line.max(120)).min(2).max(5).optional(),
		source: source.optional(),
		citations,
	})
	.refine(({ role, items }) => (role === "checklist") === Boolean(items), {
		message: "Checklist slides, and only checklist slides, list items",
		path: ["items"],
	});
const accent = z.enum(["orange", "emerald", "cyan", "parchment"]);
const accents: Record<z.infer<typeof accent>, string> = {
	orange: "#F57F29",
	emerald: "#3DDC97",
	cyan: "#5CE1E6",
	parchment: "#FFFAF0",
};
const curveSeries = z.strictObject({
	label: line.max(24),
	values: z.array(z.number()).min(3).max(12),
	display_value: line.max(12).optional(),
	accent,
});
const stat = z.strictObject({ label: line.max(28), value: line.max(14) });

export const visualSpec = z.discriminatedUnion("kind", [
	z
		.strictObject({
			kind: z.literal("curve_chart"),
			...editorial,
			x_labels: z.array(line.max(12)).min(3).max(12),
			series: z.array(curveSeries).min(1).max(2),
			gap_callout: stat.optional(),
			takeaway: line.max(150),
		})
		.refine(
			({ x_labels, series }) =>
				series.every(({ values }) => values.length === x_labels.length) &&
				new Set(series.map(({ accent }) => accent)).size === series.length,
			{
				message: "Each series needs one value per x label and its own accent",
				path: ["series"],
			},
		),
	z.strictObject({
		kind: z.literal("photo_frame"),
		...editorial,
		image_data_uri: z
			.string()
			.max(12_000_000)
			.regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
		image_alt: line.max(200),
		stat_badge: stat.optional(),
		takeaway: line.max(150),
	}),
	z.strictObject({
		kind: z.literal("chart"),
		...editorial,
		subtitle: line.max(150),
		bars: z
			.array(
				z.strictObject({
					label: line.max(48),
					value: z.number(),
					display_value: line.max(24).optional(),
					highlight: z.boolean().optional(),
				}),
			)
			.min(1)
			.max(6),
		takeaway: line.max(150),
	}),
	z.strictObject({
		kind: z.literal("corridor_map"),
		...editorial,
		corridors: z
			.array(
				z.strictObject({
					label: line.max(60),
					count: z.int().nonnegative(),
					stage: line.max(35),
					category: line.max(35),
					highlight: z.boolean().optional(),
				}),
			)
			.min(1)
			.max(6),
		takeaway: line.max(150),
	}),
	z.strictObject({
		kind: z.literal("lease_redline"),
		...editorial,
		clause_title: line.max(65),
		trap_wording: line.max(250),
		revised_wording: line.max(250),
		impact: line.max(115),
	}),
	z.strictObject({
		kind: z.literal("ledger"),
		...editorial,
		left_label: line.max(32),
		right_label: line.max(32),
		rows: z.array(comparison).min(1).max(6),
		total: comparison,
	}),
	z.strictObject({
		kind: z.literal("carousel"),
		slides: z.array(carouselSlide).min(2).max(8),
	}),
]);

type VisualSpec = z.infer<typeof visualSpec>;

export function instagramCoverFindings(
	headlines: readonly string[],
	slideCount = headlines.length,
) {
	if (headlines.length < 2 && slideCount < 2) return [];
	const first = normalizedCopy(headlines[0] ?? "").join(" ");
	const second = normalizedCopy(headlines[1] ?? "").join(" ");
	return second && second !== first
		? []
		: ["Instagram slide 2 needs its own standalone headline"];
}

const escaped: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
function escapeHtml(text: string) {
	return text.replace(
		/[&<>"']/g,
		(character) => escaped[character] ?? character,
	);
}

const decimal = new Intl.NumberFormat("en-US", {
	maximumSignificantDigits: 21,
});
function displayValue(bar: {
	value: number;
	display_value?: string | undefined;
}) {
	return bar.display_value ?? decimal.format(bar.value);
}
function endValue(series: z.infer<typeof curveSeries>) {
	return series.display_value ?? decimal.format(series.values.at(-1) ?? 0);
}

export function visualCopyBlocks(
	spec: VisualSpec,
): z.infer<typeof copyBlock>[] {
	if (spec.kind === "carousel")
		return spec.slides.map(
			({ tag, headline, body, stat, items = [], source, citations }) => ({
				text: [tag, headline, stat, body, ...items, source]
					.filter(Boolean)
					.join("\n"),
				citations: citations ?? [],
			}),
		);
	const text = [spec.eyebrow, spec.headline, spec.subtitle];
	switch (spec.kind) {
		case "curve_chart":
			text.push(...spec.x_labels);
			for (const series of spec.series)
				text.push(series.label, endValue(series));
			if (spec.gap_callout)
				text.push(spec.gap_callout.label, spec.gap_callout.value);
			text.push(spec.takeaway);
			break;
		case "photo_frame":
			text.push(spec.image_alt);
			if (spec.stat_badge)
				text.push(spec.stat_badge.label, spec.stat_badge.value);
			text.push(spec.takeaway);
			break;
		case "chart":
			for (const bar of spec.bars) text.push(bar.label, displayValue(bar));
			text.push(spec.takeaway);
			break;
		case "corridor_map":
			for (const row of spec.corridors)
				text.push(
					row.label,
					row.category,
					row.stage,
					decimal.format(row.count),
				);
			text.push(spec.takeaway);
			break;
		case "lease_redline":
			text.push(
				spec.clause_title,
				spec.trap_wording,
				spec.revised_wording,
				spec.impact,
			);
			break;
		case "ledger":
			text.push(spec.left_label, spec.right_label);
			for (const row of [...spec.rows, spec.total])
				text.push(row.label, row.left, row.right);
			break;
	}
	return [
		{
			text: [...text, spec.source].filter(Boolean).join("\n"),
			citations: spec.citations ?? [],
		},
	];
}

function barSvg(start: number, end: number, axis: number, highlight?: boolean) {
	const x = Math.min(start, end) * 100;
	const width = Math.abs(start - end) * 100;
	return `<svg class="bar" width="100%" height="26" aria-hidden="true">
		<rect x="0" y="12" width="100%" height="2" fill="#4A5963"/>
		<rect x="${x}%" y="1" width="${width}%" height="24" fill="${highlight ? "#F57F29" : "#00224D"}" stroke="#00224D" stroke-width="2"/>
		<line x1="${axis * 100}%" x2="${axis * 100}%" y1="0" y2="26" stroke="#00224D" stroke-width="2"/>
	</svg>`;
}

function takeaway(text: string) {
	return `<p class="takeaway">${escapeHtml(text)}</p>`;
}

type Point = readonly [number, number];
const round = (value: number) => Math.round(value * 10) / 10;

// Steffen's monotone cubic: the smoothed curve never overshoots the data it plots.
function curveSegments(points: readonly Point[]) {
	const pairs = points
		.slice(1)
		.map((end, i) => [points[i] ?? end, end] as const);
	const slopes = pairs.map(([[x0, y0], [x1, y1]]) => (y1 - y0) / (x1 - x0));
	const tangents = points.map((_, i) => {
		const before = slopes[i - 1] ?? slopes[i] ?? 0;
		const after = slopes[i] ?? before;
		return (
			(Math.sign(before) + Math.sign(after)) *
			Math.min(Math.abs(before), Math.abs(after), Math.abs(before + after) / 4)
		);
	});
	return pairs.map(([[x0, y0], [x1, y1]], i) => {
		const third = (x1 - x0) / 3;
		return {
			from: `${round(x0)} ${round(y0)}`,
			c1: `${round(x0 + third)} ${round(y0 + (tangents[i] ?? 0) * third)}`,
			c2: `${round(x1 - third)} ${round(y1 - (tangents[i + 1] ?? 0) * third)}`,
			to: `${round(x1)} ${round(y1)}`,
		};
	});
}

function curvePath(points: readonly Point[]) {
	const segments = curveSegments(points);
	return `M${segments[0]?.from}${segments.map(({ c1, c2, to }) => `C${c1} ${c2} ${to}`).join("")}`;
}

function reversedCurve(points: readonly Point[]) {
	const segments = curveSegments(points);
	return `L${segments.at(-1)?.to}${segments
		.map(({ from, c1, c2 }) => `C${c2} ${c1} ${from}`)
		.reverse()
		.join("")}`;
}

const plot = { width: 640, height: 300, inset: 60, top: 18, bottom: 14 };
const endLabel = { height: 84, gap: 92, valueCenter: 17 };

function endLabelTops(ends: readonly number[]) {
	const lowest = plot.height - endLabel.height;
	const tops = ends.map((y) =>
		Math.min(Math.max(y - endLabel.valueCenter, 0), lowest),
	);
	const [a, b] = tops;
	if (a !== undefined && b !== undefined && Math.abs(a - b) < endLabel.gap) {
		const middle = (a + b) / 2;
		const direction = a <= b ? 1 : -1;
		tops[0] = middle - (direction * endLabel.gap) / 2;
		tops[1] = middle + (direction * endLabel.gap) / 2;
	}
	const floor = Math.min(...tops);
	const ceiling = lowest - Math.max(...tops);
	const shift = floor < 0 ? -floor : Math.min(0, ceiling);
	return tops.map((top) => round(top + shift));
}

function curveChartBody(spec: Extract<VisualSpec, { kind: "curve_chart" }>) {
	const values = spec.series.flatMap((series) => series.values);
	const low = Math.min(0, ...values);
	const high = Math.max(0, ...values);
	const last = spec.x_labels.length - 1;
	const bottom = plot.height - plot.bottom;
	const x = (index: number) =>
		plot.inset + (index * (plot.width - 2 * plot.inset)) / last;
	const y = (value: number) =>
		plot.top + ((high - value) / (high - low || 1)) * (bottom - plot.top);
	const lines = spec.series.map((series) =>
		series.values.map((value, index): Point => [x(index), y(value)]),
	);
	const [first = [], second] = lines;
	const ends = lines.map((points) => points.at(-1)?.[1] ?? 0);
	const tops = endLabelTops(ends);
	const edge = round(x(last));
	const grid = [0, 1, 2, 3, 4].map((step) => {
		const level = round(plot.top + ((bottom - plot.top) * step) / 4);
		return `<line x1="0" x2="${plot.width}" y1="${level}" y2="${level}" stroke="#FFFAF0" stroke-opacity=".14"/>`;
	});
	const area = second
		? `${curvePath(first)}${reversedCurve(second)}Z`
		: `${curvePath(first)}L${edge} ${round(y(0))}L${round(x(0))} ${round(y(0))}Z`;
	const tint = second ? "#FFFAF0" : accents[spec.series[0]?.accent ?? "orange"];
	const gap =
		spec.gap_callout && second
			? `<line x1="${edge}" x2="${edge}" y1="${round(ends[0] ?? 0)}" y2="${round(ends[1] ?? 0)}" stroke="#FFFAF0" stroke-width="2" stroke-dasharray="6 6"/>`
			: "";
	const step = Math.ceil(last / 4);
	const ticks = spec.x_labels.flatMap((label, index) =>
		index === last || (index % step === 0 && last - index >= step)
			? [
					`<li style="left:${round(x(index) - plot.inset)}px">${escapeHtml(label)}</li>`,
				]
			: [],
	);
	const marks = spec.series.map((series, i) => {
		const color = accents[series.accent];
		const end = ends[i] ?? 0;
		return `<path d="${curvePath(lines[i] ?? [])}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
			<path d="M${edge + 10} ${round(end)}L${plot.width} ${round((tops[i] ?? 0) + endLabel.valueCenter)}" fill="none" stroke="${color}" stroke-opacity=".6" stroke-width="2"/>
			<circle cx="${edge}" cy="${round(end)}" r="8" fill="${color}" stroke="#00224D" stroke-width="3"/>`;
	});
	const labels = spec.series.map(
		(series, i) =>
			`<li style="top:${tops[i]}px;color:${accents[series.accent]}"><strong>${escapeHtml(endValue(series))}</strong><span>${escapeHtml(series.label)}</span></li>`,
	);
	const callout = spec.gap_callout
		? `<p class="gap"><span>${escapeHtml(spec.gap_callout.label)}</span><strong>${escapeHtml(spec.gap_callout.value)}</strong></p>`
		: "";
	return `<div class="graphic"><figure class="curve">${callout}<div class="plot">
		<svg width="${plot.width}" height="${plot.height}" aria-hidden="true">${grid.join("")}
			<line x1="0" x2="${plot.width}" y1="${round(y(0))}" y2="${round(y(0))}" stroke="#B8C4CE" stroke-width="2"/>
			${lines[0]?.map(([tick]) => `<line x1="${round(tick)}" x2="${round(tick)}" y1="${bottom}" y2="${bottom + 8}" stroke="#B8C4CE" stroke-width="2"/>`).join("")}
			<path d="${area}" fill="${tint}" fill-opacity=".14"/>${gap}${marks.join("")}
		</svg><ol class="ends">${labels.join("")}</ol></div>
		<ol class="ticks">${ticks.join("")}</ol></figure>${takeaway(spec.takeaway)}</div>`;
}

const mapSize = { width: 956, height: 150 };

function corridorMap(
	corridors: Extract<VisualSpec, { kind: "corridor_map" }>["corridors"],
) {
	const span = mapSize.width - 160;
	const pins = corridors.map(
		(_, i): Point => [
			corridors.length === 1
				? mapSize.width / 2
				: 80 + (i * span) / (corridors.length - 1),
			i % 2 ? 80 : 52,
		],
	);
	const route: Point[] = [[0, 70], ...pins, [mapSize.width, 58]];
	const coast = [0, 1, 2, 3, 4, 5, 6].map(
		(i): Point => [(i * mapSize.width) / 6, i % 2 ? 130 : 118],
	);
	const meridians = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(
		(i) =>
			`<line x1="${i * 80}" x2="${i * 80}" y1="0" y2="${mapSize.height}" stroke="#4A5963" stroke-opacity=".14" stroke-dasharray="2 6"/>`,
	);
	return `<div class="map"><svg width="${mapSize.width}" height="${mapSize.height}" aria-hidden="true">${meridians.join("")}
		<path d="${curvePath(coast)}L${mapSize.width} ${mapSize.height}L0 ${mapSize.height}Z" fill="#00224D" fill-opacity=".09"/>
		<path d="${curvePath(coast)}" fill="none" stroke="#00224D" stroke-opacity=".35" stroke-width="2"/>
		<path d="${curvePath(route)}" fill="none" stroke="#FFFAF0" stroke-width="16" stroke-linecap="round"/>
		<path d="${curvePath(route)}" fill="none" stroke="#4A5963" stroke-width="6" stroke-linecap="round"/>
	</svg><ol>${corridors
		.map(
			(row, i) =>
				`<li class="${pinClass(row.highlight)}" style="left:${round(pins[i]?.[0] ?? 0)}px;top:${pins[i]?.[1] ?? 0}px">${i + 1}</li>`,
		)
		.join("")}</ol></div>`;
}

function pinClass(highlight?: boolean) {
	return highlight ? "pin hot" : "pin";
}

function visualBody(spec: Exclude<VisualSpec, { kind: "carousel" }>) {
	switch (spec.kind) {
		case "curve_chart":
			return curveChartBody(spec);
		case "photo_frame": {
			const badge = spec.stat_badge
				? `<p class="badge"><span>${escapeHtml(spec.stat_badge.label)}</span><strong>${escapeHtml(spec.stat_badge.value)}</strong></p>`
				: "";
			return `<figure class="frame"><div class="viewport"><img src="${escapeHtml(spec.image_data_uri)}" alt="${escapeHtml(spec.image_alt)}">${badge}</div>
				<figcaption>${escapeHtml(spec.takeaway)}</figcaption></figure>`;
		}
		case "chart": {
			const values = spec.bars.map(({ value }) => value);
			const scale = Math.max(1, ...values.map(Math.abs));
			const min = Math.min(0, ...values) / scale;
			const max = Math.max(0, ...values) / scale;
			const position = (value: number) =>
				(value / scale - min) / (max - min || 1);
			const axis = position(0);
			return `<div class="graphic"><ul class="chart">${spec.bars
				.map(
					(bar) =>
						`<li><span>${escapeHtml(bar.label)}</span>${barSvg(axis, position(bar.value), axis, bar.highlight)}<strong>${escapeHtml(displayValue(bar))}</strong></li>`,
				)
				.join("")}</ul>${takeaway(spec.takeaway)}</div>`;
		}
		case "corridor_map": {
			const peak = Math.max(1, ...spec.corridors.map(({ count }) => count));
			return `<div class="graphic">${corridorMap(spec.corridors)}<ul class="corridors">${spec.corridors
				.map(
					(row, i) =>
						`<li><span class="${pinClass(row.highlight)}">${i + 1}</span><strong>${escapeHtml(row.label)}</strong>
				<div class="density">${barSvg(0, row.count / peak, 0, row.highlight)}<strong>${decimal.format(row.count)}</strong><span class="category">${escapeHtml(row.category)}</span></div>
				<span class="stage">${escapeHtml(row.stage)}</span></li>`,
				)
				.join("")}</ul>${takeaway(spec.takeaway)}</div>`;
		}
		case "lease_redline":
			return `<article class="redline"><h2>${escapeHtml(spec.clause_title)}</h2><div class="clause">
				<div><p class="label">Trap wording</p><p><del>${escapeHtml(spec.trap_wording)}</del></p>
				<p class="label">Revised wording</p><p><mark>${escapeHtml(spec.revised_wording)}</mark></p></div>
				<aside><p class="label">Impact</p><strong>${escapeHtml(spec.impact)}</strong></aside>
			</div></article>`;
		case "ledger":
			return `<table><colgroup><col class="line-item"><col><col></colgroup>
				<thead><tr><th scope="col">Cost item</th><th scope="col">${escapeHtml(spec.left_label)}</th><th scope="col">${escapeHtml(spec.right_label)}</th></tr></thead>
				<tbody>${spec.rows.map(ledgerRow).join("")}</tbody><tfoot>${ledgerRow(spec.total)}</tfoot>
			</table>`;
	}
}

function ledgerRow(row: z.infer<typeof comparison>) {
	return `<tr><th scope="row">${escapeHtml(row.label)}</th><td>${escapeHtml(row.left)}</td><td>${escapeHtml(row.right)}</td></tr>`;
}

function header(tag: string, headline: string, subtitle?: string) {
	return `<header><svg class="rule" width="100%" height="8" aria-hidden="true">
		<rect width="100%" height="8" fill="#00224D"/><rect width="72" height="8" fill="#F57F29"/>
	</svg><p class="eyebrow">${escapeHtml(tag)}</p><h1>${escapeHtml(headline)}</h1>${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ""}</header>`;
}

function footer(text: string | undefined, mark: string, count = "") {
	return `<footer><p>${text ? escapeHtml(text) : ""}</p>${mark}${count}</footer>`;
}

type Slide = z.infer<typeof carouselSlide>;

function slideRole(slide: Slide, index: number, count: number) {
	if (slide.role) return slide.role;
	if (index === 0) return "cover";
	if (index === 1) return "hook";
	if (index === count - 1) return "cta";
	return slide.stat ? "data" : "story";
}

function progress(index: number, count: number) {
	const dots = Array.from({ length: count }, (_, i) =>
		i === index
			? `<circle cx="${i * 20 + 7}" cy="7" r="6" fill="#F57F29"/>`
			: `<circle cx="${i * 20 + 7}" cy="7" r="5" ${i < index ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2"'}/>`,
	);
	return `<span class="progress"><svg width="${count * 20 - 6}" height="14" aria-hidden="true">${dots.join("")}</svg>${index + 1} / ${count}</span>`;
}

function slidePanel(slide: Slide, index: number, count: number, mark: string) {
	const role = slideRole(slide, index, count);
	const stat = slide.stat
		? `<p class="stat">${escapeHtml(slide.stat)}</p>`
		: "";
	const body = `<p>${escapeHtml(slide.body)}</p>`;
	const content =
		role === "cta"
			? `<div class="close"><p class="eyebrow">${escapeHtml(slide.tag)}</p><h1>${escapeHtml(slide.headline)}</h1>${stat}${body}</div>`
			: `${header(slide.tag, slide.headline)}${
					role === "data"
						? `${stat ? `<div class="hero">${stat}</div>` : ""}<div class="commentary">${body}</div>`
						: role === "checklist"
							? `<div class="checklist">${body}<ol>${(slide.items ?? []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol></div>`
							: `<div class="story">${stat}${body}</div>`
				}`;
	return `<section class="carousel role-${role}" data-marketing-slide>${content}
		${footer(slide.source, mark, progress(index, count))}</section>`;
}

export function renderVisualHtml(
	input: VisualSpec,
	options?: {
		brandMarkDataUri?: string | undefined;
		brandLabel?: string | undefined;
		slideIndex?: number | undefined;
	},
) {
	const spec = visualSpec.parse(input);
	const uri = options?.brandMarkDataUri;
	const mark =
		uri &&
		/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/.test(
			uri,
		)
			? `<img src="${escapeHtml(uri)}" alt="${escapeHtml(options?.brandLabel ?? "")}">`
			: "";
	const panels =
		spec.kind === "carousel"
			? spec.slides
					.map((slide, index) =>
						options?.slideIndex === undefined || options.slideIndex === index
							? slidePanel(slide, index, spec.slides.length, mark)
							: "",
					)
					.join("")
			: `<section data-marketing-slide>${header(spec.eyebrow, spec.headline, spec.subtitle)}
			${visualBody(spec)}${footer(spec.source, mark)}
		</section>`;
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>Editorial visual</title><style>${styles}</style></head><body><main>${panels}</main></body></html>`;
}

const styles = `
	@page { size: 1080px 1350px; margin: 0; }
	* { box-sizing: border-box; }
	body { margin: 0; color: #00224D; font: 30px/1.25 system-ui, sans-serif; }
	section { width: 1080px; height: 1350px; padding: 56px 62px; overflow: hidden;
		background: #FFFAF0; display: flex; flex-direction: column; gap: 34px;
		break-inside: avoid; print-color-adjust: exact; }
	section + section { break-before: page; }
	.rule { display: block; margin-bottom: 28px; }
	p, h1, h2, ul { margin: 0; }
	p, th, td, span, strong, h1, h2 { overflow-wrap: anywhere; }
	.eyebrow, .label { color: #4A5963; font-size: 23px; font-weight: 750;
		letter-spacing: .11em; text-transform: uppercase; }
	h1 { margin-top: 14px; font: 850 65px/1.02 "Arial Narrow", system-ui, sans-serif;
		letter-spacing: -.045em; text-wrap: balance; }
	h2 { font-size: 36px; margin-bottom: 28px; }
	.subtitle { margin-top: 19px; color: #4A5963; font-size: 30px; }
	footer { border-top: 2px solid #4A5963; margin-top: auto; padding-top: 17px; display: flex;
		align-items: center; gap: 23px; color: #4A5963; font-size: 23px; }
	footer p { flex: 1; }
	footer img { width: 140px; height: 60px; object-fit: contain; object-position: right center; }
	footer span { font-weight: 800; white-space: nowrap; }
	.graphic ul { list-style: none; padding: 0; border-top: 2px solid #4A5963; }
	.graphic ul > li { display: grid; align-items: center; gap: 20px; padding: 12px 0;
		min-height: 80px; border-bottom: 1px solid #4A5963; font-size: 28px; }
	.chart li { grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, .65fr); }
	.chart li strong, .density strong { text-align: right; font-variant-numeric: tabular-nums; }
	.bar { display: block; overflow: hidden; }
	.corridors li:nth-child(odd) { background: #F4EDDF; }
	.category { grid-column: 1 / -1; color: #4A5963; font-size: 20px; line-height: 1.1; }
	.density { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .5fr); gap: 4px 13px; align-items: center; }
	.stage { justify-self: end; background: #00224D; color: #FFFAF0;
		padding: 7px 11px; font-size: 20px; font-weight: 750; text-transform: uppercase; }
	.takeaway { margin-top: 30px; padding: 17px 22px; border-left: 8px solid #F57F29;
		background: #F4EDDF; font-size: 30px; font-weight: 750; }
	.redline { background: #F4EDDF; border-top: 2px solid #00224D; padding: 26px; }
	.clause { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(0, 1fr); gap: 26px; }
	.clause .label { margin-bottom: 8px; }
	.clause div p:nth-child(3) { margin-top: 28px; }
	del { color: #4A5963; text-decoration-thickness: 2px; }
	mark { background: #F57F29; color: #00224D; }
	aside { border-left: 2px solid #00224D; padding-left: 22px; }
	table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
	.line-item { width: 43%; }
	th, td { padding: 14px 13px; border-bottom: 1px solid #4A5963; text-align: right; }
	tr th:first-child { text-align: left; }
	thead { background: #00224D; color: #FFFAF0; font-size: 25px; }
	tbody tr:nth-child(odd) { background: #F4EDDF; }
	tfoot { background: #F57F29; color: #00224D; font-weight: 800; border-top: 3px solid #00224D; }
	.carousel:nth-child(even) { background: #F4EDDF; }
	.story { margin: auto 0; border-left: 8px solid #F57F29; padding: 10px 0 10px 26px;
		font-size: 40px; line-height: 1.34; }
	.stat { font-size: 72px; font-weight: 850; letter-spacing: -.045em; line-height: 1.04; margin-bottom: 24px; }
	.curve { margin: 0; background: #00224D; color: #FFFAF0; padding: 26px 24px 18px; }
	.gap { display: flex; align-items: baseline; gap: 18px; margin-bottom: 18px; }
	.gap span, .badge span { color: #B8C4CE; font-size: 21px; font-weight: 750; letter-spacing: .11em; text-transform: uppercase; }
	.gap strong { color: #F57F29; font-size: 44px; font-weight: 850; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
	.plot { display: grid; grid-template-columns: 640px minmax(0, 1fr); column-gap: 14px; }
	.plot svg { display: block; }
	.curve ol { list-style: none; margin: 0; padding: 0; position: relative; }
	.ends { height: 300px; }
	.ends li { position: absolute; left: 0; right: 0; display: grid; gap: 2px; }
	.ends strong { font-size: 28px; font-weight: 850; line-height: 34px; font-variant-numeric: tabular-nums; }
	.ends span { color: #C9D3DB; font-size: 19px; line-height: 23px; }
	.curve .ticks { width: 640px; height: 54px; margin-top: 6px; }
	.ticks li { position: absolute; top: 0; width: 120px; text-align: center; color: #C9D3DB; font-size: 20px; line-height: 24px; }
	.map { position: relative; height: 150px; margin-bottom: 18px; background: #F4EDDF; }
	.map svg { display: block; }
	.map ol { list-style: none; margin: 0; padding: 0; }
	.map .pin { position: absolute; margin: -22px 0 0 -22px; }
	.pin { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%;
		border: 3px solid #FFFAF0; background: #00224D; color: #FFFAF0; font-size: 21px; font-weight: 850; }
	.pin.hot { background: #F57F29; color: #00224D; box-shadow: 0 0 0 9px rgba(245, 127, 41, .28); }
	.corridors .pin { width: 40px; height: 40px; border-width: 0; font-size: 19px; }
	.graphic .corridors li { grid-template-columns: 40px minmax(0, 2fr) minmax(0, 1fr) minmax(0, .8fr);
		min-height: 0; padding: 9px 14px; gap: 14px; font-size: 24px; line-height: 1.2; }
	.frame { flex: 1; min-height: 0; margin: 0; display: flex; flex-direction: column; border: 2px solid #00224D; }
	.viewport { position: relative; flex: 1; min-height: 300px; overflow: hidden; background: #00224D; }
	.viewport img { display: block; width: 100%; height: 100%; object-fit: cover; }
	.badge { position: absolute; left: 24px; bottom: 24px; display: grid; gap: 4px; max-width: 420px;
		padding: 16px 22px; background: #00224D; border-left: 8px solid #F57F29; }
	.badge strong { color: #F57F29; font-size: 52px; font-weight: 850; line-height: 1.05; letter-spacing: -.03em; }
	figcaption { background: #00224D; color: #FFFAF0; border-top: 8px solid #F57F29; padding: 20px 26px;
		font-size: 30px; font-weight: 750; }
	.progress { display: flex; align-items: center; gap: 14px; }
	.role-cover header { border-left: 14px solid #F57F29; padding-left: 32px; }
	.role-cover .rule { display: none; }
	.role-cover h1 { font-size: 88px; }
	.role-cover .story { border: 0; padding-left: 46px; font-size: 36px; }
	.carousel.role-hook { background: #00224D; color: #FFFAF0; }
	.role-hook .eyebrow, .role-hook footer { color: #B8C4CE; border-color: #B8C4CE; }
	.role-hook .rule rect:first-child { fill: #4A5963; }
	.role-hook h1 { font-size: 78px; }
	.role-hook .stat { color: #F57F29; }
	.hero { margin-inline: -62px; padding: 30px 62px; background: #F57F29; }
	.hero .stat { margin: 0; font-size: 100px; color: #00224D; }
	.commentary { margin: auto 0; font-size: 34px; line-height: 1.34; }
	.checklist { display: grid; gap: 20px; margin: auto 0; font-size: 28px; }
	.checklist ol { list-style: none; padding: 0; margin: 0; counter-reset: item; border-top: 2px solid #4A5963; }
	.checklist li { counter-increment: item; display: grid; grid-template-columns: 56px minmax(0, 1fr);
		gap: 20px; align-items: center; padding: 13px 0; border-bottom: 1px solid #4A5963; font-size: 30px; font-weight: 650; }
	.checklist li::before { content: counter(item, decimal-leading-zero); display: grid; place-items: center;
		height: 56px; background: #00224D; color: #FFFAF0; font-weight: 850; }
	.carousel.role-cta { background: #F4EDDF; }
	.close { margin: auto 0; display: flex; flex-direction: column; align-items: center; gap: 24px;
		padding: 54px 48px; background: #FFFAF0; border-top: 10px solid #F57F29; text-align: center; font-size: 34px; }
	.close h1 { margin: 0; }
	.close .stat { margin: 0; padding: 12px 30px; border-radius: 999px; background: #F57F29; font-size: 44px; }
`;
