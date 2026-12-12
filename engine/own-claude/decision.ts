import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { addCriticalDate } from "../deals/critical-dates.ts";
import { saveDocNote } from "../doc-record-save.ts";
import { failureKind, sqlState } from "../failure.ts";
import { markInvoicePaid } from "../invoice-payment.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { saveNextChange } from "../next-save.ts";
import {
	completeReviewedDealActions,
	lockSubject,
	replaceReviewedDealStep,
} from "../next-steps.ts";
import type { PartnerSession } from "../partner-auth.ts";
import { SaveRefusal } from "../save.ts";
import { UUID } from "../uuid.ts";
import { type ProposalAction, stepProofs } from "./actions.ts";
import type { Audience } from "./grants.ts";
import { dealLink } from "./reads.ts";
import {
	type Result,
	receiptAnswer,
	savedProjection,
	storedReview,
	visibleRecords,
} from "./review.ts";

const uuid = z.string().regex(UUID).toLowerCase();
export const decisionRequest = z.strictObject({
	proposal_id: uuid,
	decision: z.enum(["confirm", "decline"]),
	save_key: uuid,
});
type Decision = z.infer<typeof decisionRequest>;
type Stored = z.infer<typeof storedReview>;

async function writeAction(
	tx: Transaction<DB>,
	action: ProposalAction,
	saveKey: string,
): Promise<Result> {
	const { deal_id } = action;
	switch (action.kind) {
		case "add_deal_note":
			return {
				kind: "activity",
				id: await saveDocNote(
					tx,
					{ kind: "deal", id: deal_id },
					action.text,
					saveKey,
				),
			};
		case "set_next_step": {
			const { next_step_id } = await replaceReviewedDealStep(
				tx,
				deal_id,
				[action.seen_current_step, action.seen_call_follow_up],
				action,
			);
			return { kind: "next_step", id: next_step_id };
		}
		case "complete_deal_actions": {
			const proofs = stepProofs(action);
			if (!proofs) throw new Error("Completion is missing its step proofs");
			const completed = await completeReviewedDealActions(
				tx,
				deal_id,
				proofs,
				action.outcome,
			);
			return { kind: "complete_deal_actions", id: deal_id, completed };
		}
		case "add_critical_date": {
			const { kind_label, due_on, source, note } = action;
			const kind = kind_label.toLowerCase().replaceAll(" ", "_");
			const { critical_date_id } = await addCriticalDate(tx, {
				deal_id,
				kind: kind === "lease_expiration" ? "lease_end" : kind,
				due_on,
				source,
				note,
			});
			return { kind: "critical_date", id: critical_date_id };
		}
		case "mark_paid": {
			const { id } = await markInvoicePaid(tx, action, deal_id);
			return { kind: "payment", id };
		}
	}
}

async function lockEvidence(tx: Transaction<DB>, { action, evidence }: Stored) {
	const refs = (kind: Stored["evidence"][number]["kind"]) =>
		evidence.filter((entry) => entry.kind === kind).map(({ id }) => id);
	const steps = stepProofs(action) ? [] : refs("step");
	const dates = refs("critical_date");
	const payments = refs("payment");
	if (action.kind === "mark_paid") payments.push(action.commission_id);
	const lock = (
		table: "next_step" | "critical_date" | "commission_payment",
		ids: string[],
	) =>
		tx
			.selectFrom(table)
			.select("id")
			.where("deal_id", "=", action.deal_id)
			.where("id", "in", ids)
			.orderBy("id");
	if (steps.length) await lock("next_step", steps).forShare().execute();
	if (dates.length) await lock("critical_date", dates).forShare().execute();
	if (payments.length)
		await lock("commission_payment", payments).forUpdate().execute();
}

type PendingRefusal = "expired" | "revoked" | "stale" | "refused";
class DecisionRefusal extends Error {
	readonly status: PendingRefusal;
	constructor(status: PendingRefusal) {
		super(status);
		this.status = status;
	}
}

function refusedStatus(error: unknown): PendingRefusal | undefined {
	if (error instanceof DecisionRefusal) return error.status;
	if (error instanceof SaveRefusal && error.refusal.status < 500) {
		return [
			"version_conflict",
			"open_step_exists",
			"invoice_not_unpaid",
		].includes(error.refusal.error)
			? "stale"
			: "refused";
	}
	if (sqlState(error)?.startsWith("23")) return "refused";
}

async function deadlineStatus(
	tx: Transaction<DB>,
	deadline: string,
	grantDeadline: string | null,
) {
	const {
		rows: [row],
	} = await sql<{ expired: boolean; grant_live: boolean }>`
		select ${deadline}::timestamptz <= clock_timestamp() as expired,
			coalesce(${grantDeadline}::timestamptz > clock_timestamp(), false) as grant_live
	`.execute(tx);
	if (!row) throw new Error("Decision clock unavailable");
	return row;
}

export async function decideProposal(
	{ proposal_id, decision, save_key }: Decision,
	{
		target,
		session,
		reader,
		writer,
	}: {
		target: Audience;
		session: PartnerSession;
		reader: string | undefined;
		writer: string | undefined;
	},
) {
	if (!writer || !reader)
		throw new Error("Claude decision database unavailable");
	const owner = session.appUserId;
	const terminal = (status: string) => ({
		body: { status, proposal_id },
		status: 200 as const,
	});
	return nextTransaction(writer, "save", async (tx) => {
		await setNextReadViewer(tx, owner);
		const owned = tx
			.selectFrom("claude_proposal")
			.where("id", "=", proposal_id)
			.where("owner_user_id", "=", owner)
			.where("issuer", "=", target.issuer)
			.where("resource", "=", target.resource);
		const identity = await owned
			.select(["grant_id", "save_key"])
			.executeTakeFirst();
		if (!identity)
			return { body: { error: "unavailable" }, status: 404 as const };
		if (identity.save_key !== save_key)
			return { body: { error: "key_reuse" }, status: 409 as const };

		const {
			rows: [grant],
		} = await sql<{ deadline: string | null }>`
			select lock_claude_decision_grant(${identity.grant_id}, ${owner}, ${target.issuer}, ${target.resource}) as deadline
		`.execute(tx);
		const row = await owned
			.select(["action", "evidence", "step_evidence", "status", "expires_at"])
			.forUpdate()
			.executeTakeFirst();
		if (!row) return { body: { error: "unavailable" }, status: 404 as const };
		const update = async (status: PendingRefusal | "denied" | "saved") => {
			await tx
				.updateTable("claude_proposal")
				.set({ status })
				.where("id", "=", proposal_id)
				.returning("status")
				.executeTakeFirstOrThrow();
			return terminal(status);
		};
		const checkDeadline = () =>
			deadlineStatus(tx, row.expires_at, grant?.deadline ?? null);
		const assertLive = async () => {
			const now = await checkDeadline();
			if (now.expired) throw new DecisionRefusal("expired");
			if (!now.grant_live) throw new DecisionRefusal("revoked");
		};
		const clock = await checkDeadline();
		const stored = storedReview.safeParse(row);

		const saved = async (replay: boolean) => {
			const receipt = await tx
				.selectFrom("save_receipt")
				.select(["answer", "created_at"])
				.where("idempotency_key", "=", save_key)
				.where("knowledge_user_id", "=", owner)
				.where("knowledge_item_id", "is", null)
				.executeTakeFirstOrThrow();
			const result = receiptAnswer.safeParse(receipt.answer).data?.result;
			const visible =
				stored.success &&
				result &&
				(replay
					? await nextPartnerRead(reader, session.actor.slug, (db, userId) =>
							userId === owner
								? visibleRecords(db, owner, stored.data, result)
								: Promise.resolve(null),
						)
					: await visibleRecords(tx, owner, stored.data, result));
			const body = savedProjection(
				proposal_id,
				target.issuer,
				receipt.created_at,
				stored.data?.action,
				result,
				Boolean(visible),
			);
			return { body, status: 200 as const };
		};

		if (row.status === "saved") {
			if (!clock.grant_live) return terminal("revoked");
			const receipt = await saved(true);
			return (await checkDeadline()).grant_live ? receipt : terminal("revoked");
		}
		if (row.status !== "pending") return terminal(row.status);
		if (clock.expired) return update("expired");
		if (!clock.grant_live) return update("revoked");
		if (decision === "decline") return update("denied");
		if (!stored.success) return update("refused");

		const { action } = stored.data;
		let visibleTarget = false;
		await sql`savepoint claude_action`.execute(tx);
		try {
			await saveNextChange(
				tx,
				{
					stamp: { user: session.actor.slug },
					verb: "claude-confirmation",
					args: { proposal_id, idempotency_key: save_key },
					partnerReceipt: true,
				},
				async () => {
					await lockSubject(tx, { kind: "deal", id: action.deal_id });
					await lockEvidence(tx, stored.data);
					await assertLive();
					const visible = await visibleRecords(
						tx,
						owner,
						stored.data,
						undefined,
					);
					if (!visible || visible.requirements_changed)
						throw new DecisionRefusal("stale");
					visibleTarget = true;
					return { result: await writeAction(tx, action, save_key) };
				},
			);
			await assertLive();
			await update("saved");
			await sql`set constraints all immediate`.execute(tx);
			return await saved(false);
		} catch (error) {
			const status = refusedStatus(error);
			if (!status) {
				console.warn("Claude confirmation failed", failureKind(error));
				throw error;
			}
			await sql`rollback to savepoint claude_action`.execute(tx);
			const refusal = await update(status);
			if (
				!visibleTarget ||
				(status !== "stale" && status !== "refused") ||
				!(await visibleRecords(tx, owner, stored.data, undefined))
			)
				return refusal;
			return {
				...refusal,
				body: {
					...refusal.body,
					reason:
						error instanceof SaveRefusal
							? error.refusal.error
							: "database_refused_the_statement",
					record: {
						kind: "deal",
						id: action.deal_id,
						href: dealLink(target.issuer, action.deal_id),
					},
				},
			};
		}
	});
}
