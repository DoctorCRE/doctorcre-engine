import { z } from "zod";

export function canDraftFromRadar(confidence: string, stage: string) {
	return confidence !== "rumor" && stage !== "rumored" && stage !== "withdrawn";
}

export const marketingPlan = z.object({
	week_start: z.string(),
	company_voice_available: z.boolean(),
	deferred_client_stories: z.int().nonnegative(),
	drafts: z.array(
		z.object({
			audience: z.string(),
			angle: z.string(),
			format: z.enum(["post", "speaking_outreach", "reader_brief"]),
			voice: z.enum(["Joe", "Dell", "Company"]),
			approval_mode: z.literal("explicit_required"),
			recipient_scope: z.enum(["public", "event_organizer", "opted_in"]),
			social_account_id: z.uuid().nullable(),
			claim: z.string(),
			offer: z.object({ label: z.string(), copy: z.string() }),
			body: z.string(),
			sources: z.array(
				z.object({ title: z.string(), url: z.url({ protocol: /^https?$/ }) }),
			),
		}),
	),
});

export type MarketingPlan = z.infer<typeof marketingPlan>;
