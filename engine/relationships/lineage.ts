import type { Named } from "../../shared/relationships-core.ts";
import type { LineageNode, RefBody } from "../../shared/relationships-ref.ts";

/** One deal a source is credited with. Each deal has one. */
export type Referral = {
	source: Named;
	deal: Named;
	client: Named;
	/** The day the introduction was made, or the deal opened. */
	on: string;
};

const nodeOf = (party: Named, repeated = false): LineageNode => ({
	party,
	repeated,
	deals: [],
	children: [],
});

/** Everyone a source led to. A party's deals show where it is nearest the source, and later mentions link back. */
export function lineageOf(
	source: Named,
	referrals: readonly Referral[],
): RefBody["lineage"] {
	const bySource = Map.groupBy(referrals, (referral) => referral.source.id);
	const root = nodeOf(source);
	const shown = new Set([source.id]);
	const credited = new Set<string>();
	const waiting = [root];
	for (const node of waiting) {
		const given = bySource.get(node.party.id) ?? [];
		node.deals = given.map(({ deal, client }) => ({ ...deal, client }));
		for (const { deal } of given) credited.add(deal.id);
		const clients = new Map(given.map(({ client }) => [client.id, client]));
		for (const client of clients.values()) {
			const child = nodeOf(client, shown.has(client.id));
			node.children.push(child);
			if (child.repeated) continue;
			shown.add(client.id);
			waiting.push(child);
		}
	}
	return { root, credited_deals: credited.size };
}
