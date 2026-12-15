import { sql } from "kysely";
import {
	RELATIONSHIP_NETWORK_SCHEMA,
	type ReferralCount,
	type RelationshipEdge,
	type RelationshipNetwork,
	type RelationshipNode,
} from "../../shared/relationships.ts";
import { BusinessRefusal } from "../clients/read.ts";
import type { Reader } from "../reader.ts";
import { associations } from "../vendors/track-record.ts";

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

// Built as jsonb, as the old read was, so keys print in jsonb's order. A
// person or company takes each field from its first vendor row, else client
// row, else lead row, one field at a time.
const network = sql<Snapshot>`(with live as (
	select p.id, coalesce(v.id, c.id, l.id, p.id) as record_id,
		coalesce(v.vendor_ref, c.roster_ref, l.registry_ref, p.ref) as ref, p.name,
		case when v.id is not null then 'vendor' when c.id is not null then 'client'
			when l.id is not null then 'lead' else 'contact' end as kind,
		coalesce(v.territory, p.city) as territory,
		coalesce(v.verticals, array_remove(array[coalesce(c.vertical, l.segment)], null)) as verticals,
		a.slug as owner, coalesce(v.offers, c.notes, l.notes) as summary, vc.label as vendor_type,
		p.contact_state, p.contact_state_until,
		exists (select from lead x where x.party_id = p.id
				and (x.suppressed or x.stage = 'do_not_contact'))
			or exists (select from vendor x where x.party_id = p.id and x.merged_into is null
				and x.disposition = 'avoid') as restricted
	from party p
	left join lateral (select * from vendor x where x.party_id = p.id and x.merged_into is null
		order by x.id limit 1) v on true
	left join lateral (select * from client x where x.party_id = p.id and x.merged_into is null
		order by x.id limit 1) c on true
	left join lateral (select * from lead x where x.party_id = p.id order by x.id limit 1) l on true
	left join actor a on a.id = coalesce(v.owner_id, c.owner_id, l.owner_id)
	left join vendor_category vc on vc.slug = coalesce(v.category_slug, v.category)
	where p.merged_into is null and p.deleted_at is null
), links as (
	select l.* from party_link l
	join live f on f.id = l.from_party
	join live t on t.id = l.to_party
	left join live b on b.id = l.via_party
	where (l.via_party is null or b.id is not null) and l.kind in ('knows', 'works_with',
		'can_introduce', 'intro_requested', 'introduced', 'intro', 'intro_received', 'referral', 'referred')
), deals as (
	select d.id, d.name, d.city, d.owner, d.phase, d.outcome, c.party_id, c.vertical from deal d
	join client c on c.id = d.client_id and c.merged_into is null
	join live p on p.id = c.party_id
), credited as (
	select a.* from ${associations} a join live p on p.id = a.party_id
), nodes as (
	select jsonb_build_object('id', 'party:' || p.id, 'record_id', p.record_id, 'ref', p.ref,
		'name', p.name, 'kind', p.kind, 'territory', p.territory, 'verticals', p.verticals,
		'owner', p.owner, 'summary', p.summary, 'contact_state', p.contact_state,
		'contact_state_until', p.contact_state_until, 'restricted', p.restricted)
		-- The old answer has no vendor_type key, so only a known category adds one.
		|| case when p.vendor_type is null then '{}' else jsonb_build_object('vendor_type', p.vendor_type) end as item
		from live p where p.kind <> 'contact'
		or exists (select from links l where p.id in (l.from_party, l.to_party, l.via_party))
	union all
	select jsonb_build_object('id', 'deal:' || d.id, 'record_id', d.id, 'name', d.name, 'kind', 'deal',
		'territory', d.city, 'verticals', array_remove(array[d.vertical], null), 'owner', d.owner,
		'summary', d.phase, 'outcome', d.outcome, 'contact_state', 'active') from deals d
), edges as (
	select jsonb_build_object('id', 'link:' || l.id, 'from', 'party:' || l.from_party,
		'to', 'party:' || l.to_party, 'via', 'party:' || l.via_party, 'kind', l.kind,
		'when', coalesce(l.occurred_on::timestamptz, l.created_at),
		'summary', left(coalesce(l.note, ''), 180), 'detail', l.note) as item from links l
	union all
	select jsonb_build_object('id', 'client-deal:' || d.id, 'from', 'party:' || d.party_id,
		'to', 'deal:' || d.id, 'via', null, 'kind', 'client_deal', 'when', null,
		'summary', d.phase, 'detail', null) from deals d
	union all
	select jsonb_build_object('id', 'evidence:' || a.party_id || ':' || a.deal_id || ':' || a.role,
		'from', 'party:' || a.party_id, 'to', 'deal:' || a.deal_id, 'via', null, 'kind', a.role,
		'when', min(a.occurred_at), 'summary', a.role, 'detail', string_agg(distinct a.detail, E'\\n'))
	from credited a group by a.party_id, a.deal_id, a.role
), referrals as (
	select jsonb_build_object('node_id', 'party:' || p.id, 'deals', count(distinct a.deal_id),
		'won', count(distinct a.deal_id) filter (where a.outcome = 'won'),
		'lost', count(distinct a.deal_id) filter (where a.outcome = 'lost')) as item
	from live p
	join credited a on a.party_id = p.id and a.role = 'referred'
	where p.kind in ('vendor', 'client') group by p.id
)
select jsonb_build_object(
	'nodes', coalesce((select jsonb_agg(item order by item->>'name', item->>'id') from nodes), '[]'),
	'edges', coalesce((select jsonb_agg(item order by item->>'id') from edges), '[]'),
	'referrals', coalesce((select jsonb_agg(item order by item->>'node_id') from referrals), '[]')))`;

export const readNetwork = async (db: Reader) =>
	(await db.selectNoFrom(network.as("snapshot")).executeTakeFirstOrThrow())
		.snapshot;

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
