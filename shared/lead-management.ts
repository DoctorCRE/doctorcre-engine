import { z } from "zod";

export const LEAD_PLAY_CATEGORIES = [
	"lease_renewal",
	"associate",
	"startup",
	"expansion",
	"relocating",
	"transition",
	"unclassified",
] as const;

export const LEAD_VERTICALS = [
	"dental",
	"medical",
	"aprn",
	"optometry",
	"chiropractic",
	"therapy",
	"behavioral",
	"podiatry",
	"veterinary",
	"other",
] as const;

export const leadPlayCategorySchema = z.enum(LEAD_PLAY_CATEGORIES);
export const leadVerticalSchema = z.enum(LEAD_VERTICALS);
export const actionChannelSchema = z.enum(["email", "walk_in", "research"]);
export const emailCheckStatusSchema = z.enum([
	"unverified",
	"mx_ok",
	"verified",
	"role_address",
	"invalid",
]);
export const outreachSendStatusSchema = z.enum([
	"queued",
	"dispatched",
	"sent",
	"failed",
	"cancelled",
	"bounced",
]);
export const leaseBucketSchema = z.enum([
	"0_12m",
	"12_24m",
	"24_36m",
	"past_due",
]);

export type LeadPlayCategory = z.infer<typeof leadPlayCategorySchema>;
export type LeadVertical = z.infer<typeof leadVerticalSchema>;
export type ActionChannel = z.infer<typeof actionChannelSchema>;
export type EmailCheckStatus = z.infer<typeof emailCheckStatusSchema>;
export type OutreachSendStatus = z.infer<typeof outreachSendStatusSchema>;
export type LeaseBucket = z.infer<typeof leaseBucketSchema>;

export const OUTREACH_WEEK1_CAP = 5;
export const OUTREACH_DEFAULT_CAP = 10;
export const OUTREACH_HARD_CAP = 15;
export const OUTREACH_GAP_MIN_MINUTES = 22;
export const OUTREACH_GAP_MAX_MINUTES = 58;
export const OUTREACH_BOUNCE_CIRCUIT_BREAKER = 2;
export const LEAD_RADAR_BATCH_LIMIT = 2000;

export const LEAD_RADAR_INGEST_VERSION = "lead-radar-ingest.v1";
export const LEAD_HUB_CATEGORIES_VERSION = "lead-hub-categories.v1";
export const LEAD_PROFILE_VERSION = "lead-profile.v1";
export const LEAD_CAMPAIGNS_VERSION = "lead-campaigns.v1";
export const LEAD_OUTREACH_DUE_VERSION = "lead-outreach-due.v1";
export const LEAD_SOPS_VERSION = "lead-sops.v1";

const id = z.uuid();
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

export const leadRadarIngestSchema = z.strictObject({
	schema_version: z.literal(LEAD_RADAR_INGEST_VERSION),
	run_key: z.uuidv4(),
	source_id: text,
	started_at: timestamp,
	finished_at: timestamp,
	items: z.array(leadRadarItemSchema).max(LEAD_RADAR_BATCH_LIMIT),
});

export type LeadRadarIngest = z.infer<typeof leadRadarIngestSchema>;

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
	outcome: z.enum([
		"spoke_staff",
		"met_office_mgr",
		"met_doctor",
		"left_materials",
		"not_interested",
		"wrong_address",
	]),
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

export const leadCampaignsSchema = z.strictObject({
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
		z.strictObject({ ...sendFields, status: outreachSendStatusSchema }),
	),
	counts: z.strictObject({
		sent: count,
		replied: count,
		bounced: count,
		auto_stopped: count,
	}),
});

export type LeadCampaigns = z.infer<typeof leadCampaignsSchema>;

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
			id: z.enum(["inbound_speed_to_lead", "walk_in", "outbound_email"]),
			title: text,
			entry_step_id: text,
			steps: z.array(sopStepSchema),
		}),
	),
});

export type LeadSops = z.infer<typeof leadSopsSchema>;
