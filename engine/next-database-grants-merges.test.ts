import assert from "node:assert/strict";
import { test } from "node:test";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import type { Case } from "./next-database.test-support.ts";
import {
	AGENT,
	asJob,
	asUser,
	BROKERAGES,
	CALL,
	CHECK_AT_COMMIT,
	CLAIM,
	CLIENT,
	DEAL,
	DOCTOR,
	DUPLICATE,
	DUPLICATE_TITLE_COMPANY,
	EMAIL,
	earlierOwner,
	earlierParty,
	expected,
	HOME,
	INTRODUCTION,
	id,
	insert,
	LEAD,
	LENDER_DEAL,
	LENDERS,
	NOTE,
	NPIS,
	newEmail,
	newIntroduction,
	newLink,
	newMembershipReview,
	OLD,
	offer,
	phases,
	post,
	registerNextDatabaseHooks,
	STATEWIDE,
	STORED_AT,
	TEAMMATE,
	USER,
	VENDOR,
} from "./next-database.test-support.ts";
import { copyTest, RAW_PHASE_CLIENT_STATUS, readSchema } from "./test-copy.ts";

const {
	assertOwnerRefusals,
	db,
	connect,
	rolledBack,
	withIsolatedNextDatabase,
	readDeal,
	history,
} = registerNextDatabaseHooks();

// Every table whose rows a user or a job adds or changes.
const STAMPED = [
	"tour_plan",
	"tour_stop",
	"calendar_agenda",
	"calendar_review_dismissal",
	"email_mailbox",
	"email_recipient",
	"invoice_email",
	"invoice_mailbox",
	"payment_receipt_email",
	"payment_receipt_mailbox",
	"client_vertical",
	"client_research",
	"client_research_fact",
	"vendor_vertical",
	"weekly_review",
	"vendor_loan_program",
	"brokerage_split_tier",
	"commission",
	"commission_payment",
	"commission_share",
	"commission_tier",
	"lead_contact_draft",
	"lead_outreach_control",
	"lead_outreach_draft_edit",
	"lead_outreach_send",
	"lead_sequence",
	"lead_sequence_enrollment",
	"lead_sequence_step",
	"lead_walkin_log",
	"candidate",
	"proposal",
	"reply_draft",
	"reply_draft_document",
	"lease_suite",
	"suite",
	"space_need",
	"building_ownership",
	"lead_lane",
	"client_type",
	"client",
	"national_account",
	"client_brand",
	"national_account_owner",

	"lead_stage_move",
	"role",
	"stage",
	"phase",
	"deal_kind",
	"typical_length",
	"deal_reason",
	"how_found",
	"party",
	"merged_party",
	"party_email",
	"party_phone",
	"party_role",
	"party_company",
	"do_not_contact",
	"specialty",
	"party_specialty",
	"outside_id",
	"property",
	"market",
	"market_county",
	"market_city",
	"territory",
	"territory_piece",
	"party_territory",
	"party_territory_review",
	"deal",
	"deal_client_website",
	"introduction",
	"party_link",
	"deal_phase_change",
	"deal_plan_date",
	"deal_property",
	"deal_party",
	"deal_origin",
	"deal_service_answer",
	"deal_service_offer",
	"deal_service_offer_name",
	"connector_ask",
	"name_permission",
	"introduction_dismissal",
	"referral_outcome",
	"imported_deal_party",
	"imported_deal_owner",
	"imported_deal_invoiced",
	"imported_deal_board",
	"activity",
	"activity_about",
	"activity_document_citation",
	"next_step",
	"user_preference",
	"home_mark",
	"home_update",
	"document",
	"deal_document_comment",
	"document_extraction",
	"document_kind",
	"party_document",
	"email_document",
	"email",
	"offer",
	"offer_document",
	"claim_type",
	"offer_claim",
	"lease",
	"lease_version",
	"lease_option",
	"critical_date",
	"social_account",
	"idea",
	"design_template",
	"post",
	"post_text",
	"post_media",
	"post_review",
	"post_visual_revision",
	"measurement",
	"deal_todo_progress",
	"deal_town_history",
	"deal_town_history_agent",
	"playbook_completion",
	"playbook_override",
	"property_market_city",
	"knowledge_item",
	"knowledge_revision",
	"knowledge_revision_topic",
	"knowledge_scope",
	"knowledge_source",
	"knowledge_topic",
	"knowledge_concept",
	"knowledge_concept_synonym",
	"knowledge_concept_link",
	"knowledge_supersession",
	"company_document_template",
	"practice_stage",
	"workflow",
	"todo",
	"playbook_step",
	"corporate_vendor",
	"corporate_vendor_category",
	"change",
];

// Loads every review as the old system's, made at the start of 2024.
const REVIEWED_AT = new Date("2024-01-01T00:00:00Z");

const REVIEWED_BY_OLD_SYSTEM = `set local role none;
	alter table party_territory_review disable trigger user;
	update party_territory_review set reviewed_by_user_id = null, reviewed_by_job = 'old_system',
		reviewed_for_user_id = null, reviewed_at = '${REVIEWED_AT.toISOString()}';
	alter table party_territory_review enable trigger user;
	set local role engine`;

// What the engine may change; every other column, and every row of history, stays as stored.
const CHANGEABLE: Record<string, string[]> = {
	connector_ask: ["answered_at", "response"],
	name_permission: ["revoked_at", "used_at"],
	referral_outcome: ["happened_on", "kind"],
	deal_origin: [
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"client_party_id",
		"deal_id",
		"introduction_id",
		"kind",
		"source_party_id",
	],
	deal_service_answer: [
		"answer",
		"answered_on",
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"client_party_id",
		"deal_id",
		"provider_party_id",
		"service",
	],
	call_capture_effect: [
		"applied",
		"draft_decision",
		"proposal_id",
		"refusal",
		"undone_at",
	],
	call_capture_session: [
		"activity_id",
		"candidates_hash",
		"filed_deal_ids",
		"report_hash",
		"transfer_hash",
	],
	deal_watch_cursor: [
		"catch_up_after",
		"material_floor",
		"snapshot",
		"user_id",
	],
	deal_watch_delivery: ["deal_id", "source_key", "update_id", "user_id"],
	deal_watch_subscription: [
		"deal_id",
		"floor_snapshot",
		"include_self",
		"material_floor",
		"state",
		"user_id",
	],
	doc_approval_request: ["decision"],
	doc_grant: ["revoked_at"],
	doc_exclusion_rule: ["hit_count", "last_matched_at", "revoked_at"],
	doc_preference: ["changed_by_user_id", "updated_at", "value"],
	deal_mail_change: [
		"decided_at",
		"decided_by",
		"decision",
		"offer_id",
		"tour_plan_id",
	],
	ad: [
		"final_at",
		"launch_claimed_at",
		"launch_claimed_until",
		"reason",
		"status",
	],
	ad_control: ["outcome", "settled_at"],
	claude_proposal: ["status"],
	corporate_vendor: ["promoted_party_id"],
	marketing_inquiry: ["party_id"],
	knowledge_revision: [
		"age_band",
		"amount",
		"denominator",
		"denominator_unit",
		"effective_on",
		"expires_on",
		"gate_on",
		"last_checked_on",
		"loan_program",
		"measure",
		"notes",
		"playbook_gates",
		"status",
		"title",
		"unit",
		"upper_amount",
		"vendor_party_id",
	],
	playbook_override: ["ended_at"],
	property_market_city: [
		"city",
		"confirmed_address",
		"confirmed_county_fips",
		"last_checked_on",
		"observed_on",
		"source_locator",
	],
	market_city: ["retired_on"],
	knowledge_scope: [
		"client_party_id",
		"concept",
		"deal_id",
		"deal_kind",
		"market_city",
		"market_id",
		"phase",
		"practice_stage",
		"practice_type",
		"todo_key",
		"workflow_id",
	],
	knowledge_source: [
		"activity_id",
		"deal_id",
		"document_id",
		"locator",
		"observed_on",
	],
	playbook_step: [
		"coaching",
		"common",
		"label",
		"notes",
		"owner_role",
		"phase",
		"position",
		"resources",
		"subtasks",
		"track",
	],
	tour_plan: [
		"cancelled_at",
		"completed_activity_id",
		"notes",
		"planned_on",
		"planned_start_time",
	],
	deal_client_website_attempt: ["failed_attempts", "window_started_at"],
	calendar_agenda: ["observed_at", "snapshot"],
	calendar_occurrence: [
		"ends_at",
		"observed_at",
		"revision",
		"starts_at",
		"status",
	],
	invoice_email: ["deal_id", "payment_id", "status"],
	payment_receipt_email: [
		"application_id",
		"created_payment",
		"deal_id",
		"payment_id",
		"status",
	],
	suite: ["area_basis", "area_sf", "condition", "floor", "label"],
	space_need: [
		"applicability",
		"market_id",
		"max_rate_sf_yr",
		"max_sf",
		"min_sf",
		"must_haves",
		"name",
		"source_ref",
		"source_revision",
		"space_type",
		"vendor_id",
	],
	building_ownership: ["ended_on", "source", "started_on"],
	lead_contact_draft: [
		"approved",
		"body",
		"owner_user_id",
		"scheduled_for",
		"subject",
		"time_zone",
	],
	lead_email_attention: ["acknowledged_at", "acknowledged_by_user_id"],
	candidate: [
		"estimated_lease_on",
		"lease_estimate_source",
		"name",
		"promoted_party_id",
		"qualification",
		"reason",
		"source_row",
		"status",
	],
	lead_lane: ["label"],
	client_type: ["label"],
	client: ["client_type", "status"],
	client_brand: ["ended_on", "started_on"],
	national_account_owner: ["ended_on", "started_on"],

	proposal: [
		"ball_user_id",
		"dismiss_reason",
		"filed_deal_id",
		"filed_party_id",
		"filed_party_role",
		"filed_vendor_id",
		"filing_reason",
		"status",
		"withdrawn_reason",
	],
	reply_draft: [
		"body",
		"cc_address",
		"dismiss_reason",
		"failure_reason",
		"sent_at",
		"sent_item_id",
		"status",
		"subject",
		"to_address",
	],
	reply_draft_release: [
		"attempt_id",
		"binding_id",
		"cancelled_at",
		"claim_expires_at",
		"claim_token",
		"dispatched_at",
		"doc_refusal_reason",
		"failed_at",
		"failure_reason",
		"outcome",
		"ready_at",
		"review_required_at",
	],
	brokerage_split_tier: ["agent_share", "brokerage_party_id", "from_volume"],
	commission: ["agent_share", "closing_share", "expected", "fee_rate", "gross"],
	commission_payment: ["amount", "due_on", "invoiced_on", "received_on"],
	commission_share: ["share"],
	commission_tier: ["closing_share"],
	role: ["label"],
	do_not_contact: ["until_date"],
	doc_chat_share: ["revoked_at"],
	first_time_sender_email: ["state"],
	doc_action_policy: ["locked_choice"],
	doc_action_preference: ["choice"],
	doc_child_job: [
		"claim_id",
		"claim_until",
		"clarification",
		"queue_slot",
		"result_text",
		"state",
		"working_slot",
	],
	doc_deal_decision: [
		"basis_hash",
		"client_turn_id",
		"note_change_id",
		"reply_id",
	],
	doc_debrief_draft: ["draft_turn_id"],
	doc_email_draft: ["approval_id", "body", "recipients", "subject", "version"],
	doc_conversation: [
		"archived_at",
		"owner_user_id",
		"pinned_at",
		"seen_at",
		"title",
	],
	doc_skill_session: ["completed_at", "completed_position"],
	follow_up_dispatch: ["paused", "retry_at"],
	doc_preference_learning: [
		"applied_revision",
		"decision",
		"preference_revision",
		"prior_value",
	],
	doc_draft_rewrite: ["claim_id", "claim_until", "result", "state"],
	doc_judgment_job: [
		"claim_id",
		"claim_source_hash",
		"claim_until",
		"result",
		"state",
	],
	doc_local_filing: [
		"approval_id",
		"claim_id",
		"deal_receipt",
		"execution_id",
		"expires_at",
		"outcome",
		"requested_path",
		"target",
	],
	doc_link: [
		"backend",
		"credential_hash",
		"id",
		"issued_at",
		"last_seen_at",
		"local_folder",
		"protocol_version",
		"readiness",
		"readiness_by_kind",
	],
	doc_link_provider: [
		"checked_at",
		"mail_readiness",
		"models",
		"readiness",
		"resets_at",
		"unavailable_reason",
	],
	doc_model_choice: [
		"first_effort",
		"first_model",
		"first_provider",
		"second_effort",
		"second_model",
		"second_provider",
		"updated_at",
	],
	doc_provider_thread: [
		"expires_at",
		"last_synced_turn_id",
		"link_credential_hash",
		"native_session_id",
		"observed_sources",
		"prompt_boundary",
	],
	doc_standing_job: [
		"conversation_id",
		"instruction",
		"local_time",
		"paused",
		"schedule_from",
		"schedule_kind",
		"start_on",
		"version",
		"weekday_mask",
	],
	doc_standing_occurrence: ["finished_at", "result_conversation_id", "turn_id"],
	doc_watch: [
		"checked_at",
		"doc_only",
		"ended",
		"history",
		"note",
		"note_revision",
		"paused",
		"revision",
		"snoozed_until",
		"version",
	],
	doc_turn: [
		"answer",
		"answered_by",
		"cancelled_while_waiting",
		"claim_id",
		"claim_state",
		"claim_until",
		"confirmation_key",
		"continuity_sources_complete",
		"question",
		"request_hash",
		"state",
		"working_state",
	],
	stage: ["label"],
	how_found: ["label"],
	claim_type: ["label"],
	partner_ask: [
		"first_read_at",
		"reply_id",
		"resolved_at",
		"result_step_change_id",
		"result_step_id",
	],
	party_role: [
		"disposition",
		"disposition_reason",
		"estimated_lease_on",
		"is_target",
		"lane",
		"lead_client_id",
		"lease_estimate_confidence",
		"lease_estimate_source",
		"needs_attention",
		"off_system",
		"offers",
		"owner_user_id",
		"practice_stage",
		"refers_business",
		"relationship_level",
		"relationship_origin",
		"rivalry_note",
		"seeking",
		"segment",
		"stage",
	],
	introduction: ["deal_id", "introduced_on", "note"],
	party_link: ["ended_on", "note", "recipient_user_id", "started_on"],
	phase: ["label"],
	deal_kind: ["label"],
	typical_length: ["days"],
	deal_reason: ["label"],
	specialty: ["label"],
	party: [
		"city",
		"how_found",
		"how_found_detail",
		"name",
		"npi",
		"referred_by_party_id",
	],
	property: [
		"address",
		"building_class",
		"building_type",
		"county_fips",
		"latitude",
		"longitude",
		"name",
		"stories",
		"year_built",
	],
	market: ["name"],
	territory: ["name"],
	party_territory: ["ended_on", "started_on"],
	party_territory_review: ["coverage", "has_office", "source"],
	deal: [
		"closed_value",
		"kind",
		"market_city",
		"market_id",
		"name",
		"needs_attention",
		"owner_user_id",
		"parking_note",
		"parking_reason",
		"reason",
		"renews_lease_id",
	],
	party_company: ["ended_on", "started_on", "title"],
	party_email: ["is_primary", "label"],
	party_phone: ["is_primary", "label"],
	activity: ["from_party_id", "happened_at", "summary"],
	next_step: [
		"completion_outcome",
		"done_at",
		"due_on",
		"hold_until",
		"item_bullets",
		"owner_party_id",
		"purpose",
		"repeat_cadence",
		"resolution",
		"resolution_reason",
		"resolved_at",
		"step_items",
		"what",
	],
	user_preference: [
		"push_to_device",
		"quiet_from",
		"quiet_until",
		"sweep_holds_enabled",
		"sweep_times",
		"time_zone",
	],
	contract_date_warning_preference: [
		"delivery_time",
		"effective_from",
		"lease_end_offsets",
		"loi_expiry_offsets",
		"option_notice_offsets",
		"other_offsets",
		"push_enabled",
		"revision",
	],
	contract_date_warning: [
		"push_attempt_count",
		"push_delivered_at",
		"push_error",
		"push_payload",
		"push_reserved_at",
		"push_state",
	],
	morning_digest_preference: [
		"delivery_time",
		"effective_from",
		"enabled",
		"revision",
	],
	morning_digest_delivery: [
		"push_attempt_count",
		"push_delivered_at",
		"push_error",
		"push_payload",
		"push_reserved_at",
		"push_state",
		"sweep_window_at",
	],
	home_mark: [
		"disposition",
		"drop_reason",
		"snoozed_until",
		"waiting_on_party_id",
		"waiting_reason",
	],
	home_update: ["read_at"],
	home_vendor_focus: ["choice"],
	doc_skill_push_event: [
		"reserved_at",
		"sweep_deliver_after",
		"sweep_exempt",
		"sweep_window_at",
	],
	deal_attention_alert: ["alerted_at", "owner_user_id", "reason"],
	deal_document_comment: ["comment"],
	doc_brief: ["body", "built_at", "sources"],
	doc_event: ["job_id"],
	doc_work: [
		"attempts",
		"claim_id",
		"claim_until",
		"decided_at",
		"decided_by_user_id",
		"failure",
		"failure_detail",
		"finished_at",
		"reject_note",
		"reject_reason",
		"renewed_at",
		"runner",
		"spent_cents",
		"state",
		"title",
		"why_now",
	],
	document: ["bytes", "content_type", "deal_id", "kind", "name", "sha256"],
	record_seen: ["last_seen_at", "last_seen_change_id"],
	document_kind: ["label"],
	offer: ["status"],
	critical_date: ["resolution_reason", "status"],
	email: ["authored", "history"],
	social_account: ["handle", "platform_account_id"],
	idea: ["angle", "hook", "pillar"],
	job_health: [
		"alert_open",
		"commit_sha",
		"consecutive_failures",
		"expected_interval_minutes",
		"last_alerted_at",
		"last_failure_kind",
		"last_finished_at",
		"last_ok_at",
		"last_outcome",
		"last_started_at",
		"source",
		"updated_at",
	],
	design_template: ["is_approved", "name"],
	post: [
		"paused_at",
		"platform_post_id",
		"published_at",
		"reason",
		"scheduled_at",
		"status",
	],
	post_media: ["content_type", "document_id"],
	post_visual_revision: [
		"annotations",
		"document_id",
		"note",
		"replaced_document_id",
		"requested_at",
		"requested_by_user_id",
		"resolved_at",
		"status",
	],
	territory_radar_delivery: [
		"attempts",
		"claimed_at",
		"failure_kind",
		"sent_at",
		"status",
	],
	territory_radar_item: [
		"category",
		"confidence",
		"corridor",
		"county_fips",
		"jurisdiction",
		"last_run_id",
		"location_text",
		"market_id",
		"parcel_id",
		"previous_stage",
		"published_at",
		"relevance",
		"signal_tier",
		"source_name",
		"source_url",
		"stage",
		"stage_changed_at",
		"story_key",
		"summary",
		"title",
		"updated_at",
		"zip",
	],
	territory_radar_partner_state: ["state", "updated_at"],
	territory_radar_snapshot: ["payload"],
	territory_radar_source: [
		"items_last_run",
		"last_error_kind",
		"last_ok_at",
		"last_run_id",
		"last_status",
	],
	candidate_email_check: [
		"checked_at",
		"mx_host",
		"provider",
		"reason",
		"status",
	],
	lead_outreach_control: [
		"allow_mx_only",
		"daily_cap",
		"pause_reason",
		"paused",
		"updated_at",
	],
	lead_outreach_draft_edit: ["body", "subject"],
	lead_outreach_send: [
		"body",
		"body_sha256",
		"failure_reason",
		"personalized_at",
		"scheduled_for",
		"sent_at",
		"sent_item_id",
		"sent_message_id",
		"status",
		"subject",
	],
	lead_radar_source: [
		"items_last_run",
		"last_ok_at",
		"last_run_id",
		"last_status",
	],
	lead_sequence: ["active", "description", "name", "updated_at"],
	lead_sequence_enrollment: [
		"approved_at",
		"approved_by_user_id",
		"party_id",
		"status",
		"stop_reason",
		"stopped_at",
	],
	lead_sequence_step: [
		"body_template",
		"delay_days",
		"offer_label",
		"subject_template",
	],
	weekly_call: ["ended_at", "prepared_revision", "revision", "window_start"],
	weekly_call_deal: ["evidence_revision", "sources"],
	weekly_call_deal_owner: ["evidence_revision", "sources"],
	weekly_call_excerpt: [
		"deal_id",
		"decided_by_user_id",
		"end_ms",
		"end_offset",
		"note_activity_id",
		"proposed_deal_id",
		"revision",
		"start_ms",
		"start_offset",
		"status",
	],
	weekly_call_input: [
		"byte_count",
		"content_sha256",
		"extraction_work_id",
		"recorder_until",
		"status",
		"upload_id",
	],
	weekly_call_part: ["etag"],
	weekly_update: ["event_id", "retired_at", "turn_id"],
};

// Columns the engine leaves to their default when it adds a row.
const STAMP_COLUMNS = [
	"changed_at",
	"changed_by_job",
	"changed_by_user_id",
	"changed_for_user_id",
];

const DEFAULTED: Record<string, string[]> = {
	lead_opportunity_review: [
		"delivered_send_id",
		"qualification_activity_id",
		"reviewed_at",
		"reviewer_is_partner",
	],
	doc_voice_private: ["id", "owner_user_id"],
	doc_voice_house: ["id"],
	doc_memory_note: ["created_at", "id", "key", "owner_user_id", "scope"],
	doc_exclusion_rule: [
		"created_at",
		"hit_count",
		"id",
		"last_matched_at",
		"owner_user_id",
		"revoked_at",
	],
	doc_preference_learning: ["user_id"],
	doc_preference_signal: ["observed_at", "user_id"],
	deal_mail_change: ["created_at", "decided_at", "decided_by", "id"],
	marketing_inquiry_response: ["first_revision", "recorded_at"],
	doc_skill_push_event: [
		"sweep_deliver_after",
		"sweep_exempt",
		"sweep_window_at",
	],
	attention_release_assignment: ["is_account_partner"],
	attention_sweep_delivery: ["is_account_partner"],
	record_visit_snapshot: ["created_at", "expires_at", "is_account_partner"],
	claude_proposal: [
		"created_at",
		"expires_at",
		"id",
		"owner_is_partner",
		"save_key",
		"status",
	],
	doc_action_preference: ["is_account_partner"],
	contract_date_warning_preference: [
		"created_at",
		"is_account_partner",
		"revision",
	],
	contract_date_warning: [
		"created_at",
		"id",
		"push_attempt_count",
		"push_delivered_at",
		"push_error",
		"push_payload",
		"push_reserved_at",
		"push_state",
	],
	morning_digest_preference: ["created_at", "is_account_partner", "revision"],
	morning_digest_delivery: [
		"created_at",
		"id",
		"is_account_partner",
		"push_attempt_count",
		"push_delivered_at",
		"push_error",
		"push_payload",
		"push_reserved_at",
		"push_state",
		"sweep_window_at",
	],
	doc_turn_attachment: ["claim_id", "link_hash"],
	doc_deal_decision: [
		"basis_hash",
		"client_turn_id",
		"note_change_id",
		"reply_id",
	],
	doc_debrief_draft: ["draft_turn_id"],
	doc_email_draft: ["approval_id", "version"],
	doc_chat_share: ["created_at", "is_account_partner", "revoked_at"],
	lead_document: ["previous_version"],
	doc_skill_session: [
		"completed_at",
		"completed_position",
		"lead_role",
		"vendor_role",
	],
	doc_judgment_job: [
		"claim_id",
		"claim_source_hash",
		"claim_until",
		"created_at",
		"first_destination",
		"id",
		"is_account_partner",
		"result",
		"state",
	],
	updates_filing_check: ["checked_at"],
	reply_draft_release: [
		"binding_id",
		"cancelled_at",
		"claim_expires_at",
		"claim_token",
		"confirmed_at",
		"dispatched_at",
		"doc_filing_added",
		"doc_refusal_reason",
		"email_activity_id",
		"failed_at",
		"failure_reason",
		"home_draft_id",
		"outcome",
		"review_required_at",
		"sent_at",
		"sent_item_id",
	],
	property_market_city: [...STAMP_COLUMNS, "home_review_id"],
	playbook_completion: [...STAMP_COLUMNS, "completed_at", "id"],
	playbook_override: [...STAMP_COLUMNS, "client_role", "ended_at", "id"],
	playbook_snapshot: [
		"id",
		"prepared_at",
		"prepared_by_user_id",
		"released_at",
		"released_by_user_id",
	],
	todo: STAMP_COLUMNS,
	knowledge_item: [...STAMP_COLUMNS, "id", "owner_is_partner"],
	knowledge_revision: [
		"approved_at",
		"approved_by_user_id",
		"approver_is_partner",
		...STAMP_COLUMNS,
		"home_review_id",
		"import_key",
		"search_vector",
	],
	knowledge_scope: [...STAMP_COLUMNS, "client_role", "id"],
	knowledge_source: [...STAMP_COLUMNS, "id"],
	knowledge_supersession: STAMP_COLUMNS,
	playbook_step: STAMP_COLUMNS,
	payment_receipt_email: [
		"application_id",
		...STAMP_COLUMNS,
		"created_payment",
		"deal_id",
		"payment_id",
		"status",
	],
	vendor_vertical: ["practice_type"],
	email: [
		"activity_kind",
		"authored",
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"history",
		"imported",
	],
	next_step: [
		"call_contact_party_id",
		"call_kind",
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"completion_outcome",
		"home_call_follow_up_id",
		"home_step_id",
		"resolution_event_id",
		"status",
		"step_items",
	],
	invoice_email: [
		"application_id",
		"application_root_id",
		"applied_phase_at",
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"payment_change_id",
		"prior_invoiced_on",
		"prior_phase_at",
		"status",
	],
	offer: [
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"import_id",
		"import_record",
		"import_source",
	],
	lead_contact_draft: [
		"approved",
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"created_at",
		"dispatchable",
		"requires_human_send",
		"revision",
		"role",
	],

	social_account: [
		"changed_at",
		"changed_by_job",
		"changed_by_user_id",
		"changed_for_user_id",
		"engine_publishes_from",
		"x_owned_by_partner",
	],
	partner_ask: [
		"created_at",
		"first_read_at",
		"is_account_partner",
		"note_kind",
		"reply_id",
		"resolved_at",
		"result_step_change_id",
		"result_step_id",
	],
	record_seen: ["is_account_partner"],
	record_seen_change: ["acknowledged_at"],
};

const REMOVABLE = [
	"referral_outcome",
	"introduction_dismissal",
	"deal_origin",
	"deal_service_answer",
	"deal_service_offer",
	"deal_service_offer_name",
	"doc_preference",
	"deal_document_comment",
	"job_run",
	"doc_action_preference",
	"doc_voice_private",
	"doc_voice_house",
	"doc_memory_note",
	"doc_draft_rewrite",
	"doc_standing_job",
	"tour_stop",
	"doc_link",
	"doc_link_provider",
	"doc_provider_thread",
	"deal_client_website_attempt",
	"deal_client_website_grant",
	"deal_attention_alert",
	...STORED_AT.filter(
		(table) =>
			![
				"invoice_email",
				"payment_receipt_email",
				"lease_suite",
				"offer_document",
				"offer_claim",
				"post_media",
				"document",
				"document_extraction",
				"user_preference",
			].includes(table),
	),
	"activity",
	"email",
	"commission_tier",
	"weekly_review",
	"knowledge_revision_topic",
	"knowledge_scope",
	"knowledge_source",
	"knowledge_supersession",
	"playbook_step",
	"post_handoff",
	"post_visual_revision",
	"territory_radar_partner_state",
];

const RADAR_TABLES = [
	"territory_radar_delivery",
	"territory_radar_item",
	"territory_radar_partner_state",
	"territory_radar_run",
	"territory_radar_snapshot",
	"territory_radar_source",
];

test("the partner reader can read all radar tables and the radar jobs are registered", async () => {
	const reader = await connect("engine_reader");
	try {
		for (const table of RADAR_TABLES) {
			await reader.query(`select * from next.${table} limit 1`);
			const { rows } = await reader.query(
				`select has_any_column_privilege($1, 'insert') as insert,
					has_any_column_privilege($1, 'update') as update,
					has_table_privilege($1, 'delete') as delete,
					has_table_privilege($1, 'truncate') as truncate`,
				[`next.${table}`],
			);
			assert.deepEqual(
				rows,
				[
					{
						insert: false,
						update: false,
						delete: false,
						truncate: false,
					},
				],
				table,
			);
		}
	} finally {
		await reader.end();
	}
	const { rows: jobs } = await db.query(`
		select slug, label from next.job
		where slug in ('territory_radar', 'territory_radar_mail') order by slug`);
	assert.deepEqual(jobs, [
		{ slug: "territory_radar", label: "Territory Radar collector" },
		{ slug: "territory_radar_mail", label: "Territory Radar Monday email" },
	]);
});

test("the engine adds, changes and removes only what its grants name, and empties no table", async () => {
	const { rows } = await db.query(
		`select c.relname as table,
			array_agg(a.attname::text order by a.attname)
				filter (where has_column_privilege(c.oid, a.attnum, 'update')) as changeable,
			has_any_column_privilege(c.oid, 'insert') as addable,
			array_agg(a.attname::text order by a.attname) filter (where has_any_column_privilege(c.oid, 'insert')
				and not has_column_privilege(c.oid, a.attnum, 'insert')) as defaulted,
			has_table_privilege(c.oid, 'delete') as removable,
			has_table_privilege(c.oid, 'truncate') as emptied
		from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
		where c.relnamespace = 'next'::regnamespace and c.relkind = 'r'
		group by c.oid order by c.relname`,
	);
	assert.deepEqual(
		rows,
		rows.map(({ table }) => ({
			table,
			changeable: CHANGEABLE[table] ?? null,
			addable: ![
				"ad_spend_ceiling",
				"census_county",
				"brand_term",
				"corporate_vendor",
				"corporate_vendor_category",
				"deal_client_website_revision",
				"deal_invoice",
				"deal_open_name",
				"deal_plan_date",
				"deal_todo_progress",
				"deal_town_history",
				"deal_town_history_agent",
				"doc_voice_curator",
				"doc_action_policy",
				"doc_preference_key",
				"doc_preference_option",
				"doc_judgment_destination",
				"follow_up_dispatch",
				"email_summary",
				"email_template",
				"email_template_part",
				"email_template_trigger",
				"email_template_variant",
				"invoice_mailbox",
				"payment_receipt_mailbox",
				"inquiry_offer",
				"imported_automatic_phase_move",
				"imported_change",
				"imported_deal_board",
				"imported_deal_history",
				"imported_deal_party",
				"imported_deal_owner",
				"imported_deal_invoiced",
				"app_user",
				"job",
				"lead_source_sender",
				"merged_party",
				"change",
				"platform_metric",
				"platform_format",
				"portal_release",
				"rotation_rule",
				"practice_type",
				"presentation_approved_brand",
				"relationship_level",
				"reply_draft_sent_capture",
				"knowledge_import_reconciliation",
				"knowledge_concept",
				"knowledge_concept_synonym",
				"knowledge_concept_link",
				"company_document_template",
				"knowledge_topic",
				"practice_stage",
				"territory_radar_source",
				"lead_radar_source",
				"lead_sequence",
				"lead_sequence_step",
				"workflow",
			].includes(table),
			defaulted: DEFAULTED[table] ?? null,
			removable: REMOVABLE.includes(table),
			emptied: false,
		})),
	);
});

test("live records grant only the capture writes and reader access", async () => {
	const { rows } = await db.query(`
		select
			has_table_privilege('engine', 'call_purpose', 'insert') as purpose_insert,
			has_table_privilege('engine', 'call_purpose', 'select') as purpose_read,
			has_table_privilege('engine_reader', 'call_purpose', 'select') as reader_purpose_read,
			has_any_column_privilege('engine_reader', 'call_purpose', 'insert') as reader_purpose_insert,
			has_table_privilege('engine_reader', 'calendar_occurrence', 'select') as reader_occurrence_read,
			has_any_column_privilege('engine_reader', 'calendar_occurrence', 'update') as reader_occurrence_update,
			has_function_privilege('engine', 'propose_critical_dates(uuid)', 'execute') as engine_propose,
			has_function_privilege('engine_reader', 'propose_critical_dates(uuid)', 'execute') as reader_propose
	`);
	assert.deepEqual(rows, [
		{
			purpose_insert: true,
			purpose_read: false,
			reader_purpose_read: true,
			reader_purpose_insert: false,
			reader_occurrence_read: true,
			reader_occurrence_update: false,
			engine_propose: true,
			reader_propose: false,
		},
	]);
});

test("the deal reader can form the website link but cannot read its password verifier", () =>
	rolledBack(async () => {
		await db.query(`insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
			values ('example-site', '${DEAL}', '${CLIENT}', '$2a$12$${"A".repeat(53)}');
			set local role engine_reader;`);
		assert.deepEqual(
			(
				await db.query(
					"select slug, deal_id, client_party_id, disabled_at from deal_client_website",
				)
			).rows,
			[
				{
					slug: "example-site",
					deal_id: DEAL,
					client_party_id: CLIENT,
					disabled_at: null,
				},
			],
		);
		await assert.rejects(
			db.query("select password_hash from deal_client_website"),
			{ code: "42501" },
		);
	}));

test("the fresh schema has no deal star table", async () => {
	const { rows } = await db.query(
		"select to_regclass('next.deal_star') as table_name",
	);
	assert.deepEqual(rows, [{ table_name: null }]);
});

test("every table a user or a job changes records who changed it and when", async () => {
	const { rows } = await db.query(
		`select array_agg(t.tgrelid::regclass::text order by t.tgrelid::regclass::text collate "C") as stamped
		from pg_trigger t
		join pg_attribute stamp_at on stamp_at.attrelid = t.tgrelid and stamp_at.attname = 'changed_at' and stamp_at.attnotnull
		join pg_constraint one on one.conrelid = t.tgrelid and one.conname = t.tgrelid::regclass::text || '_changed_by_a_user_or_a_job'
		where t.tgname = 'stamp_change' and t.tgfoid = 'stamp_change'::regproc`,
	);
	assert.deepEqual(rows[0].stamped, STAMPED.toSorted());
});

test("each change records the user who made it and when, whatever the statement says", () =>
	rolledBack(async () => {
		await db.query(`${asUser(TEAMMATE)}; update deal set name = 'Example' where id = '${DEAL}';
			insert into deal (id, name, owner_user_id, changed_by_user_id, changed_at)
			values ('${id(11)}', 'Example', '${USER}', '${USER}', '2020-01-01')`);
		const { rows } = await db.query(
			"select id, changed_by_user_id, changed_at = now() as now from deal order by id",
		);
		assert.deepEqual(rows, [
			{ id: DEAL, changed_by_user_id: TEAMMATE, now: true },
			{ id: LENDER_DEAL, changed_by_user_id: USER, now: false },
			{ id: id(11), changed_by_user_id: TEAMMATE, now: true },
		]);
	}));

test("a job's change names the job and the user it works for, and a user who settles a stuck post is named", () =>
	rolledBack(async () => {
		await db.query(`${asJob("publisher")}; ${CLAIM};
			${asJob("mail_capture", TEAMMATE)}; update activity set summary = 'Example' where id = '${EMAIL}';
			${asUser(TEAMMATE)}; update post set status = 'failed', reason = 'Example: sent twice?' where id = '${post(8)}'`);
		const { rows } = await db.query(
			`select changed_by_user_id, changed_by_job, changed_for_user_id from activity where id = $1
			union all select changed_by_user_id, changed_by_job, changed_for_user_id from post where id = $2`,
			[EMAIL, post(8)],
		);
		assert.deepEqual(rows, [
			{
				changed_by_user_id: null,
				changed_by_job: "mail_capture",
				changed_for_user_id: TEAMMATE,
			},
			{
				changed_by_user_id: TEAMMATE,
				changed_by_job: null,
				changed_for_user_id: null,
			},
		]);
	}));

test("a statement that changes nothing keeps who last changed the row, even on a published post", () =>
	rolledBack(async () => {
		await db.query(`${asJob("publisher")}; update post set reason = reason where id = '${post(1)}';
			update deal set name = name where id = '${DEAL}'; update party_company set title = title`);
		const { rows } = await db.query(
			`select changed_by_user_id, changed_at < now() as before from post where id = $1
			union all select changed_by_user_id, changed_at < now() from deal where id = $2
			union all select changed_by_user_id, changed_at < now() from party_company`,
			[post(1), DEAL],
		);
		assert.deepEqual(rows, [
			{ changed_by_user_id: USER, before: true },
			{ changed_by_user_id: USER, before: true },
			{ changed_by_user_id: USER, before: true },
			{ changed_by_user_id: USER, before: true },
		]);
	}));

test("every row a user or a job changes keeps its history", async () => {
	const { rows } = await db.query(
		`select array_agg(tgrelid::regclass::text order by tgrelid::regclass::text collate "C") as recorded
		from pg_trigger where tgname = 'record_change' and tgfoid = 'record_change'::regproc`,
	);
	assert.deepEqual(
		rows[0].recorded,
		STAMPED.filter((table) => table !== "change").toSorted(),
	);
});

test("each insert, update and delete leaves history: the record, its fields from what to what, and who made it", () =>
	rolledBack(async () => {
		await db.query(`${asUser(TEAMMATE)}; insert into deal (id, name, owner_user_id) values ('${id(11)}', 'Example', '${USER}');
			${asJob("mail_capture", TEAMMATE)}; update deal set name = 'Example renamed' where id = '${id(11)}';
			${asJob("agent")}; delete from party_specialty where person_id = '${DOCTOR}';
			update deal set name = name`);
		const by = (
			user: string | null,
			job: string | null,
			forUser: string | null = null,
		) => ({
			changed_by_user_id: user,
			changed_by_job: job,
			changed_for_user_id: forUser,
			merge_of: null,
		});
		assert.deepEqual(await history(), [
			{
				table_name: "deal",
				record: { id: id(11) },
				action: "insert",
				old_value: null,
				new_value: {
					id: id(11),
					name: "Example",
					kind: null,
					reason: null,
					owner_user_id: USER,
					market_id: null,
					market_city: null,
					closed_value: null,
					renews_lease_id: null,
					parking_reason: null,
					parking_note: null,
					needs_attention: false,
					parked_at: null,
					parked_by_user_id: null,
					parked_automatically: false,
				},
				...by(TEAMMATE, null),
			},
			{
				table_name: "deal",
				record: { id: id(11) },
				action: "update",
				old_value: { name: "Example" },
				new_value: { name: "Example renamed" },
				...by(null, "mail_capture", TEAMMATE),
			},
			{
				table_name: "party_specialty",
				record: { person_id: DOCTOR, specialty: "general_dentistry" },
				action: "delete",
				old_value: {
					person_id: DOCTOR,
					person_kind: "person",
					specialty: "general_dentistry",
				},
				new_value: null,
				...by(null, "agent"),
			},
		]);
	}));

test("a deal's new deal owner is history: who held it before, who moved it and when", () =>
	rolledBack(async () => {
		await db.query(
			`${asUser(TEAMMATE)}; update deal set owner_user_id = '${TEAMMATE}' where id = '${DEAL}'`,
		);
		assert.deepEqual(await history(), [
			{
				table_name: "deal",
				record: { id: DEAL },
				action: "update",
				old_value: { owner_user_id: USER },
				new_value: { owner_user_id: TEAMMATE },
				changed_by_user_id: TEAMMATE,
				changed_by_job: null,
				changed_for_user_id: null,
				merge_of: null,
			},
		]);
	}));

test("earlier people and owners hand over back to back, in other roles meanwhile, and follow a merge", async () => {
	const owner = await connect("none");
	try {
		await owner.query("begin");
		await owner.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			${earlierParty({ started_at: null, ended_at: "2025-01-01" })};
			${earlierParty({ id: id(9601), party_id: DUPLICATE })};
			${earlierParty({ id: id(9602), role: "title", started_at: "2025-02-01" })};
			${earlierOwner({ started_at: null })};
			${earlierOwner({ id: id(9611), user_id: USER, started_at: "2025-06-01", ended_at: "2025-09-01" })};
			select merge_party('${DUPLICATE}', '${AGENT}')`);
		const { rows } = await owner.query(
			"select id, party_id, role from imported_deal_party order by id",
		);
		assert.deepEqual(rows, [
			{ id: id(9600), party_id: AGENT, role: "listing_agent" },
			{ id: id(9601), party_id: AGENT, role: "listing_agent" },
			{ id: id(9602), party_id: AGENT, role: "title" },
		]);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("a rejoin saved while an earlier period is copied waits for the copy, then is refused", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const [copy, rejoin] = [await connect("none"), await connect()];
		try {
			const { pid } = (await rejoin.query("select pg_backend_pid() as pid"))
				.rows[0];
			await copy.query(`begin; ${earlierParty({ party_id: DOCTOR })}`);
			await rejoin.query("begin");
			let settled = false;
			const waiting = rejoin
				.query(
					`insert into deal_party (deal_id, party_id, role, created_at) values ('${DEAL}', '${DOCTOR}', 'listing_agent', '2025-03-01')`,
				)
				.finally(() => {
					settled = true;
				});
			const refused = assert.rejects(waiting, {
				constraint: "deal_party_rejoins_after_leaving",
			});
			const blocked = async () =>
				(
					await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [
						pid,
					])
				).rows[0].blocked;
			while (!settled && !(await blocked()));
			await copy.query("commit");
			await refused;
		} finally {
			await rejoin.query("rollback");
		}
	}));

test("a parked deal stays in its phase and is revived to it, keeps who last parked it and when, and history keeps each", () =>
	rolledBack(async () => {
		const parkedBy = async () =>
			(
				await db.query(
					`select parked_by_user_id, parked_at = now() as now from deal where id = '${DEAL}'`,
				)
			).rows[0];
		await db.query(`${asUser(TEAMMATE)};
			update deal set parking_reason = 'client_paused', parking_note = 'Example pause' where id = '${DEAL}'`);
		assert.deepEqual(await parkedBy(), {
			parked_by_user_id: TEAMMATE,
			now: true,
		});
		await db.query(`${asJob("agent", USER)};
			update deal set needs_attention = true where id = '${DEAL}';
			update deal set parking_note = 'Example longer pause' where id = '${DEAL}'`);
		assert.deepEqual(await parkedBy(), { parked_by_user_id: USER, now: true });
		await db.query(`${asUser(USER)};
			update deal set parking_reason = null, parking_note = null where id = '${DEAL}'`);
		assert.deepEqual(await parkedBy(), { parked_by_user_id: null, now: null });
		assert.deepEqual((await readDeal()).phases, phases);
		const now = (await db.query("select to_jsonb(now()) as now")).rows[0].now;
		const parked = {
			parking_reason: "client_paused",
			parking_note: "Example pause",
			parked_at: now,
			parked_by_user_id: TEAMMATE,
		};
		const active = {
			parking_reason: null,
			parking_note: null,
			parked_at: null,
			parked_by_user_id: null,
		};
		const by = (user: string, job: string | null = null) => ({
			table_name: "deal",
			record: { id: DEAL },
			action: "update",
			changed_by_user_id: job ? null : user,
			changed_by_job: job,
			changed_for_user_id: job ? user : null,
			merge_of: null,
		});
		assert.deepEqual(await history(), [
			{ ...by(TEAMMATE), old_value: active, new_value: parked },
			{
				...by(USER, "agent"),
				old_value: { needs_attention: false },
				new_value: { needs_attention: true },
			},
			{
				...by(USER, "agent"),
				old_value: {
					parking_note: "Example pause",
					parked_by_user_id: TEAMMATE,
				},
				new_value: {
					parking_note: "Example longer pause",
					parked_by_user_id: USER,
				},
			},
			{
				...by(USER),
				old_value: {
					...parked,
					parking_note: "Example longer pause",
					parked_by_user_id: USER,
				},
				new_value: active,
			},
		]);
	}));

test("a parked deal is stamped again when its reason or note changes, and not when its name or flag does", () =>
	rolledBack(async () => {
		const parkedEarlier = `set local role none;
			update deal set parked_at = '2025-01-01T00:00:00Z' where id = '${DEAL}';
			set local role engine`;
		const parkedAt = async () =>
			(
				await db.query(
					`select parked_at = now() as now, parked_at = '2025-01-01T00:00:00Z' as earlier from deal where id = '${DEAL}'`,
				)
			).rows[0];
		await db.query(`${asUser(USER)};
			update deal set parking_reason = 'client_paused', parking_note = 'Example pause' where id = '${DEAL}';
			${parkedEarlier};
			update deal set name = 'Example renamed' where id = '${DEAL}';
			update deal set needs_attention = true where id = '${DEAL}'`);
		assert.deepEqual(await parkedAt(), { now: false, earlier: true });
		for (const change of [
			"parking_note = 'Example longer pause'",
			"parking_reason = 'other'",
		]) {
			await db.query(`${parkedEarlier};
				update deal set ${change} where id = '${DEAL}'`);
			assert.deepEqual(await parkedAt(), { now: true, earlier: false }, change);
		}
	}));

test("a user, or an agent working for one, flags a deal as needing attention, and a job alone still renames it", () =>
	rolledBack(async () => {
		await db.query(
			`${asJob("agent", TEAMMATE)}; update deal set needs_attention = true where id = '${DEAL}';
			${asJob("old_system")}; update deal set name = 'Example renamed', needs_attention = true where id = '${DEAL}'`,
		);
		assert.deepEqual(await history(), [
			{
				table_name: "deal",
				record: { id: DEAL },
				action: "update",
				old_value: { needs_attention: false },
				new_value: { needs_attention: true },
				changed_by_user_id: null,
				changed_by_job: "agent",
				changed_for_user_id: TEAMMATE,
				merge_of: null,
			},
			{
				table_name: "deal",
				record: { id: DEAL },
				action: "update",
				old_value: { name: "Example Dental Springfield Deal" },
				new_value: { name: "Example renamed" },
				changed_by_user_id: null,
				changed_by_job: "old_system",
				changed_for_user_id: null,
				merge_of: null,
			},
		]);
	}));

test("a merge moves a vendor's introductions, keeps avoid and clears target, and fills missing stage and level", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'company', 'Example Title Co');
			insert into party_role (party_id, role, relationship_level, disposition, disposition_reason, is_target) values
				('${DUPLICATE}', 'vendor', 3, 'avoid', 'Example: slow to close', false), ('${LENDERS[0]}', 'vendor', null, null, null, false);
			update party_role set disposition = 'parked', disposition_reason = 'Example: drip only', is_target = true
			where party_id = '${VENDOR}' and role = 'vendor';
			${newIntroduction({ vendor_id: DUPLICATE })};
			select merge_party('${DUPLICATE}', '${VENDOR}');
			select merge_party('${VENDOR}', '${LENDERS[0]}');
			select merge_party('${LENDERS[0]}', '${LENDERS[1]}')`);
		const { rows } = await db.query(
			`select (select count(*) from introduction where vendor_id = $1) as introductions,
				jsonb_agg(jsonb_build_array(role, stage, relationship_level, disposition, disposition_reason, is_target)
					order by role) as roles
			from party_role where party_id = $1`,
			[LENDERS[1]],
		);
		assert.deepEqual(rows, [
			{
				introductions: "2",
				roles: [
					["title", null, null, null, null, false],
					["vendor", "warm", 1, "avoid", "Example: slow to close", false],
				],
			},
		]);
	}));

test("a link either way round is two links only for can introduce, and a merge keeps one link and drops one between the two", () =>
	rolledBack(async () => {
		await db.query(`${newLink({ kind: "can_introduce", started_on: null })};
			insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into party_link (kind, party_id, other_party_id, started_on) values
				('knows', '${DOCTOR}', '${DUPLICATE}', '2024-05-01'), ('knows', '${DUPLICATE}', '${AGENT}', null),
				('can_introduce', '${DUPLICATE}', '${CLIENT}', null);
			select merge_party('${DUPLICATE}', '${AGENT}')`);
		const { rows } = await db.query(
			"select kind, party_id, other_party_id, started_on::text from party_link order by kind, party_id, other_party_id",
		);
		assert.deepEqual(rows, [
			{
				kind: "can_introduce",
				party_id: AGENT,
				other_party_id: CLIENT,
				started_on: null,
			},
			{
				kind: "can_introduce",
				party_id: DOCTOR,
				other_party_id: AGENT,
				started_on: null,
			},
			{
				kind: "can_introduce",
				party_id: VENDOR,
				other_party_id: DOCTOR,
				started_on: null,
			},
			{
				kind: "knows",
				party_id: AGENT,
				other_party_id: DOCTOR,
				started_on: "2024-05-01",
			},
		]);
	}));

test("a merge collapses two current links, keeping the survivor's row, and keeps can introduce's direction", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into party_link (id, kind, party_id, other_party_id, started_on, ended_on, note) values
				('${id(800)}', 'can_introduce', '${AGENT}', '${CLIENT}', null, null, 'Example: survivor'),
				('${id(801)}', 'can_introduce', '${DUPLICATE}', '${CLIENT}', null, null, 'Example: duplicate'),
				('${id(802)}', 'can_introduce', '${AGENT}', '${LENDERS[0]}', null, null, null),
				('${id(803)}', 'can_introduce', '${LENDERS[0]}', '${DUPLICATE}', null, null, null),
				('${id(804)}', 'knows', '${AGENT}', '${BROKERAGES[0]}', null, null, 'Example: survivor'),
				('${id(805)}', 'knows', '${BROKERAGES[0]}', '${DUPLICATE}', null, null, 'Example: duplicate'),
				('${id(806)}', 'knows', '${AGENT}', '${BROKERAGES[1]}', '2020-01-06', '2020-12-31', null),
				('${id(807)}', 'knows', '${DUPLICATE}', '${BROKERAGES[1]}', '2021-01-04', null, null),
				('${id(808)}', 'knows', '${AGENT}', '${LENDERS[1]}', '2022-03-01', null, 'Example: survivor'),
				('${id(809)}', 'knows', '${LENDERS[1]}', '${DUPLICATE}', '2023-05-02', null, 'Example: duplicate');
			select merge_party('${DUPLICATE}', '${AGENT}')`);
		const { rows } = await db.query(
			`select id, kind, party_id, other_party_id, started_on::text, note from party_link
			where id between '${id(800)}' and '${id(809)}' order by id`,
		);
		assert.deepEqual(rows, [
			{
				id: id(800),
				kind: "can_introduce",
				party_id: AGENT,
				other_party_id: CLIENT,
				started_on: null,
				note: "Example: survivor",
			},
			{
				id: id(802),
				kind: "can_introduce",
				party_id: AGENT,
				other_party_id: LENDERS[0],
				started_on: null,
				note: null,
			},
			{
				id: id(803),
				kind: "can_introduce",
				party_id: LENDERS[0],
				other_party_id: AGENT,
				started_on: null,
				note: null,
			},
			{
				id: id(804),
				kind: "knows",
				party_id: AGENT,
				other_party_id: BROKERAGES[0],
				started_on: null,
				note: "Example: survivor",
			},
			{
				id: id(806),
				kind: "knows",
				party_id: AGENT,
				other_party_id: BROKERAGES[1],
				started_on: "2020-01-06",
				note: null,
			},
			{
				id: id(807),
				kind: "knows",
				party_id: AGENT,
				other_party_id: BROKERAGES[1],
				started_on: "2021-01-04",
				note: null,
			},
			{
				id: id(808),
				kind: "knows",
				party_id: AGENT,
				other_party_id: LENDERS[1],
				started_on: "2022-03-01",
				note: "Example: survivor",
			},
		]);
	}));

test("a merge keeps an ended link beside a current one from the same start date", () =>
	rolledBack(async () => {
		const [first, second] = [id(810), id(811)];
		await db.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example'),
				('${first}', 'company', 'Example First Office'), ('${second}', 'company', 'Example Second Office');
			insert into party_link (id, kind, party_id, other_party_id, started_on, ended_on) values
				('${id(812)}', 'knows', '${AGENT}', '${first}', null, '2024-06-28'),
				('${id(813)}', 'knows', '${DUPLICATE}', '${first}', null, null),
				('${id(814)}', 'knows', '${AGENT}', '${second}', '2023-01-02', null),
				('${id(815)}', 'knows', '${second}', '${DUPLICATE}', '2023-01-02', '2024-06-28');
			select merge_party('${DUPLICATE}', '${AGENT}')`);
		const { rows } = await db.query(
			`select id, ended_on::text from party_link
			where id between '${id(812)}' and '${id(815)}' order by id`,
		);
		assert.deepEqual(rows, [
			{ id: id(812), ended_on: "2024-06-28" },
			{ id: id(813), ended_on: null },
			{ id: id(814), ended_on: null },
			{ id: id(815), ended_on: "2024-06-28" },
		]);
	}));

// How a party was found, its roles with each one's stage and owner, and the deals it is the client of.
const asLeadOrClient = async (party: string) =>
	(
		await db.query(
			`select how_found,
				(select jsonb_agg(jsonb_build_array(role, stage, owner_user_id) order by role) from party_role where party_id = $1)
					as roles,
				(select array_agg(deal_id order by deal_id) from deal_party where party_id = $1 and role = 'client') as deals
			from party where id = $1`,
			[party],
		)
	).rows;

test("a lead becomes a client when a deal is opened for them, and keeps its stage, owner and how it was found", () =>
	rolledBack(async () => {
		await db.query(`insert into deal (id, name, owner_user_id) values ('${id(662)}', 'Example Lead Deal', '${TEAMMATE}');
			insert into deal_party values ('${id(662)}', '${LEAD}', 'client');
			insert into party_role (party_id, role) values ('${LEAD}', 'client'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(await asLeadOrClient(LEAD), [
			{
				how_found: "public_records",
				roles: [
					["client", null, null],
					["lead", "nurture", TEAMMATE],
				],
				deals: [id(662)],
			},
		]);
	}));

test("a merge keeps Needs attention when the duplicate lead had it", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values ('${DUPLICATE}', 'person', 'Example Duplicate', 'referral');
			insert into party_role (party_id, role, stage, needs_attention) values ('${DUPLICATE}', 'lead', 'opportunity', true);
			select merge_party('${DUPLICATE}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		const result = await db.query(
			"select needs_attention from party_role where party_id = $1 and role = 'lead'",
			[LEAD],
		);
		assert.deepEqual(result.rows, [{ needs_attention: true }]);
	}));

test("a merge keeps the survivor's lead owner and how it was found, filled from the duplicate's, and moves its deals as client", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values
				('${DUPLICATE}', 'person', 'Dr. E. Lead', 'vendor'), ('${OLD}', 'person', 'Dr. Lead', null);
			insert into party_role (party_id, role, stage, owner_user_id) values
				('${DUPLICATE}', 'lead', 'engaged', '${USER}'), ('${DUPLICATE}', 'client', null, null),
				('${OLD}', 'lead', 'new', null);
			insert into deal_party values ('${LENDER_DEAL}', '${DUPLICATE}', 'client');
			select merge_party('${DUPLICATE}', '${LEAD}');
			select merge_party('${LEAD}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		assert.deepEqual(await asLeadOrClient(OLD), [
			{
				how_found: "public_records",
				roles: [
					["client", null, null],
					["lead", "new", TEAMMATE],
				],
				deals: [LENDER_DEAL],
			},
		]);
	}));

test("not recorded is judged on the saved party, after a correction or a merge in the same save", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values
				('${id(663)}', 'person', 'Example Corrected', 'not_recorded'), ('${DUPLICATE}', 'person', 'Example Imported', 'not_recorded');
			insert into outside_id (source, value, party_id) values ('old_system', '${id(664)}', '${DUPLICATE}');
			update party set how_found = 'referral' where id = '${id(663)}';
			select merge_party('${DUPLICATE}', '${LEAD}'); ${CHECK_AT_COMMIT}`);
		const { rows } =
			await db.query(`select (select how_found from party where id = '${id(663)}') as corrected,
			(select how_found from party where id = '${LEAD}') as survivor`);
		assert.deepEqual(rows, [
			{ corrected: "referral", survivor: "public_records" },
		]);
	}));

test("a merge keeps a recorded source and its detail over not recorded", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name, how_found) values ('${OLD}', 'person', 'Example Imported', 'not_recorded');
			insert into outside_id (source, value, party_id) values ('old_system', '${id(664)}', '${OLD}');
			insert into party (id, kind, name, how_found, how_found_detail) values ('${DUPLICATE}', 'person', 'Example Other', 'vendor', 'Example vendor');
			select merge_party('${DUPLICATE}', '${OLD}'); ${CHECK_AT_COMMIT}`);
		const { rows } = await db.query(
			`select how_found, how_found_detail from party where id = '${OLD}'`,
		);
		assert.deepEqual(rows, [
			{ how_found: "vendor", how_found_detail: "Example vendor" },
		]);
	}));

// Everything each record holds, as a merge would move it.
const holdings = async (party: string | undefined) =>
	(
		await db.query(
			`select
				(select array_agg(role order by role) from party_role where party_id = $1) as roles,
				(select jsonb_agg(jsonb_build_array(address, label, is_primary) order by address collate "C")
					from party_email where party_id = $1) as emails,
				(select jsonb_agg(jsonb_build_array(number, extension, label, is_primary) order by number)
					from party_phone where party_id = $1) as phones,
				(select reason from do_not_contact where party_id = $1) as do_not_contact,
				(select array_agg(specialty order by specialty) from party_specialty where person_id = $1) as specialties,
				(select array_agg(title order by title) from party_company where person_id = $1) as titles,
				(select array_agg(value) from outside_id where party_id = $1) as outside_ids,
				(select jsonb_agg(jsonb_build_array(deal_id, role) order by deal_id, role) from deal_party where party_id = $1)
					as deals,
				(select jsonb_agg(jsonb_build_array(round, changed_by_user_id) order by round) from offer where from_party_id = $1)
					as rounds,
				(select array_agg(id order by id) from activity where from_party_id = $1) as sent,
				(select array_agg(activity_id order by activity_id) from activity_about where party_id = $1) as about,
				(select array_agg(what) from next_step where owner_party_id = $1 and party_id = $1) as next_steps,
				(select array_agg(handle) from social_account where owner_party_id = $1) as social_accounts,
				(select array_agg(territory_id order by territory_id) from party_territory where party_id = $1) as territories`,
			[party],
		)
	).rows[0];

test("a merge moves everything to the survivor, whose own row wins where both hold one", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values
				('${DUPLICATE}', 'person', 'A. Example'), ('${OLD}', 'person', 'Avery E. Example');
			insert into party_role values ('${DUPLICATE}', 'listing_agent'), ('${DUPLICATE}', 'lender');
			insert into party_email (party_id, address, label, is_primary) values
				('${DUPLICATE}', 'avery@example.com', 'personal', false), ('${OLD}', 'a.example@example.org', 'work', true);
			insert into party_phone (party_id, number, extension, label, is_primary) values
				('${DUPLICATE}', '+12175550100', '12', 'mobile', false), ('${DUPLICATE}', '+12175550102', null, 'home', true);
			insert into do_not_contact (party_id, reason) values ('${DUPLICATE}', 'Example duplicate');
			insert into party_specialty (person_id, specialty) values
				('${AGENT}', 'orthodontics'), ('${DUPLICATE}', 'orthodontics'), ('${DUPLICATE}', 'general_dentistry');
			insert into party_company (person_id, company_id, title, started_on) values
				('${DUPLICATE}', '${BROKERAGES[1]}', 'Broker', '2026-01-05');
			insert into outside_id (source, value, party_id) values ('roster', 'EXAMPLE-1', '${OLD}');
			insert into deal_party values ('${DEAL}', '${DUPLICATE}', 'listing_agent'), ('${DEAL}', '${DUPLICATE}', 'lender');
			${offer(4, 3, DUPLICATE, "listing_agent")}; ${offer(5, 4, DUPLICATE, "lender")};
			insert into activity (id, kind, happened_at, from_party_id) values ('${id(303)}', 'call', now(), '${DUPLICATE}');
			insert into activity_about (activity_id, party_id) values ('${EMAIL}', '${DUPLICATE}'), ('${id(303)}', '${DUPLICATE}');
			insert into next_step (what, owner_party_id, party_id) values ('Example follow-up', '${DUPLICATE}', '${DUPLICATE}');
			insert into social_account (platform, owner_party_id, handle) values ('facebook', '${DUPLICATE}', 'example-duplicate');
			insert into party_territory (party_id, territory_id, started_on) values
				('${AGENT}', '${HOME}', '2024-01-01'), ('${DUPLICATE}', '${HOME}', '2024-01-01'), ('${DUPLICATE}', '${HOME}', '2025-01-01'),
				('${DUPLICATE}', '${STATEWIDE}', null);
			${asUser(TEAMMATE)}; set local search_path = public;
			select next.merge_party('${OLD}', '${DUPLICATE}');
			select next.merge_party('${DUPLICATE}', '${AGENT}');
			set local search_path = next`);
		assert.deepEqual(await holdings(AGENT), {
			roles: ["lender", "listing_agent"],
			emails: [
				["a.example@example.org", "work", false],
				["avery.example@example.net", "personal", false],
				["avery@example.com", "work", true],
			],
			phones: [
				["+12175550100", "12", "work", true],
				["+12175550101", null, "mobile", false],
				["+12175550102", null, "home", false],
			],
			do_not_contact: "Example asked not to be contacted",
			specialties: ["general_dentistry", "orthodontics"],
			titles: ["Associate", "Senior associate"],
			outside_ids: ["EXAMPLE-1"],
			deals: [
				[DEAL, "lender"],
				[DEAL, "listing_agent"],
			],
			rounds: [
				[2, USER],
				[4, TEAMMATE],
				[5, TEAMMATE],
			],
			sent: [EMAIL, id(303)],
			about: [EMAIL, id(303)],
			next_steps: ["Example follow-up"],
			social_accounts: ["example-duplicate"],
			territories: [HOME, HOME, STATEWIDE],
		});
		const { rows } = await db.query(
			"select id, survivor_id, changed_by_user_id, exists (select from party p where p.id = m.id) as listed from merged_party m order by id",
		);
		assert.deepEqual(
			rows,
			[DUPLICATE, OLD].map((merged) => ({
				id: merged,
				survivor_id: AGENT,
				changed_by_user_id: TEAMMATE,
				listed: false,
			})),
		);
	}));

test("a merge takes the duplicate's NPI and do not contact when the survivor has none", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into do_not_contact (party_id, reason) values ('${DOCTOR}', 'Example asked not to be contacted');
			select merge_party('${DOCTOR}', '${DUPLICATE}')`);
		const { rows } = await db.query(
			"select npi, reason from party join do_not_contact on party_id = id order by npi",
		);
		assert.deepEqual(rows, [
			{ npi: NPIS[1], reason: "Example asked not to be contacted" },
			{ npi: null, reason: "Example asked not to be contacted" },
		]);
	}));

test("a survivor with no primary takes the duplicate's, even on an address or number both hold", () =>
	rolledBack(async () => {
		await db.query(`insert into party_email (party_id, address, label, is_primary) values
				('${LENDERS[0]}', 'loans@example.com', 'work', false), ('${LENDERS[1]}', 'loans@example.com', 'personal', true);
			insert into party_phone (party_id, number, extension, label, is_primary) values
				('${LENDERS[0]}', '+12175550103', null, 'work', false), ('${LENDERS[1]}', '+12175550103', null, 'mobile', true),
				('${LENDERS[1]}', '+12175550103', '7', 'work', false);
			select merge_party('${LENDERS[1]}', '${LENDERS[0]}')`);
		const { emails, phones } = await holdings(LENDERS[0]);
		assert.deepEqual(
			{ emails, phones },
			{
				emails: [["loans@example.com", "work", true]],
				phones: [
					["+12175550103", null, "work", true],
					["+12175550103", "7", "work", false],
				],
			},
		);
	}));

test("a company's merge keeps one link per person and start date", () =>
	rolledBack(async () => {
		await db.query(`insert into party_company (person_id, company_id, started_on) values
				('${AGENT}', '${BROKERAGES[0]}', '2026-01-05'), ('${AGENT}', '${BROKERAGES[1]}', '2027-01-04');
			select merge_party('${BROKERAGES[1]}', '${BROKERAGES[0]}')`);
		const { rows } = await db.query(
			"select company_id, title, started_on::text from party_company order by started_on",
		);
		assert.deepEqual(rows, [
			{
				company_id: BROKERAGES[0],
				title: "Associate",
				started_on: "2020-01-06",
			},
			{ company_id: BROKERAGES[0], title: null, started_on: "2026-01-05" },
			{ company_id: BROKERAGES[0], title: null, started_on: "2027-01-04" },
		]);
	}));

test("a merge moves what a table added later points at", async () => {
	const owner = await connect("none");
	try {
		await owner.query("begin");
		await owner.query(`create table later (party_id uuid references party);
			insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into later values ('${DUPLICATE}');
			select merge_party('${DUPLICATE}', '${AGENT}')`);
		const { rows } = await owner.query("select party_id from later");
		assert.deepEqual(rows, [{ party_id: AGENT }]);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("a merge's moves are history told as that merge's", () =>
	rolledBack(async () => {
		await db.query(`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example');
			insert into party_role values ('${DUPLICATE}', 'listing_agent'), ('${DUPLICATE}', 'lender');
			insert into activity_about (activity_id, party_id) values ('${CALL}', '${DUPLICATE}');
			select merge_party('${DUPLICATE}', '${AGENT}');
			update deal set name = 'Example' where id = '${DEAL}'`);
		const told = async (merge: string | null) =>
			(
				await db.query(
					`select table_name, action, record - 'created_at' as record, case action when 'update'
						then jsonb_build_array(old_value, new_value) end as moved
					from change where changed_at = now() and merge_of is not distinct from $1
					order by table_name, action, record::text`,
					[merge],
				)
			).rows;
		const row = (
			table_name: string,
			action: string,
			record: object,
			moved: object[] | null = null,
		) => ({ table_name, action, record, moved });
		const roles = ["lender", "listing_agent"].map((role) => ({
			party_id: DUPLICATE,
			role,
		}));
		const about = {
			activity_id: CALL,
			deal_id: null,
			party_id: DUPLICATE,
			property_id: null,
		};
		assert.deepEqual(await told(DUPLICATE), [
			row("activity_about", "update", about, [
				{ party_id: DUPLICATE },
				{ party_id: AGENT },
			]),
			row("merged_party", "insert", { id: DUPLICATE }),
			row("party", "delete", { id: DUPLICATE }),
			// The survivor already holds this role, so the duplicate's row goes.
			row("party_role", "delete", roles[1] as object),
			row("party_role", "update", roles[0] as object, [
				{ party_id: DUPLICATE },
				{ party_id: AGENT },
			]),
		]);
		// Before the merge, and after it ends.
		assert.deepEqual(await told(null), [
			row("activity_about", "insert", about),
			row("deal", "update", { id: DEAL }, [
				{ name: "Example Dental Springfield Deal" },
				{ name: "Example" },
			]),
			row("party", "insert", { id: DUPLICATE }),
			...roles.map((role) => row("party_role", "insert", role)),
		]);
	}));

test("a setting alone never tells a change as a merge's", async () => {
	const owner = await connect("none");
	try {
		await owner.query("begin");
		await owner.query(`insert into merged_party (id, survivor_id, created_at) values ('${OLD}', '${AGENT}', '2026-01-01');
			set local role engine; select set_config('engine.merge', '${OLD}', true);
			update deal set name = 'Example' where id = '${DEAL}'`);
		assert.deepEqual(
			(await history(owner)).map((change) => [
				change.table_name,
				change.merge_of,
			]),
			[
				["merged_party", null],
				["deal", null],
			],
		);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("a merge moves each membership's review to the survivor, onto its own membership of the same territory and start, keeping its reviewer and time", () =>
	rolledBack(async () => {
		await db.query(`${DUPLICATE_TITLE_COMPANY};
			insert into party_territory (party_id, territory_id, started_on) values
				('${DUPLICATE}', '${STATEWIDE}', '2025-07-01'), ('${DUPLICATE}', '${HOME}', null);
			${newMembershipReview({ party: DUPLICATE, hasOffice: "false", coverage: "'Example: the whole state'" })};
			${newMembershipReview({ party: DUPLICATE, territory: HOME, source: "'Example call'" })};
			${REVIEWED_BY_OLD_SYSTEM};
			${asJob("agent")};
			select merge_party('${DUPLICATE}', '${VENDOR}')`);
		const { rows } = await db.query(
			`select t.territory_id, t.started_on::text, r.has_office, r.coverage, r.source, r.reviewed_by_job, r.reviewed_at
			from party_territory_review r join party_territory t on t.id = r.party_territory_id
			where t.party_id = $1 order by t.started_on`,
			[VENDOR],
		);
		assert.deepEqual(rows, [
			{
				territory_id: STATEWIDE,
				started_on: "2025-07-01",
				has_office: false,
				coverage: "Example: the whole state",
				source: "Example website",
				reviewed_by_job: "old_system",
				reviewed_at: REVIEWED_AT,
			},
			{
				territory_id: HOME,
				started_on: null,
				has_office: true,
				coverage: null,
				source: "Example call",
				reviewed_by_job: "old_system",
				reviewed_at: REVIEWED_AT,
			},
		]);
		const moves = await db.query(
			`select changed_by_job, merge_of from change where table_name = 'party_territory_review' and action = 'update'`,
		);
		assert.deepEqual(moves.rows, [
			{ changed_by_job: "agent", merge_of: DUPLICATE },
		]);
	}));

test("a merge collapses matching overlapping territory reviews for equal dated and null starts, keeping survivor attribution and delete history", () =>
	rolledBack(async () => {
		const duplicate = id(9860);
		const survivor = id(9861);
		const survDated = id(9862);
		const dupDated = id(9863);
		const survNull = id(9864);
		const dupNull = id(9865);
		const dupSeparate = id(9866);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Duplicate Title'),
				('${survivor}', 'company', 'Example Survivor Title');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${survDated}', '${survivor}', '${STATEWIDE}', '2025-07-01'),
				('${dupDated}', '${duplicate}', '${STATEWIDE}', '2025-07-01'),
				('${survNull}', '${survivor}', '${HOME}', null),
				('${dupNull}', '${duplicate}', '${HOME}', null),
				('${dupSeparate}', '${duplicate}', '${HOME}', '2024-06-01');
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${survDated}', false, 'Example: the whole state', 'Example website'),
				('${survNull}', true, null, 'Example call');
			set local role none;
			alter table party_territory_review disable trigger user;
			update party_territory_review set reviewed_by_user_id = null, reviewed_by_job = 'old_system',
				reviewed_for_user_id = null, reviewed_at = '${REVIEWED_AT.toISOString()}'
			where party_territory_id in ('${survDated}', '${survNull}');
			alter table party_territory_review enable trigger user;
			set local role engine;
			${asUser(TEAMMATE)};
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupDated}', false, 'Example: the whole state', 'Example website'),
				('${dupNull}', true, null, 'Example call'),
				('${dupSeparate}', true, null, 'Example brochure');
			${asJob("agent")};
			select merge_party('${duplicate}', '${survivor}')`);

		const memberships = await db.query(
			`select id, party_id, territory_id, started_on::text
			from party_territory where party_id in ($1, $2) order by id`,
			[duplicate, survivor],
		);
		assert.deepEqual(memberships.rows, [
			{
				id: survDated,
				party_id: survivor,
				territory_id: STATEWIDE,
				started_on: "2025-07-01",
			},
			{
				id: survNull,
				party_id: survivor,
				territory_id: HOME,
				started_on: null,
			},
			{
				id: dupSeparate,
				party_id: survivor,
				territory_id: HOME,
				started_on: "2024-06-01",
			},
		]);

		const reviews = await db.query(
			`select party_territory_id, has_office, coverage, source,
				reviewed_by_user_id, reviewed_by_job, reviewed_at
			from party_territory_review
			where party_territory_id in ($1, $2, $3, $4, $5)
			order by party_territory_id`,
			[survDated, dupDated, survNull, dupNull, dupSeparate],
		);
		assert.equal(reviews.rows.length, 3);
		assert.deepEqual(reviews.rows.slice(0, 2), [
			{
				party_territory_id: survDated,
				has_office: false,
				coverage: "Example: the whole state",
				source: "Example website",
				reviewed_by_user_id: null,
				reviewed_by_job: "old_system",
				reviewed_at: REVIEWED_AT,
			},
			{
				party_territory_id: survNull,
				has_office: true,
				coverage: null,
				source: "Example call",
				reviewed_by_user_id: null,
				reviewed_by_job: "old_system",
				reviewed_at: REVIEWED_AT,
			},
		]);
		assert.equal(reviews.rows[2].party_territory_id, dupSeparate);
		assert.equal(reviews.rows[2].reviewed_by_user_id, TEAMMATE);
		assert.equal(reviews.rows[2].source, "Example brochure");

		const survivorUpdates = await db.query(
			`select count(*)::int as n from change
			where table_name = 'party_territory_review' and action = 'update'
				and record ->> 'party_territory_id' in ($1, $2)`,
			[survDated, survNull],
		);
		assert.equal(survivorUpdates.rows[0].n, 0);

		const deleted = await db.query(
			`select record ->> 'party_territory_id' as id, merge_of, changed_by_job,
				old_value ->> 'reviewed_by_user_id' as reviewed_by_user_id,
				(old_value ->> 'has_office')::boolean as has_office,
				old_value ->> 'coverage' as coverage,
				old_value ->> 'source' as source
			from change
			where table_name = 'party_territory_review' and action = 'delete'
			order by record ->> 'party_territory_id'`,
		);
		assert.deepEqual(deleted.rows, [
			{
				id: dupDated,
				merge_of: duplicate,
				changed_by_job: "agent",
				reviewed_by_user_id: TEAMMATE,
				has_office: false,
				coverage: "Example: the whole state",
				source: "Example website",
			},
			{
				id: dupNull,
				merge_of: duplicate,
				changed_by_job: "agent",
				reviewed_by_user_id: TEAMMATE,
				has_office: true,
				coverage: null,
				source: "Example call",
			},
		]);

		const merged = await db.query(
			"select id, survivor_id from merged_party where id = $1",
			[duplicate],
		);
		assert.deepEqual(merged.rows, [{ id: duplicate, survivor_id: survivor }]);
	}));

for (const [label, startedOn, dupEvidence, survEvidence] of [
	[
		"null versus populated coverage on null starts",
		null,
		{ hasOffice: true, coverage: null, source: "Example website" },
		{
			hasOffice: true,
			coverage: "Example: metro only",
			source: "Example website",
		},
	],
	[
		"differing has_office on equal dated starts",
		"2025-07-01",
		{
			hasOffice: true,
			coverage: "Example: the whole state",
			source: "Example website",
		},
		{
			hasOffice: false,
			coverage: "Example: the whole state",
			source: "Example website",
		},
	],
	[
		"differing source on equal dated starts",
		"2025-07-01",
		{ hasOffice: true, coverage: null, source: "Example website" },
		{ hasOffice: true, coverage: null, source: "Example call" },
	],
] as const) {
	test(`a merge refuses disagreeing overlapping territory reviews (${label})`, () =>
		rolledBack(async () => {
			const duplicate = id(9867);
			const survivor = id(9868);
			const dupMembership = id(9869);
			const survMembership = id(9870);
			const sqlDate = startedOn === null ? "null" : `'${startedOn}'`;
			const sqlText = (value: string | null) =>
				value === null ? "null" : `'${value}'`;
			await db.query(`
				insert into party (id, kind, name) values
					('${duplicate}', 'company', 'Example Conflict Dup'),
					('${survivor}', 'company', 'Example Conflict Surv');
				insert into party_role (party_id, role) values
					('${duplicate}', 'vendor'),
					('${survivor}', 'vendor');
				insert into party_territory (id, party_id, territory_id, started_on) values
					('${dupMembership}', '${duplicate}', '${STATEWIDE}', ${sqlDate}),
					('${survMembership}', '${survivor}', '${STATEWIDE}', ${sqlDate});
				insert into party_territory_review (party_territory_id, has_office, coverage, source) values
					('${dupMembership}', ${dupEvidence.hasOffice}, ${sqlText(dupEvidence.coverage)}, ${sqlText(dupEvidence.source)}),
					('${survMembership}', ${survEvidence.hasOffice}, ${sqlText(survEvidence.coverage)}, ${sqlText(survEvidence.source)});
				savepoint merge_attempt`);

			await assert.rejects(
				db.query(`select merge_party('${duplicate}', '${survivor}')`),
				{
					code: "23514",
					constraint: "merge_party_territory_reviews",
				},
			);
			await db.query("rollback to savepoint merge_attempt");

			const reviews = await db.query(
				`select party_territory_id, has_office, coverage, source
				from party_territory_review
				where party_territory_id in ($1, $2)
				order by party_territory_id`,
				[dupMembership, survMembership],
			);
			assert.deepEqual(reviews.rows, [
				{
					party_territory_id: dupMembership,
					has_office: dupEvidence.hasOffice,
					coverage: dupEvidence.coverage,
					source: dupEvidence.source,
				},
				{
					party_territory_id: survMembership,
					has_office: survEvidence.hasOffice,
					coverage: survEvidence.coverage,
					source: survEvidence.source,
				},
			]);
			const merged = await db.query(
				"select id from merged_party where id = $1",
				[duplicate],
			);
			assert.deepEqual(merged.rows, []);
		}));
}

test("a merge waits for an in-flight overlapping territory review update before comparing evidence", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9871);
		const survivor = id(9872);
		const dupMembership = id(9873);
		const survMembership = id(9874);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Race Dup'),
				('${survivor}', 'company', 'Example Race Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupMembership}', '${duplicate}', '${STATEWIDE}', '2025-07-01'),
				('${survMembership}', '${survivor}', '${STATEWIDE}', '2025-07-01');
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupMembership}', true, null, 'Example website'),
				('${survMembership}', true, null, 'Example website')`);

		const [reviewer, merger] = [await connect(), await connect()];
		const { pid } = (await merger.query("select pg_backend_pid() as pid"))
			.rows[0];
		await reviewer.query(`begin; ${asUser(TEAMMATE)};
			update party_territory_review set source = 'Example call'
			where party_territory_id = '${dupMembership}'`);
		await merger.query(`begin; ${asJob("agent")}`);
		let settled = false;
		const waiting = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				settled = true;
			});
		const blocked = async () =>
			(await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid]))
				.rows[0].blocked;
		const refused = assert.rejects(waiting, {
			code: "23514",
			constraint: "merge_party_territory_reviews",
		});
		let waited = false;
		while (!settled) {
			if (await blocked()) {
				waited = true;
				break;
			}
		}
		assert.equal(waited, true);
		await reviewer.query("commit");
		await refused;
		await merger.query("rollback");

		const reviews = await db.query(
			`select party_territory_id, source from party_territory_review
			where party_territory_id in ($1, $2) order by party_territory_id`,
			[dupMembership, survMembership],
		);
		assert.deepEqual(reviews.rows, [
			{ party_territory_id: dupMembership, source: "Example call" },
			{ party_territory_id: survMembership, source: "Example website" },
		]);
		const merged = await db.query("select id from merged_party where id = $1", [
			duplicate,
		]);
		assert.deepEqual(merged.rows, []);
	}));

test("a merge waits for an in-flight overlapping territory review insert before comparing evidence", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9875);
		const survivor = id(9876);
		const dupMembership = id(9877);
		const survMembership = id(9878);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Insert Race Dup'),
				('${survivor}', 'company', 'Example Insert Race Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupMembership}', '${duplicate}', '${HOME}', null),
				('${survMembership}', '${survivor}', '${HOME}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupMembership}', true, null, 'Example website')`);

		const [reviewer, merger] = [await connect(), await connect()];
		const { pid } = (await merger.query("select pg_backend_pid() as pid"))
			.rows[0];
		await reviewer.query(`begin; ${asUser(TEAMMATE)};
			insert into party_territory_review (party_territory_id, has_office, coverage, source)
			values ('${survMembership}', true, 'Example: metro only', 'Example website')`);
		await merger.query(`begin; ${asJob("agent")}`);
		let settled = false;
		const waiting = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				settled = true;
			});
		const blocked = async () =>
			(await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid]))
				.rows[0].blocked;
		const refused = assert.rejects(waiting, {
			code: "23514",
			constraint: "merge_party_territory_reviews",
		});
		let waited = false;
		while (!settled) {
			if (await blocked()) {
				waited = true;
				break;
			}
		}
		assert.equal(waited, true);
		await reviewer.query("commit");
		await refused;
		await merger.query("rollback");

		const reviews = await db.query(
			`select party_territory_id, coverage from party_territory_review
			where party_territory_id in ($1, $2) order by party_territory_id`,
			[dupMembership, survMembership],
		);
		assert.deepEqual(reviews.rows, [
			{ party_territory_id: dupMembership, coverage: null },
			{ party_territory_id: survMembership, coverage: "Example: metro only" },
		]);
		const merged = await db.query("select id from merged_party where id = $1", [
			duplicate,
		]);
		assert.deepEqual(merged.rows, []);
	}));

async function waitUntilBlockedBy(
	db: {
		query: (
			sql: string,
			values?: unknown[],
		) => Promise<{ rows: { blocked: boolean }[] }>;
	},
	waiterPid: number,
	blockerPid: number,
	isSettled: () => boolean,
) {
	while (!isSettled()) {
		const { rows } = await db.query(
			"select $2 = any(pg_blocking_pids($1)) as blocked",
			[waiterPid, blockerPid],
		);
		if (rows[0]?.blocked) return true;
	}
	return false;
}

test("a merge does not deadlock when a waiting reviewer inserts a matching survivor review before committing", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9879);
		const survivor = id(9880);
		const dupMembership = id(9881);
		const survMembership = id(9882);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Scenario A Dup'),
				('${survivor}', 'company', 'Example Scenario A Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupMembership}', '${duplicate}', '${HOME}', null),
				('${survMembership}', '${survivor}', '${HOME}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupMembership}', true, null, 'Example website')`);

		const [reviewer, merger] = [await connect(), await connect()];
		const { pid: reviewerPid } = (
			await reviewer.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: mergerPid } = (
			await merger.query("select pg_backend_pid() as pid")
		).rows[0];
		await reviewer.query(`begin; ${asUser(TEAMMATE)};
			update party_territory_review set source = 'Example website'
			where party_territory_id = '${dupMembership}'`);
		await merger.query(`begin; ${asJob("agent")}`);
		let settled = false;
		const merging = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				settled = true;
			});
		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, reviewerPid, () => settled),
			true,
		);

		await reviewer.query(`
			insert into party_territory_review (party_territory_id, has_office, coverage, source)
			values ('${survMembership}', true, null, 'Example website');
			commit`);
		await merging;
		await merger.query("commit");

		const reviews = await db.query(
			`select party_territory_id, source, reviewed_by_user_id
			from party_territory_review
			where party_territory_id in ($1, $2) order by party_territory_id`,
			[dupMembership, survMembership],
		);
		assert.deepEqual(reviews.rows, [
			{
				party_territory_id: survMembership,
				source: "Example website",
				reviewed_by_user_id: TEAMMATE,
			},
		]);
		const deleted = await db.query(
			`select record ->> 'party_territory_id' as id, merge_of
			from change
			where table_name = 'party_territory_review' and action = 'delete'`,
		);
		assert.deepEqual(deleted.rows, [
			{ id: dupMembership, merge_of: duplicate },
		]);
		const merged = await db.query(
			"select id, survivor_id from merged_party where id = $1",
			[duplicate],
		);
		assert.deepEqual(merged.rows, [{ id: duplicate, survivor_id: survivor }]);
	}));

test("a merge avoids deadlock and retries cleanly when another session inserts a disagreeing survivor review after memberships lock", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9883);
		const survivor = id(9884);
		const dupHome = id(9885);
		const survHome = id(9886);
		const dupState = id(9887);
		const survState = id(9888);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Scenario B Dup'),
				('${survivor}', 'company', 'Example Scenario B Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupHome}', '${duplicate}', '${HOME}', null),
				('${survHome}', '${survivor}', '${HOME}', null),
				('${dupState}', '${duplicate}', '${STATEWIDE}', null),
				('${survState}', '${survivor}', '${STATEWIDE}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupHome}', true, null, 'Example website'),
				('${dupState}', true, null, 'Example website')`);

		const [blocker, inserter, merger] = [
			await connect(),
			await connect(),
			await connect(),
		];
		const { pid: blockerPid } = (
			await blocker.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: inserterPid } = (
			await inserter.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: mergerPid } = (
			await merger.query("select pg_backend_pid() as pid")
		).rows[0];

		await blocker.query(`begin; ${asUser(TEAMMATE)};
			update party_territory_review set source = 'Example website'
			where party_territory_id = '${dupHome}'`);
		await merger.query(`begin; ${asJob("agent")}`);
		let mergeSettled = false;
		const merging = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				mergeSettled = true;
			});
		const refused = assert.rejects(merging, {
			code: "23514",
			constraint: "merge_party_territory_reviews",
		});
		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, blockerPid, () => mergeSettled),
			true,
		);

		await inserter.query(`begin; ${asUser(TEAMMATE)}`);
		let insertSettled = false;
		const inserting = inserter
			.query(
				`insert into party_territory_review (party_territory_id, has_office, coverage, source)
				values ('${survState}', true, 'Example: metro only', 'Example website')`,
			)
			.finally(() => {
				insertSettled = true;
			});
		const insertBlockedByMerge = await waitUntilBlockedBy(
			db,
			inserterPid,
			mergerPid,
			() => insertSettled,
		);
		await blocker.query("commit");
		if (insertBlockedByMerge) {
			await Promise.allSettled([merging, inserting]);
			await Promise.allSettled([
				merger.query("rollback"),
				inserter.query("rollback"),
			]);
			assert.equal(insertBlockedByMerge, false);
		}
		await inserting;

		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, inserterPid, () => mergeSettled),
			true,
		);
		await inserter.query("commit");
		await refused;
		await merger.query("rollback");

		const reviews = await db.query(
			`select party_territory_id, coverage from party_territory_review
			where party_territory_id in ($1, $2, $3) order by party_territory_id`,
			[dupHome, dupState, survState],
		);
		assert.deepEqual(reviews.rows, [
			{ party_territory_id: dupHome, coverage: null },
			{ party_territory_id: dupState, coverage: null },
			{ party_territory_id: survState, coverage: "Example: metro only" },
		]);
		const merged = await db.query("select id from merged_party where id = $1", [
			duplicate,
		]);
		assert.deepEqual(merged.rows, []);
	}));

test("a merge retries cleanly when another session inserts a disagreeing duplicate review before membership deletion", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9889);
		const survivor = id(9890);
		const dupHome = id(9891);
		const survHome = id(9892);
		const dupState = id(9893);
		const survState = id(9894);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Dup Insert Dup'),
				('${survivor}', 'company', 'Example Dup Insert Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupHome}', '${duplicate}', '${HOME}', null),
				('${survHome}', '${survivor}', '${HOME}', null),
				('${dupState}', '${duplicate}', '${STATEWIDE}', null),
				('${survState}', '${survivor}', '${STATEWIDE}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupHome}', true, null, 'Example website'),
				('${survState}', true, null, 'Example website')`);

		const [blocker, inserter, merger] = [
			await connect(),
			await connect(),
			await connect(),
		];
		const { pid: blockerPid } = (
			await blocker.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: inserterPid } = (
			await inserter.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: mergerPid } = (
			await merger.query("select pg_backend_pid() as pid")
		).rows[0];

		await blocker.query(`begin; ${asUser(TEAMMATE)};
			update party_territory_review set source = 'Example website'
			where party_territory_id = '${dupHome}'`);
		await merger.query(`begin; ${asJob("agent")}`);
		let mergeSettled = false;
		const merging = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				mergeSettled = true;
			});
		const refused = assert.rejects(merging, {
			code: "23514",
			constraint: "merge_party_territory_reviews",
		});
		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, blockerPid, () => mergeSettled),
			true,
		);

		await inserter.query(`begin; ${asUser(TEAMMATE)}`);
		let insertSettled = false;
		const inserting = inserter
			.query(
				`insert into party_territory_review (party_territory_id, has_office, coverage, source)
				values ('${dupState}', true, null, 'Example call')`,
			)
			.finally(() => {
				insertSettled = true;
			});
		const insertBlockedByMerge = await waitUntilBlockedBy(
			db,
			inserterPid,
			mergerPid,
			() => insertSettled,
		);
		await blocker.query("commit");
		if (insertBlockedByMerge) {
			await Promise.allSettled([merging]);
			await merger.query("rollback");
			await Promise.allSettled([inserting]);
			await inserter.query("rollback");
			assert.equal(insertBlockedByMerge, false);
		}
		await inserting;

		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, inserterPid, () => mergeSettled),
			true,
		);
		await inserter.query("commit");
		await refused;
		await merger.query("rollback");

		const reviews = await db.query(
			`select party_territory_id, source from party_territory_review
			where party_territory_id in ($1, $2, $3) order by party_territory_id`,
			[dupHome, dupState, survState],
		);
		assert.deepEqual(reviews.rows, [
			{ party_territory_id: dupHome, source: "Example website" },
			{ party_territory_id: dupState, source: "Example call" },
			{ party_territory_id: survState, source: "Example website" },
		]);
		const merged = await db.query("select id from merged_party where id = $1", [
			duplicate,
		]);
		assert.deepEqual(merged.rows, []);
	}));

test("a merge waits for an in-flight start-date edit that creates an overlapping disagreeing review", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9895);
		const survivor = id(9896);
		const dupMembership = id(9897);
		const survMembership = id(9898);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Date Edit Dup'),
				('${survivor}', 'company', 'Example Date Edit Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupMembership}', '${duplicate}', '${STATEWIDE}', '2025-07-01'),
				('${survMembership}', '${survivor}', '${STATEWIDE}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupMembership}', true, null, 'Example website'),
				('${survMembership}', true, null, 'Example call')`);

		const [editor, merger] = [await connect(), await connect()];
		const { pid: editorPid } = (
			await editor.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: mergerPid } = (
			await merger.query("select pg_backend_pid() as pid")
		).rows[0];

		await editor.query(`begin; ${asUser(TEAMMATE)};
			update party_territory set started_on = null where id = '${dupMembership}'`);
		await merger.query(`begin; ${asJob("agent")}`);
		let settled = false;
		const merging = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				settled = true;
			});
		const refused = assert.rejects(merging, {
			code: "23514",
			constraint: "merge_party_territory_reviews",
		});
		const waited = await waitUntilBlockedBy(
			db,
			mergerPid,
			editorPid,
			() => settled,
		);
		await editor.query("commit");
		if (waited) await refused;
		else await Promise.allSettled([refused]);
		await merger.query("rollback");
		assert.equal(waited, true);

		const merged = await db.query("select id from merged_party where id = $1", [
			duplicate,
		]);
		assert.deepEqual(merged.rows, []);
	}));

test("a merge blocks a mid-merge start-date edit so a non-overlapping pair cannot become an overlap mid-flight", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		const duplicate = id(9899);
		const survivor = id(9900);
		const dupMembership = id(9901);
		const survMembership = id(9902);
		await db.query(`
			insert into party (id, kind, name) values
				('${duplicate}', 'company', 'Example Mid Date Dup'),
				('${survivor}', 'company', 'Example Mid Date Surv');
			insert into party_role (party_id, role) values
				('${duplicate}', 'vendor'),
				('${survivor}', 'vendor');
			insert into party_territory (id, party_id, territory_id, started_on) values
				('${dupMembership}', '${duplicate}', '${STATEWIDE}', '2025-07-01'),
				('${survMembership}', '${survivor}', '${STATEWIDE}', null);
			insert into party_territory_review (party_territory_id, has_office, coverage, source) values
				('${dupMembership}', true, null, 'Example website'),
				('${survMembership}', true, null, 'Example call')`);

		const [pauser, editor, merger] = [
			await connect("none"),
			await connect(),
			await connect(),
		];
		const { pid: pauserPid } = (
			await pauser.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: editorPid } = (
			await editor.query("select pg_backend_pid() as pid")
		).rows[0];
		const { pid: mergerPid } = (
			await merger.query("select pg_backend_pid() as pid")
		).rows[0];

		await pauser.query(
			"begin; lock table party_territory_review in share mode",
		);
		await merger.query(`begin; ${asJob("agent")}`);
		let mergeSettled = false;
		const merging = merger
			.query(`select merge_party('${duplicate}', '${survivor}')`)
			.finally(() => {
				mergeSettled = true;
			});
		assert.equal(
			await waitUntilBlockedBy(db, mergerPid, pauserPid, () => mergeSettled),
			true,
		);

		await editor.query(`begin; ${asUser(TEAMMATE)}`);
		let editSettled = false;
		const editing = editor
			.query(
				`update party_territory set started_on = null where id = '${dupMembership}'`,
			)
			.finally(() => {
				editSettled = true;
			});
		const editorBlocked = await waitUntilBlockedBy(
			db,
			editorPid,
			mergerPid,
			() => editSettled,
		);
		if (!editorBlocked) {
			await editing;
			await editor.query("commit");
		}
		const editRefused = editorBlocked
			? assert.rejects(editing, {
					code: "23505",
					constraint: "party_territory_party_id_territory_id_started_on_key",
				})
			: Promise.resolve();

		await pauser.query("rollback");
		await merging;
		await merger.query("commit");
		await editRefused;
		if (editorBlocked) await editor.query("rollback");
		assert.equal(editorBlocked, true);

		const memberships = await db.query(
			`select id, party_id, started_on::text from party_territory
			where id in ($1, $2) order by id`,
			[dupMembership, survMembership],
		);
		assert.deepEqual(memberships.rows, [
			{ id: dupMembership, party_id: survivor, started_on: "2025-07-01" },
			{ id: survMembership, party_id: survivor, started_on: null },
		]);
		const reviews = await db.query(
			`select party_territory_id, source from party_territory_review
			where party_territory_id in ($1, $2) order by party_territory_id`,
			[dupMembership, survMembership],
		);
		assert.deepEqual(reviews.rows, [
			{ party_territory_id: dupMembership, source: "Example website" },
			{ party_territory_id: survMembership, source: "Example call" },
		]);
	}));

test("another user confirming a review's unchanged evidence becomes its reviewer, and history keeps the earlier one", () =>
	rolledBack(async () => {
		await db.query(`${newMembershipReview()}; ${REVIEWED_BY_OLD_SYSTEM}; ${asUser(TEAMMATE)};
			update party_territory_review set has_office = has_office, coverage = coverage, source = source`);
		const review = await db.query(
			"select reviewed_by_user_id, reviewed_by_job, reviewed_at = now() as now from party_territory_review",
		);
		assert.deepEqual(review.rows, [
			{ reviewed_by_user_id: TEAMMATE, reviewed_by_job: null, now: true },
		]);
		const history = await db.query(
			`select changed_by_user_id, old_value ->> 'reviewed_by_job' as was from change
			where table_name = 'party_territory_review' and action = 'update'`,
		);
		assert.deepEqual(history.rows, [
			{ changed_by_user_id: TEAMMATE, was: "old_system" },
		]);
	}));

test("only the engine and the owner run a merge", async () => {
	const { rows } = await db.query(
		`select has_function_privilege('public', 'merge_party(uuid, uuid)', 'execute') as anyone,
			has_function_privilege('engine', 'merge_party(uuid, uuid)', 'execute') as engine`,
	);
	assert.deepEqual(rows, [{ anyone: false, engine: true }]);
});

// A merge either settles these keys or the constraint refuses it.
const MERGE_KEYS = [
	"activity_about_activity_id_deal_id_party_id_property_id_key",
	"activity_about_activity_party_key",
	"app_user_id_is_account_partner_key",
	"app_user_pkey",
	"building_ownership_property_id_party_id_kind_started_on_key",
	"connector_ask_one_open",
	"deal_party_pkey",
	"deal_service_offer_name_pkey",
	"deal_town_history_agent_pkey",
	"do_not_contact_pkey",
	"doc_child_job_id_owner_user_id_conversation_id_parent_turn__key",
	"introduction_dismissal_pkey",
	"lead_contact_draft_party_id_key",
	"lead_document_document_id_lead_id_kind_version_key",
	"lead_email_attention_pkey",
	"lead_email_source_activity_id_party_id_key",
	"lead_stage_move_party_id_from_stage_to_stage_activity_id_key",
	"marketing_attribution_pkey",
	"metric_sync_source_run_on_owner_party_id_key",
	"name_permission_one_live",
	"national_account_pkey",
	"next_step_id_party_id",
	"next_step_one_open_per_owner",
	"party_company_person_id_company_id_started_on_key",
	"party_document_pkey",
	"party_email_address_party_id_key",
	"party_email_one_primary",
	"party_link_can_introduce_once",
	"party_phone_number_extension_party_id_key",
	"party_phone_one_primary",
	"party_role_pkey",
	"party_specialty_pkey",
	"party_territory_party_id_territory_id_started_on_key",
	"proposal_source_payload_once",
	"referral_outcome_one_reply",
];

test("every unique key that holds a party is one a merge handles", async () => {
	const { rows } = await db.query(
		`select array_agg(distinct i.indexrelid::regclass::text) as keys
		from pg_constraint c
		join pg_attribute target on target.attrelid = c.confrelid and target.attname = 'id'
		join pg_index i on i.indrelid = c.conrelid and i.indisunique
			and c.conkey[array_position(c.confkey, target.attnum)] = any (i.indkey)
		where c.contype = 'f' and c.confrelid = 'party'::regclass`,
	);
	assert.deepEqual(rows[0].keys.sort(), MERGE_KEYS.toSorted());
});

for (const role of ["vendor", "lead"]) {
	test(`merging ${role} duplicates keeps the Doc skill chat and its Update`, () =>
		rolledBack(async () => {
			const duplicate = id(9850);
			const survivor = id(9851);
			const conversation = id(9852);
			const turn = id(9853);
			const skill = `${role}_outreach`;
			await db.query(`${asUser(USER)};
				insert into party (id, kind, name, how_found) values
					('${duplicate}', 'company', 'Example Duplicate', 'referral'),
					('${survivor}', 'company', 'Example Survivor', 'referral');
				insert into party_role (party_id, role, stage) values
					('${duplicate}', '${role}', ${role === "lead" ? "'new'" : "null"}),
					('${survivor}', '${role}', ${role === "lead" ? "'new'" : "null"});
				insert into doc_conversation (id, owner_user_id) values ('${conversation}', '${USER}');
				insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
					values ('${turn}', '${conversation}', '${USER}', 1, '${turn}', 'example', 'Example question', 'answered',
						'{"kind":"clarification","text":"Example clarification"}');
				insert into doc_skill_session (conversation_id, owner_user_id, skill, ${role}_id)
					values ('${conversation}', '${USER}', '${skill}', '${duplicate}');
				insert into home_update (user_id, ${role}_id, doc_conversation_id, doc_turn_id, event_key, kind, what)
					values ('${USER}', '${duplicate}', '${conversation}', '${turn}', '${turn}', 'doc_skill_question', 'Doc has a question');
				savepoint skill_collision;
				insert into doc_conversation (id, owner_user_id) values ('${id(9854)}', '${USER}');
				insert into doc_skill_session (conversation_id, owner_user_id, skill, ${role}_id)
					values ('${id(9854)}', '${USER}', '${skill}', '${survivor}');`);
			const merge = `select merge_party('${duplicate}', '${survivor}')`;
			await assert.rejects(db.query(merge), {
				code: "23505",
				constraint: "doc_skill_session_exact",
			});
			await db.query("rollback to skill_collision");
			await db.query(merge);
			await db.query("set constraints all immediate");
			const { rows } = await db.query(
				`select s.conversation_id, s.${role}_id as party_id, u.doc_turn_id
				from doc_skill_session s join home_update u on u.doc_conversation_id = s.conversation_id
					and u.${role}_id = s.${role}_id where s.conversation_id = $1`,
				[conversation],
			);
			assert.deepEqual(rows, [
				{
					conversation_id: conversation,
					party_id: survivor,
					doc_turn_id: turn,
				},
			]);
		}));
}

test("a party merge cannot discard one of two conflicting open steps", async () =>
	rolledBack(async () => {
		await db.query(`${asUser(TEAMMATE)};
			insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'Example Duplicate');
			insert into next_step (what, party_id) values ('First example', '${DUPLICATE}'), ('Second example', '${AGENT}');
			savepoint merge_attempt`);
		await assert.rejects(
			db.query(`select merge_party('${DUPLICATE}', '${AGENT}')`),
			{ code: "23505" },
		);
		await db.query("rollback to merge_attempt");
		const { rows } = await db.query(`select party_id from next_step
			where party_id in ('${DUPLICATE}', '${AGENT}') and status = 'open' and owner_party_id = '${TEAMMATE}'`);
		assert.deepEqual(
			new Set(rows.map((row) => row.party_id)),
			new Set([DUPLICATE, AGENT]),
		);
	}));

const BRAND = id(700);

const NEXT_BRAND = id(701);

const CLIENT_PROFILE = `
insert into role (slug, label) values ('national_account', 'National account');
insert into client_type values ('franchise', 'Franchise'), ('independent', 'Independent');
insert into client (party_id, status, client_type) values ('${CLIENT}', 'engaged', 'franchise');
insert into party (id, kind, name) values
	('${BRAND}', 'company', 'Example Brand'), ('${NEXT_BRAND}', 'company', 'Example Next Brand');
insert into party_role (party_id, role) values ('${BRAND}', 'national_account');
insert into national_account (party_id) values ('${BRAND}');
insert into client_brand (id, location_id, brand_id, started_on, ended_on)
values ('${id(702)}', '${CLIENT}', '${BRAND}', '2020-01-01', '2026-01-01');
insert into national_account_owner (id, account_id, owner_id, started_on, ended_on)
values ('${id(703)}', '${BRAND}', '${TEAMMATE}', '2020-01-01', '2026-01-01');
`;

test("clients derive active and past status from deals, keeping the manual status", async () => {
	await rolledBack(async () => {
		await db.query(CLIENT_PROFILE);
		await db.query(`update party set how_found = 'referral' where id = '${NEXT_BRAND}';
		insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'client');
		insert into client (party_id, status) values ('${NEXT_BRAND}', 'engaged')`);
		await db.query(`insert into deal (id, name, owner_user_id) values ('${id(710)}', 'Example new work', '${USER}');
		insert into deal_party (deal_id, party_id, role) values ('${id(710)}', '${NEXT_BRAND}', 'client');`);
		const status = async () =>
			(
				await db.query(
					`select status from client_status where party_id = '${NEXT_BRAND}'`,
				)
			).rows[0].status;
		assert.equal(await status(), "active_deal");
		await db.query(`insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal_phase_change values ('${id(710)}', '2026-04-01', 'closed', null)`);
		assert.equal(await status(), "past_client");
		await db.query(`insert into deal_phase_change values ('${id(710)}', '2026-05-01', 'dead', 'Example');
		update client set status = 'paused', client_type = 'independent' where party_id = '${NEXT_BRAND}'`);
		assert.equal(await status(), "paused");
		await db.query(
			`insert into deal_phase_change values ('${id(710)}', '2026-06-01', 'legal', null)`,
		);
		assert.equal(await status(), "active_deal");
		await db.query(
			`delete from deal_party where deal_id = '${id(710)}' and role = 'client'`,
		);
		assert.equal(await status(), "paused");
	});
});

test("client status ignores parked and lost deals and counts a deal the imported board closed", async () => {
	await rolledBack(async () => {
		const clients = {
			parkedOnly: id(9200),
			parkedAndOpen: id(9201),
			invoicedPhase: id(9202),
			importedWon: id(9203),
			lostOnly: id(9204),
		};
		const deal = (n: number) => id(9210 + n);
		const ids = Object.values(clients);
		await db.query(`${asUser(USER)};
		insert into phase values ('closed', 'Closed'), ('invoiced', 'Invoiced');
		insert into party (id, kind, name, how_found)
		select client, 'company', 'Example Status Clinic ' || n, 'referral' from (values ${ids
			.map((client, n) => `('${client}'::uuid, ${n})`)
			.join(", ")}) as c (client, n);
		insert into party_role (party_id, role) values ${ids.map((client) => `('${client}', 'client')`).join(", ")};
		insert into client (party_id, status) values ${ids.map((client) => `('${client}', 'engaged')`).join(", ")};
		update client set status = 'roster' where party_id = '${clients.parkedOnly}';
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${deal(0)}', 'Example Parked Deal', '${USER}', 'other'),
			('${deal(1)}', 'Example Second Parked Deal', '${USER}', 'client_paused'),
			('${deal(2)}', 'Example Working Deal', '${USER}', null),
			('${deal(3)}', 'Example Invoiced Deal', '${USER}', null),
			('${deal(4)}', 'Example Imported Won Deal', '${USER}', null),
			('${deal(5)}', 'Example Parked Beside Won Deal', '${USER}', 'other'),
			('${deal(6)}', 'Example Lost Deal', '${USER}', null);
		insert into deal_party (deal_id, party_id, role) values
			('${deal(0)}', '${clients.parkedOnly}', 'client'),
			('${deal(1)}', '${clients.parkedAndOpen}', 'client'),
			('${deal(2)}', '${clients.parkedAndOpen}', 'client'),
			('${deal(3)}', '${clients.invoicedPhase}', 'client'),
			('${deal(4)}', '${clients.importedWon}', 'client'),
			('${deal(5)}', '${clients.importedWon}', 'client'),
			('${deal(6)}', '${clients.lostOnly}', 'client');
		insert into deal_phase_change values
			('${deal(0)}', '2026-03-01', 'negotiation', null),
			('${deal(1)}', '2026-03-01', 'negotiation', null),
			('${deal(2)}', '2026-03-01', 'legal', null),
			('${deal(3)}', '2026-03-01', 'invoiced', null),
			('${deal(5)}', '2026-03-01', 'legal', null),
			('${deal(6)}', '2026-03-01', 'dead', 'Example fell through');
		set local role none;
		${asJob("old_system")};
		insert into deal_phase_change values ('${deal(4)}', '2026-03-02', 'legal', null);
		insert into imported_deal_board (deal_id, phase, outcome, closed_on, phase_at)
		values ('${deal(4)}', 'invoiced', 'won', '2026-03-01', '2026-03-02');
		set local role engine`);
		const { rows } = await db.query(
			"select party_id, status from client_status where party_id = any($1) order by party_id",
			[ids],
		);
		assert.deepEqual(rows, [
			{ party_id: clients.parkedOnly, status: "roster" },
			{ party_id: clients.parkedAndOpen, status: "active_deal" },
			{ party_id: clients.invoicedPhase, status: "past_client" },
			{ party_id: clients.importedWon, status: "past_client" },
			{ party_id: clients.lostOnly, status: "engaged" },
		]);
	});
});

test("a rebrand and a new account owner keep the previous dated membership", async () => {
	await rolledBack(async () => {
		await db.query(CLIENT_PROFILE);
		await db.query(`insert into client_brand (location_id, brand_id, started_on)
		values ('${CLIENT}', '${NEXT_BRAND}', '2026-01-01');
		insert into national_account_owner (account_id, owner_id, started_on)
		values ('${BRAND}', '${USER}', '2026-01-01');
		update client_brand set started_on = '2026-02-01', ended_on = '2027-01-01' where brand_id = '${NEXT_BRAND}';
		update national_account_owner set started_on = '2026-02-01', ended_on = '2027-01-01' where owner_id = '${USER}';
		update client_type set label = 'Example franchise' where slug = 'franchise'`);
		for (const [date, national] of [
			["2025-12-31", true],
			["2026-01-01", false],
		] as const) {
			const { rows } = await db.query(
				`select exists (select from client_brand b join national_account n
			on n.party_id = b.brand_id where b.location_id = '${CLIENT}'
			and daterange(b.started_on, b.ended_on) @> $1::date) as national`,
				[date],
			);
			assert.equal(rows[0].national, national);
		}
		assert.deepEqual(
			(
				await db.query(
					`select owner_id from national_account_owner order by started_on`,
				)
			).rows,
			[{ owner_id: TEAMMATE }, { owner_id: USER }],
		);
	});
});

const RESEARCH = id(711);

const newResearch = (fields: Record<string, string | number | null> = {}) =>
	insert("client_research", {
		id: RESEARCH,
		party_id: CLIENT,
		kind: "research_note",
		source: "https://example.test/source",
		found: "true",
		observed_at: "2025-01-01",
		...fields,
	});

const CLIENT_REFUSALS: Case[] = [
	[`update client set status = 'active_deal'`, "client_status_check"],
	[`update client set status = 'past_client'`, "client_status_check"],
	[`update client set client_type = 'unknown'`, "client_client_type_fkey"],
	[
		`insert into client (party_id) values ('${AGENT}')`,
		"client_party_id_role_fkey",
	],
	[
		`insert into client (party_id, role) values ('${AGENT}', 'listing_agent')`,
		"client_role_check",
	],
	[
		`insert into client_vertical (party_id, vertical) values ('${CLIENT}', ' ')`,
		"client_vertical_vertical_check",
	],
	[
		`insert into client_vertical (party_id, vertical) values ('${CLIENT}', ' Example')`,
		"client_vertical_vertical_check",
	],
	[
		`insert into client_vertical (party_id, vertical) values ('${CLIENT}', 'Example unlisted type')`,
		"client_vertical_listed_type",
	],
	[
		`insert into client_vertical (party_id, vertical, subtype) values ('${CLIENT}', 'Dental', ' ')`,
		"client_vertical_subtype_check",
	],
	[
		`insert into client_vertical (party_id, vertical) values ('${CLIENT}', 'Dental'), ('${CLIENT}', 'Optometry')`,
		"client_vertical_pkey",
	],
	[
		`insert into client_vertical (party_id, vertical) values ('${AGENT}', 'Dental')`,
		"client_vertical_party_id_role_fkey",
	],
	[
		`insert into client_vertical (party_id, role, vertical) values ('${AGENT}', 'listing_agent', 'Dental')`,
		"client_vertical_role_check",
	],
	[newResearch({ party_id: AGENT }), "client_research_party_id_role_fkey"],
	[
		newResearch({ party_id: AGENT, role: "listing_agent" }),
		"client_research_role_check",
	],
	[newResearch({ kind: " " }), "client_research_kind_check"],
	[newResearch({ source: " " }), "client_research_source_check"],
	[
		newResearch({ observed_at: "infinity" }),
		"client_research_observed_at_check",
	],
	[newResearch({ expires_on: "infinity" }), "client_research_expires_on_check"],
	[
		`insert into client_research_fact values ('${RESEARCH}', 'finding', 'true')`,
		"client_research_fact_research_id_fkey",
	],
	[
		`${newResearch()}; insert into client_research_fact values ('${RESEARCH}', ' ', 'true')`,
		"client_research_fact_field_check",
	],
	[
		`${newResearch()}; insert into client_research_fact values ('${RESEARCH}', 'found', 'true')`,
		"client_research_fact_field_check",
	],
	[
		`${newResearch()}; insert into client_research_fact values ('${RESEARCH}', 'finding', 'true'), ('${RESEARCH}', 'finding', 'false')`,
		"client_research_fact_pkey",
	],
	[
		`insert into party_role (party_id, role) values ('${USER}', 'national_account');
	insert into national_account (party_id) values ('${USER}')`,
		"national_account_party_id_kind_fkey",
	],
	[
		`insert into national_account (party_id) values ('${NEXT_BRAND}')`,
		"national_account_party_id_role_fkey",
	],
	[
		`insert into national_account (party_id, role) values ('${CLIENT}', 'client')`,
		"national_account_role_check",
	],
	[
		`insert into client_brand (location_id, brand_id, started_on) values ('${CLIENT}', '${CLIENT}', '2026-01-01')`,
		"client_brand_different_parties",
	],
	[
		`insert into client_brand (location_id, brand_id, started_on) values ('${CLIENT}', '${AGENT}', '2026-01-01')`,
		"client_brand_brand_id_brand_kind_fkey",
	],
	[
		`insert into client_brand (location_id, brand_id, started_on) values ('${NEXT_BRAND}', '${BRAND}', '2026-01-01')`,
		"client_brand_location_id_fkey",
	],
	[
		`insert into client_brand (location_id, brand_id, started_on) values ('${USER}', '${BRAND}', '2026-01-01')`,
		"client_brand_location_id_fkey",
	],
	[`update client_brand set ended_on = '2020-01-01'`, "client_brand_check"],
	[
		`update national_account_owner set ended_on = '2020-01-01'`,
		"national_account_owner_check",
	],
	[
		`insert into national_account_owner (account_id, owner_id, started_on) values ('${BRAND}', '${CLIENT}', '2026-01-01')`,
		"national_account_owner_owner_id_owner_is_partner_fkey",
	],
	[
		`insert into national_account_owner (account_id, owner_id, started_on) values ('${NEXT_BRAND}', '${USER}', '2026-01-01')`,
		"national_account_owner_account_id_fkey",
	],
	...(["client_brand", "national_account_owner"] as const).flatMap(
		(table): Case[] => {
			const columns =
				table === "client_brand"
					? "location_id, brand_id"
					: "account_id, owner_id";
			const values =
				table === "client_brand"
					? `'${CLIENT}', '${NEXT_BRAND}'`
					: `'${BRAND}', '${USER}'`;
			return [
				[
					`insert into ${table} (${columns}, started_on) values (${values}, '2025-01-01')`,
					`${table}_${table === "client_brand" ? "location_id" : "account_id"}_daterange_excl`,
				],
				[
					`insert into ${table} (${columns}, started_on) values (${values}, '2026-01-01'); update ${table} set ended_on = '2027-01-01' where started_on = '2020-01-01'`,
					`${table}_${table === "client_brand" ? "location_id" : "account_id"}_daterange_excl`,
				],
			];
		},
	),
];

for (const [sql, refusal] of CLIENT_REFUSALS) {
	test(`client rule refuses ${sql}`, async () => {
		await rolledBack(async () => {
			await db.query(CLIENT_PROFILE);
			await assert.rejects(db.query(sql), expected(refusal));
		});
	});
}

test("a merge carries a client and its brand, and refuses conflicting profiles", async () => {
	await rolledBack(async () => {
		await db.query(CLIENT_PROFILE);
		await db.query(`select merge_party('${BRAND}', '${NEXT_BRAND}')`);
		assert.equal(
			(await db.query(`select brand_id from client_brand`)).rows[0].brand_id,
			NEXT_BRAND,
		);
		assert.equal(
			(await db.query(`select account_id from national_account_owner`)).rows[0]
				.account_id,
			NEXT_BRAND,
		);
		await db.query(`update party set how_found = 'referral' where id = '${NEXT_BRAND}';
		insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'client');
		insert into client (party_id) values ('${NEXT_BRAND}')`);
		await assert.rejects(
			db.query(`select merge_party('${CLIENT}', '${NEXT_BRAND}')`),
			expected("merge_party_client_profiles"),
		);
	});
});

test("a merge carries client research and fills a missing subtype on a shared practice type", async () => {
	await rolledBack(async () => {
		await db.query(`${CLIENT_PROFILE}
			update party set how_found = 'referral' where id = '${NEXT_BRAND}';
			insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'client');
			insert into client_vertical (party_id, vertical, subtype) values
				('${CLIENT}', 'Dental', 'Example subtype'), ('${NEXT_BRAND}', 'Dental', null);
			${newResearch()};
			insert into client_research_fact values ('${RESEARCH}', 'finding', 'true');
			select merge_party('${CLIENT}', '${NEXT_BRAND}')`);
		assert.deepEqual(
			(
				await db.query(
					"select party_id, vertical, subtype from client_vertical",
				)
			).rows,
			[
				{
					party_id: NEXT_BRAND,
					vertical: "Dental",
					subtype: "Example subtype",
				},
			],
		);
		assert.deepEqual(
			(
				await db.query(`select r.party_id, f.value from client_research r
			join client_research_fact f on f.research_id = r.id`)
			).rows,
			[{ party_id: NEXT_BRAND, value: true }],
		);
	});
});

test("a merge refuses different client practice types by name", async () => {
	await rolledBack(async () => {
		await db.query(`${CLIENT_PROFILE}
			update party set how_found = 'referral' where id = '${NEXT_BRAND}';
			insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'client');
			insert into client_vertical (party_id, vertical) values
				('${CLIENT}', 'Dental'), ('${NEXT_BRAND}', 'Optometry')`);
		await assert.rejects(
			db.query(`select merge_party('${CLIENT}', '${NEXT_BRAND}')`),
			{ code: "23514", constraint: "merge_party_client_verticals" },
		);
	});
});

test("a merge refuses different subtypes of the same practice type", async () => {
	await rolledBack(async () => {
		await db.query(`${CLIENT_PROFILE}
			update party set how_found = 'referral' where id = '${NEXT_BRAND}';
			insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'client');
			insert into client_vertical (party_id, vertical, subtype) values
				('${CLIENT}', 'Dental', 'First subtype'),
				('${NEXT_BRAND}', 'Dental', 'Second subtype')`);
		await assert.rejects(
			db.query(`select merge_party('${CLIENT}', '${NEXT_BRAND}')`),
			expected("merge_party_client_verticals"),
		);
	});
});

test("a merge refuses two national account profiles", async () => {
	await rolledBack(async () => {
		await db.query(CLIENT_PROFILE);
		await db.query(`insert into party_role (party_id, role) values ('${NEXT_BRAND}', 'national_account');
		insert into national_account (party_id) values ('${NEXT_BRAND}')`);
		await assert.rejects(
			db.query(`select merge_party('${BRAND}', '${NEXT_BRAND}')`),
			expected("merge_party_client_profiles"),
		);
	});
});

for (const table of ["client_brand", "national_account_owner"]) {
	test(`${table} serializes concurrent overlapping saves`, () =>
		withIsolatedNextDatabase(async ({ db, connect }) => {
			const [first, second] = [await connect(), await connect()];
			try {
				await first.query(`begin; ${CLIENT_PROFILE}`);
				await first.query("commit; begin");
				const columns =
					table === "client_brand"
						? "location_id, brand_id"
						: "account_id, owner_id";
				const values =
					table === "client_brand"
						? `'${CLIENT}', '${NEXT_BRAND}'`
						: `'${BRAND}', '${USER}'`;
				const save = `insert into ${table} (${columns}, started_on) values (${values}, '2026-01-01')`;
				await first.query(save);
				await second.query("begin isolation level repeatable read");
				const { pid } = (await second.query("select pg_backend_pid() as pid"))
					.rows[0];
				let settled = false;
				const refusal = assert.rejects(
					second.query(save).finally(() => {
						settled = true;
					}),
					{ code: "23P01" },
				);
				while (
					!settled &&
					!(
						await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [
							pid,
						])
					).rows[0].blocked
				);
				await first.query("commit");
				await refusal;
			} finally {
				await first.query("rollback");
				await second.query("rollback");
			}
		}));
}

test("a merge moves lone profiles onto bare roles even after foreign keys are recreated", async () => {
	const owner = await connect("none");
	try {
		await owner.query(`begin; ${CLIENT_PROFILE}
		set constraints all immediate;
		alter table party_role drop constraint party_role_party_id_fkey;
		alter table party_role add foreign key (party_id) references party;
		set constraints all deferred;
		update party set how_found = 'referral' where id = '${BROKERAGES[0]}';
		insert into party_role (party_id, role) values ('${BROKERAGES[0]}', 'client');
		select merge_party('${BRAND}', '${NEXT_BRAND}');
		insert into party_role (party_id, role) values ('${BROKERAGES[1]}', 'national_account');
		select merge_party('${NEXT_BRAND}', '${BROKERAGES[1]}');
		select merge_party('${CLIENT}', '${BROKERAGES[0]}');
		set constraints all immediate`);
		assert.deepEqual(
			(await owner.query("select location_id, brand_id from client_brand"))
				.rows,
			[{ location_id: BROKERAGES[0], brand_id: BROKERAGES[1] }],
		);
		assert.equal(
			(await owner.query("select account_id from national_account_owner"))
				.rows[0].account_id,
			BROKERAGES[1],
		);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("outreach respects an indefinite stop and a pause through its end date", () =>
	rolledBack(async () => {
		await db.query(`insert into do_not_contact (party_id, reason, until_date) values ('${CLIENT}', 'Example pause', current_date);
   update do_not_contact set until_date = current_date - 1 where party_id = '${AGENT}'`);
		assert.deepEqual(
			(await db.query("select party_id from active_do_not_contact")).rows,
			[{ party_id: CLIENT }],
		);
		await db.query(
			`update do_not_contact set until_date = null where party_id = '${AGENT}'`,
		);
		assert.equal(
			(await db.query("select count(*) from active_do_not_contact")).rows[0]
				.count,
			"2",
		);
	}));

for (const [left, right] of [
	[true, false],
	[false, true],
]) {
	test(`a vendor merge keeps a target from either side: ${left}, ${right}`, () =>
		rolledBack(async () => {
			await db.query(`insert into party (id, kind, name) values ('${id(980)}', 'company', 'Example vendor');
    insert into party_role (party_id, role, is_target) values ('${id(980)}', 'vendor', ${left});
    update party_role set is_target = ${right} where party_id = '${VENDOR}' and role = 'vendor';
    select merge_party('${id(980)}', '${VENDOR}')`);
			assert.equal(
				(
					await db.query(
						"select is_target from party_role where party_id = $1 and role = 'vendor'",
						[VENDOR],
					)
				).rows[0].is_target,
				true,
			);
		}));
}

for (const [first, second, expected] of [
	["null", "current_date", null],
	["current_date", "null", null],
	["current_date", "current_date + 1", 1],
	["current_date + 1", "current_date", 1],
] as const) {
	test(`a merge keeps the longest stop: ${first}, ${second}`, () =>
		rolledBack(async () => {
			await db.query(`insert into party (id, kind, name) values ('${id(980)}', 'company', 'Example one'), ('${id(981)}', 'company', 'Example two');
    insert into do_not_contact (party_id, reason, until_date) values ('${id(980)}', 'Example one', ${first}), ('${id(981)}', 'Example two', ${second});
    select merge_party('${id(980)}', '${id(981)}')`);
			assert.deepEqual(
				(
					await db.query(
						"select reason, until_date - current_date as days from do_not_contact where party_id = $1",
						[id(981)],
					)
				).rows,
				[
					{
						reason:
							(expected === null && first === "null") ||
							first === "current_date + 1"
								? "Example one"
								: "Example two",
						days: expected,
					},
				],
			);
		}));
}

test("only the owner erases a removed record's values, keeping who and when and recording the erase", async () => {
	const owner = await connect("none");
	try {
		await owner.query(`begin; ${asUser(TEAMMATE)}`);
		await owner.query(`insert into activity (id, kind, happened_at, summary) values ('${id(982)}', 'note', now(), 'Example private note');
   update activity set summary = 'Example corrected note' where id = '${id(982)}';
   delete from activity where id = '${id(982)}'`);
		await owner.query(`insert into activity (id, kind, happened_at) values ('${id(983)}', 'email', now());
			insert into activity_about (activity_id, party_id) values ('${id(983)}', '${CLIENT}');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${id(983)}', '<erase@example.com>', 'erase@example.com', 'Example subject', 'Example private body');
			delete from email where activity_id = '${id(983)}';
			select erase_change((select max(id) from change where table_name = 'email' and action = 'delete' and record = jsonb_build_object('activity_id', '${id(983)}')), array['subject', 'body'])`);
		assert.equal(
			(
				await owner.query(
					"select count(*) from change where table_name = 'email' and record = $1 and (old_value ?| array['subject','body'] or new_value ?| array['subject','body'])",
					[{ activity_id: id(983) }],
				)
			).rows[0].count,
			"0",
		);
		const before = (
			await owner.query(
				"select id, table_name, record, action, changed_by_user_id, changed_at, merge_of from change where record = $1 order by id",
				[{ id: id(982) }],
			)
		).rows;
		const removed = before.at(-1);
		assert.ok(removed);
		await owner.query("savepoint invalid_erase");
		await assert.rejects(
			owner.query("select erase_change($1, array['summary'])", [before[0].id]),
			{ code: "P0002" },
		);
		await owner.query("rollback to invalid_erase");
		for (const fields of [[], ["happened_at"], ["id"], ["missing"], [null]]) {
			await assert.rejects(
				owner.query("select erase_change($1, $2)", [removed.id, fields]),
				{ code: "23514", constraint: "erase_only_text_fields" },
			);
			await owner.query("rollback to invalid_erase");
		}

		await owner.query(asUser(USER));
		await owner.query("select erase_change($1, array['summary'])", [
			removed.id,
		]);
		const after = (
			await owner.query(
				"select id, table_name, record, action, changed_by_user_id, changed_at, merge_of, old_value, new_value from change where record = $1 order by id",
				[{ id: id(982) }],
			)
		).rows;
		assert.deepEqual(
			after.slice(0, -1).map(({ old_value, new_value, ...metadata }) => {
				assert.equal(old_value?.summary, undefined);
				assert.equal(new_value?.summary, undefined);
				return metadata;
			}),
			before,
		);
		assert.equal(after.at(-1).action, "erase");
		assert.deepEqual(after.at(-1).new_value, { fields: ["summary"] });
		assert.equal(after[0].new_value.kind, "note");
		assert.ok(after[0].new_value.happened_at);
		assert.equal(after.at(-1).changed_by_user_id, USER);
		assert.ok(after.at(-1).changed_at);
		await owner.query("select erase_change($1, array['summary'])", [
			removed.id,
		]);
		assert.equal(
			(
				await owner.query("select count(*) from change where record = $1", [
					{ id: id(982) },
				])
			).rows[0].count,
			"4",
		);
		assert.equal(
			(
				await owner.query(
					"select new_value->>'summary' as summary from change where table_name = 'activity' and record = $1 and action = 'insert'",
					[{ id: NOTE }],
				)
			).rows[0].summary,
			"Example prefers mornings",
		);
		await owner.query(
			`insert into activity (id, kind, happened_at, summary) values ('${id(982)}', 'note', now(), 'Example recreated note')`,
		);
		await assert.rejects(
			owner.query("select erase_change($1, array['summary'])", [removed.id]),
			{
				code: "23514",
				constraint: "erase_only_removed",
			},
		);
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
});

test("the client status migration replaces the raw phase view, keeps its grants and replays", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	const view = async () => {
		await legacy.db.query("set search_path = pg_catalog");
		const catalog = (await readOntologyCatalog(legacy.db)).filter(
			({ object }) => object === "next.client_status",
		);
		const { rows } =
			await legacy.db.query(`select pg_get_viewdef(oid) as definition, relacl::text as acl
			from pg_class where oid = 'next.client_status'::regclass`);
		return { catalog, rows };
	};
	const fresh = await view();
	await legacy.db.query(RAW_PHASE_CLIENT_STATUS);
	assert.notDeepEqual((await view()).rows, fresh.rows);
	const migration = await readSchema("fix-client-status-view.sql");
	for (const run of [1, 2]) {
		await legacy.db.query(migration);
		assert.deepEqual(await view(), fresh, `migration run ${run}`);
	}
});

for (const [snapshot, id] of [
	["everything_about_deal", DEAL],
	["everything_about_party", CLIENT],
] as const) {
	test(`${snapshot} cannot run as the partner reader`, () =>
		rolledBack(async () => {
			await db.query("set local role engine_reader");
			await assert.rejects(db.query(`select next.${snapshot}($1)`, [id]), {
				code: "42501",
				message: `permission denied for function ${snapshot}`,
			});
		}));
}

test("a merge waits for one that moves rows onto its duplicate, then moves them on", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		await db.query(
			`insert into party (id, kind, name) values ('${DUPLICATE}', 'person', 'A. Example')`,
		);
		const [first, second] = [await connect(), await connect()];
		const { pid } = (await second.query("select pg_backend_pid() as pid"))
			.rows[0];
		await first.query("begin");
		await first.query(`select merge_party('${DOCTOR}', '${DUPLICATE}')`);
		let settled = false;
		const waiting = second
			.query(`select merge_party('${DUPLICATE}', '${AGENT}')`)
			.finally(() => {
				settled = true;
			});
		const blocked = async () =>
			(await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid]))
				.rows[0].blocked;
		while (!settled && !(await blocked()));
		await first.query("commit");
		await waiting;
		const { rows } = await db.query(
			"select id, survivor_id from merged_party order by id",
		);
		assert.deepEqual(rows, [
			{ id: DOCTOR, survivor_id: AGENT },
			{ id: DUPLICATE, survivor_id: AGENT },
		]);
	}));

test("an import of a duplicate's id that waits on its merge is refused", () =>
	withIsolatedNextDatabase(async ({ db, connect }) => {
		await db.query(
			`insert into party (id, kind, name) values ('${OLD}', 'person', 'Avery E. Example')`,
		);
		const [merge, reimport] = [await connect(), await connect()];
		const { pid } = (await reimport.query("select pg_backend_pid() as pid"))
			.rows[0];
		await merge.query("begin");
		await merge.query(`select merge_party('${OLD}', '${AGENT}')`);
		let settled = false;
		const waiting = reimport
			.query(
				`insert into party (id, kind, name) values ('${OLD}', 'person', 'Avery E. Example')`,
			)
			.finally(() => {
				settled = true;
			});
		const blocked = async () =>
			(await db.query("select pg_blocking_pids($1) <> '{}' as blocked", [pid]))
				.rows[0].blocked;
		// Handled from the start, because the refusal can arrive before the commit's reply.
		const refused = assert.rejects(waiting, {
			constraint: "party_never_merged",
		});
		while (!settled && !(await blocked()));
		await merge.query("commit");
		await refused;
	}));

const DEAL_TEAM_TABLES = [
	"deal_origin",
	"deal_service_answer",
	"deal_service_offer",
	"deal_service_offer_name",
];
const OFFER = id(9700);
const CITE_INTRODUCTION = `update deal_origin set introduction_id = '${INTRODUCTION}'`;

const newOrigin = (row: Record<string, string | null> = {}) =>
	insert("deal_origin", {
		deal_id: DEAL,
		kind: "referred",
		client_party_id: CLIENT,
		source_party_id: VENDOR,
		...row,
	});
const newAnswer = (row: Record<string, string | null> = {}) =>
	insert("deal_service_answer", {
		deal_id: DEAL,
		service: "lender",
		client_party_id: CLIENT,
		answer: "wants_names",
		answered_on: "2026-12-24",
		...row,
	});
const newOffer = (providers: string[]) =>
	`${insert("deal_service_offer", {
		id: OFFER,
		deal_id: DEAL,
		service: "lender",
		client_party_id: CLIENT,
		offered_by_user_id: USER,
		offered_on: "2026-12-24",
	})}; ${providers
		.map((provider_party_id, index) =>
			insert("deal_service_offer_name", {
				offer_id: OFFER,
				provider_party_id,
				position: `${index + 1}`,
			}),
		)
		.join("; ")}`;

const INTRODUCTION_TABLES = [
	"connector_ask",
	"introduction_dismissal",
	"name_permission",
];
const RELATIONSHIP_TABLES = [
	...INTRODUCTION_TABLES,
	...DEAL_TEAM_TABLES,
	"referral_outcome",
];

test("portal and share roles are granted nothing on the relationship tables", async (t) => {
	const portal = copyTest();
	await portal.setup();
	t.after(portal.cleanup);
	for (const role of [
		"client_portal",
		"client_portal_preview",
		"portal_projection_owner",
		"engine_client_portal",
	])
		for (const statement of [
			"select recipient_user_id from next.party_link",
			"select off_system from next.party_role",
			...RELATIONSHIP_TABLES.flatMap((table) => [
				`select from next.${table}`,
				`insert into next.${table} default values`,
				`delete from next.${table}`,
			]),
		]) {
			await portal.db.query(`begin; set local role ${role}`);
			await assert.rejects(portal.db.query(statement), { code: "42501" });
			await portal.db.query("rollback");
		}
	// engine_doc_share owns one function and inherits the engine's rights, so it is held to no grant of its own.
	const { rows } = await portal.db.query(
		`select c.relname as table, array_agg(distinct acl.grantee::regrole::text order by acl.grantee::regrole::text) as grantees
		from pg_class c cross join aclexplode(c.relacl) acl
		where c.relnamespace = 'next'::regnamespace and c.relname = any($1) and acl.grantee <> c.relowner
		group by c.relname order by c.relname`,
		[[...RELATIONSHIP_TABLES, "party_link", "party_role"]],
	);
	assert.deepEqual(
		rows,
		[...RELATIONSHIP_TABLES, "party_link", "party_role"]
			.sort()
			.map((table) => ({
				table,
				grantees: ["engine", "engine_reader"],
			})),
	);
});

const INTRODUCTION_MOVES = [
	"update introduction set deal_id = null",
	`update introduction set introduced_party_id = '${DOCTOR}'`,
	`insert into party_role (party_id, role) values ('${LENDERS[0]}', 'vendor');
		update introduction set vendor_id = '${LENDERS[0]}'`,
	"update introduction set confirmed = false, source_job_id = gen_random_uuid()",
	`update introduction set made_by = 'team', introduced_by_user_id = '${USER}'`,
];

const DEAL_TEAM_REFUSALS: Case[] = [
	[
		newOrigin({ source_party_id: null }),
		"deal_origin_referral_names_its_source",
	],
	[newOrigin({ kind: "direct" }), "deal_origin_referral_names_its_source"],
	[
		newOrigin({ source_party_id: CLIENT }),
		"deal_origin_source_is_not_the_client",
	],
	[`${newOrigin()}; ${newOrigin()}`, "deal_origin_pkey"],
	...[
		`update deal_origin set source_party_id = '${AGENT}'`,
		...INTRODUCTION_MOVES,
	].map(
		(change): Case => [
			`${newOrigin()}; ${change}; ${CITE_INTRODUCTION}`,
			"deal_origin_introduction_matches_referral",
		],
	),
	[
		newAnswer({ provider_party_id: VENDOR }),
		"deal_service_answer_provider_is_on_the_deal",
	],
	[
		`insert into deal_party values ('${DEAL}', '${VENDOR}', 'lender');
			${newAnswer({ answer: "declined", provider_party_id: VENDOR })}`,
		"deal_service_answer_declined_has_no_provider",
	],
	[
		`insert into deal_party values ('${DEAL}', '${CLIENT}', 'lender');
			${newAnswer({ provider_party_id: CLIENT })}`,
		"deal_service_answer_provider_is_not_the_client",
	],
	[newOffer([VENDOR]), "deal_service_offer_follows_an_answer"],
	[
		`${newAnswer()}; ${newOffer([VENDOR, VENDOR])}`,
		"deal_service_offer_name_pkey",
	],
	[
		`${newAnswer()}; ${newOffer([VENDOR, ...LENDERS, AGENT])}`,
		"deal_service_offer_name_position_check",
	],
	[
		`${newAnswer()}; ${newOffer([VENDOR])}; delete from deal_service_answer`,
		"deal_service_offer_follows_an_answer",
	],
];

for (const [sql, refusal] of DEAL_TEAM_REFUSALS)
	test(`deal team rule refuses ${sql}`, () =>
		assertOwnerRefusals([
			[
				`begin; alter table introduction drop constraint introduction_source_job_id_fkey; ${sql}`,
				refusal,
			],
		]));

const readTeam = async () =>
	(
		await db.query(`select
			(select jsonb_build_array(kind, client_party_id, source_party_id, introduction_id is not null) from deal_origin) as origin,
			(select jsonb_build_array(answer, client_party_id, provider_party_id) from deal_service_answer) as answer,
			(select jsonb_agg(provider_party_id order by position) from deal_service_offer_name) as offered,
			(select jsonb_agg(party_id) from deal_party where deal_id = '${DEAL}' and role = 'lender') as lenders`)
	).rows[0];

test("a chosen provider leaving the roster keeps the answer and its offers", () =>
	rolledBack(async () => {
		await db.query(`insert into deal_party values ('${DEAL}', '${VENDOR}', 'lender');
			${newAnswer({ provider_party_id: VENDOR })}; ${newOffer([VENDOR, AGENT])};
			delete from deal_party where role = 'lender'`);
		assert.deepEqual(await readTeam(), {
			origin: null,
			answer: ["wants_names", CLIENT, null],
			offered: [VENDOR, AGENT],
			lenders: null,
		});
	}));

test("a merge keeps one chosen provider, offered name and roster row where both providers hold them", () =>
	rolledBack(async () => {
		await db.query(`insert into deal_party values
				('${DEAL}', '${LENDERS[0]}', 'lender'), ('${DEAL}', '${LENDERS[1]}', 'lender');
			${newAnswer({ provider_party_id: `${LENDERS[0]}` })}; ${newOffer(LENDERS)};
			select merge_party('${LENDERS[0]}', '${LENDERS[1]}')`);
		assert.deepEqual(await readTeam(), {
			origin: null,
			answer: ["wants_names", CLIENT, LENDERS[1]],
			offered: [LENDERS[1]],
			lenders: [LENDERS[1]],
		});
	}));

test("a merge of a deal's source into its client leaves the origin disputed", () =>
	rolledBack(async () => {
		await db.query(`${newOrigin({ source_party_id: `${LENDERS[0]}` })};
			select merge_party('${LENDERS[0]}', '${CLIENT}')`);
		assert.partialDeepStrictEqual(await readTeam(), {
			origin: ["disputed", CLIENT, null, false],
		});
	}));

for (const change of [
	`deal_id = '${LENDER_DEAL}'`,
	"kind = 'unknown'",
	`client_party_id = '${LENDERS[0]}'`,
	`source_party_id = '${LENDERS[0]}'`,
	"changed_by_user_id = null",
	"changed_by_job = 'agent'",
	`changed_for_user_id = '${USER}'`,
	"changed_at = '2020-01-01'",
])
	test(`an origin is stamped with its real editor after set ${change}`, () =>
		rolledBack(async () => {
			const before = change.startsWith("kind")
				? newOrigin({ kind: "direct", source_party_id: null })
				: newOrigin();
			await db.query(`${asUser(USER)}; ${before};
				${asUser(TEAMMATE)}; update deal_origin set ${change}`);
			const { rows } = await db.query(
				"select changed_by_user_id, changed_by_job, changed_for_user_id, changed_at = now() as now from deal_origin",
			);
			assert.deepEqual(rows, [
				{
					changed_by_user_id: TEAMMATE,
					changed_by_job: null,
					changed_for_user_id: null,
					now: true,
				},
			]);
		}));

async function originAfter(statements: string) {
	const owner = await connect("none");
	try {
		await owner.query(`begin;
			alter table introduction drop constraint introduction_source_job_id_fkey;
			${newOrigin()}; ${CITE_INTRODUCTION}; set constraints all immediate;
			${statements}; set constraints all immediate`);
		return (
			await owner.query(
				"select kind, client_party_id, source_party_id, introduction_id is not null as cited from deal_origin",
			)
		).rows;
	} finally {
		await owner.query("rollback");
		await owner.end();
	}
}
const referral = {
	kind: "referred",
	client_party_id: CLIENT,
	source_party_id: VENDOR,
};

test("a merge moves a referral that cites an introduction, whichever reference moves first", async () => {
	assert.deepEqual(
		await originAfter(`alter table introduction drop constraint introduction_introduced_party_id_fkey;
			alter table introduction add foreign key (introduced_party_id) references party;
			set constraints all deferred;
			update party set how_found = 'referral' where id = '${LENDERS[0]}';
			insert into party_role (party_id, role) values ('${LENDERS[0]}', 'client');
			select merge_party('${CLIENT}', '${LENDERS[0]}');
			select merge_party('${VENDOR}', '${LENDERS[1]}')`),
		[
			{
				...referral,
				client_party_id: LENDERS[0],
				source_party_id: LENDERS[1],
				cited: true,
			},
		],
	);
});

for (const move of INTRODUCTION_MOVES)
	test(`a referral outlives its citation after ${move}`, async () =>
		assert.deepEqual(await originAfter(move), [{ ...referral, cited: false }]));

test("an introduction moved and put back in one save keeps its citation", async () =>
	assert.deepEqual(
		await originAfter(`set constraints all deferred;
			update introduction set deal_id = null;
			update introduction set deal_id = '${DEAL}'`),
		[{ ...referral, cited: true }],
	));

const [ASK, OTHER_ASK, PERMISSION, OTHER_PERMISSION] = [
	id(9710),
	id(9711),
	id(9712),
	id(9713),
] as const;
const [BANK, CREDIT_UNION] = [`${LENDERS[0]}`, `${LENDERS[1]}`];
const answered = (response: string) => ({ response, answered_at: "now()" });

/** An ask and the Home step that holds it, which share an id here. */
const newAsk = (row: Record<string, string | null> = {}) => {
	const ask = {
		id: ASK,
		connector_party_id: BANK,
		target_party_id: DOCTOR,
		requested_by_user_id: USER,
		assigned_to_user_id: USER,
		basis: "offer",
		...row,
	};
	return `${insert("next_step", {
		id: ask.id,
		what: "Example ask",
		party_id: ask.connector_party_id,
		owner_party_id: ask.assigned_to_user_id,
	})}; ${insert("connector_ask", { ...ask, next_step_id: ask.id })}`;
};
const newPermission = (row: Record<string, string | null> = {}) =>
	insert("name_permission", {
		id: PERMISSION,
		ask_id: ASK,
		connector_party_id: BANK,
		target_party_id: DOCTOR,
		granted_to_user_id: USER,
		channel: "call",
		granted_on: "2026-12-24",
		expires_on: "2027-02-22",
		...row,
	});
const newDismissal = (row: Record<string, string | null> = {}) =>
	insert("introduction_dismissal", {
		activity_id: EMAIL,
		vendor_id: BANK,
		introduced_party_id: DOCTOR,
		made_by: "vendor",
		...row,
	});

const INTRODUCTION_REFUSALS: Case[] = [
	[newLink({ recipient_user_id: USER }), "party_link_recipient_of_an_offer"],
	[newAsk({ target_party_id: BANK }), "connector_ask_two_parties"],
	[newAsk({ basis: "example" }), "connector_ask_basis_check"],
	[newAsk({ response: "not_now" }), "connector_ask_answer_has_a_time"],
	[newAsk(answered("example")), "connector_ask_response_check"],
	[
		`${newAsk()}; ${newAsk({ id: OTHER_ASK, target_party_id: CLIENT, assigned_to_user_id: TEAMMATE })}`,
		"connector_ask_one_open",
	],
	...(
		[
			[{ target_party_id: BANK }, "name_permission_two_parties"],
			[{ channel: "fax" }, "name_permission_channel_check"],
			[{ expires_on: "2027-02-23" }, "name_permission_lasts_at_most_60_days"],
			[{ expires_on: "2026-12-24" }, "name_permission_lasts_at_most_60_days"],
			[{ used_at: "now()", revoked_at: "now()" }, "name_permission_ends_once"],
		] as const
	).map(
		([row, refusal]): Case => [`${newAsk()}; ${newPermission(row)}`, refusal],
	),
	[
		`${newAsk()}; ${newPermission()}; ${newPermission({ id: OTHER_PERMISSION })}`,
		"name_permission_one_live",
	],
	...[
		"set used_at = now(); update name_permission set used_at = null",
		"set used_at = now(); update name_permission set used_at = '2020-01-01'",
		"set revoked_at = now(); update name_permission set revoked_at = null",
		"set revoked_at = now(); update name_permission set revoked_at = null, used_at = now()",
	].map(
		(change): Case => [
			`${newAsk()}; ${newPermission()}; update name_permission ${change}`,
			"name_permission_ends_for_good",
		],
	),
	[
		newDismissal({ introduced_party_id: BANK }),
		"introduction_dismissal_two_parties",
	],
	[`${newDismissal()}; ${newDismissal()}`, "introduction_dismissal_pkey"],
];

for (const [sql, refusal] of INTRODUCTION_REFUSALS)
	test(`introductions rule refuses ${sql}`, () =>
		assertOwnerRefusals([[sql, refusal]]));

const readAsks = async () =>
	(
		await db.query(`select id, connector_party_id, target_party_id, response,
				answered_at is not null as answered from connector_ask order by id`)
	).rows;

test("an offer names the partner it was made to", () =>
	rolledBack(async () => {
		await db.query(
			`update party_link set recipient_user_id = '${TEAMMATE}' where kind = 'can_introduce'`,
		);
		const { rows } = await db.query(
			"select kind, recipient_user_id from party_link order by kind",
		);
		assert.deepEqual(rows, [
			{ kind: "can_introduce", recipient_user_id: TEAMMATE },
			{ kind: "knows", recipient_user_id: null },
		]);
	}));

for (const [ending, end] of [
	["completed", `select complete_next_step('${ASK}', now(), null)`],
	[
		"cancelled",
		`update next_step set resolution = 'cancelled', resolved_at = now(),
			resolution_reason = 'Example' where id = '${ASK}'`,
	],
	[
		"expired",
		`update next_step set resolution = 'expired', resolved_at = now() where id = '${ASK}'`,
	],
] as const)
	test(`a step ${ending} elsewhere closes its ask, and reopening the step leaves the ask closed`, () =>
		rolledBack(async () => {
			const closed = [
				{
					id: ASK,
					connector_party_id: BANK,
					target_party_id: DOCTOR,
					response: "step_closed",
					answered: true,
				},
			];
			await db.query(`${newAsk()}; ${end}`);
			assert.deepEqual(await readAsks(), closed);
			await db.query(`update next_step set resolution = null, done_at = null,
				resolved_at = null, resolution_reason = null where id = '${ASK}'`);
			assert.deepEqual(await readAsks(), closed);
		}));

test("an ask answered before its step ends keeps its answer, and frees the connector for another ask", () =>
	rolledBack(async () => {
		await db.query(`${newAsk()};
			update connector_ask set response = 'not_now', answered_at = now();
			select complete_next_step('${ASK}', now(), null);
			${newAsk({ id: OTHER_ASK, target_party_id: CLIENT })}`);
		assert.deepEqual(
			(await readAsks()).map(({ id, response }) => [id, response]),
			[
				[ASK, "not_now"],
				[OTHER_ASK, null],
			],
		);
	}));

test("a permission lasts 60 days, and a used one leaves room for the next", () =>
	rolledBack(async () => {
		await db.query(`${newAsk()}; ${newPermission()};
			update name_permission set used_at = now();
			${newPermission({ id: OTHER_PERMISSION })}`);
		const { rows } = await db.query(
			`select id, expires_on - granted_on as days, used_at is not null as used
			from name_permission order by id`,
		);
		assert.deepEqual(rows, [
			{ id: PERMISSION, days: 60, used: true },
			{ id: OTHER_PERMISSION, days: 60, used: false },
		]);
	}));

const readAskSteps = async () =>
	(
		await db.query(`select s.id, s.party_id, s.status, a.response
			from next_step s left join connector_ask a on a.next_step_id = s.id
			where s.id in ('${ASK}', '${OTHER_ASK}') order by s.id`)
	).rows;

for (const [who, assignee] of [
	["one partner", USER],
	["different partners", TEAMMATE],
] as const)
	test(`a merge of two connectors asked by ${who} keeps the survivor's ask and ends the other with its step`, () =>
		rolledBack(async () => {
			await db.query(`${newAsk()};
				${newAsk({ id: OTHER_ASK, connector_party_id: CREDIT_UNION, target_party_id: CLIENT, assigned_to_user_id: assignee })};
				select merge_party('${BANK}', '${CREDIT_UNION}')`);
			assert.deepEqual(await readAsks(), [
				{
					id: ASK,
					connector_party_id: CREDIT_UNION,
					target_party_id: DOCTOR,
					response: "step_closed",
					answered: true,
				},
				{
					id: OTHER_ASK,
					connector_party_id: CREDIT_UNION,
					target_party_id: CLIENT,
					response: null,
					answered: false,
				},
			]);
			assert.deepEqual(await readAskSteps(), [
				{
					id: ASK,
					party_id: CREDIT_UNION,
					status: "cancelled",
					response: "step_closed",
				},
				{
					id: OTHER_ASK,
					party_id: CREDIT_UNION,
					status: "open",
					response: null,
				},
			]);
		}));

test("a merge moves a connector's only open ask, with its step, to the survivor", () =>
	rolledBack(async () => {
		await db.query(
			`${newAsk()}; select merge_party('${BANK}', '${CREDIT_UNION}')`,
		);
		assert.deepEqual(await readAskSteps(), [
			{ id: ASK, party_id: CREDIT_UNION, status: "open", response: null },
		]);
	}));

for (const [duplicate, survivor] of [
	[BANK, CREDIT_UNION],
	[CREDIT_UNION, BANK],
])
	test(`a merge of a connector and their target removes the ask, its permission and its dismissal and ends its step, ${duplicate} into ${survivor}`, () =>
		rolledBack(async () => {
			await db.query(`${newAsk({ target_party_id: CREDIT_UNION })};
				${newPermission({ target_party_id: CREDIT_UNION })};
				${newDismissal({ introduced_party_id: CREDIT_UNION })};
				select merge_party('${duplicate}', '${survivor}')`);
			const { rows } = await db.query(`select
				(select count(*)::int from connector_ask) as asks,
				(select count(*)::int from name_permission) as permissions,
				(select count(*)::int from introduction_dismissal) as dismissals`);
			assert.deepEqual(rows, [{ asks: 0, permissions: 0, dismissals: 0 }]);
			assert.deepEqual(await readAskSteps(), [
				{ id: ASK, party_id: survivor, status: "cancelled", response: null },
			]);
		}));

for (const [side, both] of [
	["connector", (party: string) => ({ connector_party_id: party })],
	[
		"target",
		(party: string) => ({ connector_party_id: DOCTOR, target_party_id: party }),
	],
] as const)
	for (const [ends, granted_on, expires_on, revoked] of [
		["the same day as", "2026-12-24", "2027-02-22", [true, false]],
		["before", "2026-12-24", "2027-02-21", [true, false]],
		["after", "2026-12-25", "2027-02-23", [false, true]],
	] as const)
		test(`a merge of two people on the ${side} side keeps one live permission when the duplicate's ends ${ends} the survivor's`, () =>
			rolledBack(async () => {
				await db.query(`${newAsk({ ...both(BANK), ...answered("use_my_name") })};
				select complete_next_step('${ASK}', now(), null);
				${newAsk({ id: OTHER_ASK, ...both(CREDIT_UNION), ...answered("use_my_name") })};
				${newPermission({ ...both(BANK), granted_on, expires_on })};
				${newPermission({ id: OTHER_PERMISSION, ask_id: OTHER_ASK, ...both(CREDIT_UNION) })};
				select merge_party('${BANK}', '${CREDIT_UNION}')`);
				const { rows } = await db.query(
					`select id, connector_party_id, target_party_id, revoked_at is not null as revoked
				from name_permission order by id`,
				);
				const scope = { target_party_id: DOCTOR, ...both(CREDIT_UNION) };
				assert.deepEqual(rows, [
					{ id: PERMISSION, ...scope, revoked: revoked[0] },
					{ id: OTHER_PERMISSION, ...scope, revoked: revoked[1] },
				]);
			}));

test("a merge keeps one dismissal where both people were in the same email", () =>
	rolledBack(async () => {
		await db.query(`${newDismissal()}; ${newDismissal({ vendor_id: CREDIT_UNION })};
			${newDismissal({ vendor_id: DOCTOR, introduced_party_id: BANK })};
			select merge_party('${BANK}', '${CREDIT_UNION}')`);
		const { rows } = await db.query(
			"select vendor_id, introduced_party_id from introduction_dismissal order by vendor_id",
		);
		assert.deepEqual(rows, [
			{ vendor_id: CREDIT_UNION, introduced_party_id: DOCTOR },
			{ vendor_id: DOCTOR, introduced_party_id: CREDIT_UNION },
		]);
	}));

test("the other partner reads an answered introduction, and nothing else in the mail queue", () =>
	rolledBack(async () => {
		const [found, queued] = [id(9720), id(9721)];
		const queuedEmail = id(9722);
		await db.query(`set local role none; ${newEmail(queuedEmail)};
			insert into email_mailbox (activity_id, user_id) values
				('${EMAIL}', '${USER}'), ('${queuedEmail}', '${USER}');
			insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind, state, result) values
				('${found}', '${USER}', '${EMAIL}', gen_random_uuid(), 'introduction', 'answered', '{"introductions":[]}'),
				('${queued}', '${USER}', '${queuedEmail}', gen_random_uuid(), 'introduction', 'queued', null),
				(gen_random_uuid(), '${USER}', '${EMAIL}', gen_random_uuid(), 'email_summary', 'answered', '{}');
			set local role engine`);
		const visible = async (actor: string, lock = "") => {
			await db.query(actor);
			return (await db.query(`select id from doc_judgment_job ${lock}`)).rows;
		};
		assert.equal((await visible(asUser(USER))).length, 3);
		assert.deepEqual(await visible(asUser(TEAMMATE)), [{ id: found }]);
		assert.deepEqual(await visible(asUser(TEAMMATE), "for share"), []);
		const { rowCount } = await db.query(
			"update doc_judgment_job set state = 'failed', result = null",
		);
		assert.equal(rowCount, 0);
		assert.deepEqual(await visible(asJob("mail_capture", TEAMMATE)), []);
	}));

const [OUTCOME, OTHER_OUTCOME] = [id(9730), id(9731)] as const;
type OutcomeRow = Record<string, string | null>;
const newThanks = (row: OutcomeRow = {}) =>
	insert("referral_outcome", {
		id: OUTCOME,
		party_id: BANK,
		kind: "thanked",
		deal_id: DEAL,
		milestone: "opened",
		happened_on: "2026-12-24",
		...row,
	});
const newReply = (row: OutcomeRow = {}) =>
	insert("referral_outcome", {
		id: OUTCOME,
		party_id: BANK,
		kind: "interested",
		about_party_id: DOCTOR,
		happened_on: "2026-12-24",
		...row,
	});
const newVendor = (party: string, off_system: boolean) =>
	insert("party_role", {
		party_id: party,
		role: "vendor",
		off_system: String(off_system),
	});

const REFERRAL_REFUSALS: Case[] = [
	[
		`update party_role set off_system = true where role = 'client'`,
		"party_role_off_system_vendor",
	],
	[newReply({ kind: "example" }), "referral_outcome_kind_check"],
	[newThanks({ milestone: "example" }), "referral_outcome_milestone_check"],
	...[
		newThanks({ deal_id: null }),
		newThanks({ milestone: null }),
		newThanks({ deal_id: null, milestone: null }),
		newReply({ deal_id: DEAL, milestone: "opened" }),
		newReply({ milestone: "opened" }),
	].map((sql): Case => [sql, "referral_outcome_thanks_name_a_milestone"]),
	[
		newThanks({ about_party_id: DOCTOR }),
		"referral_outcome_replies_name_a_party",
	],
	[newReply({ about_party_id: null }), "referral_outcome_replies_name_a_party"],
	[newReply({ about_party_id: BANK }), "referral_outcome_two_parties"],
	[
		`${newThanks()}; ${newThanks({ id: OTHER_OUTCOME, party_id: CREDIT_UNION })}`,
		"referral_outcome_one_thanks",
	],
	[
		`${newReply()}; ${newReply({ id: OTHER_OUTCOME, kind: "not_now" })}`,
		"referral_outcome_one_reply",
	],
];

for (const [sql, refusal] of REFERRAL_REFUSALS)
	test(`referrals rule refuses ${sql}`, () =>
		assertOwnerRefusals([[sql, refusal]]));

const readOutcomes = async () =>
	(
		await db.query(
			"select id, party_id, kind, about_party_id from referral_outcome order by id",
		)
	).rows;

test("each milestone is thanked once, and an answer about someone can change", () =>
	rolledBack(async () => {
		await db.query(`${newThanks()};
			${newThanks({ id: OTHER_OUTCOME, milestone: "closed" })};
			${newReply({ id: id(9732) })};
			update referral_outcome set kind = 'not_now', happened_on = '2026-12-25' where kind = 'interested'`);
		assert.deepEqual(
			(await readOutcomes()).map(({ kind }) => kind),
			["thanked", "thanked", "not_now"],
		);
	}));

for (const [duplicate, survivor] of [
	[BANK, CREDIT_UNION],
	[CREDIT_UNION, BANK],
])
	test(`a merge removes an answer one record gave about the other, ${duplicate} into ${survivor}`, () =>
		rolledBack(async () => {
			await db.query(`${newReply({ about_party_id: CREDIT_UNION })};
				select merge_party('${duplicate}', '${survivor}')`);
			assert.deepEqual(await readOutcomes(), []);
		}));

for (const [side, about] of [
	["source", (party: string) => ({ party_id: party })],
	["other", (party: string) => ({ party_id: DOCTOR, about_party_id: party })],
] as const)
	test(`a merge of two people on the ${side} side keeps the survivor's answer, and moves one it lacks`, () =>
		rolledBack(async () => {
			const kept = id(9732);
			await db.query(`${newReply(about(BANK))};
				${newReply({ id: OTHER_OUTCOME, kind: "not_now", ...about(CREDIT_UNION) })};
				${newReply({ id: kept, party_id: BANK, about_party_id: CLIENT })};
				select merge_party('${BANK}', '${CREDIT_UNION}')`);
			assert.deepEqual(await readOutcomes(), [
				{
					id: OTHER_OUTCOME,
					kind: "not_now",
					about_party_id: DOCTOR,
					...about(CREDIT_UNION),
				},
				{
					id: kept,
					party_id: CREDIT_UNION,
					kind: "interested",
					about_party_id: CLIENT,
				},
			]);
		}));

test("a merge keeps every thank-you, under the survivor", () =>
	rolledBack(async () => {
		await db.query(`${newThanks()};
			${newThanks({ id: OTHER_OUTCOME, party_id: CREDIT_UNION, milestone: "closed" })};
			select merge_party('${BANK}', '${CREDIT_UNION}')`);
		assert.deepEqual(
			(await readOutcomes()).map(({ id: saved, party_id }) => [
				saved,
				party_id,
			]),
			[
				[OUTCOME, CREDIT_UNION],
				[OTHER_OUTCOME, CREDIT_UNION],
			],
		);
	}));

for (const [held, roles, off_system] of [
	[
		"only the duplicate",
		[
			[BANK, true],
			[CREDIT_UNION, false],
		],
		true,
	],
	[
		"only the survivor",
		[
			[BANK, false],
			[CREDIT_UNION, true],
		],
		true,
	],
	[
		"neither",
		[
			[BANK, false],
			[CREDIT_UNION, false],
		],
		false,
	],
	["the duplicate, the one vendor,", [[BANK, true]], true],
] as const)
	test(`a merge leaves a vendor ${off_system ? "off" : "on"} the system when ${held} was off it`, () =>
		rolledBack(async () => {
			await db.query(`${roles.map(([party, off]) => newVendor(party, off)).join("; ")};
				select merge_party('${BANK}', '${CREDIT_UNION}')`);
			const { rows } = await db.query(
				"select off_system from party_role where party_id = $1 and role = 'vendor'",
				[CREDIT_UNION],
			);
			assert.deepEqual(rows, [{ off_system }]);
		}));
