import type {
	DocChoice,
	DocTurn,
	DraftRewriteStatus,
	DraftRewriteTarget,
	DraftText,
} from "./doc.ts";

export type EmailRewrite = DraftText & {
	idempotency_key: string;
	target:
		| Extract<DraftRewriteTarget, { kind: "local" | "reply" | "doc_email" }>
		| { kind: "proposal"; turn_id: string };
	instruction: string;
};
export type Question = {
	need: "time" | "amount" | "recipient" | "commitment" | "context";
};
export type EmailStatus =
	| DraftRewriteStatus
	| ({ state: "clarify" } & Question);
export type Reader = {
	name: string;
	role: "client" | "vendor" | "lead" | "internal" | "other";
};
export type Facts = {
	sender: string;
	readers: Reader[];
	thread: { from: "sender" | "reader" | "other"; at: string; text: string }[];
	incomplete: boolean;
	allowed: string[];
	required: string[];
	attachments: string[];
	signoff: string | null;
};
export type WritingGuidance = {
	title: string;
	notes: string;
};
export type Writing = (
	| { mode: "rewrite"; current: DraftText }
	| { mode: "reply" | "new"; current: null }
) & {
	instruction: string;
	draft_length: "short" | "standard" | "detailed";
	facts: Facts;
	style: { profile: string | null; examples: string[] };
	guidance?: WritingGuidance[] | undefined;
};
export type WritingClaim = {
	kind: "draft_rewrite";
	claim_id: string;
	claim_until: string;
	run_with: DocChoice;
	writing: Extract<Writing, { mode: "rewrite" }>;
};
export type WritingResult = Pick<WritingClaim, "kind" | "claim_id"> & {
	outcome:
		| { kind: "answered"; result: DraftText | Question }
		| { kind: "failed" };
};

export type NewRecord = { kind: "deal" | "lead" | "vendor"; id: string };
export type Destinations = {
	recipients: { name: string; address: string }[];
	cc: string | null;
};
export type EmailEdit = DraftText & {
	idempotency_key: string;
	version: number;
	recipients: string[];
	rewrite_id?: string | null;
};
export type EmailApproval = EmailEdit & { cc: string };
export type ComposeTarget =
	| (NewRecord & { recipient: string })
	| {
			kind: "email";
			id: string;
			workflow: "email_reply";
	  };
export type Compose = {
	idempotency_key: string;
	target: ComposeTarget;
	instruction: string;
};
// The Engine resolves deal, reader and destination from the prepared copy, never from the request.
export type WeeklyCompose = {
	idempotency_key: string;
	target: { kind: "weekly_update"; id: string; revision: number };
	instruction: string;
};
export type Reserved = { conversation_id: string; turn: DocTurn };
export type ComposeClaim = Omit<WritingClaim, "kind" | "writing"> & {
	kind: "turn";
	writing: Exclude<Writing, { mode: "rewrite" }>;
};
export type ComposeResult = {
	kind: "answered";
	claim_id: string;
	provider: DocChoice["provider"];
	answer: DraftText | Question;
};
export type ConfirmReply = {
	idempotency_key: string;
	edits: DraftText & { rewrite_id?: string | null };
};
