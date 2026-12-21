import type { DocEventKind } from "./doc-work.ts";

export const docExclusionScopes = [
	"sender_email",
	"sender_domain",
	"deal",
	"work_kind",
] as const;
export type DocExclusionScope = (typeof docExclusionScopes)[number];

// Only background work can be excluded; partner-started work always reaches its own queue.
export const docExclusionWorkKinds = {
	date_ahead: "Upcoming dates",
	development_match: "Development matches",
	deal_no_next_step: "Deals with no next step",
	deal_quiet: "Quiet deals",
	email_unanswered: "Unanswered email",
	signed_document_filed: "Signed documents",
	call_finished: "Finished calls",
	portal_upload: "Portal uploads",
	website_inquiry: "Website inquiries",
	collector_failed: "Research feed problems",
	outreach_followup_draft: "Outreach follow-ups",
} satisfies Partial<Record<DocEventKind, string>>;

export type DocExclusionTarget = {
	scope: DocExclusionScope;
	match_value: string;
	label?: string;
};

export type DocExclusionRule = {
	id: string;
	scope: DocExclusionScope;
	match_value: string;
	label: string;
	reason: string;
	hit_count: number;
	last_matched_at: string | null;
	created_at: string;
};

export type DocExclusionRules = {
	rules: DocExclusionRule[];
	can_undo: boolean;
};

export type CreateExclusionRuleRequest = DocExclusionTarget & {
	idempotency_key: string;
	reason?: string;
};

export type RevokeExclusionRuleRequest = { idempotency_key: string };
