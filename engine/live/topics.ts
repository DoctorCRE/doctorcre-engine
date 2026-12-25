import { createHash } from "node:crypto";
import { sql } from "kysely";
import type { Audience, NoticeInput } from "./core.ts";

const sharedTables = [
	"activity",
	"brokerage_split_tier",
	"building_ownership",
	"candidate",
	"claim_type",
	"client",
	"client_brand",
	"client_research",
	"client_research_fact",
	"client_type",
	"client_vertical",
	"commission_payment",
	"commission_share",
	"commission_tier",
	"corporate_vendor",
	"corporate_vendor_category",
	"critical_date",
	"deal",
	"deal_client_website",
	"deal_document_comment",
	"deal_kind",
	"deal_reason",
	"design_template",
	"do_not_contact",
	"document",
	"document_extraction",
	"document_kind",
	"how_found",
	"idea",
	"imported_deal_board",
	"imported_deal_invoiced",
	"imported_deal_owner",
	"imported_deal_party",
	"introduction",
	"invoice_mailbox",
	"lead_contact_draft",
	"lead_lane",
	"lead_outreach_send",
	"lead_sequence",
	"lead_sequence_enrollment",
	"lead_sequence_step",
	"lead_stage_move",
	"lead_walkin_log",
	"lease",
	"lease_option",
	"lease_suite",
	"lease_version",
	"market",
	"market_city",
	"market_county",
	"measurement",
	"merged_party",
	"national_account",
	"national_account_owner",
	"next_step",
	"offer",
	"offer_claim",
	"offer_document",
	"outside_id",
	"party",
	"party_company",
	"party_document",
	"party_email",
	"party_link",
	"party_phone",
	"party_specialty",
	"party_territory",
	"party_territory_review",
	"payment_receipt_mailbox",
	"phase",
	"post",
	"post_media",
	"post_text",
	"practice_stage",
	"property",
	"proposal",
	"reply_draft",
	"reply_draft_document",
	"role",
	"social_account",
	"space_need",
	"specialty",
	"stage",
	"suite",
	"territory",
	"territory_piece",
	"tour_plan",
	"tour_stop",
	"typical_length",
	"vendor_loan_program",
	"vendor_vertical",
	"weekly_review",
];

const protectedTables = [
	"company_document_template",
	"deal_todo_progress",
	"deal_town_history",
	"deal_town_history_agent",
	"knowledge_concept",
	"knowledge_concept_link",
	"knowledge_concept_synonym",
	"knowledge_item",
	"knowledge_revision",
	"knowledge_revision_topic",
	"knowledge_scope",
	"knowledge_source",
	"knowledge_supersession",
	"knowledge_topic",
	"playbook_completion",
	"playbook_override",
	"playbook_step",
	"property_market_city",
	"todo",
	"workflow",
];

type RecordTopic = {
	topic: string;
	audience: "tabs" | "user_tabs" | "protected";
	key?: string;
};

export const recordTopics: ReadonlyMap<string, RecordTopic> = new Map<
	string,
	RecordTopic
>([
	...sharedTables.map((topic): [string, RecordTopic] => [
		topic,
		{ topic, audience: "tabs" },
	]),
	...protectedTables.map((topic): [string, RecordTopic] => [
		topic,
		{ topic, audience: "protected" },
	]),
	[
		"activity_about",
		{ topic: "activity", key: "activity_id", audience: "tabs" },
	],
	[
		"activity_document_citation",
		{ topic: "activity", key: "activity_id", audience: "tabs" },
	],
	[
		"calendar_agenda",
		{ topic: "calendar_agenda", key: "user_id", audience: "tabs" },
	],
	[
		"calendar_review_dismissal",
		{ topic: "calendar_review_dismissal", key: "key", audience: "user_tabs" },
	],
	["commission", { topic: "commission", key: "deal_id", audience: "tabs" }],
	["connector_ask", { topic: "introduction", audience: "tabs" }],
	["deal_origin", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_party", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_phase_change", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_plan_date", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_property", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_service_answer", { topic: "deal", key: "deal_id", audience: "tabs" }],
	["deal_service_offer", { topic: "deal", audience: "tabs" }],
	[
		"deal_service_offer_name",
		{ topic: "deal", key: "offer_id", audience: "tabs" },
	],
	["email", { topic: "email", key: "activity_id", audience: "tabs" }],
	[
		"email_document",
		{ topic: "email", key: "email_activity_id", audience: "tabs" },
	],
	["email_mailbox", { topic: "email", key: "activity_id", audience: "tabs" }],
	["email_recipient", { topic: "email", key: "activity_id", audience: "tabs" }],
	["home_mark", { topic: "home_mark", key: "item_id", audience: "user_tabs" }],
	["home_update", { topic: "home_update", audience: "user_tabs" }],
	["introduction_dismissal", { topic: "introduction", audience: "tabs" }],
	["invoice_email", { topic: "invoice", audience: "tabs" }],
	[
		"lead_outreach_control",
		{
			topic: "lead_outreach_control",
			key: "owner_user_id",
			audience: "user_tabs",
		},
	],
	[
		"lead_outreach_draft_edit",
		{
			topic: "lead_outreach_draft_edit",
			key: "enrollment_id",
			audience: "user_tabs",
		},
	],
	["name_permission", { topic: "introduction", audience: "tabs" }],
	["payment_receipt_email", { topic: "invoice", audience: "tabs" }],
	["party_role", { topic: "party", key: "party_id", audience: "tabs" }],
	["referral_outcome", { topic: "party", key: "party_id", audience: "tabs" }],
	["post_review", { topic: "post", key: "post_id", audience: "tabs" }],
	["post_visual_revision", { topic: "post", key: "post_id", audience: "tabs" }],
	[
		"user_preference",
		{ topic: "user_preference", key: "user_id", audience: "user_tabs" },
	],
]);

export const eventAudiences = {
	doc_turn: (userId: string): Audience => ({ kind: "user_tabs", userId }),
	doc_work: (userId: string): Audience => ({ kind: "user_mac", userId }),
	partner_ping: (userId: string): Audience => ({ kind: "user_mac", userId }),
	reply_delivery: { kind: "job", slug: "outlook-outbox" },
	meeting_record: { kind: "job", slug: "capture" },
	day: { kind: "tabs" },
} satisfies Record<string, Audience | ((userId: string) => Audience)>;

export type LiveChange = {
	id: string;
	table_name: string;
	record: Record<string, unknown>;
	deal_id: string | null;
	user_id: string | null;
	is_meeting: boolean | null;
	is_reply_approval: boolean;
	reply_ready_at: number | null;
};

// An update's JSON holds only changed columns. A transfer can affect both sides.
export const changeDealId = sql<string | null>`case
	when c.table_name = 'deal' then c.record ->> 'id'
	when c.action = 'update'
		and c.old_value -> 'deal_id' is distinct from c.new_value -> 'deal_id' then null
	else coalesce(c.record ->> 'deal_id', c.new_value ->> 'deal_id', c.old_value ->> 'deal_id')
end`;

export const replyDeliveryNotice = (
	id: string,
	version: number,
): NoticeInput => ({
	topic: "reply_delivery",
	id,
	version,
	audience: eventAudiences.reply_delivery,
});

export function changeNotices(change: LiveChange): NoticeInput[] {
	const spec = recordTopics.get(change.table_name);
	if (!spec || spec.audience === "protected") return [];
	const key = change.record[spec.key ?? "id"];
	// Composite and natural keys can contain addresses or external identifiers.
	const id =
		typeof key === "string"
			? key
			: createHash("sha256")
					.update(JSON.stringify(change.record))
					.digest("hex");
	const version = Number(change.id);
	if (spec.audience === "user_tabs" && !change.user_id) return [];
	const audience: Audience =
		change.user_id && spec.audience === "user_tabs"
			? { kind: "user_tabs", userId: change.user_id }
			: { kind: "tabs" };
	const notices: NoticeInput[] = [
		{
			topic: spec.topic,
			id,
			version,
			audience,
			...(change.deal_id !== null && { deal_id: change.deal_id }),
		},
	];
	if (change.table_name === "party_role" && change.record.role === "lead")
		notices.push({ topic: "lead", id, version, audience });
	if (change.is_meeting)
		notices.push({ topic: "meeting", id, version, audience });
	if (change.is_reply_approval) notices.push(replyDeliveryNotice(id, version));
	return notices;
}
