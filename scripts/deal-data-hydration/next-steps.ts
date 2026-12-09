import type { Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";
import {
	type Candidate,
	day,
	hydrationUuid,
	resolveOutsideId,
	reviewedFact,
	uuid,
} from "./reconcile.ts";

const legacyIdentity = {
	id: uuid,
	legacyDeal: uuid,
	legacyOwner: uuid,
	what: z.string().trim().min(1),
	dueOn: day.nullable(),
};
const fact = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		...legacyIdentity,
		kind: z.literal("legacy_action"),
		status: z.enum(["open", "done", "dropped", "expired"]),
		holdUntil: day.nullable(),
		itemTitle: z.string().nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		...legacyIdentity,
		kind: z.literal("legacy_note"),
		commitment: z.string().trim().min(1).nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("mail_action"),
		email: uuid,
		mailbox: uuid,
	}),
]);

function nextStepCandidate(value: unknown): Candidate {
	const row = fact.parse(value);
	const { deal, source } = row;
	if (row.kind === "mail_action") {
		const key = { id: hydrationUuid("next_step", source) };
		return {
			table: "next_step",
			deal,
			source,
			key,
			after: key,
			vacancy: null,
			check: async (tx) => {
				const filed = await tx
					.selectFrom("activity_about as a")
					.innerJoin("email_mailbox as m", "m.activity_id", "a.activity_id")
					.select("a.activity_id")
					.where("a.deal_id", "=", deal)
					.where("a.activity_id", "=", row.email)
					.where("m.user_id", "=", row.mailbox)
					.executeTakeFirst();
				return {
					state: "unresolved",
					issue: filed ? "needs_partner_save" : "unverified_source",
					reason: filed
						? "use the authenticated partner action save"
						: "no accessible filed contribution",
				};
			},
		};
	}
	throw new Error("Legacy step candidates require resolved source identities");
}

export async function legacyStepCandidate(
	tx: Transaction<DB>,
	value: unknown,
): Promise<Candidate> {
	const row = fact.parse(value);
	if (row.kind === "mail_action") return nextStepCandidate(row);
	const { deal, source, vacancy } = row;
	const key = { id: row.id };
	const slot = { deal_id: deal, item_title: null, call_activity_id: null };
	const owner = await resolveOutsideId(tx, {
		kind: "party_id",
		source: "old_system",
		value: row.legacyOwner,
		preserved: null,
	});
	return {
		table: "next_step",
		deal,
		source,
		key,
		vacancy,
		slots: [slot],
		after: {
			...key,
			...slot,
			owner_party_id: owner,
			what: row.what,
			due_on: row.dueOn,
			hold_until: row.kind === "legacy_action" ? row.holdUntil : null,
		},
		check: async (locked) => {
			const mapped = await resolveOutsideId(locked, {
				kind: "deal_id",
				source: "old_system",
				value: row.legacyDeal,
				preserved: row.legacyDeal,
			});
			if (
				mapped !== deal ||
				!owner ||
				!(await locked
					.selectFrom("app_user")
					.select("id")
					.where("id", "=", owner)
					.executeTakeFirst())
			) {
				return {
					state: "unresolved",
					issue: "missing_identity",
					reason: "missing or conflicting deal or partner identity",
				};
			}
			const open = await locked
				.selectFrom("next_step")
				.select("id")
				.where("deal_id", "=", deal)
				.where("status", "=", "open")
				.where("item_title", "is", null)
				.where("call_activity_id", "is", null)
				.where("id", "!=", row.id)
				.executeTakeFirst();
			if (open)
				return {
					state: "protected",
					reason: "an existing ordinary action owns the slot",
				};
			const ended = await locked
				.selectFrom("next_step")
				.select("id")
				.where("id", "=", row.id)
				.where("deal_id", "=", deal)
				.where("status", "!=", "open")
				.executeTakeFirst();
			if (ended)
				return { state: "protected", reason: "the exact action was resolved" };
			if (
				!row.dueOn ||
				(row.kind === "legacy_note"
					? !row.commitment
					: row.status !== "open" || row.itemTitle !== null)
			) {
				return {
					state: "unresolved",
					issue: "unverified_source",
					reason:
						"source does not prove an open ordinary action and its own day",
				};
			}
		},
	};
}
