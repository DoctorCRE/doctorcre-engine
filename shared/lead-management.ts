import { z } from "zod";
import { marketingAttributionSchema } from "../engine/marketing/ads/attribution-schema.ts";
import {
	ACTION_CHANNELS,
	DAILY_OUTREACH_STATES,
	EMAIL_CHECK_STATUSES,
	EMAIL_VERIFIER_PROVIDERS,
	LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
	LEAD_CAMPAIGN_ROSTERS_VERSION,
	LEAD_CAMPAIGN_SCORECARD_VERSION,
	LEAD_CAMPAIGNS_VERSION,
	LEAD_DAILY_OUTREACH_VERSION,
	LEAD_HUB_CATEGORIES_VERSION,
	LEAD_OUTREACH_DUE_VERSION,
	LEAD_PLAY_CATEGORIES,
	LEAD_PROFILE_V2_VERSION,
	LEAD_PROFILE_VERSION,
	LEAD_RADAR_BATCH_LIMIT,
	LEAD_RADAR_ENRICH_VERSION,
	LEAD_RADAR_INGEST_VERSION,
	LEAD_SOPS_VERSION,
	LEAD_VERTICALS,
	LEASE_BUCKETS,
	type LeadCampaignRosters,
	type LeadCampaignRostersV2,
	type LeadDailyOutreach,
	OUTREACH_HARD_CAP,
	OUTREACH_SEND_STATUSES,
	ROSTER_STATUSES,
	SOP_IDS,
	WALK_IN_OUTCOMES,
} from "./lead-management-wire.ts";
import { LEAD_STAGE_ORDER } from "./leads.ts";

export {
	type ActionChannel,
	EMAIL_VERIFIER_PROVIDERS,
	type EmailCheckStatus,
	LEAD_CAMPAIGNS_VERSION,
	LEAD_HUB_CATEGORIES_VERSION,
	LEAD_OUTREACH_DUE_VERSION,
	LEAD_PLAY_CATEGORIES,
	LEAD_PROFILE_VERSION,
	LEAD_RADAR_BATCH_LIMIT,
	LEAD_RADAR_INGEST_VERSION,
	LEAD_SOPS_VERSION,
	LEAD_VERTICALS,
	type LeadPlayCategory,
	type LeadVertical,
	type LeaseBucket,
	OUTREACH_BOUNCE_CIRCUIT_BREAKER,
	OUTREACH_GAP_MAX_MINUTES,
	OUTREACH_GAP_MIN_MINUTES,
	OUTREACH_HARD_CAP,
	OUTREACH_WEEK1_CAP,
} from "./lead-management-wire.ts";

export const leadPlayCategorySchema = z.enum(LEAD_PLAY_CATEGORIES);
export const leadVerticalSchema = z.enum(LEAD_VERTICALS);
export const actionChannelSchema = z.enum(ACTION_CHANNELS);
export const emailCheckStatusSchema = z.enum(EMAIL_CHECK_STATUSES);
const outreachSendStatusSchema = z.enum(OUTREACH_SEND_STATUSES);
export const leaseBucketSchema = z.enum(LEASE_BUCKETS);

const id = z.guid();
const timestamp = z.iso.datetime();
const date = z.iso.date();
const text = z.string().regex(/\S/);
const count = z.int().nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const httpUrl = z.url({ protocol: /^https?$/ });
const jsonObject = z.record(z.string(), z.json());

const signalFields = {
	signal_kind: text,
	signal_date: date.nullable(),
	summary: text,
	source_url: httpUrl.nullable(),
	payload: jsonObject,
};

const leadRadarItemSchema = z
	.strictObject({
		source_key: text,
		source_row: jsonObject,
		name: text,
		qualification: text,
		estimated_lease_on: date.nullable(),
		lease_estimate_source: text.nullable(),
		match_only: z.boolean().default(false),
		signals: z.array(z.strictObject(signalFields)),
	})
	.refine(
		(item) =>
			(item.estimated_lease_on === null) ===
			(item.lease_estimate_source === null),
		{
			message: "A lease estimate names its source",
			path: ["lease_estimate_source"],
		},
	);

export const leadRadarIngestSchema = z
	.strictObject({
		schema_version: z.literal(LEAD_RADAR_INGEST_VERSION),
		run_key: z.uuidv4(),
		source_id: text,
		started_at: timestamp,
		finished_at: timestamp,
		status: z.literal("failed").optional(),
		items: z.array(leadRadarItemSchema).max(LEAD_RADAR_BATCH_LIMIT),
	})
	.refine(({ status, items }) => status !== "failed" || items.length === 0);

export type LeadRadarIngest = z.input<typeof leadRadarIngestSchema>;

const httpsUrl = z.url({ protocol: /^https$/ });
export const NON_PRACTICE_DOMAINS = [
	"aol.com",
	"doximity.com",
	"facebook.com",
	"gmail.com",
	"google.com",
	"googlemail.com",
	"healthgrades.com",
	"hipaaspace.com",
	"hotmail.com",
	"icloud.com",
	"instagram.com",
	"linkedin.com",
	"live.com",
	"me.com",
	"msn.com",
	"npidb.org",
	"npiprofile.com",
	"outlook.com",
	"proton.me",
	"protonmail.com",
	"sharecare.com",
	"tiktok.com",
	"twitter.com",
	"vitals.com",
	"webmd.com",
	"x.com",
	"yahoo.com",
	"yandex.com",
	"yelp.com",
	"youtu.be",
	"youtube.com",
	"zocdoc.com",
] as const;

export const pendingContactEnrichmentSchema = z.object({
	candidates: z.array(z.object({ id, website_url: z.string() })).max(50),
	worked_leads: z
		.array(
			z.object({
				party_id: id,
				candidate_id: id,
				name: z.string(),
				city: z.string().nullable(),
				state: z.string().nullable(),
				phone: z.string().nullable(),
				website_url: z.string().nullable(),
				email_domains: z.array(z.string()),
			}),
		)
		.max(50)
		.default([]),
});

export type PendingContactEnrichment = z.infer<
	typeof pendingContactEnrichmentSchema
>;

const enrichmentCheckSchema = z.strictObject({
	email: z.email(),
	status: emailCheckStatusSchema,
	provider: z.enum(EMAIL_VERIFIER_PROVIDERS),
	checked_at: timestamp,
	mx_host: text.nullable().optional(),
	reason: text.nullable().optional(),
});

const enrichmentItem = z.strictObject({
	candidate_id: id,
	email: z.email().nullable(),
	website_url: httpsUrl,
	found_on_url: httpsUrl.nullable(),
	check: enrichmentCheckSchema.nullable(),
});

export const leadRadarEnrichSchema = z.strictObject({
	schema_version: z.literal(LEAD_RADAR_ENRICH_VERSION),
	items: z
		.array(
			z
				.union([
					enrichmentItem,
					enrichmentItem.extend({ party_id: id, candidate_id: id.nullable() }),
				])
				.refine(({ email, check }) => email === (check?.email ?? null), {
					message: "The check must be for the email found",
					path: ["check"],
				}),
		)
		.max(LEAD_RADAR_BATCH_LIMIT),
});

export type LeadRadarEnrich = z.infer<typeof leadRadarEnrichSchema>;

const tileCounts = {
	total: count,
	email_ready: count,
	verified_email: count,
	walk_in: count,
	in_sequence: count,
	lease_24m: count,
};

export const leadHubCategoriesSchema = z.strictObject({
	schema_version: z.literal(LEAD_HUB_CATEGORIES_VERSION),
	categories: z.array(
		z.strictObject({ play_category: leadPlayCategorySchema, ...tileCounts }),
	),
	associate_verticals: z.array(
		z.strictObject({ vertical: leadVerticalSchema, ...tileCounts }),
	),
});

export type LeadHubCategories = z.infer<typeof leadHubCategoriesSchema>;

const walkInFields = {
	owner_user_id: id,
	visited_at: timestamp,
	staff_contact_name: text.nullable(),
	outcome: z.enum(WALK_IN_OUTCOMES),
	notes: text.nullable(),
	next_visit_on: date.nullable(),
};

const timelineEntrySchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("activity"),
		id,
		happened_at: timestamp,
		activity_kind: text,
		summary: text.nullable(),
	}),
	z.strictObject({
		kind: z.literal("outreach_send"),
		id,
		happened_at: timestamp,
		status: outreachSendStatusSchema,
		subject: text,
	}),
	z.strictObject({
		kind: z.literal("walk_in"),
		id,
		happened_at: timestamp,
		...walkInFields,
	}),
	z.strictObject({
		kind: z.literal("marketing_inquiry"),
		id,
		happened_at: timestamp,
		summary: text,
	}),
]);

export const leadProfileSchema = z.strictObject({
	schema_version: z.literal(LEAD_PROFILE_VERSION),
	id,
	candidate_id: id.nullable(),
	party_id: id.nullable(),
	name: text,
	practice_name: text.nullable(),
	play_category: leadPlayCategorySchema,
	vertical: leadVerticalSchema,
	county: text.nullable(),
	city: text.nullable(),
	state: text.nullable(),
	license: text.nullable(),
	npi: z
		.string()
		.regex(/^\d{10}$/)
		.nullable(),
	specialty: text.nullable(),
	estimated_lease_on: date.nullable(),
	lease_estimate_source: text.nullable(),
	action_channel: actionChannelSchema,
	emails: z.array(
		z.strictObject({ email: text, status: emailCheckStatusSchema }),
	),
	phones: z.array(text),
	address: text.nullable(),
	do_not_contact: z.boolean(),
	provenance: z.strictObject({
		source: text.nullable(),
		first_seen_at: timestamp.nullable(),
		signals: z.array(z.strictObject({ id, source_id: text, ...signalFields })),
		promotion: z
			.strictObject({
				promoted_at: timestamp,
				changed_by_user_id: id.nullable(),
				changed_by_job: text.nullable(),
				changed_for_user_id: id.nullable(),
			})
			.nullable(),
	}),
	territory_radar: z
		.array(
			z.strictObject({
				id,
				title: text,
				summary: z.string(),
				corridor: text,
				source_url: httpUrl,
				detected_at: timestamp,
			}),
		)
		.max(3),
	timeline: z.array(timelineEntrySchema),
});

export type LeadProfile = z.infer<typeof leadProfileSchema>;

export const leadProfileV2Schema = leadProfileSchema.extend({
	schema_version: z.literal(LEAD_PROFILE_V2_VERSION),
	can_convert: z.boolean().optional(),
	stage: z.enum(LEAD_STAGE_ORDER).nullish(),
	owner: text.nullish(),
	base_version: count.nullish(),
	enrolled_by: z
		.strictObject({
			first_name: text,
			status: z.enum(["draft", "active"]),
		})
		.nullable(),
});

const sequenceStepSchema = z.strictObject({
	id,
	step_order: z.int().positive(),
	delay_days: count,
	subject_template: text,
	body_template: text,
	offer_label: text,
});

const sequenceSchema = z.strictObject({
	id,
	slug: text,
	name: text,
	play_category: leadPlayCategorySchema,
	vertical: leadVerticalSchema.nullable(),
	description: z.string(),
	active: z.boolean(),
	updated_at: timestamp,
	steps: z.array(sequenceStepSchema),
});

const sendFields = {
	id,
	enrollment_id: id,
	step_order: z.int().positive(),
	owner_user_id: id,
	recipient_email: z.email(),
	subject: text,
	scheduled_for: timestamp,
};

const leadCampaignsSchema = z.strictObject({
	schema_version: z.literal(LEAD_CAMPAIGNS_VERSION),
	sequences: z.array(sequenceSchema),
	control: z
		.strictObject({
			owner_user_id: id,
			daily_cap: count.max(OUTREACH_HARD_CAP),
			paused: z.boolean(),
			allow_mx_only: z.boolean(),
			pause_reason: text.nullable(),
			updated_at: timestamp,
		})
		.nullable(),
	queue: z.array(
		z.strictObject({
			...sendFields,
			status: outreachSendStatusSchema,
			hold_reason: text.nullable().optional(),
		}),
	),
	counts: z.strictObject({
		sent: count,
		replied: count,
		bounced: count,
		auto_stopped: count,
	}),
});

export type LeadCampaigns = z.infer<typeof leadCampaignsSchema>;

const scorecardCounts = {
	enrolled: count,
	sent: count,
	replied: count,
	positive: count,
	bounced: count,
	promoted: count,
	deals_opened: count,
};

export const leadCampaignScorecardSchema = z.strictObject({
	schema_version: z.literal(LEAD_CAMPAIGN_SCORECARD_VERSION),
	sequences: z.array(
		z.strictObject({
			sequence_id: id,
			slug: text,
			name: text,
			totals: z.strictObject(scorecardCounts),
			touches: z.array(
				z.strictObject({
					step_order: z.int().positive(),
					...scorecardCounts,
				}),
			),
		}),
	),
	by_play: z.array(
		z.strictObject({
			play_category: leadPlayCategorySchema,
			...scorecardCounts,
		}),
	),
	by_vertical: z.array(
		z.strictObject({ vertical: leadVerticalSchema, ...scorecardCounts }),
	),
	by_county: z.array(z.strictObject({ county: text, ...scorecardCounts })),
	attribution: marketingAttributionSchema.optional(),
	generated_at: timestamp,
});

export type LeadCampaignScorecard = z.infer<typeof leadCampaignScorecardSchema>;

const dueSendSchema = z.strictObject({
	...sendFields,
	body: text,
	body_sha256: sha256,
});

export const leadOutreachDueSchema = z.strictObject({
	schema_version: z.literal(LEAD_OUTREACH_DUE_VERSION),
	sends: z.array(dueSendSchema),
});

export type LeadOutreachDue = z.infer<typeof leadOutreachDueSchema>;

export const leadDailyOutreachSchema = z.strictObject({
	schema_version: z.literal(LEAD_DAILY_OUTREACH_VERSION),
	date,
	state: z.enum(DAILY_OUTREACH_STATES),
	preview_fingerprint: sha256.nullable(),
	approved: count,
	drafts: z.array(
		z.strictObject({
			enrollment_id: id,
			profile_id: id,
			name: text,
			vertical: leadVerticalSchema,
			city: text.nullable(),
			sequence_name: text,
			reason: text,
			touches: z.array(
				z.strictObject({
					step_order: z.int().positive(),
					delay_days: count,
					subject: text,
					body: text,
				}),
			),
		}),
	),
}) satisfies z.ZodType<LeadDailyOutreach>;

const rosterTouch = z
	.strictObject({ step_order: z.int().positive(), at: timestamp })
	.nullable();
const rosterTouchV2 = z
	.strictObject({
		step_order: z.int().positive(),
		at: timestamp,
		hold_reason: text.nullable(),
	})
	.nullable();

const rosterSequenceSchema = <NextSend extends z.ZodType>(nextSend: NextSend) =>
	z.strictObject({
		sequence_id: id,
		name: text,
		enrolled: count,
		counts: z.strictObject({
			active: count,
			replied: count,
			completed: count,
			stopped: count,
			touches: z.array(
				z.strictObject({ step_order: z.int().positive(), count }),
			),
		}),
		people: z.array(
			z.strictObject({
				enrollment_id: id,
				profile_id: id,
				name: text,
				partner: text,
				status: z.enum(ROSTER_STATUSES),
				last_sent: rosterTouch,
				next_send: nextSend,
				stopped_at: timestamp.nullable(),
			}),
		),
	});

export const leadCampaignRostersSchema = z.strictObject({
	schema_version: z.literal(LEAD_CAMPAIGN_ROSTERS_VERSION),
	sequences: z.array(rosterSequenceSchema(rosterTouch)),
}) satisfies z.ZodType<LeadCampaignRosters>;

export const leadCampaignRostersV2Schema = z.strictObject({
	schema_version: z.literal(LEAD_CAMPAIGN_ROSTERS_V2_VERSION),
	sequences: z.array(rosterSequenceSchema(rosterTouchV2)),
}) satisfies z.ZodType<LeadCampaignRostersV2>;

const sopStepSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("decision"),
		id: text,
		question: text,
		choices: z
			.array(z.strictObject({ label: text, next_step_id: text }))
			.min(2),
	}),
	z.strictObject({
		kind: z.literal("instruction"),
		id: text,
		title: text,
		instructions: z.array(text),
		script: text.nullable(),
		next_step_id: text.nullable(),
	}),
]);

export const leadSopsSchema = z.strictObject({
	schema_version: z.literal(LEAD_SOPS_VERSION),
	sops: z.array(
		z.strictObject({
			id: z.enum(SOP_IDS),
			title: text,
			entry_step_id: text,
			steps: z.array(sopStepSchema),
		}),
	),
});

export type LeadSops = z.infer<typeof leadSopsSchema>;
