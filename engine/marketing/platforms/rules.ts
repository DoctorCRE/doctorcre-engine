const xUrlWeight = "x".repeat(23);
const textLimits = new Map([
	["linkedin", 3_000],
	["instagram", 2_200],
	["facebook", 63_206],
]);

export function xWeightedLength(text: string): number {
	let length = 0;
	for (const char of text
		.normalize("NFC")
		.replace(/https?:\/\/\S+/g, xUrlWeight)) {
		const code = char.charCodeAt(0);
		const singleWeight =
			code <= 0x10ff ||
			(code >= 0x2000 && code <= 0x200d) ||
			(code >= 0x2010 && code <= 0x201f) ||
			(code >= 0x2032 && code <= 0x2037);
		length += singleWeight ? 1 : 2;
	}
	return length;
}

type Refusal =
	| "text_too_long"
	| "too_many_hashtags"
	| "too_few_images"
	| "too_many_images";

export function platformRefusals({
	platform,
	format,
	text,
	media_count,
	long_posts,
}: {
	platform: string;
	format: string;
	text: string;
	media_count: number;
	long_posts: boolean;
}): Refusal[] {
	const refusals: Refusal[] = [];
	const normalized = text.normalize("NFC");
	const length =
		platform === "x" ? xWeightedLength(text) : [...normalized].length;
	const limit =
		platform === "x" ? (long_posts ? 25_000 : 280) : textLimits.get(platform);
	if (limit !== undefined && length > limit) refusals.push("text_too_long");
	if (
		platform === "instagram" &&
		(normalized.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0) > 30
	)
		refusals.push("too_many_hashtags");
	if (format === "photo_set" && media_count < 2)
		refusals.push("too_few_images");
	if (platform === "x" && media_count > 4) refusals.push("too_many_images");
	return refusals;
}
