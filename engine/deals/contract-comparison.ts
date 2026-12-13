import type {
	ContractClause,
	ContractComparison,
	ContractFinding,
} from "../../shared/deals.ts";
import {
	type FieldValue,
	foldLeaseEvidence,
	type GroundedEvidence,
	type LeaseCandidate,
} from "./lease-candidate.ts";
import type { Coverage } from "./lease-projection.ts";

type Impact = ContractFinding["impact"];
type Show = (value: string) => string;

const money = (unit: string) => (value: string) =>
	`$${Number(value).toFixed(2)} ${unit}`;
const months: Show = (value) => `${Number(value)} months`;
const day: Show = (value) => value;

const termSpecs = [
	["rent_per_sf_yr", "rent", "base rent", money("per sq ft per year")],
	[
		"nnn_per_sf_yr",
		"operating_expenses",
		"operating expense estimate",
		money("per sq ft per year"),
	],
	["term_months", "term", "lease term", months],
	[
		"ti_per_sf",
		"tenant_improvements",
		"improvement allowance",
		money("per sq ft"),
	],
	["free_rent_months", "free_rent", "free rent", months],
	[
		"escalation_pct",
		"escalation",
		"annual increase",
		(value) => `${Number(value)}% a year`,
	],
	["commencement_on", "commencement", "commencement date", day],
	["rent_starts_on", "rent_start", "rent start date", day],
	[
		"rent_days_after_delivery",
		"rent_start",
		"rent start after delivery",
		(value) => `${Number(value)} days after delivery`,
	],
	["expiration_on", "expiration", "expiration date", day],
] as const satisfies readonly (readonly [
	string,
	ContractClause,
	string,
	Show,
])[];
type TermField = (typeof termSpecs)[number][0];
type Terms = { [Field in TermField]?: string | null };

const textClauses = [
	[
		"use",
		"permitted use",
		/\bpermitted use\b|\buse of the premises\b|\bused? (?:solely|only|exclusively) (?:for|as)\b/i,
	],
	[
		"assignment",
		"assignment terms",
		/\bassign(?:ment|able|s|ed)?\b|\bsublet|\bsublease/i,
	],
	["guaranty", "guaranty", /\bguarant(?:y|ee|or|ies)\b/i],
	["exclusivity", "exclusive use", /\bexclusiv(?:e|ity)\b/i],
	["delivery", "delivery terms", /\bdeliver(?:y|ed)?\b|\bpossession\b/i],
	["options", "options", /\boptions?\b|\bright of first\b/i],
] as const satisfies readonly (readonly [ContractClause, string, RegExp])[];

const impacts: Record<ContractClause, Impact> = {
	rent: "high",
	operating_expenses: "medium",
	term: "high",
	tenant_improvements: "high",
	free_rent: "high",
	escalation: "high",
	commencement: "medium",
	rent_start: "medium",
	expiration: "high",
	options: "high",
	use: "medium",
	assignment: "medium",
	guaranty: "high",
	exclusivity: "high",
	delivery: "medium",
};

type Option = {
	number: number;
	kind: string;
	notice_on: string;
	terms: string;
};
export type SavedVersion = {
	version: number;
	document_id: string;
	terms: Terms;
	other_terms: string | null;
	options: Option[];
};
export type DraftFile = {
	id: string;
	name: string;
	version: number;
	sha256: string;
	coverage: Coverage | null;
	evidence: GroundedEvidence[];
};
export type ComparisonFacts = {
	deal: string;
	attorneys: { name: string; email: string | null }[];
	file: DraftFile | null;
	offer: { round: number; terms: Terms; other_terms: string | null } | null;
	versions: SavedVersion[];
};

type Agreed = {
	label: string;
	terms: Terms;
	text: string | null;
	options: Option[] | null;
};
type Blocked = {
	coverage: ContractComparison["unreadable_documents"][number]["coverage"];
	reason: string;
};
type Reading = {
	label: string;
	blocked: Blocked | null;
	problems: ReadonlySet<string>;
	terms: Partial<Record<string, FieldValue>>;
	options: LeaseCandidate["options"];
};
type Draft = {
	label: string;
	saved: SavedVersion | null;
	read: Reading | null;
};
type Spot = { value: string; source: string; page: number | null };
type Absence = { kind: "omission" | "unreadable"; citation: string };
type Gap = { noun: string; agreed: string };

const unreadableReasons = {
	partial: "some pages have no readable text",
	no_text: "no page has readable text",
	unavailable: "its text could not be read",
} as const;

const versionLabel = ({ version }: SavedVersion) => `Lease version ${version}`;
const fileLabel = ({ name, version }: DraftFile) =>
	`${name} version ${version}`;
const pageOf = (field: FieldValue) =>
	field.status === "found" ? (field.citations[0]?.page ?? -1) + 1 : null;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const ended = (text: string) => (/[.!?]"?$/.test(text) ? text : `${text}.`);

function blockedBy(coverage: Coverage | null): Blocked | null {
	if (coverage === "complete" || coverage === "unknown") return null;
	return coverage === null
		? { coverage, reason: "its pages have not been checked yet" }
		: { coverage, reason: unreadableReasons[coverage] };
}

function readingOf(file: DraftFile): Reading {
	const { terms, options } = foldLeaseEvidence(
		{ document_id: file.id, sha256: file.sha256 },
		file.evidence,
	);
	return {
		label: fileLabel(file),
		blocked: blockedBy(file.coverage),
		problems: new Set(file.evidence.flatMap(({ problems }) => problems)),
		terms,
		options,
	};
}

// A new filed draft revises the current lease; a draft saved as the current lease revises the version before it.
function sidesOf({ file, offer, versions }: ComparisonFacts) {
	const [current, earlier] = versions;
	const saved =
		current && (!file || current.document_id === file.id) ? current : null;
	const prior = saved ? earlier : current;
	const read = file ? readingOf(file) : null;
	const label = read?.label ?? (saved ? versionLabel(saved) : null);
	const agreed: Agreed[] = [
		...(offer
			? [
					{
						label: `Accepted offer round ${offer.round}`,
						terms: offer.terms,
						text: offer.other_terms,
						options: null,
					},
				]
			: []),
		...(prior
			? [
					{
						label: versionLabel(prior),
						terms: prior.terms,
						text: prior.other_terms,
						options: prior.options,
					},
				]
			: []),
	];
	return label === null || !agreed.length
		? null
		: { draft: { label, saved, read }, agreed };
}

// Absence is confirmed only by readable pages the reader extracts that field from, or by the draft's saved version.
function absence(
	{ read, saved }: Draft,
	noun: string,
	field: string | null,
	recorded: boolean,
): Absence | null {
	if (read?.blocked)
		return {
			kind: "unreadable",
			citation: `${read.label}: Unreadable scan (${read.blocked.reason})`,
		};
	const extracted =
		field !== null &&
		read !== null &&
		!read.problems.has(`${field}_invalid`) &&
		!read.problems.has("citation_out_of_range");
	if (read && extracted)
		return {
			kind: "omission",
			citation: `${read.label}: Not found in readable pages`,
		};
	if (saved && recorded)
		return {
			kind: "omission",
			citation: `${versionLabel(saved)}: No ${noun} recorded`,
		};
	return null;
}

const summaries = {
	change: (noun: string, label: string) =>
		`${capital(noun)} differs from ${label.toLowerCase()}.`,
	omission: (noun: string, label: string) =>
		`${capital(noun)} in ${label.toLowerCase()} is missing from the draft.`,
	unreadable: (noun: string) =>
		`Verify ${noun} on scanned or unreadable pages. Cannot confirm omission.`,
};

class Findings {
	readonly found: ContractFinding[] = [];
	readonly gaps: Gap[] = [];

	change(
		clause: ContractClause,
		noun: string,
		agreed: Agreed,
		agreedCitation: string,
		spots: Spot[],
	) {
		this.found.push({
			clause,
			kind: "change",
			impact: impacts[clause],
			summary: summaries.change(noun, agreed.label),
			page: spots.find(({ page }) => page !== null)?.page ?? null,
			agreed_citation: agreedCitation,
			draft_citation: spots
				.map(({ source, value }) => `${source}: ${value}`)
				.join("; "),
		});
	}

	missing(
		clause: ContractClause,
		noun: string,
		agreed: Agreed,
		agreedCitation: string,
		gone: Absence | null,
	) {
		if (!gone) {
			this.gaps.push({ noun, agreed: agreedCitation });
			return;
		}
		this.found.push({
			clause,
			kind: gone.kind,
			impact: impacts[clause],
			summary:
				gone.kind === "omission"
					? summaries.omission(noun, agreed.label)
					: summaries.unreadable(noun),
			page: null,
			agreed_citation: agreedCitation,
			draft_citation: gone.citation,
		});
	}
}

function draftTerm(
	{ read, saved }: Draft,
	field: TermField,
	show: Show,
): Spot[] {
	const reading = read?.terms[field];
	const value = saved?.terms[field] ?? null;
	if (saved && value !== null) {
		const page =
			reading?.status === "found" && show(reading.value) === show(value)
				? pageOf(reading)
				: null;
		return [
			{
				value: show(value),
				source:
					page && read ? `${read.label}, page ${page}` : versionLabel(saved),
				page,
			},
		];
	}
	if (!read || !reading || reading.status === "missing") return [];
	const cited =
		reading.status === "found"
			? [reading]
			: reading.values.map((one) => ({ status: "found" as const, ...one }));
	return cited.map((one) => {
		const page = pageOf(one);
		return {
			value: show(one.value),
			source: `${read.label}, page ${page}`,
			page,
		};
	});
}

function compareTerms(draft: Draft, agreed: Agreed, findings: Findings) {
	for (const [field, clause, noun, show] of termSpecs) {
		const value = agreed.terms[field];
		if (value == null) continue;
		const citation = `${agreed.label}: ${show(value)}`;
		const spots = draftTerm(draft, field, show);
		if (!spots.length) {
			const extracted = draft.read && field in draft.read.terms ? field : null;
			findings.missing(
				clause,
				noun,
				agreed,
				citation,
				absence(draft, noun, extracted, true),
			);
		} else if (spots.some((spot) => spot.value !== show(value)))
			findings.change(clause, noun, agreed, citation, spots);
	}
}

const sentencesOf = (text: string | null, pattern: RegExp) =>
	(text ?? "")
		.split(/(?<=[.;!?])\s+|\n+/)
		.map((sentence) => sentence.trim())
		.filter((sentence) => pattern.test(sentence));
const wording = (sentences: string[]) =>
	sentences
		.map((sentence) =>
			sentence
				.toLowerCase()
				.replace(/[^\p{L}\p{N}%$.]+/gu, " ")
				.replace(/[ .]+$/, "")
				.trim(),
		)
		.sort()
		.join("|");
const quoted = (label: string, sentences: string[]) =>
	`${label}: "${sentences.join(" ")}"`;

function compareText(draft: Draft, agreed: Agreed, findings: Findings) {
	const { read, saved } = draft;
	for (const [clause, noun, pattern] of textClauses) {
		const promised = sentencesOf(agreed.text, pattern);
		if (!promised.length) continue;
		const citation = quoted(agreed.label, promised);
		const written = sentencesOf(saved?.other_terms ?? null, pattern);
		const structured =
			clause === "options" &&
			((saved?.options.length ?? 0) > 0 || (read?.options.length ?? 0) > 0);
		if (written.length && saved) {
			if (wording(written) !== wording(promised))
				findings.change(clause, noun, agreed, citation, [
					{
						value: `"${written.join(" ")}"`,
						source: versionLabel(saved),
						page: null,
					},
				]);
		} else if (!structured)
			findings.missing(
				clause,
				noun,
				agreed,
				citation,
				absence(
					draft,
					noun,
					clause === "options" ? "option_kind" : null,
					clause === "options" || saved?.other_terms != null,
				),
			);
	}
}

type OptionTerms = {
	kind: string | null;
	notice_on: string | null;
	terms: string | null;
};

const optionText = ({ kind, notice_on, terms }: OptionTerms) =>
	[kind?.replaceAll("_", " "), notice_on && `notice by ${notice_on}`, terms]
		.filter(Boolean)
		.join(", ");
const differs = (promised: Option, seen: OptionTerms) =>
	(seen.kind !== null && seen.kind !== promised.kind) ||
	(seen.notice_on !== null && seen.notice_on !== promised.notice_on) ||
	(seen.terms !== null && wording([seen.terms]) !== wording([promised.terms]));

function draftOption(
	{ read, saved }: Draft,
	number: number,
): (Spot & { seen: OptionTerms }) | null {
	const recorded = saved?.options.find((option) => option.number === number);
	if (saved && recorded)
		return {
			seen: recorded,
			value: optionText(recorded),
			source: versionLabel(saved),
			page: null,
		};
	const observed = read?.options.find((option) => option.number === number);
	if (!read || !observed) return null;
	const found = (field: FieldValue) =>
		field.status === "found" ? field.value : null;
	const seen = {
		kind: found(observed.kind),
		notice_on: found(observed.notice_on),
		terms: found(observed.terms),
	};
	const page =
		[observed.notice_on, observed.kind, observed.terms]
			.map(pageOf)
			.find((one) => one !== null) ?? null;
	return {
		seen,
		value: optionText(seen),
		source: page === null ? read.label : `${read.label}, page ${page}`,
		page,
	};
}

function compareOptions(draft: Draft, agreed: Agreed, findings: Findings) {
	if (!agreed.options) return;
	const drafted = draft.saved?.options ?? draft.read?.options ?? [];
	const numbers = new Set(
		[...agreed.options, ...drafted].map(({ number }) => number),
	);
	for (const number of [...numbers].sort((a, b) => a - b)) {
		const noun = `option ${number}`;
		const promised = agreed.options.find((option) => option.number === number);
		const spot = draftOption(draft, number);
		if (!promised) {
			if (spot)
				findings.change(
					"options",
					noun,
					agreed,
					`${agreed.label}: No ${noun}`,
					[spot],
				);
			continue;
		}
		const citation = `${agreed.label}, ${noun}: ${optionText(promised)}`;
		if (!spot)
			findings.missing(
				"options",
				noun,
				agreed,
				citation,
				absence(draft, noun, "option_kind", true),
			);
		else if (differs(promised, spot.seen))
			findings.change("options", noun, agreed, citation, [spot]);
	}
}

const rank: Record<Impact, number> = { high: 0, medium: 1, low: 2 };

function questionOf({
	clause,
	kind,
	page,
	agreed_citation,
	draft_citation,
}: ContractFinding) {
	const where = page === null ? "" : ` (page ${page})`;
	const label = capital(clause.replaceAll("_", " "));
	if (kind === "change")
		return `${label}${where}: ${agreed_citation}, but ${ended(draft_citation)} Which governs?`;
	const ask =
		kind === "omission"
			? "Should the draft include it?"
			: "Please verify it on the file.";
	return `${label}: ${ended(agreed_citation)} ${ended(draft_citation)} ${ask}`;
}

function transmittalOf(
	facts: ComparisonFacts,
	draft: string,
	findings: ContractFinding[],
	extras: string[],
): ContractComparison["transmittal"] {
	const counsel = facts.attorneys;
	const to = counsel.length
		? counsel.map(({ name }) => name).join(", ")
		: "Counsel";
	const items = findings.map(
		(finding, index) =>
			`${index + 1}. ${capital(finding.clause.replaceAll("_", " "))}${
				finding.page === null ? "" : ` (page ${finding.page})`
			}. ${finding.summary} Agreed: ${ended(finding.agreed_citation)} Draft: ${ended(finding.draft_citation)}`,
	);
	const body = [
		`${to},`,
		`Please review ${draft} for ${facts.deal} against the agreed terms.`,
		...(items.length ? [items.join("\n")] : []),
		...(extras.length
			? [
					["Please also confirm:", ...extras.map((line) => `- ${line}`)].join(
						"\n",
					),
				]
			: []),
		"Please reply with how you would resolve each item. A partner records the final terms on the deal.",
		"Thank you",
	].join("\n\n");
	return {
		to,
		emails: counsel.flatMap(({ email }) => (email ? [email] : [])),
		subject: `${facts.deal}: review of ${draft}`,
		body,
	};
}

export function compareContract(
	facts: ComparisonFacts,
): ContractComparison | undefined {
	const sides = sidesOf(facts);
	if (!sides) return;
	const { draft, agreed } = sides;
	const findings = new Findings();
	for (const side of agreed) {
		compareTerms(draft, side, findings);
		compareText(draft, side, findings);
		compareOptions(draft, side, findings);
	}
	const { file } = facts;
	const blocked = draft.read?.blocked;
	const unreadable =
		file && blocked
			? [{ id: file.id, name: file.name, version: file.version, ...blocked }]
			: [];
	if (!findings.found.length && !findings.gaps.length && !unreadable.length)
		return;
	const ordered = findings.found.toSorted(
		(left, right) => rank[left.impact] - rank[right.impact],
	);
	const extras = [
		...unreadable.map(
			({ name, version, reason }) =>
				`Send a readable copy of ${name} version ${version}; ${reason}.`,
		),
		...findings.gaps.map(
			({ noun, agreed }) =>
				`${capital(noun)}: ${ended(agreed)} Does the draft carry this?`,
		),
	];
	return {
		draft: draft.label,
		against: agreed.map(({ label }) => label),
		findings: ordered,
		unreadable_documents: unreadable,
		questions: [...ordered.map(questionOf), ...extras],
		transmittal: transmittalOf(facts, draft.label, ordered, extras),
	};
}
