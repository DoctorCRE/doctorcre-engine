import { readRankedHome } from "./doc-rank.ts";

export type { AttentionSource } from "./doc-rank.ts";

const summaryLimit = 20;

export async function readDocAttention(
	...args: Parameters<typeof readRankedHome>
) {
	const { items, unavailable_sources } = await readRankedHome(...args);
	return {
		items: items.slice(0, summaryLimit),
		total: items.length,
		unavailable_sources,
	};
}
