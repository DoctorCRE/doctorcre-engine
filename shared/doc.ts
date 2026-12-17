export type DocMeetingSource = {
	ref: { kind: "meeting"; id: string };
	label: string;
	href: string;
};

export const docMeetingHref = (day: string) =>
	`/calendar?view=list&day=${day}&kind=meeting`;

export type DocConversation = {
	id: string;
	title: string;
	created_at: string;
	last_message_at?: string | undefined;
	state?: "working" | "waiting_ok" | null | undefined;
};

export type DocForkOrigin = {
	conversation_id: string;
	turn_id: string;
	revised_turn_id: string;
};

type DocJson =
	| string
	| number
	| boolean
	| null
	| DocJson[]
	| { [key: string]: DocJson | undefined };

export type DocTurn = {
	home_note?: true;
	id: string;
	position: number;
	created_at: string;
	question: string;
	idempotency_key: string;
	context: DocJson;
	draft_review: {
		draft_id: string;
		version: number;
		current: "pending_same" | "changed" | "gone";
	} | null;
	state: "queued" | "working" | "waiting" | "failed" | "answered" | "cancelled";
	answer: DocJson;
	answered_by?: string | null | undefined;
	answered_model?: DocChoice | null | undefined;
	second_opinion_of?: string | null | undefined;
	confirmation: DocJson;
	why_doc_acted?: WhyDocActed | undefined;
	evidence_unavailable?: "source" | "email_evidence" | undefined;
	approval?: DocJson | undefined;
	local_filing_id?: string | undefined;
	email_draft?: DocJson | undefined;
	progress?: { text: string; step: string | null } | null | undefined;
	failure_reason?: string | null | undefined;
	has_question_files?: boolean | undefined;
	waiting_reason: string | null;
	waiting_reason_code?: string | null | undefined;
	backend?: string | null | undefined;
	waiting_provider?: DocProvider | null | undefined;
	waiting_resets_at?: string | null | undefined;
};

export const DOC_CHILD_JOB_STATES = [
	"queued",
	"working",
	"ready",
	"needs_answer",
	"failed",
	"cancelled",
] as const;

export type DocChildJob = {
	id: string;
	conversation_id: string;
	parent_turn_id: string;
	lead_id: string;
	queue_position: number;
	prompt: string;
	state: (typeof DOC_CHILD_JOB_STATES)[number];
	retry_of: string | null;
	question: { id: string; text: string } | null;
	result: { text: string; href: string } | null;
};

export type DocConversationDetail = {
	conversation: DocConversation;
	turns: DocTurn[];
	child_jobs: DocChildJob[];
	forked_from?: DocForkOrigin | null | undefined;
};

export type DocConversationList = {
	conversations: DocConversation[];
	next_before: string | null;
};

export type DocWorkflowLaunch =
	| { kind: "deal"; workflow: "deal_follow_up" }
	| { kind: "email"; workflow: "email_reply" }
	| {
			kind: "deal";
			skill:
				| "catch_me_up"
				| "client_website"
				| "compare_lois"
				| "presentation"
				| "requirement_email";
	  }
	| { kind: "lead"; skill: "lead_outreach" }
	| { kind: "vendor"; skill: "vendor_outreach" };

export type DocLaunchRecord = { kind: DocWorkflowLaunch["kind"]; id: string };

export type DocLaunchHandoff = {
	launch: DocWorkflowLaunch;
	reason: string;
	href: string;
};

export type DocWorkflow = {
	item_id: string;
	version: number;
	kind: "workflow" | "playbook";
	title: string;
	summary: string | null;
	topics: string[];
	deal_kind: string | null;
	selector: "standard" | "renewal" | "fallback" | null;
	private: boolean;
	launches: DocWorkflowLaunch[];
	handoffs: DocLaunchHandoff[];
};

export type DocWorkflowList = { workflows: DocWorkflow[] };

export type DocTemplateReview = {
	deal_id: string;
	required: {
		kind: "email" | "document";
		key: string;
		name: string;
		concept: string;
	}[];
	email: {
		key: string;
		name: string;
		event: string | null;
		recipients: string[];
		copies: string[];
		variant: string[];
	} | null;
	questions: string[];
};

export type DocPreference = {
	key: string;
	label: string;
	scope: "personal" | "team";
	value: string;
	default_value: string;
	options: { value: string; label: string }[];
	saved: boolean;
};

export type DocPreferences<Preference = DocPreference> = {
	preferences: Preference[];
};

type DocActionChoice = "current_rules" | "always_ask";

export type DocActionPreference =
	| {
			action_kind: "filing" | "next_step";
			choice: DocActionChoice;
			locked: boolean;
			fixed: false;
	  }
	| {
			action_kind: "send_email";
			choice: "always_ask";
			locked: false;
			fixed: true;
	  };

export type DocLinkCredential = { credential: string };

// Versions through 5 were reported as the prompt boundary.
export const docLinkProtocolVersion = 8;
export type DocLinkProtocol = { installed: number | null; expected: number };

export const docLinkUpdateRequiredReason = "Update Doc on this Mac";
export const docLinkManagedCodexReason =
	"Doc needs a Mac without managed Codex settings and a dedicated Codex home without config.toml, rules, or home instructions.";

export function reportedDocLinkReason(reason: unknown) {
	switch (reason) {
		case docLinkUpdateRequiredReason:
		case docLinkManagedCodexReason:
		case "Doc link needs a Mac without managed Codex settings.":
			return reason;
	}
}

export type DocLinkStatus =
	| "not_set_up"
	| "mac_off"
	| "signed_out"
	| "unavailable"
	| "plan_limited"
	| "ready";
export type DocReadinessCode =
	| "doc_not_set_up"
	| "doc_mac_off"
	| "doc_signed_out"
	| "doc_unavailable"
	| "doc_plan_limit"
	| "doc_ready";

export type DocProvider = "claude" | "codex" | "grok" | "gemini";
type DocEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type DocChoice = {
	provider: DocProvider;
	model: string | null;
	effort: DocEffort | null;
};
export type DocChoices = { first: DocChoice; second: DocChoice | null };
export type DocPicker = {
	choice: DocChoices;
	providers: {
		provider: DocProvider;
		readiness: "ready" | "signed_out" | "plan_limited" | null;
		models: { id: string; label: string; efforts: DocEffort[] }[];
	}[];
};

export type DocFolderPresence = {
	link_id: string;
	canonical_root: string;
	status: "ready" | "root_changed" | "folder_not_writable";
};

export type DocLinkPresence = DocPicker & {
	issued_at: string | null;
	connected: boolean;
	status: DocLinkStatus;
	readiness_code: DocReadinessCode;
	reason?: string | null;
	backend: DocProvider | null;
	provider: DocProvider | null;
	resets_at: string | null;
	protocol?: DocLinkProtocol;
	local_folder?: DocFolderPresence;
};

type StandingJobDestination =
	| { kind: "new_chat" }
	| { kind: "existing_chat"; conversation_id: string };
export type DocStandingJobOccurrence = {
	id: string;
	job_version: number;
	instruction: string;
	destination: StandingJobDestination;
	scheduled_for: string | null;
	skipped: number;
	queued_at: string;
	finished_at: string | null;
	result_conversation_id: string | null;
	state: "queued" | "completed" | "failed";
};
export type DocStandingJob = {
	id: string;
	version: number;
	instruction: string;
	paused: boolean;
	schedule:
		| { kind: "once"; start_on: string; start_time: string }
		| { kind: "weekly"; weekdays: number[]; time: string };
	destination: StandingJobDestination;
	last_run: DocStandingJobOccurrence | null;
};

type DocEvidenceChip = {
	ref: { kind: string; id: string };
	label: string;
	href: string;
};

type DocReplyOutcome =
	| { kind: "proposed" }
	| {
			kind: "saved";
			version: 1;
			id?: string | undefined;
			href?: string | undefined;
	  }
	| { kind: "existing"; id?: string | undefined; href?: string | undefined };

type WhyDocActed = {
	target: DocEvidenceChip | null;
	evidence: DocEvidenceChip[];
	reason: string | null;
	actor_user_id: string | null;
	actor_name?: string | null | undefined;
	confirmed_at: string | null;
	outcome: DocReplyOutcome;
};

export type DraftRewriteTarget =
	| { kind: "reply"; draft_id: string; version: number }
	| { kind: "doc_email"; draft_id: string; version: number }
	| { kind: "daily"; enrollment_id: string; preview_fingerprint: string }
	| { kind: "local"; editor_id: string };
export type DraftText = { subject: string; body: string };
export type AttributedDraft = DraftText & { rewrite_id: string | null };
export type DraftRewriteRequest = DraftText & {
	idempotency_key: string;
	target: DraftRewriteTarget;
	instruction: string;
};
export type DraftRewriteReceipt = { id: string };
export type DraftRewriteStatus =
	| { state: "queued" | "working" }
	| ({ state: "answered" } & DraftText)
	| { state: "failed" };

export type DocPresentationGuidanceRef = {
	itemId: string;
	version: number;
};

export type DocPresentationFactChange = {
	field: string;
	value: string;
	sources: string[];
};

export type DocPresentationEditChange =
	| {
			op: "dropCandidate";
			candidateId: string;
			label: string;
			displayNumber: number;
			removedStopIds: string[];
	  }
	| {
			op: "setWebsiteOrder";
			candidateIds: string[];
			labels: string[];
			movedCandidateIds: string[];
	  }
	| {
			op: "setTourOrder";
			stopIds: string[];
			labels: string[];
			infeasibleWarnings: string[];
	  }
	| {
			op: "setSourcedFact";
			candidateId: string;
			label: string;
			fields: string[];
			details: DocPresentationFactChange[];
	  }
	| {
			op: "setWebsiteNote";
			candidateId: string;
			label: string;
			fields: ["websiteNote"];
			note: string | null;
	  };

export type DocPresentationEditProposal = {
	kind: "presentation_edit";
	deal_id: string;
	sha256: string;
	preview_href: string;
	base_revision: number;
	summary: string;
	changes: DocPresentationEditChange[];
	guidance_refs: DocPresentationGuidanceRef[];
};

export type DocPresentationEditReceipt = {
	kind: "presentation_edit";
	deal_id: string;
	sha256: string;
	base_revision: number;
	revision: number;
};
