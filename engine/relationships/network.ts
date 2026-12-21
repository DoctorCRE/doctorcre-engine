import {
	RELATIONSHIP_NETWORK_SCHEMA,
	type ReferralCount,
	type RelationshipEdge,
	type RelationshipNetwork,
	type RelationshipNode,
} from "../../shared/relationships.ts";
import { BusinessRefusal } from "../clients/read.ts";

import {
	compareWarmPaths,
	type WarmEvidence,
	warmReason,
} from "./next-network-paths.ts";

export type Snapshot = {
	edges: RelationshipEdge[];
	nodes: RelationshipNode[];
	referrals: ReferralCount[];
	relationship_outcomes?: NonNullable<
		RelationshipNetwork["relationship_outcomes"]
	>;
	warm_facts?: Record<string, WarmEvidence>;
};

// Two of the app's 60-second refreshes.
const VALID_FOR_MS = 120_000;
const MAX_NODES = 5000;
export const MAX_EDGES = 20_000;
const INTRODUCED = ["introduced", "intro", "intro_received", "intro_requested"];

export const relationshipContactHeld = (
	node: RelationshipNode,
	today: string,
) =>
	node.restricted === true ||
	(Boolean(node.contact_state) &&
		node.contact_state !== "active" &&
		(!node.contact_state_until || node.contact_state_until >= today));

const unorderedPair = ({ from, to }: RelationshipEdge) =>
	JSON.stringify(to < from ? [to, from] : [from, to]);

const SYMMETRIC = new Set(["knows", "works_with"]);

const connection = ({ kind, from, to, via }: RelationshipEdge) =>
	JSON.stringify(
		SYMMETRIC.has(kind) && to < from
			? [kind, via, to, from]
			: [kind, via, from, to],
	);

const noted = (values: (string | null)[]) =>
	[
		...new Set(
			values.filter((value): value is string => Boolean(value?.trim())),
		),
	].sort();

// Rows recording the same connection draw one line: the lowest id, the newest
// date, the longest summary and every distinct note.
function merge(group: RelationshipEdge[]): RelationshipEdge[] {
	const [first, ...rest] = group.toSorted((a, b) => (a.id < b.id ? -1 : 1));
	if (!first || rest.length === 0) return group;
	const dates = group.flatMap(({ when }) => (when ? [when] : [])).sort();
	const [summary] = noted(group.map((row) => row.summary)).toSorted(
		(a, b) => b.length - a.length,
	);
	const details = noted(group.map((row) => row.detail));
	return [
		{
			...first,
			when: dates.at(-1) ?? null,
			summary: summary ?? first.summary,
			detail: details.length ? details.join("\n") : null,
		},
	];
}

const mergeEdges = (edges: RelationshipEdge[]) =>
	[...Map.groupBy(edges, connection).values()].flatMap(merge);

function rankOffers(
	offers: RelationshipEdge[],
	edges: RelationshipEdge[],
	nodes: Map<string, RelationshipNode>,
	facts: Record<string, WarmEvidence>,
): RelationshipNetwork["suggestions"] {
	const work = new Map<string, Map<string, string>>();
	for (const { from, to, kind, when } of edges) {
		if (
			!when ||
			!to.startsWith("deal:") ||
			(kind !== "worked" && kind !== "works_with")
		)
			continue;
		const deals = work.get(from) ?? new Map<string, string>();
		deals.set(to, when.slice(0, 10));
		work.set(from, deals);
	}
	return offers
		.map((edge) => {
			const maker = edge.via ?? edge.from;
			const workedOn =
				[...(work.get(maker) ?? [])]
					.filter(([deal]) => work.get(edge.to)?.has(deal))
					.map(([, on]) => on)
					.sort()
					.at(-1) ?? null;
			return {
				...edge,
				offered: true,
				evidence: facts[edge.to],
				contactOn:
					facts[maker]?.contact_on ?? facts[edge.to]?.contact_on ?? null,
				workedOn,
			};
		})
		.sort(compareWarmPaths)
		.map((route) => ({
			id: route.id,
			from: route.from,
			to: route.to,
			via: route.via,
			when: route.when,
			detail: null,
			reason: warmReason(
				`${nodes.get(route.via ?? route.from)?.name} offered an introduction.`,
				route,
			),
		}));
}

// An introduction worth offering: a noted `can_introduce` link between two
// people neither held nor already introduced, through a broker not held.
export function projectNetwork(
	snapshot: Snapshot,
	observedAt: Date,
): RelationshipNetwork {
	if (snapshot.nodes.length > MAX_NODES || snapshot.edges.length > MAX_EDGES)
		throw new BusinessRefusal({ error: "DEPENDENCY_UNAVAILABLE" });
	const observed_at = observedAt.toISOString();
	const today = observed_at.slice(0, 10);
	const nodes = new Map(snapshot.nodes.map((node) => [node.id, node]));
	const edges = mergeEdges(snapshot.edges);
	const introducedPairs = new Set<string>();
	for (const edge of edges) {
		if (INTRODUCED.includes(edge.kind))
			introducedPairs.add(unorderedPair(edge));
	}
	const { warm_facts, ...graph } = snapshot;
	const free = (id: string) => {
		const node = nodes.get(id);
		return node !== undefined && !relationshipContactHeld(node, today);
	};
	const offers = edges.filter(
		(edge) =>
			edge.kind === "can_introduce" &&
			(warm_facts !== undefined || edge.detail?.trim()) &&
			free(edge.from) &&
			free(edge.to) &&
			(edge.via === null || free(edge.via)) &&
			!introducedPairs.has(unorderedPair(edge)),
	);
	const suggestions = warm_facts
		? rankOffers(offers, edges, nodes, warm_facts)
		: offers
				.sort(
					(a, b) =>
						(b.when ?? "").localeCompare(a.when ?? "") ||
						a.id.localeCompare(b.id),
				)
				.map((edge) => ({
					id: edge.id,
					from: edge.from,
					to: edge.to,
					via: edge.via,
					reason: edge.summary,
					detail: edge.detail,
					when: edge.when,
				}));
	return {
		schema: RELATIONSHIP_NETWORK_SCHEMA,
		observed_at,
		valid_until: new Date(observedAt.valueOf() + VALID_FOR_MS).toISOString(),
		...graph,
		edges,
		referrals: snapshot.referrals.map((row) => ({
			...row,
			win_rate: row.won + row.lost ? row.won / (row.won + row.lost) : null,
		})),
		suggestions,
	};
}
