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
	[
		"commencement_days_after_delivery",
		"commencement",
		"commencement after delivery",
		(value) => `${Number(value)} days after delivery`,
	],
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

// The reader extracts only these terms; readable pages that never mention one prove it absent.
const mentions: Partial<Record<TermField, RegExp>> = {
	rent_per_sf_yr: /\brent\b/i,
	nnn_per_sf_yr: /\bnnn\b|operating (?:expense|cost)|triple net|common area/i,
	term_months: /\bterm\b/i,
	commencement_on: /commenc/i,
	rent_starts_on: /\brent\b|deliver/i,
	rent_days_after_delivery: /\brent\b|deliver/i,
	expiration_on: /expir|\bterm\b/i,
};
// Lease intake saves only these terms, so a saved version's blank in any other term records nothing.
const captured = new Set<TermField>([
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
	"term_months",
	"commencement_on",
	"rent_starts_on",
	"rent_days_after_delivery",
	"expiration_on",
]);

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
	pages: string[];
	/** Null when the stored reading was rejected. */
	evidence: GroundedEvidence[] | null;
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
	/** Every page was read, so a clause no page mentions is absent. */
	settled: boolean;
	pages: string[];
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
type Proof = { mention: RegExp | undefined; field: string | null };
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

function blockedBy({ coverage, evidence }: DraftFile): Blocked | null {
	if (coverage === null)
		return { coverage, reason: "its pages have not been checked yet" };
	if (coverage !== "complete" && coverage !== "unknown")
		return { coverage, reason: unreadableReasons[coverage] };
	return evidence
		? null
		: { coverage, reason: "its reading could not be used" };
}

function readingOf(file: DraftFile): Reading {
	const evidence = file.evidence ?? [];
	const { terms, options } = foldLeaseEvidence(
		{ document_id: file.id, sha256: file.sha256 },
		evidence,
	);
	const problems = new Set(evidence.flatMap(({ problems }) => problems));
	return {
		label: fileLabel(file),
		blocked: blockedBy(file),
		settled:
			file.coverage === "complete" &&
			file.pages.length > 0 &&
			!problems.has("citation_out_of_range"),
		pages: file.pages,
		problems,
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

// Absence is confirmed only by fully read pages that never mention the clause, or by a term the saved version records.
function absence(
	{ read, saved }: Draft,
	noun: string,
	{ mention, field }: Proof,
	recorded: boolean,
): Absence | null {
	if (read?.blocked)
		return {
			kind: "unreadable",
			citation: `${read.label}: Unreadable scan (${read.blocked.reason})`,
		};
	if (
		read?.settled &&
		mention &&
		!(field && read.problems.has(`${field}_invalid`)) &&
		!read.pages.some((text) => mention.test(text))
	)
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
		if (!spots.length)
			findings.missing(
				clause,
				noun,
				agreed,
				citation,
				absence(
					draft,
					noun,
					{ mention: mentions[field], field },
					captured.has(field),
				),
			);
		else if (spots.some((spot) => spot.value !== show(value)))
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
const quote = (sentences: string[]) => `"${sentences.join(" ")}"`;

// The draft's pages carry its own wording; a saved version's notes stand in when no page has the clause.
function draftWording({ read, saved }: Draft, pattern: RegExp) {
	const pages = (read?.pages ?? []).flatMap((text, index) => {
		const sentences = sentencesOf(text, pattern);
		return sentences.length ? [{ sentences, page: index + 1 }] : [];
	});
	if (read && pages.length)
		return {
			sentences: pages.flatMap(({ sentences }) => sentences),
			spots: pages.map(({ sentences, page }) => ({
				value: quote(sentences),
				source: `${read.label}, page ${page}`,
				page,
			})),
		};
	const written = saved ? sentencesOf(saved.other_terms, pattern) : [];
	return {
		sentences: written,
		spots:
			saved && written.length
				? [{ value: quote(written), source: versionLabel(saved), page: null }]
				: [],
	};
}

const optionFields = ["kind", "notice_on", "terms"] as const;
type OptionField = (typeof optionFields)[number];
type OptionTerms = Record<OptionField, string | null>;
type Drafted = {
	seen: OptionTerms;
	pages: Record<OptionField, number | null> | null;
	label: string;
};
const optionNouns: Record<OptionField, string> = {
	kind: "kind",
	notice_on: "notice date",
	terms: "terms",
};
const optionKinds = [
	["renewal", /\brenew|\bextend|\bextension\b/i],
	["expansion", /\bexpan/i],
	["early_termination", /\bterminat/i],
] as const;
const optionMention = /\boptions?\b|\bright of first\b/i;

const optionText = ({ kind, notice_on, terms }: OptionTerms) =>
	[kind?.replaceAll("_", " "), notice_on && `notice by ${notice_on}`, terms]
		.filter(Boolean)
		.join(", ");

// The draft's saved options stand when it records any; otherwise the reader's options from its pages.
function draftOptions({ read, saved }: Draft): Map<number, Drafted> {
	if (saved?.options.length)
		return new Map(
			saved.options.map(({ number, ...seen }) => [
				number,
				{ seen, pages: null, label: versionLabel(saved) },
			]),
		);
	if (!read) return new Map();
	const found = (field: FieldValue) =>
		field.status === "found" ? field.value : null;
	return new Map(
		read.options.map(({ number, ...fields }) => [
			number,
			{
				seen: {
					kind: found(fields.kind),
					notice_on: found(fields.notice_on),
					terms: found(fields.terms),
				},
				pages: {
					kind: pageOf(fields.kind),
					notice_on: pageOf(fields.notice_on),
					terms: pageOf(fields.terms),
				},
				label: read.label,
			},
		]),
	);
}

// Cites the page of the first field named, which is the field that changed.
function optionSpot(
	{ seen, pages, label }: Drafted,
	fields: readonly OptionField[],
): Spot {
	const page =
		fields.map((field) => pages?.[field] ?? null).find((one) => one !== null) ??
		null;
	return {
		value: optionText(seen),
		source: page === null ? label : `${label}, page ${page}`,
		page,
	};
}

// A promised option kind is carried only by a drafted option of that kind.
function compareOptionKinds(
	draft: Draft,
	agreed: Agreed,
	promised: string[],
	citation: string,
	findings: Findings,
) {
	const kinds = optionKinds.flatMap(([kind, pattern]) =>
		promised.some((sentence) => pattern.test(sentence)) ? [kind] : [],
	);
	const known = [...draftOptions(draft).values()].filter(
		({ seen }) => seen.kind !== null,
	);
	if (!kinds.length || !known.length) return false;
	if (kinds.some((kind) => !known.some(({ seen }) => seen.kind === kind)))
		findings.change(
			"options",
			"options",
			agreed,
			citation,
			known.map((option) => optionSpot(option, ["kind"])),
		);
	return true;
}

function compareText(draft: Draft, agreed: Agreed, findings: Findings) {
	for (const [clause, noun, pattern] of textClauses) {
		const promised = sentencesOf(agreed.text, pattern);
		if (!promised.length) continue;
		const citation = `${agreed.label}: ${quote(promised)}`;
		if (
			clause === "options" &&
			compareOptionKinds(draft, agreed, promised, citation, findings)
		)
			continue;
		const { sentences, spots } = draftWording(draft, pattern);
		if (spots.length) {
			if (wording(sentences) !== wording(promised))
				findings.change(clause, noun, agreed, citation, spots);
		} else
			findings.missing(
				clause,
				noun,
				agreed,
				citation,
				absence(
					draft,
					noun,
					{
						mention: pattern,
						field: clause === "options" ? "option_kind" : null,
					},
					clause === "options" || draft.saved?.other_terms != null,
				),
			);
	}
}

const changedField =
	(promised: Option, seen: OptionTerms) => (field: OptionField) => {
		const value = seen[field];
		if (value === null) return false;
		return field === "terms"
			? wording([value]) !== wording([promised.terms])
			: value !== promised[field];
	};

// A changed field is a finding; a field the draft never states stays open unless the option is another kind.
function compareOption(
	agreed: Agreed,
	noun: string,
	promised: Option,
	option: Drafted,
	findings: Findings,
) {
	const citation = `${agreed.label}, ${noun}: ${optionText(promised)}`;
	const changed = optionFields.filter(changedField(promised, option.seen));
	if (changed.length)
		findings.change("options", noun, agreed, citation, [
			optionSpot(option, changed),
		]);
	const unverified = optionFields.filter(
		(field) => option.seen[field] === null,
	);
	if (!unverified.length || changed.includes("kind")) return;
	const only = (field: OptionField) =>
		unverified.includes(field) ? promised[field] : null;
	findings.gaps.push({
		noun: `${noun} ${unverified.map((field) => optionNouns[field]).join(" and ")}`,
		agreed: `${agreed.label}, ${noun}: ${optionText({
			kind: only("kind"),
			notice_on: only("notice_on"),
			terms: only("terms"),
		})}`,
	});
}

function compareOptions(draft: Draft, agreed: Agreed, findings: Findings) {
	if (!agreed.options) return;
	const drafted = draftOptions(draft);
	const numbers = new Set([
		...agreed.options.map(({ number }) => number),
		...drafted.keys(),
	]);
	for (const number of [...numbers].sort((a, b) => a - b)) {
		const noun = `option ${number}`;
		const promised = agreed.options.find((option) => option.number === number);
		const option = drafted.get(number);
		if (promised && option)
			compareOption(agreed, noun, promised, option, findings);
		else if (option)
			findings.change("options", noun, agreed, `${agreed.label}: No ${noun}`, [
				optionSpot(option, optionFields),
			]);
		else if (promised)
			findings.missing(
				"options",
				noun,
				agreed,
				`${agreed.label}, ${noun}: ${optionText(promised)}`,
				absence(
					draft,
					noun,
					{ mention: optionMention, field: "option_kind" },
					true,
				),
			);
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
