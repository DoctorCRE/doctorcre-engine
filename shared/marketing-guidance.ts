import { z } from "zod";
export const platform = z.enum(["linkedin", "instagram", "facebook", "x"]);
const knowledgeJob = z.enum(["organic", "paid_ads", "dm", "gbp", "conversion"]);
export const guidanceEntry = z.object({
	item_id: z.uuid(),
	version: z.number(),
	title: z.string(),
	notes: z.string().nullable(),
	status: z.literal("approved"),
	topic: z
		.enum([
			"marketing_voice",
			"marketing_playbook",
			"marketing_claims",
			"marketing_visuals",
			"marketing_learning",
		])
		.optional(),
	kind: z.string().optional(),
	owner: z.string().optional(),
	platforms: z.array(platform).min(1).optional(),
	jobs: z.array(knowledgeJob).min(1).optional(),
});

export const marketingGuidance = z.object({
	hash: z.hash("sha256"),
	shared: z.boolean(),
	entries: z.array(guidanceEntry),
});
type KnowledgeScope = {
	platform: z.infer<typeof platform>;
	job: z.infer<typeof knowledgeJob>;
	hasMedia?: boolean;
};
const playbookPlatforms = {
	linkedin: /\blinked[ -]?in\b/i,
	instagram: /\binstagram\b/i,
	facebook: /\bfacebook\b/i,
	x: /\b(?:twitter|x)\b/i,
};
const playbookJobs = {
	paid_ads:
		/\b(?:paid[ _-]+(?:ads?|social|media)|(?:meta|facebook|instagram|linkedin) ads?|advertising)\b/i,
	dm: /\b(?:dms?|direct messaging|direct messages?)\b/i,
	gbp: /\b(?:gbp|google business profile)\b/i,
	conversion: /\b(?:conversion|sales funnel)\b/i,
};

export function scopeKnowledgeForSlot<T extends z.infer<typeof guidanceEntry>>(
	knowledge: readonly T[],
	{ platform, job, hasMedia }: KnowledgeScope,
) {
	return knowledge.filter((entry) => {
		if (
			entry.status !== "approved" ||
			(entry.platforms && !entry.platforms.includes(platform))
		)
			return false;
		if (entry.jobs && !entry.jobs.includes(job)) return false;
		const title = entry.title;
		const samePlatform =
			entry.platforms ||
			playbookPlatforms[platform].test(title) ||
			!Object.values(playbookPlatforms).some((pattern) => pattern.test(title));
		if (!samePlatform) return false;
		if (
			entry.topic === "marketing_visuals" ||
			(!entry.topic && entry.kind === "rubric")
		)
			return Boolean(hasMedia);
		if (entry.topic === "marketing_claims" || entry.topic === "marketing_voice")
			return true;
		if (
			!entry.jobs &&
			Object.entries(playbookJobs).some(
				([name, pattern]) => name !== job && pattern.test(title),
			)
		)
			return false;
		return true;
	});
}
