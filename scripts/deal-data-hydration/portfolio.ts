import { isDeepStrictEqual } from "node:util";
import { targetIdentity } from "./reconcile.ts";

const dealCohorts = ["open", "closed_won", "lost"] as const;
const summaryCohorts = [...dealCohorts, "outside"] as const;
type DealCohort = (typeof dealCohorts)[number];
type SummaryCohort = (typeof summaryCohorts)[number];

export type ScopeEntry = {
	cohort: DealCohort;
	parked: boolean;
	phase: string | null;
	client: string | null;
	account: string | null;
};
export type Scope = Record<string, ScopeEntry>;

export const issueOwner = {
	ambiguous_match: "partner",
	contradictory_fact: "partner",
	needs_partner_save: "partner",
	missing_identity: "operator",
	missing_prerequisite: "operator",
	unverified_source: "operator",
} as const;
export type IssueKind = keyof typeof issueOwner;
type IssueOwner = (typeof issueOwner)[IssueKind];

const unavailableReasons = [
	"unreadable",
	"out_of_retention",
	"unsupported",
] as const;
type UnavailableReason = (typeof unavailableReasons)[number];

export type Unavailable = {
	deal: string;
	source: string;
	reason: UnavailableReason;
	locator: string;
};

export type RulePins = {
	workflows: { workflow: string; version: number }[];
	link: string;
	parse: string;
};

type PinDifference =
	| { pin: "link" }
	| { pin: "parse" }
	| {
			pin: "workflow";
			workflow: string;
			pinned: number | null;
			current: number | null;
	  };

export function pinDifferences({
	pinned,
	current,
}: {
	pinned: RulePins;
	current: RulePins;
}): PinDifference[] {
	const differences: PinDifference[] = [];
	if (pinned.link !== current.link) differences.push({ pin: "link" });
	if (pinned.parse !== current.parse) differences.push({ pin: "parse" });
	const versions = ({ workflows }: RulePins) =>
		new Map(workflows.map(({ workflow, version }) => [workflow, version]));
	const before = versions(pinned);
	const after = versions(current);
	for (const workflow of [...new Set([...before.keys(), ...after.keys()])].sort(
		compareText,
	)) {
		const pinned = before.get(workflow) ?? null;
		const current = after.get(workflow) ?? null;
		if (pinned !== current)
			differences.push({ pin: "workflow", workflow, pinned, current });
	}
	return differences;
}

const dispositions = [
	"insert",
	"already_present",
	"protected",
	"unresolved",
	"out_of_scope",
] as const;
type Disposition = (typeof dispositions)[number];

type Target = Parameters<typeof targetIdentity>[0];
type Row = Record<string, unknown>;
type Source = { kind: string; record: string; revision: string };
type PortfolioDecision = Target & {
	id: string;
	deal: string;
	slots?: Row[];
	dependencies?: Target[];
	source: Source;
	state: Disposition;
	issue: IssueKind | null;
	reason: string;
	before: Row | null;
	after: Row;
	lastAudit: string;
};

type PortfolioInput = {
	scope: Scope;
	decisions: readonly PortfolioDecision[];
	unavailable: readonly Unavailable[];
};
type CohortAndParking<Cohort extends SummaryCohort = SummaryCohort> = {
	cohort: Cohort;
	parked: boolean;
};
type DecisionCategory = CohortAndParking & {
	source: string;
	evidence: Target["table"];
	disposition: Disposition;
};
type UnavailableCategory = CohortAndParking & {
	source: string;
	reason: UnavailableReason;
};
type Counted<T> = T & { count: number };

type PortfolioSummary = {
	deals: Counted<CohortAndParking<DealCohort>>[];
	decisions: Counted<DecisionCategory>[];
	exceptions: {
		issue: IssueKind;
		owner: IssueOwner;
		groups: number;
		items: number;
	}[];
	unavailable: Counted<UnavailableCategory>[];
};

function compareText(a: string, b: string) {
	return a < b ? -1 : Number(a > b);
}

function compareCohort(a: CohortAndParking, b: CohortAndParking) {
	return (
		summaryCohorts.indexOf(a.cohort) - summaryCohorts.indexOf(b.cohort) ||
		Number(a.parked) - Number(b.parked)
	);
}

function dealCategory(scope: Scope, deal: string): CohortAndParking {
	const entry = Object.hasOwn(scope, deal) ? scope[deal] : undefined;
	return { cohort: entry?.cohort ?? "outside", parked: entry?.parked ?? false };
}

function countRows<T extends object>(rows: Iterable<T>): Counted<T>[] {
	const counts = new Map<string, Counted<T>>();
	for (const row of rows) {
		const key = JSON.stringify(row);
		const entry = counts.get(key);
		if (entry) entry.count++;
		else counts.set(key, { ...row, count: 1 });
	}
	return [...counts.values()];
}

function unresolvedByIssue(decisions: readonly PortfolioDecision[]) {
	return Map.groupBy(
		decisions.filter(({ state }) => state === "unresolved"),
		({ issue }) => issue,
	);
}

export function portfolioSummary({
	scope,
	decisions,
	unavailable,
}: PortfolioInput): PortfolioSummary {
	const issues = unresolvedByIssue(decisions);
	return {
		deals: countRows(
			Object.values(scope).map(({ cohort, parked }) => ({ cohort, parked })),
		).sort(compareCohort),
		decisions: countRows(
			decisions.map(({ deal, source, table, state }) => ({
				...dealCategory(scope, deal),
				source: source.kind,
				evidence: table,
				disposition: state,
			})),
		).sort(
			(a, b) =>
				compareCohort(a, b) ||
				compareText(a.source, b.source) ||
				compareText(a.evidence, b.evidence) ||
				dispositions.indexOf(a.disposition) -
					dispositions.indexOf(b.disposition),
		),
		exceptions: Object.keys(issueOwner)
			.filter(isIssueKind)
			.flatMap((issue) => {
				const items = issues.get(issue);
				return items
					? [
							{
								issue,
								owner: issueOwner[issue],
								groups: new Set(items.map(({ deal }) => deal)).size,
								items: items.length,
							},
						]
					: [];
			}),
		unavailable: countRows(
			unavailable.map(({ deal, source, reason }) => ({
				...dealCategory(scope, deal),
				source,
				reason,
			})),
		).sort(
			(a, b) =>
				compareCohort(a, b) ||
				compareText(a.source, b.source) ||
				unavailableReasons.indexOf(a.reason) -
					unavailableReasons.indexOf(b.reason),
		),
	};
}

function isIssueKind(issue: string): issue is IssueKind {
	return Object.hasOwn(issueOwner, issue);
}

type ExceptionItem = {
	id: string;
	evidence: Target["table"];
	source: Source;
	reason: string;
	alternatives: Row[];
};
type ExceptionGroup = CohortAndParking & {
	deal: string;
	issue: IssueKind;
	owner: IssueOwner;
	items: ExceptionItem[];
};
type UnavailableGroup = CohortAndParking & {
	deal: string;
	sources: Omit<Unavailable, "deal">[];
};

function alternativesFor(
	decision: PortfolioDecision,
	peers: readonly PortfolioDecision[],
): Row[] {
	const alternatives = decision.before === null ? [] : [decision.before];
	const target = targetIdentity(decision);
	const slots = decision.slots ?? [];
	for (const peer of peers) {
		if (peer.table !== decision.table) continue;
		const sharesTarget = targetIdentity(peer) === target;
		const sharesSlot = peer.slots?.some((slot) =>
			slots.some((other) => isDeepStrictEqual(slot, other)),
		);
		if (
			(sharesTarget || sharesSlot) &&
			!alternatives.some((row) => isDeepStrictEqual(row, peer.after))
		) {
			alternatives.push(peer.after);
		}
	}
	return alternatives;
}

export function exceptionGroups({
	scope,
	decisions,
	unavailable,
}: PortfolioInput): {
	groups: ExceptionGroup[];
	unavailable: UnavailableGroup[];
} {
	const groups: ExceptionGroup[] = [];
	const issues = unresolvedByIssue(decisions);
	for (const issue of Object.keys(issueOwner).filter(isIssueKind)) {
		for (const [deal, peers] of Map.groupBy(
			issues.get(issue) ?? [],
			({ deal }) => deal,
		)) {
			peers.sort((a, b) => compareText(a.id, b.id));
			groups.push({
				deal,
				...dealCategory(scope, deal),
				issue,
				owner: issueOwner[issue],
				items: peers.map((decision) => ({
					id: decision.id,
					evidence: decision.table,
					source: decision.source,
					reason: decision.reason,
					alternatives: alternativesFor(decision, peers),
				})),
			});
		}
	}
	return {
		groups: groups.sort((a, b) => compareText(a.deal, b.deal)),
		unavailable: [...Map.groupBy(unavailable, ({ deal }) => deal)]
			.sort(([a], [b]) => compareText(a, b))
			.map(([deal, gaps]) => ({
				deal,
				...dealCategory(scope, deal),
				sources: gaps.map(({ source, reason, locator }) => ({
					source,
					reason,
					locator,
				})),
			})),
	};
}

type BundleOutcome =
	| { status: "write"; keys: string[] }
	| { status: "already_committed"; keys: string[] }
	| { status: "stale"; key: string };

export function bundleOutcome({
	planned,
	current,
	committed,
}: {
	planned: readonly PortfolioDecision[];
	current: readonly PortfolioDecision[];
	committed: readonly string[];
}): BundleOutcome {
	const plannedKeys = new Set(planned.map(targetIdentity));
	const byTarget = new Map(
		current.map((decision) => [targetIdentity(decision), decision]),
	);
	const committedKeys = new Set(committed);
	const recovered: string[] = [];
	let firstUnrecovered: string | undefined;
	for (const review of planned) {
		const key = targetIdentity(review);
		const next = byTarget.get(key);
		if (
			!next ||
			next.id !== review.id ||
			(next.state !== "insert" && next.state !== "already_present") ||
			!isDeepStrictEqual(next.after, review.after) ||
			!isDeepStrictEqual(next.source, review.source) ||
			!isDeepStrictEqual(next.dependencies, review.dependencies)
		)
			return { status: "stale", key };

		if (next.state === "already_present" && committedKeys.has(key)) {
			recovered.push(key);
		} else {
			if (!isDeepStrictEqual(next, review)) return { status: "stale", key };
			firstUnrecovered ??= key;
		}
	}
	if (recovered.length) {
		if (firstUnrecovered !== undefined)
			return { status: "stale", key: firstUnrecovered };
		return { status: "already_committed", keys: recovered };
	}
	return {
		status: "write",
		keys: [...byTarget.keys()].filter((key) => plannedKeys.has(key)),
	};
}
