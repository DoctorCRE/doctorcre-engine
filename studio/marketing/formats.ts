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
const carouselSlide = z.strictObject({
	tag: eyebrow,
	headline,
	body: line.max(380),
	stat: line.max(36).optional(),
	source: source.optional(),
	citations,
});

export const visualSpec = z.discriminatedUnion("kind", [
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

export function visualCopyBlocks(
	spec: VisualSpec,
): z.infer<typeof copyBlock>[] {
	if (spec.kind === "carousel")
		return spec.slides.map(
			({ tag, headline, body, stat, source, citations }) => ({
				text: [tag, headline, stat, body, source].filter(Boolean).join("\n"),
				citations: citations ?? [],
			}),
		);
	const text = [spec.eyebrow, spec.headline, spec.subtitle];
	switch (spec.kind) {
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

function visualBody(spec: Exclude<VisualSpec, { kind: "carousel" }>) {
	switch (spec.kind) {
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
			return `<div class="graphic"><ul class="corridors">${spec.corridors
				.map(
					(row) =>
						`<li><div><strong>${escapeHtml(row.label)}</strong><span class="category">${escapeHtml(row.category)}</span></div>
				<div class="density">${barSvg(0, row.count / peak, 0, row.highlight)}<strong>${decimal.format(row.count)}</strong></div>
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
					.map(({ tag, headline, stat, body, source }, index) =>
						options?.slideIndex === undefined || options.slideIndex === index
							? `<section class="carousel" data-marketing-slide>${header(tag, headline)}
				<div class="story">${stat ? `<p class="stat">${escapeHtml(stat)}</p>` : ""}<p>${escapeHtml(body)}</p></div>
				${footer(source, mark, `<span>${index + 1} / ${spec.slides.length}</span>`)}
			</section>`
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
	.graphic li { display: grid; align-items: center; gap: 20px; padding: 12px 0;
		min-height: 80px; border-bottom: 1px solid #4A5963; font-size: 28px; }
	.chart li { grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, .65fr); }
	.chart li strong, .density strong { text-align: right; font-variant-numeric: tabular-nums; }
	.bar { display: block; overflow: hidden; }
	.corridors li { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, .7fr); }
	.corridors li:nth-child(odd) { background: #F4EDDF; }
	.corridors li { padding-inline: 14px; }
	.category { display: block; color: #4A5963; font-size: 21px; }
	.density { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .65fr); gap: 13px; align-items: center; }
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
`;
