import type {
	DocChoice,
	DraftRewriteStatus,
	DraftRewriteTarget,
	DraftText,
} from "./doc.ts";

export type EmailRewrite = DraftText & {
	idempotency_key: string;
	target: Extract<DraftRewriteTarget, { kind: "local" | "reply" }>;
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
export type Writing = {
	mode: "rewrite";
	current: DraftText;
	instruction: string;
	draft_length: "short" | "standard" | "detailed";
	facts: Facts;
	style: { profile: string | null; examples: string[] };
};
export type WritingClaim = {
	kind: "draft_rewrite";
	claim_id: string;
	claim_until: string;
	run_with: DocChoice;
	writing: Writing;
};
export type WritingResult = Pick<WritingClaim, "kind" | "claim_id"> & {
	outcome:
		| { kind: "answered"; result: DraftText | Question }
		| { kind: "failed" };
};
