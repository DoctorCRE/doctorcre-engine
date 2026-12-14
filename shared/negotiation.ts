// A deal's live negotiation, read from its exact filed offer rounds and the partner's unfiled model.
// Client and other-side texts take one property and carry only numbers, canonical labels and round
// references: free text and file names are unreviewed, so they stay on the partner's screen.
const NEGOTIATION_TERMS = [
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
	"term_months",
	"ti_per_sf",
	"free_rent_months",
	"escalation_pct",
] as const;
type NegotiationTerm = (typeof NEGOTIATION_TERMS)[number];
type Economics = Readonly<Record<NegotiationTerm, number | null>>;

type RoundStatus =
	| "unknown"
	| "open"
	| "countered"
	| "accepted"
	| "rejected"
	| "withdrawn"
	| "superseded";
type DocumentVersion = {
	readonly document_id: string;
	readonly version: number;
};
type Claim = {
	readonly claim_type: string;
	readonly claim_type_label: string | null;
	readonly floor_rent_per_sf_yr: number | null;
	readonly quote: string | null;
	readonly note: string | null;
};

export type NegotiationRound = Economics & {
	readonly id: string;
	readonly property_id: string;
	readonly round: number;
	readonly from_role: string;
	readonly status: RoundStatus;
	readonly expires_on: string | null;
	readonly other_terms: string | null;
	readonly documents: readonly DocumentVersion[];
	readonly claims: readonly Claim[];
};

export type ModeledTerms = Economics & { readonly offer_id: string };

export type PositionState = "quoted" | "countered" | "modeled" | "agreed";
type FiledState = Exclude<PositionState, "modeled">;
type Clause = {
	readonly topic: string;
	readonly label: string;
	readonly canonical: boolean;
	readonly protection: boolean;
	readonly text: string;
};

type Position = {
	readonly offerId: string;
	readonly state: PositionState;
	readonly round: number;
	readonly expiresOn: string | null;
	readonly documents: readonly DocumentVersion[];
	readonly economics: Economics;
	readonly clauses: readonly Clause[];
	readonly claims: readonly Claim[];
};

type ClauseStatus = "aligned" | "redline" | "requested" | "offered" | "agreed";
type ClauseRow = {
	readonly topic: string;
	readonly label: string;
	readonly canonical: boolean;
	readonly protection: boolean;
	readonly status: ClauseStatus;
	readonly values: Readonly<Record<FiledState, string | null>>;
};

export type PropertyNegotiation = {
	readonly propertyId: string;
	readonly label: string;
	readonly positions: Readonly<Partial<Record<PositionState, Position>>>;
	readonly history: readonly {
		readonly round: number;
		readonly state: FiledState;
		readonly reason: string;
	}[];
	readonly economics: readonly {
		readonly term: NegotiationTerm;
		readonly label: string;
		readonly values: Readonly<Record<PositionState, number | null>>;
	}[];
	readonly clauses: readonly ClauseRow[];
	readonly nextExpiry: {
		readonly on: string;
		readonly round: number;
		readonly state: FiledState;
	} | null;
};

export type NegotiationGrid = {
	readonly properties: readonly PropertyNegotiation[];
};

export const POSITION_LABELS: Readonly<Record<PositionState, string>> = {
	quoted: "Their quote",
	countered: "Our counter",
	modeled: "Modeled",
	agreed: "Agreed",
};

const TERM_LABELS: Readonly<Record<NegotiationTerm, string>> = {
	rent_per_sf_yr: "Base rent",
	nnn_per_sf_yr: "Est. NNN",
	term_months: "Term",
	ti_per_sf: "TI allowance",
	free_rent_months: "Free rent",
	escalation_pct: "Annual escalation",
};

const OUR_ROLES = new Set(["client", "client_contact", "tenant", "buyer"]);
const CLOSED_REASONS: Partial<Record<RoundStatus, string>> = {
	withdrawn: "Withdrawn",
	rejected: "Rejected",
	superseded: "Superseded",
};

const CLAUSE_TOPICS: readonly {
	topic: string;
	label: string;
	protection: boolean;
	pattern: RegExp;
}[] = [
	{
		topic: "relocation",
		label: "Relocation",
		protection: true,
		pattern: /relocat/i,
	},
	{
		topic: "renewal",
		label: "Renewal option",
		protection: true,
		pattern: /renew/i,
	},
	{
		topic: "exclusive",
		label: "Exclusive use",
		protection: true,
		pattern: /exclusive/i,
	},
	{
		topic: "assignment",
		label: "Assignment and sublease",
		protection: true,
		pattern: /assign|sublet|sublease/i,
	},
	{
		topic: "termination",
		label: "Early termination",
		protection: true,
		pattern: /terminat|kick-?out/i,
	},
	{
		topic: "cotenancy",
		label: "Co-tenancy",
		protection: true,
		pattern: /co-?tenancy/i,
	},
	{
		topic: "first_offer",
		label: "Right of first offer",
		protection: true,
		pattern: /first offer|\brofo\b/i,
	},
	{
		topic: "first_refusal",
		label: "Right of first refusal",
		protection: true,
		pattern: /first refusal|\brofr\b/i,
	},
	{
		topic: "non_disturbance",
		label: "Non-disturbance",
		protection: true,
		pattern: /snda|non-?disturbance/i,
	},
	{
		topic: "expense_cap",
		label: "Expense cap",
		protection: true,
		pattern: /controllable|expense cap/i,
	},
	{
		topic: "guaranty",
		label: "Personal guaranty",
		protection: false,
		pattern: /guarant/i,
	},
	{
		topic: "deposit",
		label: "Security deposit",
		protection: false,
		pattern: /deposit/i,
	},
	{
		topic: "parking",
		label: "Parking",
		protection: false,
		pattern: /parking/i,
	},
	{
		topic: "signage",
		label: "Signage",
		protection: false,
		pattern: /signage/i,
	},
];

function clausesOf(otherTerms: string | null): Clause[] {
	const clauses = new Map<string, Clause>();
	for (const piece of (otherTerms ?? "").split(/[;\n]+/)) {
		const text = piece.replace(/^[\s\-•*]+/, "").trim();
		if (!text) continue;
		const known = CLAUSE_TOPICS.find(({ pattern }) => pattern.test(text));
		const topic = known?.topic ?? text.toLowerCase().replace(/\s+/g, " ");
		const prior = clauses.get(topic);
		clauses.set(topic, {
			topic,
			label: known?.label ?? text,
			canonical: known !== undefined,
			protection: known?.protection ?? false,
			text: prior ? `${prior.text}; ${text}` : text,
		});
	}
	return [...clauses.values()];
}

function filedPosition(state: FiledState, round: NegotiationRound): Position {
	return {
		offerId: round.id,
		state,
		round: round.round,
		expiresOn: round.expires_on,
		documents: round.documents,
		economics: economicsOf(round),
		clauses: clausesOf(round.other_terms),
		claims: round.claims,
	};
}

const economicsOf = (terms: Economics): Economics =>
	Object.fromEntries(
		NEGOTIATION_TERMS.map((term) => [term, terms[term]]),
	) as Record<NegotiationTerm, number | null>;

const sideOf = (round: NegotiationRound): FiledState =>
	OUR_ROLES.has(round.from_role.trim().toLowerCase()) ? "countered" : "quoted";

function sortPositions(
	rounds: readonly NegotiationRound[],
): Pick<PropertyNegotiation, "positions" | "history"> {
	const agreed = rounds.find((round) => round.status === "accepted");
	const latest = new Map<FiledState, NegotiationRound>();
	const history: { round: number; state: FiledState; reason: string }[] = [];
	for (const round of rounds) {
		if (round === agreed) continue;
		const state = sideOf(round);
		const closed = CLOSED_REASONS[round.status];
		if (closed) history.push({ round: round.round, state, reason: closed });
		else if (agreed && round.round < agreed.round)
			history.push({
				round: round.round,
				state,
				reason: `Closed by agreed Round ${agreed.round}`,
			});
		else {
			const prior = latest.get(state);
			if (prior)
				history.push({
					round: prior.round,
					state,
					reason: `Superseded by Round ${round.round}`,
				});
			latest.set(state, round);
		}
	}
	const positions: Partial<Record<PositionState, Position>> = {};
	for (const state of ["quoted", "countered"] as const) {
		const round = latest.get(state);
		if (round) positions[state] = filedPosition(state, round);
	}
	return {
		positions: agreed
			? { ...positions, agreed: filedPosition("agreed", agreed) }
			: positions,
		history: history.sort((left, right) => left.round - right.round),
	};
}

// Only a live quote or counter can seed a model; a retired round's terms are history.
function modeledPosition(
	filed: PropertyNegotiation["positions"],
	modeled: ModeledTerms | null,
): Position | null {
	if (!modeled) return null;
	const source = [filed.quoted, filed.countered].find(
		(position) => position?.offerId === modeled.offer_id,
	);
	if (!source) return null;
	return {
		offerId: source.offerId,
		state: "modeled",
		round: source.round,
		expiresOn: null,
		documents: [],
		economics: economicsOf(modeled),
		clauses: [],
		claims: [],
	};
}

function clauseStatus(values: Record<FiledState, string | null>): ClauseStatus {
	const { quoted, countered } = values;
	if (quoted !== null && countered !== null)
		return quoted.toLowerCase() === countered.toLowerCase()
			? "aligned"
			: "redline";
	if (countered !== null) return "requested";
	return quoted !== null ? "offered" : "agreed";
}

function clauseRows(positions: PropertyNegotiation["positions"]): ClauseRow[] {
	const topics = new Map<string, Clause>();
	const states = ["quoted", "countered", "agreed"] as const;
	for (const state of states)
		for (const clause of positions[state]?.clauses ?? [])
			topics.set(clause.topic, topics.get(clause.topic) ?? clause);
	return [...topics.values()].map(({ topic, label, canonical, protection }) => {
		const value = (state: FiledState) =>
			positions[state]?.clauses.find((clause) => clause.topic === topic)
				?.text ?? null;
		const values = {
			quoted: value("quoted"),
			countered: value("countered"),
			agreed: value("agreed"),
		};
		return {
			topic,
			label,
			canonical,
			protection,
			status: clauseStatus(values),
			values,
		};
	});
}

function nextExpiry(
	positions: PropertyNegotiation["positions"],
	today: string,
): PropertyNegotiation["nextExpiry"] {
	let next: PropertyNegotiation["nextExpiry"] = null;
	for (const state of ["quoted", "countered"] as const) {
		const position = positions[state];
		const on = position?.expiresOn;
		if (!position || !on || on < today) continue;
		if (
			!next ||
			on < next.on ||
			(on === next.on && position.round < next.round)
		)
			next = { on, round: position.round, state };
	}
	return next;
}

export function buildNegotiationGrid(input: {
	readonly rounds: readonly NegotiationRound[];
	readonly modeled: ModeledTerms | null;
	readonly propertyLabels: ReadonlyMap<string, string>;
	readonly today: string;
}): NegotiationGrid {
	const byProperty = new Map<string, NegotiationRound[]>();
	for (const round of [...input.rounds].sort(
		(left, right) => left.round - right.round,
	))
		byProperty.set(round.property_id, [
			...(byProperty.get(round.property_id) ?? []),
			round,
		]);
	const properties = [...byProperty.entries()].map(
		([propertyId, rounds], index): PropertyNegotiation => {
			const { positions: filed, history } = sortPositions(rounds);
			const modeled = modeledPosition(filed, input.modeled);
			const positions = modeled ? { ...filed, modeled } : filed;
			return {
				propertyId,
				label: input.propertyLabels.get(propertyId) ?? `Property ${index + 1}`,
				positions,
				history,
				economics: NEGOTIATION_TERMS.map((term) => ({
					term,
					label: TERM_LABELS[term],
					values: {
						quoted: positions.quoted?.economics[term] ?? null,
						countered: positions.countered?.economics[term] ?? null,
						modeled: positions.modeled?.economics[term] ?? null,
						agreed: positions.agreed?.economics[term] ?? null,
					},
				})),
				clauses: clauseRows(positions),
				nextExpiry: nextExpiry(positions, input.today),
			};
		},
	);
	return { properties };
}

const money = (value: number) =>
	`$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (value: number, unit: string) =>
	`${value.toLocaleString("en-US")} ${unit}${value === 1 ? "" : "s"}`;
const TERM_FORMATS: Readonly<
	Record<NegotiationTerm, (value: number) => string>
> = {
	rent_per_sf_yr: (value) => `${money(value)}/SF/yr`,
	nnn_per_sf_yr: (value) => `${money(value)}/SF/yr`,
	term_months: (value) => plural(value, "month"),
	ti_per_sf: (value) => `${money(value)}/SF`,
	free_rent_months: (value) => plural(value, "month"),
	escalation_pct: (value) =>
		`${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`,
};

export const formatNegotiationTerm = (
	term: NegotiationTerm,
	value: number | null,
) => (value === null ? "Not stated" : TERM_FORMATS[term](value));

export function formatExpiry(on: string) {
	const parsed = Date.parse(`${on}T12:00:00Z`);
	if (!Number.isFinite(parsed)) return on;
	return new Date(parsed).toLocaleDateString("en-US", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

export const CLAUSE_STATUS_LABELS: Readonly<Record<ClauseStatus, string>> = {
	aligned: "Same both sides",
	redline: "Redline",
	requested: "Open request",
	offered: "Their term",
	agreed: "Agreed",
};

export function citePosition(
	position: Position,
	documentNames?: ReadonlyMap<string, string>,
) {
	if (position.state === "modeled")
		return `Modeled from Round ${position.round} (not filed)`;
	const files = position.documents.map(
		({ document_id, version }) =>
			`${documentNames?.get(document_id) ?? "document"} v${version}`,
	);
	return files.length
		? `Round ${position.round} (${files.join(", ")})`
		: `Round ${position.round}`;
}

const FILED_STATES = ["quoted", "countered", "agreed"] as const;

function termLines(
	property: PropertyNegotiation,
	states: readonly PositionState[],
) {
	return property.economics.flatMap(({ term, label, values }) => {
		const stated = states.filter((state) => values[state] !== null);
		if (!stated.length) return [];
		const parts = stated.map(
			(state) =>
				`${POSITION_LABELS[state].toLowerCase()} ${formatNegotiationTerm(term, values[state])}`,
		);
		return [`- ${label}: ${parts.join(" · ")}`];
	});
}

const clauseLines = (
	property: PropertyNegotiation,
	include: (row: ClauseRow) => boolean,
) =>
	property.clauses
		.filter((row) => row.canonical && include(row))
		.map(
			(row) =>
				`- ${row.label}${row.protection ? " (protection)" : ""}: ${CLAUSE_STATUS_LABELS[row.status].toLowerCase()}`,
		);

function section(title: string, lines: readonly string[]) {
	return lines.length ? ["", `${title}:`, ...lines] : [];
}

const expiryLine = (property: PropertyNegotiation) =>
	property.nextExpiry
		? `Next expiry: ${formatExpiry(property.nextExpiry.on)} (Round ${property.nextExpiry.round})`
		: "Next expiry: none upcoming";

export function buildClientSummary(property: PropertyNegotiation) {
	const cited = FILED_STATES.flatMap((state) => {
		const position = property.positions[state];
		return position
			? [`${POSITION_LABELS[state]}: ${citePosition(position)}`]
			: [];
	});
	return [
		`Negotiation summary: ${property.label}`,
		...cited,
		...section("Terms", termLines(property, FILED_STATES)),
		...section(
			"Other terms",
			clauseLines(property, () => true),
		),
		"",
		expiryLine(property),
		...(property.positions.agreed
			? []
			: ["Nothing here is accepted or chosen yet."]),
	].join("\n");
}

// Null when we have no live counter or model to propose.
export function buildCounterDraft(property: PropertyNegotiation) {
	const { quoted, countered } = property.positions;
	const proposed = property.positions.modeled ?? countered;
	if (!proposed) return null;
	const terms = NEGOTIATION_TERMS.flatMap((term) => {
		const value = proposed.economics[term];
		return value === null
			? []
			: [`- ${TERM_LABELS[term]}: ${formatNegotiationTerm(term, value)}`];
	});
	const points = countered
		? section(
				`Other terms, as set out in our Round ${countered.round}`,
				clauseLines(
					property,
					(row) =>
						row.status === "redline" ||
						row.status === "requested" ||
						(row.protection && row.status === "aligned"),
				),
			)
		: [];
	if (!terms.length && !points.length) return null;
	return {
		subject: `Proposed counter: ${property.label}${quoted ? ` (response to Round ${quoted.round})` : ""}`,
		body: [
			"Hello,",
			"",
			quoted
				? `In response to ${citePosition(quoted)} for ${property.label}, here is our proposal.`
				: `Here is our proposal for ${property.label}.`,
			...section("Proposed terms", terms),
			...points,
			"",
			"Please let us know if these terms work as the basis for the next draft.",
		].join("\n"),
	};
}

const claimLine = (state: PositionState, round: number, claim: Claim) =>
	[
		`- ${claim.claim_type_label ?? claim.claim_type.replaceAll("_", " ")} (${POSITION_LABELS[state].toLowerCase()}, Round ${round})`,
		claim.floor_rent_per_sf_yr === null
			? null
			: `floor ${formatNegotiationTerm("rent_per_sf_yr", claim.floor_rent_per_sf_yr)}`,
		claim.quote === null ? null : `"${claim.quote}"`,
		claim.note,
	]
		.filter((part) => part !== null)
		.join(" · ");

function alternativeLine({
	label,
	positions,
	nextExpiry,
}: PropertyNegotiation) {
	const position = positions.agreed ?? positions.quoted ?? positions.countered;
	if (!position) return [];
	const rent = position.economics.rent_per_sf_yr;
	const term = position.economics.term_months;
	return [
		[
			`- ${label}: ${POSITION_LABELS[position.state].toLowerCase()} Round ${position.round}`,
			rent === null
				? null
				: `base rent ${formatNegotiationTerm("rent_per_sf_yr", rent)}`,
			term === null
				? null
				: `term ${formatNegotiationTerm("term_months", term)}`,
			nextExpiry
				? `next expiry ${formatExpiry(nextExpiry.on)} (Round ${nextExpiry.round}, ${POSITION_LABELS[nextExpiry.state].toLowerCase()})`
				: null,
		]
			.filter((part) => part !== null)
			.join(" · "),
	];
}

export function buildCoachingNotes(grid: NegotiationGrid, propertyId: string) {
	const property = grid.properties.find(
		(candidate) => candidate.propertyId === propertyId,
	);
	if (!property) return "";
	const claims = FILED_STATES.flatMap((state) => {
		const position = property.positions[state];
		return position
			? position.claims.map((claim) => claimLine(state, position.round, claim))
			: [];
	});
	const count = (status: ClauseStatus) =>
		property.clauses.filter((row) => row.status === status).length;
	return [
		`Partner coaching (internal, never send): ${property.label}`,
		...section("Gaps", termLines(property, ["quoted", "countered", "modeled"])),
		...section("Claims heard", claims),
		"",
		`Redlines: ${count("redline")} · open requests: ${count("requested")} · their unanswered terms: ${count("offered")}`,
		expiryLine(property),
		...section(
			"Other active properties (leverage, internal only)",
			grid.properties
				.filter((other) => other !== property)
				.flatMap(alternativeLine),
		),
		"",
		"Joe or Dell decides which property and terms to pursue. Nothing is chosen automatically.",
	].join("\n");
}
