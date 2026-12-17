import { execFile } from "node:child_process";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { brandFirewall } from "../../engine/marketing/brand-firewall.ts";
import { postTextLinks } from "../../engine/marketing/identifier-scan.ts";
import { xWeightedLength } from "../../engine/marketing/platforms/rules.ts";

export const score = z.number().min(0).max(1);
const finding = z.string().min(1);
export const assessment = z.object({
	provider: z.string().min(1),
	findings: z.array(finding),
});
export const copyCritique = z.strictObject({
	passed: z.boolean(),
	checks: z.strictObject({
		scroll_stop: z.boolean(),
		rule_of_one: z.boolean(),
		specificity: z.boolean(),
		platform_native: z.boolean(),
		counterpart_respect: z.boolean(),
	}),
	findings: z.array(finding),
});

export function copyCriticFindings(result: z.infer<typeof copyCritique>) {
	const failed = Object.entries(result.checks)
		.filter(([, passed]) => !passed)
		.map(([check]) => `Copy critic: ${check.replaceAll("_", " ")}`);
	if (result.passed && !failed.length) return [];
	return result.findings.length
		? result.findings
		: failed.length
			? failed
			: ["Copy critic rejected the draft"];
}

type Check =
	| "writing_lint"
	| "compliance_firewall"
	| "ai_writing_detector"
	| "visual_layout"
	| "ai_image_detector"
	| "visual_critic";
export type Receipt = {
	check_kind: Check;
	attempt: number;
	provider: string;
	result: "passed" | "flagged" | "not_scored_short";
	findings: string[];
	score?: number | null;
	threshold?: number;
	word_count?: number;
};

export function receipt(
	check_kind: Check,
	attempt: number,
	provider: string,
	findings: string[],
): Receipt {
	return {
		check_kind,
		attempt,
		provider,
		result: findings.length ? "flagged" : "passed",
		findings,
	};
}

export const copyBlock = z.strictObject({
	text: z.string().min(1),
	citations: z.array(
		z.strictObject({ number: z.string().min(1), source: z.string().min(1) }),
	),
});

export const voiceRule = z.strictObject({
	banned_openers: z.array(z.string().min(1)),
	banned_patterns: z.array(z.string().min(1)),
});

export function stripLinkPlaceholders(
	text: string,
	placeholders: readonly string[],
	replacement = " ",
) {
	if (!placeholders.length) return text;
	const tokens = placeholders
		.toSorted((a, b) => b.length - a.length)
		.map(RegExp.escape);
	return text.replace(new RegExp(tokens.join("|"), "g"), replacement);
}

export function normalizedCopy(text: string) {
	return (
		text
			.normalize("NFKC")
			.toLowerCase()
			.match(/[\p{L}\p{N}]+/gu) ?? []
	);
}

export function platformCtaFindings(
	platform: string,
	blocks: readonly { text: string }[],
) {
	if (platform !== "linkedin" && platform !== "facebook") return [];
	return blocks.some(({ text }) =>
		/\blink\s+in\s+(?:(?:my|our|the)\s+)?bio\b/iu.test(text),
	)
		? [
				"Replace the bio-link call to action with a comment, message, or direct link",
			]
		: [];
}

export function checkBeatOneRedundancy(
	onScreenText: string,
	spokenOrCaptionOpener: string,
) {
	const onScreen = new Set(normalizedCopy(onScreenText));
	const opener = new Set(normalizedCopy(spokenOrCaptionOpener));
	const union = new Set([...onScreen, ...opener]);
	return (
		union.size > 0 && onScreen.intersection(opener).size / union.size >= 0.55
	);
}

export function facebookHookFindings(
	text: string,
	placeholders: readonly string[] = [],
) {
	const characters = [...text.trimStart()];
	const lead = characters.slice(0, 125).join("");
	const prose = postTextLinks(lead).reduce(
		(body, link) => body.replaceAll(link, " "),
		stripLinkPlaceholders(lead, placeholders),
	);
	const hook = (prose.split(/(?<=[.!?:;])\s|\n/u, 1)[0] ?? "").trim();
	return normalizedCopy(hook).length >= 4 &&
		(characters.length <= 125 || /[.!?:;]$/.test(hook) || /\n/u.test(prose))
		? []
		: [
				"Facebook copy needs a substantive hook within its first 125 characters",
			];
}

function xBrandFindings(
	text: string,
	brandTerms: readonly string[],
	label: string,
) {
	return brandFirewall({
		platform: "x",
		text,
		brand: { company_terms: brandTerms, x_handles: [] },
	}).map(
		(finding) =>
			`${label} contains a brand term: ${finding.slice("company_term:".length)}`,
	);
}

export function xVisualCopyFindings(
	text: string,
	brandTerms: readonly string[] = [],
) {
	return {
		lint: text.includes("—") ? ["X visual copy contains an em dash"] : [],
		firewall: xBrandFindings(text, brandTerms, "X visual copy"),
	};
}

export function xQualityFindings({
	text,
	longPosts,
	brandTerms = [],
	placeholders = [],
}: {
	text: string;
	longPosts?: boolean | undefined;
	brandTerms?: readonly string[] | undefined;
	placeholders?: readonly string[];
}) {
	const length = xWeightedLength(
		stripLinkPlaceholders(text, placeholders, "x".repeat(23)),
	);
	const copy = stripLinkPlaceholders(text, placeholders);
	const prose = postTextLinks(copy).reduce(
		(body, link) => body.replaceAll(link, " "),
		copy,
	);
	const figure = /(?<![\p{L}\p{N}_])\p{N}+(?:[,.]\p{N}+)*(?![\p{L}\p{N}_])/u;
	const timeframe =
		/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve)[ -](?:business |calendar )?(?:days?|weeks?|months?|quarters?|years?)\b/i;
	const mechanism =
		/\b(?:renewal (?:clause|notice|option)|notice (?:deadline|period|window)|rent (?:escalation|abatement|step-up)|(?:cam|operating (?:costs?|expenses?)) (?:cap|reconciliation|audit)|tenant improvement allowance|assignment (?:clause|consent)|use clause|exclusive use|personal guarant(?:y|ee)|(?:permit|buildout) contingency|letter of intent|delivery condition|lease commencement|sublease consent|site plan approval|certificate of occupancy|parking ratio|zoning hearing)\b/i;
	return [
		...(!longPosts && length > 280 ? ["X caption exceeds 280 characters"] : []),
		...(text.includes("—") ? ["X copy contains an em dash"] : []),
		...xBrandFindings(text, brandTerms, "X copy"),
		...(figure.test(prose) || timeframe.test(prose) || mechanism.test(prose)
			? []
			: [
					"X copy needs a concrete figure, timeframe, or operational or lease mechanism",
				]),
	];
}

function blockProse(text: string, placeholders: readonly string[]) {
	const copy = stripLinkPlaceholders(text, placeholders);
	return postTextLinks(copy).reduce(
		(body, link) => body.replaceAll(link, ""),
		copy,
	);
}

type AiPatternRule = {
	readonly category: string;
	readonly patterns: readonly RegExp[];
};

const emojiBulletLine = String.raw`[ \t]*(?:(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]?)*|[0-9#*]\uFE0F?\u20E3)[ \t]+\S`;

const emojiBulletList = new RegExp(
	`^${emojiBulletLine}[^\\r\\n]*\\r?\\n${emojiBulletLine}`,
	"mu",
);

const aiSlopTokens =
	/\b(?:delv(?:e[ds]?|ing)|tapestr(?:y|ies)|myriads?|plethora|game[- ]chang(?:ers?|ing)|supercharg(?:e[ds]?|ing)|skyrocket(?:s|ed|ing)?|paradigm\s+shifts?|ever[- ]evolving|cutting[- ]edge|seamless(?:ly)?)\b/gi;

const aiPatternRules: readonly AiPatternRule[] = [
	{
		category: "contrast-reframe template",
		patterns: [
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+just\b[^.!?\n;:\u2013\u2014]{1,100}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\b/i,
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+about\b[^.!?\n;:\u2013\u2014]{1,100}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\s+about\b/i,
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+(?:optional|a luxury|a perk|a nice-to-have)\b[^.!?\n;:\u2013\u2014]{0,40}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\s+(?:essential|mandatory|critical|required|non-negotiable|a necessity|a must)\b/i,
		],
	},
	{
		category: "slogan fragment triplet",
		patterns: [
			/(?:^|[.!?\n:])\s*no\s+[\p{L}\p{N}'-]+(?:\s+[\p{L}\p{N}'-]+){0,3}[.,!]\s+no\s+[\p{L}\p{N}'-]+(?:\s+[\p{L}\p{N}'-]+){0,3}[.,!]\s+just\s+\p{L}/iu,
		],
	},
	{
		category: "teaser transition",
		patterns: [
			/(?:^|[.!?\n])\s*the\s+(?:result|best\s+part)\?/i,
			/(?:^|[.!?\n])\s*here(?:'s|\s+is)\s+why[:.]/i,
			/\bhere(?:'s|\s+is)\s+the\s+thing(?::|\.|,|$)/i,
			/\blet\s+that\s+sink\s+in\b/i,
		],
	},
	{
		category: "generic AI opener",
		patterns: [
			/\bin\s+today's\s+fast[- ]paced\b/i,
			/\bin\s+(?:the|an?)\s+ever[- ]evolving\b/i,
			/\bin\s+an\s+era\s+where\b/i,
			/\blet(?:'s|\s+us)\s+dive\s+into\b/i,
			/\blet(?:'s|\s+us)\s+take\s+a\s+closer\s+look\b/i,
		],
	},
	{
		category: "filler signpost or chatbot ending",
		patterns: [
			/\bit(?:'s|\s+is)\s+important\s+to\s+note\b/i,
			/\bit(?:'s|\s+is)\s+worth\s+noting\b/i,
			/\bat\s+the\s+end\s+of\s+the\s+day\b/i,
			/(?:^|[.!?\n])\s*in\s+conclusion\b/i,
			/\bso,?\s+what\s+are\s+you\s+waiting\s+for\?/i,
			/\bstart\s+your\s+journey\s+today\b/i,
		],
	},
	{
		category: "emoji-prefixed bullet line",
		patterns: [emojiBulletList],
	},
];

function blockAiPatternFindings(label: string, prose: string) {
	const normalized = prose.replaceAll(/[\u2018\u2019]/g, "'");
	const findings = new Set<string>();
	for (const { category, patterns } of aiPatternRules) {
		if (patterns.some((pattern) => pattern.test(normalized)))
			findings.add(`${label}: AI writing pattern (${category})`);
	}
	for (const match of normalized.matchAll(aiSlopTokens))
		findings.add(
			`${label}: AI-slop token (${match[0].toLowerCase().replace(/\s+/g, " ")})`,
		);
	return findings;
}

export function aiPatternFindings(
	blocks: readonly { text: string }[],
	placeholders: readonly string[] = [],
) {
	const findings = new Set<string>();
	for (const [index, { text }] of blocks.entries()) {
		const label = index === 0 ? "Caption" : `Slide ${index}`;
		for (const finding of blockAiPatternFindings(
			label,
			blockProse(text, placeholders),
		))
			findings.add(finding);
	}
	return [...findings];
}

export function writingFindings(
	blocks: z.infer<typeof copyBlock>[],
	voice: z.infer<typeof voiceRule>[],
	sources: ReadonlySet<string>,
	placeholders: readonly string[],
) {
	const findings = new Set<string>();
	for (const [i, { text, citations }] of blocks.entries()) {
		const prose = blockProse(text, placeholders);
		const label = i === 0 ? "Caption" : `Slide ${i}`;
		for (const number of prose.matchAll(/\p{N}+(?:[,.]\p{N}+)*/gu)) {
			if (
				!citations.some(
					(cite) => cite.number === number[0] && sources.has(cite.source),
				)
			)
				findings.add(`${label}: cite ${number[0]}`);
		}
		for (const { banned_openers, banned_patterns } of voice) {
			for (const opener of banned_openers) {
				const opening = prose.trimStart().toLowerCase();
				const first = opener.toLowerCase();
				if (
					opening === first ||
					(opening.startsWith(first) &&
						/^[^\p{L}\p{N}]/u.test(opening.slice(first.length)))
				)
					findings.add(`${label}: banned opener ${opener}`);
			}
			for (const pattern of banned_patterns) {
				if (new RegExp(pattern, "iu").test(prose))
					findings.add(`${label}: banned voice pattern ${pattern}`);
			}
		}
	}
	return [...findings];
}

export function linkFindings(blocks: z.infer<typeof copyBlock>[]) {
	return [
		...new Set(
			blocks.flatMap(({ text }) =>
				postTextLinks(text).flatMap((link) => {
					const url = URL.parse(link);
					return url?.protocol === "https:" &&
						url.hostname.includes(".") &&
						!url.username &&
						!url.password
						? []
						: ["Use a complete HTTPS link"];
				}),
			),
		),
	];
}

export const detectorWindows = z
	.array(
		z.object({
			score,
			start: z.int().nonnegative(),
			end: z.int().positive(),
			tokens: z.int().positive().max(768),
		}),
	)
	.min(1);

export async function writingDetector(
	text: string,
	attempt: number,
	threshold: number,
	detect: (text: string) => Promise<z.infer<typeof detectorWindows>>,
): Promise<Receipt> {
	const provider = "desklib/ai-text-detector-v1.01";
	const check_kind = "ai_writing_detector";
	const word_count = [
		...new Intl.Segmenter("en", { granularity: "word" }).segment(text),
	].filter(({ isWordLike }) => isWordLike).length;
	if (word_count < 40)
		return {
			check_kind,
			provider,
			attempt,
			result: "not_scored_short",
			score: null,
			threshold,
			word_count,
			findings: [],
		};

	let highest = 0;
	const findings: string[] = [];
	for (const window of detectorWindows.parse(await detect(text))) {
		highest = Math.max(window.score, highest);
		if (window.score > threshold)
			findings.push(`Combined text tokens ${window.start + 1}–${window.end}`);
	}
	return {
		...receipt(check_kind, attempt, provider, findings),
		score: highest,
		threshold,
		word_count,
	};
}

export const geometry = z.object({
	clearance: z.number(),
	overflow: z.boolean(),
	min_contrast: z.number(),
	frame: z
		.object({
			width: z.number().nonnegative(),
			height: z.number().nonnegative(),
			text_bounds: z
				.object({
					left: z.number(),
					top: z.number(),
					right: z.number(),
					bottom: z.number(),
				})
				.optional(),
		})
		.optional(),
});
export const verticalSafeZone = {
	width: 1080,
	height: 1920,
	x: { min: 140, max: 940 },
	y: { min: 270, max: 1240 },
} as const;

function outsideVerticalSafeZone({ frame }: z.infer<typeof geometry>) {
	if (!frame?.text_bounds || frame.width * 16 !== frame.height * 9)
		return false;
	const { left, top, right, bottom } = frame.text_bounds;
	const xScale = frame.width / verticalSafeZone.width;
	const yScale = frame.height / verticalSafeZone.height;
	return (
		left < verticalSafeZone.x.min * xScale ||
		right > verticalSafeZone.x.max * xScale ||
		top < verticalSafeZone.y.min * yScale ||
		bottom > verticalSafeZone.y.max * yScale
	);
}

export function layoutFindings(
	slides: z.infer<typeof geometry>[],
	safeZone = 25,
	preparedSlides = 0,
) {
	return slides.flatMap((slide, index) => {
		const name = `Slide ${index + 1}`;
		const minimum = index < preparedSlides ? 25 : safeZone;
		return [
			...(slide.overflow ? [`${name}: overflow or clipping`] : []),
			...(slide.clearance < minimum
				? [`${name}: less than ${minimum} px safe-zone clearance`]
				: []),
			...(outsideVerticalSafeZone(slide)
				? [`${name}: copy outside the universal 9:16 safe zone`]
				: []),
			...(slide.min_contrast < 4.5
				? [`${name}: text contrast below 4.5:1`]
				: []),
		];
	});
}

type VideoSample = "Opening" | "Midpoint" | "Closing";

// Prepared 9:16 video pixel checks enforce platform Reels/Shorts overlay margins (top 14%, bottom 20%, right 15%), which are intentionally wider than verticalSafeZone used for HTML-rendered slide copy.
export function videoFrameFindings(
	sample: VideoSample,
	luma: Uint8Array,
	width: number,
	height: number,
) {
	if (luma.length !== width * height)
		return [`${sample} frame could not be read`];
	const corners = [
		luma[0] ?? 0,
		luma[width - 1] ?? 0,
		luma[luma.length - width] ?? 0,
		luma[luma.length - 1] ?? 0,
	].sort((a, b) => a - b);
	const background = corners[1] ?? 0;
	const visiblePixels = Math.ceil(luma.length * 0.0005);
	const contrast = 32;
	const edges = { top: 0, bottom: 0, right: 0 };
	let foreground = 0;
	for (const [index, value] of luma.entries()) {
		if (Math.abs(value - background) < contrast) continue;
		foreground++;
		if (value < background) continue;
		const x = (index % width) / width;
		const y = Math.floor(index / width) / height;
		if (y < 0.14) edges.top++;
		if (y >= 0.8) edges.bottom++;
		if (x >= 0.85) edges.right++;
	}
	if (sample === "Opening" && foreground < visiblePixels)
		return ["Opening frame is blank. Show the hook at 0 seconds."];
	return Object.entries(edges)
		.filter(([, pixels]) => pixels >= visiblePixels)
		.map(
			([name]) =>
				`${sample} frame has bright content in the ${name} safe-zone margin`,
		);
}

const run = promisify(execFile);
const videoProbe = z.object({
	streams: z.tuple([
		z.object({
			width: z.int().positive(),
			height: z.int().positive(),
			duration: z.coerce.number().positive().optional(),
		}),
	]),
	format: z.object({ duration: z.coerce.number().positive().optional() }),
});
const sampleWidth = 180;
const sampleHeight = 320;

async function sampleVideoFrame(
	path: string,
	seconds: number,
	closing: boolean,
) {
	const scale = `scale=${sampleWidth}:${sampleHeight}:flags=area,format=gray`;
	const { stdout } = await run(
		"ffmpeg",
		[
			"-v",
			"error",
			"-threads",
			"1",
			"-filter_threads",
			"1",
			"-ss",
			String(seconds),
			"-i",
			path,
			"-map",
			"0:v:0",
			"-an",
			"-vf",
			closing ? `${scale},reverse` : scale,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"pipe:1",
		],
		{ encoding: "buffer" },
	);
	return stdout;
}

export async function videoLayoutFindings(path: string) {
	try {
		const { stdout } = await run("ffprobe", [
			"-v",
			"error",
			"-select_streams",
			"v:0",
			"-show_entries",
			"stream=width,height,duration:format=duration",
			"-of",
			"json",
			"-i",
			path,
		]);
		const {
			streams: [video],
			format,
		} = videoProbe.parse(JSON.parse(stdout));
		if (video.width >= video.height) return [];
		const duration = video.duration ?? format.duration;
		if (!duration) return ["Video duration could not be read"];
		const frames: [VideoSample, number][] = [
			["Opening", 0],
			["Midpoint", duration / 2],
			["Closing", Math.max(0, duration - 1)],
		];
		return (
			await Promise.all(
				frames.map(async ([sample, seconds]) =>
					videoFrameFindings(
						sample,
						await sampleVideoFrame(path, seconds, sample === "Closing"),
						sampleWidth,
						sampleHeight,
					),
				),
			)
		).flat();
	} catch {
		return [
			"Video layout could not be read. Check the MP4 and install FFmpeg.",
		];
	}
}

export async function preparedVideoFindings(bytes: Uint8Array) {
	await using temp = await mkdtempDisposable(join(tmpdir(), "studio-video-"));
	const path = join(temp.path, "clip.mp4");
	await writeFile(path, bytes);
	return await videoLayoutFindings(path);
}
