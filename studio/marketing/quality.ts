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
		...brandFirewall({
			platform: "x",
			text,
			brand: { company_terms: brandTerms, x_handles: [] },
		}).map(
			(finding) =>
				`X copy contains a brand term: ${finding.slice("company_term:".length)}`,
		),
		...(figure.test(prose) || timeframe.test(prose) || mechanism.test(prose)
			? []
			: [
					"X copy needs a concrete figure, timeframe, or operational or lease mechanism",
				]),
	];
}

export function writingFindings(
	blocks: z.infer<typeof copyBlock>[],
	voice: z.infer<typeof voiceRule>[],
	sources: ReadonlySet<string>,
	placeholders: readonly string[],
) {
	const findings = new Set<string>();
	for (const [i, { text, citations }] of blocks.entries()) {
		const copy = stripLinkPlaceholders(text, placeholders);
		const links = postTextLinks(copy);
		const prose = links.reduce((body, link) => body.replaceAll(link, ""), copy);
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
});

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
			...(slide.min_contrast < 4.5
				? [`${name}: text contrast below 4.5:1`]
				: []),
		];
	});
}
