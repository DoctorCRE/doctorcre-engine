import { createHash } from "node:crypto";
import type { RadarIngestItem } from "../../shared/territory-radar.ts";

type Signal = Pick<RadarIngestItem, "fingerprint" | "corridor" | "title">;
type Story = Signal & Pick<RadarIngestItem, "story_key">;

export function fingerprintFor({
	source_id,
	external_id,
}: Pick<RadarIngestItem, "source_id" | "external_id">) {
	return createHash("sha256")
		.update(`${source_id}\n${external_id}`)
		.digest("hex");
}

const stopWords = new Set(
	"the a an of for and to on at in new plan plans site county city".split(" "),
);

function titleWords(title: string) {
	return new Set(
		(title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
			(word) => !stopWords.has(word),
		),
	);
}

function similar(left: Set<string>, right: Set<string>) {
	let intersection = 0;
	for (const word of left) {
		if (right.has(word)) intersection++;
	}
	return (
		intersection > 0 &&
		intersection / (left.size + right.size - intersection) >= 0.6
	);
}

export function dedupeBatch({
	items,
	recent,
}: {
	items: Signal[];
	recent: Story[];
}) {
	const byCorridor = new Map<
		Signal["corridor"],
		{ words: Set<string>; story_key: string }[]
	>();
	function remember(
		{ corridor, story_key, title }: Story,
		words = titleWords(title),
	) {
		const entries = byCorridor.get(corridor) ?? [];
		entries.push({ words, story_key });
		byCorridor.set(corridor, entries);
	}
	for (const item of recent) remember(item);

	const stories = new Map<string, string>();
	for (const { fingerprint, title, corridor } of items) {
		if (stories.has(fingerprint)) continue;
		const words = titleWords(title);
		const story_key =
			byCorridor.get(corridor)?.find((entry) => similar(words, entry.words))
				?.story_key ?? fingerprint;
		stories.set(fingerprint, story_key);
		remember({ fingerprint, title, corridor, story_key }, words);
	}
	return {
		kept: Array.from(stories.keys()),
		dropped: items.length - stories.size,
		stories: Object.fromEntries(stories),
	};
}
