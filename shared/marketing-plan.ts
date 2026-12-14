import { z } from "zod";
import {
	MARKETING_DRAFT_FORMATS,
	MARKETING_DRAFT_VOICES,
	MARKETING_RECIPIENT_SCOPES,
	type MarketingPlan,
} from "./marketing-plan-wire.ts";

export { canDraftFromRadar } from "./marketing-plan-wire.ts";

export const marketingPlan = z.object({
	week_start: z.string(),
	company_voice_available: z.boolean(),
	deferred_client_stories: z.int().nonnegative(),
	drafts: z.array(
		z.object({
			audience: z.string(),
			angle: z.string(),
			format: z.enum(MARKETING_DRAFT_FORMATS),
			voice: z.enum(MARKETING_DRAFT_VOICES),
			approval_mode: z.literal("explicit_required"),
			recipient_scope: z.enum(MARKETING_RECIPIENT_SCOPES),
			social_account_id: z.uuid().nullable(),
			claim: z.string(),
			offer: z.object({ label: z.string(), copy: z.string() }),
			body: z.string(),
			sources: z.array(
				z.object({ title: z.string(), url: z.url({ protocol: /^https?$/ }) }),
			),
		}),
	),
}) satisfies z.ZodType<MarketingPlan>;
