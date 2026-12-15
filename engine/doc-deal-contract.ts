import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type DealAudience,
	type DealDraft,
	type DealEvidence,
	type dealRefusals,
	digestInput,
} from "../shared/doc-deal-decisions.ts";
import type { NudgeTarget } from "../shared/doc-watches.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Source = { deal_id: string; owner_user_id: string } & (
	| { kind: "inbound"; activity_id: string; digest: string }
	| {
			kind: "debrief";
			debrief_id: string;
			confirmation_id: string;
			line_id: string;
			line_hash: string;
	  }
	| { kind: "nudge"; target: NudgeTarget; digest: string }
);
type Refusal = (typeof dealRefusals)[number];
type Message = {
	recipient_party_id: string;
	recipient: string;
	subject: string;
	body: string;
};
export type PrepareDealEmail = (
	tx: Tx,
	approvedSource: Source,
	audience: DealAudience,
	fields: Message,
) => Promise<
	| {
			kind: "prepared";
			conversation_id: string;
			draft: Extract<DealDraft, { kind: "doc_email" }>;
	  }
	| Refusal
>;
export type ValidateDealSource = (
	tx: Tx,
	source: Source,
	draft: DealDraft,
	phase:
		| "edit"
		| "claim"
		| "result"
		| "approval"
		| "retry"
		| "reschedule"
		| "dispatch",
) => Promise<
	{ kind: "current"; recipient: string; audience: DealAudience } | Refusal
>;

export function dealDigest(facts: DealEvidence) {
	return sortedHash(digestInput(facts));
}

type EvidenceSource = { deal_id: string } & (
	| { kind: "inbound"; activity_id: string }
	| { kind: "debrief"; tour_id: string }
	| { kind: "nudge"; target: NudgeTarget; recipient: string }
);
export const dealEvidence = z.array(z.array(z.string().nullable()));
export async function readDealDigest(tx: Tx, source: EvidenceSource) {
	const target =
		source.kind === "nudge"
			? source.target
			: source.kind === "debrief"
				? `debrief:${source.tour_id}`
				: null;
	const activity =
		source.kind === "inbound"
			? source.activity_id
			: target?.startsWith("thread:")
				? target.slice(7)
				: null;
	const recipient = source.kind === "nudge" ? source.recipient : null;
	const { rows } = await sql<{
		facts: unknown;
	}>`select next.doc_deal_evidence(${source.deal_id}::uuid,${activity}::uuid,${target},${recipient}) as facts`.execute(
		tx,
	);
	const facts = dealEvidence.nullable().parse(rows[0]?.facts);
	return facts && dealDigest(facts);
}
