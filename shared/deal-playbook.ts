export const playbookPhases = [
	{ id: "pending", label: "Prospective Client" },
	{ id: "research", label: "Research" },
	{ id: "site_selection", label: "Site Selection" },
	{ id: "negotiation", label: "Negotiating" },
	{ id: "legal", label: "Legal" },
	{ id: "due_diligence", label: "Due Diligence" },
	{ id: "closing", label: "Closing" },
	{ id: "closed", label: "Closed" },
] as const;

export type PlaybookPhase = (typeof playbookPhases)[number]["id"];
export type PlaybookKind =
	| "lease"
	| "purchase"
	| "renewal"
	| "fallback"
	| "conditional";
export type PlaybookRole =
	| "partner"
	| "client"
	| "counsel"
	| "vendor"
	| "lender"
	| "accounting";
export type PlaybookStatus =
	| "open"
	| "evidence"
	| "partner_checked"
	| "skipped";
export type PlaybookResource = {
	title: string;
	guidance?: string | undefined;
	href?: string | undefined;
	template_key?: string | undefined;
};
export type PlaybookPlacement = {
	kind: PlaybookKind;
	phase: PlaybookPhase;
	position: number;
	label: string;
	owner_role: PlaybookRole;
	track: "main" | "alongside" | "after_close";
	subtasks: string[];
	coaching: string[];
	resources: PlaybookResource[];
	notes: string | null;
};
export type PlaybookStep = {
	todo_key: string;
	completion_mode: "evidence" | "partner_checked";
	placements: PlaybookPlacement[];
};
export type PlaybookProof = { label: string; todo_keys: string[] };
export type PlaybookGate = {
	key: string;
	kind: Exclude<PlaybookKind, "conditional">;
	target_phase: PlaybookPhase;
	label: string;
	all_of: PlaybookProof[];
	any_of: PlaybookProof[];
};
type PlaybookProgress = {
	placement: PlaybookPlacement;
	status: PlaybookStatus;
	finished_on: string | null;
	evidence: string | null;
	settlement?: { state: string };
	mail_proof?: {
		source_id: string;
		occurred_on: string | null;
		detail: string;
		workflow_id?: string;
		version?: number;
		completed?: boolean;
	}[];
	partial?: boolean;
	skip_reason: string | null;
};
export type RepresentationFile = {
	document_id: string;
	name: string;
	version: number;
};
export type RepresentationAgreement =
	| { status: "none" }
	| { status: "sent"; sent: RepresentationFile }
	| { status: "executed"; signed: RepresentationFile }
	| {
			status: "replacement_sent";
			signed: RepresentationFile;
			sent: RepresentationFile;
	  };
export type PlaybookRepresentation = {
	agreement: RepresentationAgreement;
	skip_reason: string | null;
	outreach: "clear" | "unconfirmed";
};
export type PlaybookDeal = {
	id: string;
	name: string;
	owner: string;
	kind: Exclude<PlaybookKind, "conditional">;
	deal_kind: string | null;
	phase: PlaybookPhase | null;
	workflow: { id: string; version: number } | null;
	next_todo_key: string | null;
	representation: PlaybookRepresentation;
	progress: Record<string, PlaybookProgress>;
	move: { from: string | null; seen_change_id: number; today: string } | null;
	advisories: {
		gate_key: string;
		target_phase: PlaybookPhase;
		missing: PlaybookProof[];
	}[];
};
export type DealPlaybook = {
	schema_version: "deal-workflow-playbook.v1";
	phases: typeof playbookPhases;
	steps: PlaybookStep[];
	gates: PlaybookGate[];
	deal: PlaybookDeal | null;
};
