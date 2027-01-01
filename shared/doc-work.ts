import { z } from "zod";
import { dealContactRoles, dealFactFields } from "./doc-handled.ts";
import { weeklyCallSource } from "./weekly-call.ts";

export * from "./doc-work-wire.ts";

const text = z
	.string()
	.trim()
	.min(1)
	.refine((value) => !value.includes("\0"));
const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
export const docWorkLegacySignals = [
	"drop_reply",
	"drop_reply_too_short",
	"drop_step",
	"drop_proposal",
	"drop_mark",
	"daily_skip",
	"undo_mail_link",
	"undo_playbook_step",
	"undo_deal_fact",
	"undo_deal_contact",
] as const;

const docWorkState = z.enum([
	"queued",
	"working",
	"ready",
	"approved",
	"rejected",
	"nothing_to_do",
	"expired",
	"failed",
]);
export type DocWorkState = z.infer<typeof docWorkState>;
const docEventKind = z.enum([
	"date_ahead",
	"development_match",
	"deal_no_next_step",
	"deal_quiet",
	"email_unanswered",
	"email_filed",
	"signed_document_filed",
	"call_finished",
	"portal_upload",
	"website_inquiry",
	"collector_failed",
	"weekly_practice_list",
	"weekly_call",
	"weekly_update",
	"deal_note_added",
	"outreach_followup_draft",
]);
export type DocEventKind = z.infer<typeof docEventKind>;
// The preceding App reads every listed kind as ordinary work it may approve or reject.
const ordinaryEventKind = docEventKind.exclude([
	"weekly_call",
	"weekly_update",
	"outreach_followup_draft",
]);

const eventFacts = z.strictObject({
	event_id: z.uuid(),
	kind: docEventKind,
	record_kind: text,
	record_id: z.guid(),
	source_version: text,
	detected_at: time,
	expires_at: time.nullable(),
});
const workItem = (kind: z.ZodType<DocEventKind>) =>
	eventFacts.extend({
		kind,
		id: z.uuid(),
		state: docWorkState,
		created_at: time,
		attempts: count,
		title: text.nullable(),
		why_now: text.nullable(),
		failure: text.nullable(),
		finished_at: time.nullable(),
		proposal_ids: z.array(z.uuid()).max(3),
		draft_ids: z.array(z.uuid()).max(2),
	});
const workList = (kind: z.ZodType<DocEventKind>) => {
	const item = workItem(kind);
	return z.strictObject({
		items: z.array(item),
		strip: z.strictObject({
			working_count: count,
			waiting_count: count,
			waiting_since: time.nullable(),
			failed_count: count,
			failed_items: z.array(item),
		}),
	});
};
export const docWorkList = workList(ordinaryEventKind);
export const docWorkListWithWeekly = workList(docEventKind);
type DocWorkList = z.infer<typeof docWorkListWithWeekly>;
export type DocWorkItem = DocWorkList["items"][number];
export type DocWorkStripStatus = DocWorkList["strip"];

// Links installed before #3764 parse claims with exactly these context keys.
export const docWorkV1Context = z.strictObject({
	deal_id: z.uuid().optional(),
	deal_name: z.string().optional(),
	deal_phase: text.optional(),
	party_id: z.guid().optional(),
	party_name: z.string().optional(),
	property_id: z.uuid().optional(),
	property_name: z.string().optional(),
	critical_date_id: z.uuid().optional(),
	critical_date_kind: text.optional(),
	critical_date_due_on: z.iso.date().optional(),
	latest_activity_id: z.guid().optional(),
	latest_activity_target: z
		.union([
			z.strictObject({ deal_id: z.uuid() }),
			z.strictObject({ party_id: z.guid() }),
			z.strictObject({ property_id: z.uuid() }),
		])
		.optional(),
	latest_email_activity_id: z.guid().optional(),
	latest_email_subject: z.string().optional(),
	latest_email_from: text.optional(),
	latest_email_at: time.optional(),
	collector_name: z.string().optional(),
	collector_last_ok_at: time.optional(),
	practice_name: z.string().optional(),
	inquiry_name: z.string().optional(),
	note_activity_id: z.guid().optional(),
	note_summary: text.optional(),
	note_happened_at: time.optional(),
	note_author_name: z.string().optional(),
	open_steps: z
		.array(
			z.strictObject({
				next_step_id: z.uuid(),
				what: text,
				due_on: z.iso.date().optional(),
			}),
		)
		.max(10)
		.optional(),
});

// Links installed before #3821 parse claims with these context keys.
export const docWorkV2Context = docWorkV1Context.extend({
	latest_email_body: z.string().max(4000).optional(),
	latest_email_body_truncated: z.boolean().optional(),
	recent_thread_emails: z
		.array(
			z.strictObject({
				activity_id: z.guid(),
				subject: z.string(),
				sender: text,
				happened_at: time,
				excerpt: z.string().max(800),
			}),
		)
		.max(5)
		.optional(),
	inquiry_note: z.string().max(2000).optional(),
	call_summary: z.string().max(2000).optional(),
	upcoming_critical_dates: z
		.array(
			z.strictObject({
				critical_date_id: z.uuid(),
				kind: text,
				due_on: z.iso.date(),
			}),
		)
		.max(6)
		.optional(),
	recent_activities: z
		.array(
			z.strictObject({
				activity_id: z.guid(),
				kind: text,
				happened_at: time,
				summary: z.string().max(400).optional(),
			}),
		)
		.max(6)
		.optional(),
	outreach_followup: z
		.strictObject({
			send_id: z.uuid(),
			enrollment_id: z.uuid(),
			step_order: z.int().min(2),
			scheduled_for: time,
			recipient_email: text,
			partner_name: z.string(),
			sequence_slug: text,
			sequence_name: text,
			sequence_play_category: text,
			sequence_vertical: text.nullable(),
			sequence_description: z.string(),
			practice: z.strictObject({
				contact_name: z.string(),
				practice_name: z.string().nullable(),
				city: z.string().nullable(),
				county: z.string().nullable(),
				state: z.string().nullable(),
				vertical: z.string().nullable(),
				play_category: z.string().nullable(),
				qualification: z.string().nullable(),
				website_url: z.string().nullable(),
				notes: z.array(z.string().max(600)).max(5),
				signals: z
					.array(
						z.strictObject({
							signal_kind: text,
							signal_date: z.iso.date().nullable(),
							summary: z.string().max(400),
						}),
					)
					.max(8),
			}),
			prior_touches: z
				.array(
					z.strictObject({
						step_order: z.int().min(1),
						sent_at: time,
						subject: z.string().max(998),
						body: z.string().max(4000),
						has_message_id: z.boolean(),
					}),
				)
				.min(1)
				.max(5),
			drafting_guidance: text,
		})
		.optional(),
});

export const docWorkPlaybookContext = docWorkV2Context.extend({
	open_playbook_steps: z
		.array(
			z.strictObject({
				todo_key: text,
				phase: text,
				label: text,
			}),
		)
		.max(15)
		.optional(),
});

const dealFactField = z.enum(dealFactFields);
const choice = z.strictObject({ slug: text, label: text });
export const docWorkFactsContext = docWorkPlaybookContext.extend({
	missing_deal_facts: z.array(dealFactField).min(1).max(4).optional(),
	deal_fact_options: z
		.strictObject({
			kinds: z.array(choice).optional(),
			reasons: z.array(choice).optional(),
			markets: z.array(z.strictObject({ id: z.uuid(), name: text })).optional(),
		})
		.optional(),
	document_excerpt: z.string().max(4000).optional(),
	document_excerpt_truncated: z.boolean().optional(),
});

// Links installed before #4449 parse claims with these context keys.
export const docWorkProposalContext = docWorkFactsContext.extend({
	pending_proposals: z
		.array(
			z.strictObject({
				kind: text,
				activity_id: z.guid().optional(),
				what: text.optional(),
				to_phase: text.optional(),
				due_on: z.iso.date().optional(),
			}),
		)
		.max(10)
		.optional(),
	handled_playbook_steps: z.array(text).max(15).optional(),
	handled_deal_facts: z.array(dealFactField).max(4).optional(),
});

const contactRole = z.enum(dealContactRoles);
const docWorkContext = docWorkProposalContext.extend({
	// Present only when the source email has an outside person who could join the deal.
	deal_contact_review: z
		.strictObject({
			source_activity_id: z.guid(),
			roles: z.array(contactRole).min(1),
			candidates: z
				.array(z.strictObject({ email: text, name: text.nullable() }))
				.min(1)
				.max(10),
		})
		.optional(),
});
export const docWorkProposalContextHeader = "Doc-Work-Proposal-Context";
export const docWorkClaimMediaType = "application/vnd.doctorcre.doc-work+json";
// A header, not a media type: Workers before #3764 match Accept exactly.
export const docWorkContextHeader = "Doc-Work-Context";
export const docWorkContextVersion = "2";
// Additive header: Workers before #3821 check Doc-Work-Context === "2" exactly.
export const docWorkPlaybookContextHeader = "Doc-Work-Playbook-Context";
export const docWorkPlaybookContextVersion = "1";
// Additive header: links before #3868 reject the deal facts context and its Undo signal.
export const docWorkDealFactsContextHeader = "Doc-Work-Deal-Facts-Context";
export const docWorkDealFactsContextVersion = "1";
// Additive header: links before #4449 reject the deal contact context.
export const docWorkDealContactsContextHeader =
	"Doc-Work-Deal-Contacts-Context";
export const docWorkDealContactsContextVersion = "1";
export const docWorkSignalMatchHeader = "Doc-Work-Signal-Match";
export const docWorkSignalMatchVersion = "1";

// Runners only receive specialized job kinds they explicitly advertise support for.
export const docWorkClaimRequest = z.strictObject({
	runner: z.enum(["mac", "backup"]).default("mac"),
	paused: z.boolean().default(false),
	supports: z
		.array(z.enum(["weekly_call", "outreach_followup_draft"]))
		.max(2)
		.default([]),
});

export const docWorkClaimPayload = z.strictObject({
	work_id: z.uuid(),
	claim_id: z.uuid(),
	claim_until: time,
	run_ceiling_seconds: z.int().positive(),
	spend_ceiling_cents: count,
	title: text.nullable(),
	why_now: text.nullable(),
	event: eventFacts,
	context: docWorkContext,
	brief: z
		.strictObject({
			id: z.uuid(),
			on_date: z.iso.date(),
			body: z.record(z.string(), z.json()),
			sources: z.array(
				z.strictObject({
					section: text,
					records: z.array(z.strictObject({ kind: text, id: text })),
				}),
			),
			built_at: time,
		})
		.nullable(),
	preferences: z.array(
		z.strictObject({
			key: text,
			label: text,
			scope: z.enum(["personal", "team"]),
			value: text,
			value_label: text,
		}),
	),
	signals: z
		.array(
			z.strictObject({
				signal: z.enum([
					"rejected_work",
					"edited_before_approve",
					...docWorkLegacySignals,
				]),
				source_action_id: text,
				observed_at: time,
				match: z.enum(["sender", "deal", "kind"]).optional(),
				reject_reason: text.nullable(),
				reject_note: text.nullable(),
				edit_summary: text.nullable().optional(),
			}),
		)
		.max(10),
	guidance: z.array(
		z.strictObject({
			item_id: z.uuid(),
			version: z.int(),
			kind: text,
			title: text,
			notes: z.string(),
		}),
	),
	tool_policy: z.strictObject({
		book: z.literal("read_only"),
		proposals: z.literal("confirm_first"),
		send: z.literal(false),
		save: z.literal(false),
	}),
	// Only a weekly_call claim carries its sealed input.
	weekly_source: weeklyCallSource.optional(),
});
export type DocWorkClaimPayload = z.infer<typeof docWorkClaimPayload>;

export const docWorkProposal = z.strictObject({
	kind: z.enum([
		"next_step",
		"next_step_done",
		"phase_move",
		"log_call",
		"new_lead",
		"lead_stage_move",
	]),
	activity_id: z.guid(),
	evidence: text,
	deal_id: z.uuid().optional(),
	party_id: z.guid().optional(),
	property_id: z.uuid().optional(),
	what: text.optional(),
	due_on: z.iso.date().optional(),
	next_step_id: z.uuid().optional(),
	to_phase: text.optional(),
	how_found: text.optional(),
	from_stage: text.optional(),
	to_stage: text.optional(),
	strength: z.enum(["strong", "weak"]).optional(),
	reason: text.optional(),
});
export const docWorkDraft = z.strictObject({
	email_activity_id: z.guid(),
	subject: text.max(998),
	body: text,
	evidence: text,
});
export const docWorkPlaybookCompletion = z.strictObject({
	deal_id: z.uuid(),
	todo_key: text,
	summary: text.max(300),
	detail: text.max(2000),
});
export const docWorkDealFactFill = z.strictObject({
	deal_id: z.uuid(),
	field: dealFactField,
	value: text.max(200),
	evidence: text.max(500),
});
const evidenceSpan = z.strictObject({
	activity_id: z.guid().toLowerCase(),
	quote: text.max(500),
});
const provenField = evidenceSpan.extend({ value: text.max(120) });
// The deal is always the claim's own, so the action names neither a deal nor a stored contact.
export const docWorkDealContact = z.strictObject({
	email: text.max(254).toLowerCase(),
	name: text.max(120),
	role: contactRole,
	identity: evidenceSpan,
	role_evidence: evidenceSpan,
	phone: provenField.optional(),
	company: provenField.optional(),
	title: provenField.optional(),
});
export type DocWorkDealContact = z.infer<typeof docWorkDealContact>;
export const docWorkOutreachFollowup = z.strictObject({
	subject: text.max(998),
	body: text,
});

// Parse each child separately so one invalid suggestion cannot discard its siblings.
export const docWorkFinishPayload = z.discriminatedUnion("outcome", [
	z.strictObject({
		outcome: z.literal("ready"),
		source_version: text,
		title: text,
		why_now: text,
		proposals: z.array(z.unknown()).default([]),
		drafts: z.array(z.unknown()).default([]),
		playbook_completions: z.array(z.unknown()).optional(),
		deal_fact_fills: z.array(z.unknown()).optional(),
		deal_contacts: z.array(z.unknown()).optional(),
		outreach_followup: docWorkOutreachFollowup.optional(),
	}),
	z.strictObject({
		outcome: z.literal("nothing_to_do"),
		source_version: text,
		reason: text.optional(),
		playbook_completions: z.array(z.unknown()).optional(),
		deal_fact_fills: z.array(z.unknown()).optional(),
		deal_contacts: z.array(z.unknown()).optional(),
	}),
	z.strictObject({
		outcome: z.literal("failed"),
		source_version: text,
		// Links before #4064 send the model's prose here; docWorkFailure moves it to failure_detail.
		failure: text,
		failure_detail: text.max(2000).optional(),
	}),
]);
export type DocWorkFinishPayload = z.infer<typeof docWorkFinishPayload>;

const docWorkFailureCode = /^[a-z][a-z0-9_]{0,63}$/;

export function docWorkFailure(
	failure: string,
	detail?: string,
): { failure: string; failure_detail?: string } {
	const code = failure.trim();
	const known = docWorkFailureCode.test(code);
	const failure_detail = (detail?.trim() || (known ? "" : code)).slice(0, 2000);
	return {
		failure: known ? code : "model_failed",
		...(failure_detail ? { failure_detail } : {}),
	};
}

export const docWorkRetryRequest = z.strictObject({
	idempotency_key: z.uuid(),
});
export type DocWorkRetryRequest = z.infer<typeof docWorkRetryRequest>;

const workDecision = docWorkRetryRequest.extend({ version: text });
const stepEdit = z
	.strictObject({
		proposal_id: z.uuid().toLowerCase(),
		what: text.optional(),
		due_on: z.iso.date().nullable().optional(),
	})
	.refine((edit) => edit.what !== undefined || edit.due_on !== undefined);
const draftEdit = z
	.strictObject({
		draft_id: z.uuid().toLowerCase(),
		subject: text.max(998).optional(),
		body: text.optional(),
	})
	.refine((edit) => edit.subject !== undefined || edit.body !== undefined);
export const docWorkApproveRequest = workDecision.extend({
	step_edits: z.array(stepEdit).max(3).default([]),
	draft_edits: z.array(draftEdit).max(2).default([]),
});
export type DocWorkApproveRequest = z.infer<typeof docWorkApproveRequest>;
export const docWorkRejectRequest = workDecision.extend({
	reason: z.enum([
		"already_handled",
		"not_needed",
		"wrong_record",
		"too_early",
		"other",
	]),
	note: z
		.string()
		.trim()
		.refine((value) => !value.includes("\0"))
		.nullish()
		.transform((value) => value || null),
});
export type DocWorkRejectRequest = z.infer<typeof docWorkRejectRequest>;
