type Rule = {
	readonly reason: string;
	readonly cue: string;
	readonly patterns: readonly RegExp[];
};

const emojiBulletLine = String.raw`[ \t]*(?:(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]?)*|[0-9#*]\uFE0F?\u20E3)[ \t]+\S`;

const emojiBulletList = new RegExp(
	`^${emojiBulletLine}[^\\r\\n]*\\r?\\n${emojiBulletLine}`,
	"mu",
);

const cliches =
	/\b(?:delv(?:e[ds]?|ing)|tapestr(?:y|ies)|myriads?|plethora|game[- ]chang(?:ers?|ing)|supercharg(?:e[ds]?|ing)|skyrocket(?:s|ed|ing)?|paradigm\s+shifts?|ever[- ]evolving|cutting[- ]edge|seamless(?:ly)?|elevat(?:e[ds]?|ing)|synerg(?:y|ies|istic)|transformative|best[- ]in[- ]class|value[- ]added|actionable\s+insights|holistic\s+(?:approach|solution)s?)\b/gi;

const rules: readonly Rule[] = [
	{
		reason: "contrast-reframe template",
		cue: "Say what matters directly.",
		patterns: [
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+just\b[^.!?\n;:\u2013\u2014]{1,100}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\b/i,
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+about\b[^.!?\n;:\u2013\u2014]{1,100}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\s+about\b/i,
			/\b(?:(?:it|that)'s\s+not|isn't|is not|aren't|are not)\s+(?:optional|a luxury|a perk|a nice-to-have)\b[^.!?\n;:\u2013\u2014]{0,40}(?:[,;.:\u2013\u2014]\s*|[ \t]+-[ \t]+)(?:it's|it is|they're|they are)\s+(?:essential|mandatory|critical|required|non-negotiable|a necessity|a must)\b/i,
		],
	},
	{
		reason: "slogan fragment triplet",
		cue: "Name the concrete benefit in a sentence.",
		patterns: [
			/(?:^|[.!?\n:])\s*no\s+[\p{L}\p{N}'-]+(?:\s+[\p{L}\p{N}'-]+){0,3}[.,!]\s+no\s+[\p{L}\p{N}'-]+(?:\s+[\p{L}\p{N}'-]+){0,3}[.,!]\s+just\s+\p{L}/iu,
		],
	},
	{
		reason: "teaser transition",
		cue: "Lead with the point.",
		patterns: [
			/(?:^|[.!?\n])\s*the\s+(?:result|best\s+part)\?/i,
			/(?:^|[.!?\n])\s*here(?:'s|\s+is)\s+why[:.]/i,
			/\bhere(?:'s|\s+is)\s+the\s+thing(?::|\.|,|$)/i,
			/\blet\s+that\s+sink\s+in\b/i,
		],
	},
	{
		reason: "generic AI opener",
		cue: "Open with the reason you’re writing.",
		patterns: [
			/\bin\s+today's\s+fast[- ]paced\b/i,
			/\bin\s+(?:the|an?)\s+ever[- ]evolving\b/i,
			/\bin\s+an\s+era\s+where\b/i,
			/\blet(?:'s|\s+us)\s+dive\s+into\b/i,
			/\blet(?:'s|\s+us)\s+take\s+a\s+closer\s+look\b/i,
			/\bin\s+today's\s+(?:competitive|dynamic|rapidly changing)\b/i,
			/\bi\s+(?:hope|trust)\s+(?:(?:this|my)\s+(?:email|message|note)\s+finds\s+you\s+well|you(?:'re| are)\s+(?:doing|keeping)\s+well)\b/i,
			/\bi\s+(?:(?:am|was)\s+reaching\s+out|wanted\s+to\s+(?:reach\s+out|take\s+a\s+moment))\s+to\b|\bi'm\s+reaching\s+out\s+to\b/i,
		],
	},
	{
		reason: "filler signpost or chatbot ending",
		cue: "State the detail or next step directly.",
		patterns: [
			/\bit(?:'s|\s+is)\s+important\s+to\s+note\b/i,
			/\bit(?:'s|\s+is)\s+worth\s+noting\b/i,
			/\bat\s+the\s+end\s+of\s+the\s+day\b/i,
			/(?:^|[.!?\n])\s*in\s+conclusion\b/i,
			/\bso,?\s+what\s+are\s+you\s+waiting\s+for\?/i,
			/\bstart\s+your\s+journey\s+today\b/i,
			/(?:^|[.!?\n])\s*(?:(?:with that (?:said|in mind)|that being said|having said that|needless to say|when all is said and done|without further ado)(?=[,.:])|(?:in other words|in summary|to sum up)(?=[:,]))/i,
			/\bit goes without saying\b|\bthe bottom line is\b/i,
		],
	},
	{
		reason: "emoji-prefixed bullet line",
		cue: "Use plain list markers for items readers need to scan.",
		patterns: [emojiBulletList],
	},
];

const promotionalPhrases = [
	/\bunlock(?:s|ed|ing)?\s+(?:(?:the|your|new|greater|hidden|unlimited|full)\s+){0,3}(?:potential|opportunit(?:y|ies)|value|growth|success|possibilities|benefits?)\b/gi,
	/\b(?:(?:navigat(?:e[ds]?|ing)|reshape|transform)\s+(?:(?:the|a|an|today's|complex|changing|competitive|dynamic|evolving|commercial|healthcare|real estate|market|industry|business)\s+){1,5}|(?:changing|competitive|dynamic|evolving|complex|digital)\s+)landscape\b(?!\s+(?:plan|design|architect|buffer|requirements?|ordinance|drawings?)\b)/gi,
	/\bleverag(?:e[ds]?|ing)\s+(?:(?:our|your|their|the|this|these|existing)\s+)?(?:expertise|insights|technology|data|relationships|resources|capabilities|opportunities|synerg(?:y|ies)|power of)\b/gi,
];
const url =
	/(?<![\w@.])(?:https?:\/\/[^\s<>()]+|mailto:[^\s<>()]+|(?:www\.[a-z\d-]+|(?:[a-z\d-]+\.)+(?:com|org|net|edu|gov|io|co|us|test|invalid))\b[^\s<>()]*)/gi;
const listLine = String.raw`(?:[ \t]*(?:[-*+•▪◦]|\d+[.)])[ \t]+\S|${emojiBulletLine})[^\r\n]*`;
const longList = new RegExp(
	String.raw`^(?:${listLine}\r?\n){3}${listLine}`,
	"mu",
);

type Finding = { field: string; reason: string; excerpt: string; cue: string };

function excerpt(text: string) {
	const words = text
		.trim()
		.replace(/^[.!?:]\s*/u, "")
		.replace(/\s+/g, " ");
	return words.length > 78 ? `${words.slice(0, 77).trimEnd()}…` : words;
}

export function humanVoiceFindings(text: string, field: string): Finding[] {
	const authored = text.replaceAll(url, (link) => " ".repeat(link.length));
	const prose = authored.replaceAll(/[\u2018\u2019]/g, "'");
	const matches: (Finding & { at: number })[] = [];
	const add = (at: number, reason: string, cue: string, sample: string) =>
		matches.push({ at, field, reason, excerpt: excerpt(sample), cue });

	for (const { reason, patterns, cue } of rules) {
		for (const pattern of patterns) {
			const match = pattern.exec(prose);
			if (match)
				add(
					match.index,
					`AI writing pattern (${reason})`,
					cue,
					authored.slice(match.index, match.index + match[0].length),
				);
		}
	}
	for (const match of prose.matchAll(cliches))
		add(
			match.index,
			`AI-slop token (${match[0].toLowerCase().replace(/\s+/g, " ")})`,
			"Name the concrete fact, change, or next step.",
			authored.slice(match.index, match.index + match[0].length),
		);
	for (const pattern of promotionalPhrases) {
		for (const match of prose.matchAll(pattern))
			add(
				match.index,
				"Promotional wording",
				"Name the concrete benefit or action.",
				authored.slice(match.index, match.index + match[0].length),
			);
	}

	const paragraphs =
		prose.trim().split(/\s+/).length < 40
			? [{ 0: prose, index: 0 }]
			: prose.matchAll(/[^\n\r]+(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g);
	for (const { 0: body, index: offset } of paragraphs) {
		const first = body.indexOf("—");
		const second = body.indexOf("—", first + 1);
		if (first !== -1 && second !== -1)
			add(
				offset + first,
				"Repeated em dashes",
				"Split the thought with a period or use a comma.",
				authored.slice(
					offset + Math.max(0, first - 16),
					offset + Math.min(body.length, Math.max(first + 48, second + 14)),
				),
			);
	}

	const list = longList.exec(prose);
	if (list)
		add(
			list.index,
			"Long list",
			"Keep the list to items readers need to scan. Put the rest in a short paragraph.",
			list[0].split("\n", 1)[0] ?? "",
		);
	const seen = new Set<string>();
	return matches
		.sort((left, right) => left.at - right.at)
		.flatMap(({ at: _at, ...finding }) => {
			const key =
				finding.reason === "Promotional wording"
					? `${finding.reason}:${finding.excerpt.toLowerCase().replace(/\s+/g, " ")}`
					: finding.reason;
			if (seen.has(key)) return [];
			seen.add(key);
			return [finding];
		});
}
