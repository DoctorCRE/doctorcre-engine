import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { criticalDatesOf } from "../deals/plan-read.ts";
import { dealInvoicePayments } from "../invoices.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { PartnerSession } from "../partner-auth.ts";
import { UUID } from "../uuid.ts";
import {
	type EvidenceRef,
	evidenceRef,
	type ProposalAction,
	proposalAction,
	requirementsHash,
	stepProofs,
} from "./actions.ts";
import {
	type Audience,
	hasLiveProposalGrant,
	withClaudeStore,
} from "./grants.ts";
import { dealSaveGuidance } from "./knowledge.ts";
import { claudeDeal, claudeDealSteps, dealLink } from "./reads.ts";

const evidenceItem = z.object({
	...evidenceRef.shape,
	label: z.string(),
	requirements_hash: requirementsHash,
});
export const storedReview = z.object({
	action: proposalAction,
	evidence: z.array(evidenceItem).min(1).max(5),
	step_evidence: z
		.array(evidenceItem.extend({ kind: z.literal("step") }))
		.max(2),
});
const uuid = z.string().regex(UUID);
export const receiptAnswer = z.object({
	result: z.discriminatedUnion("kind", [
		z.object({
			kind: z.enum(["activity", "next_step", "critical_date", "payment"]),
			id: uuid,
		}),
		z.object({
			kind: z.literal("complete_deal_actions"),
			id: uuid,
			completed: z
				.array(
					z.object({
						next_step_id: uuid,
						change_id: z.number().int().positive(),
					}),
				)
				.min(1)
				.max(2),
		}),
	]),
});
export type Result = z.infer<typeof receiptAnswer>["result"];

const resultKind = {
	add_deal_note: "activity",
	set_next_step: "next_step",
	complete_deal_actions: "complete_deal_actions",
	add_critical_date: "critical_date",
	mark_paid: "payment",
} satisfies Record<ProposalAction["kind"], Result["kind"]>;

function effects(action: ProposalAction) {
	switch (action.kind) {
		case "add_deal_note":
			return ["Add a note to the deal's activity."];
		case "set_next_step":
			return [
				action.seen_current_step || action.seen_call_follow_up
					? "Cancel the reviewed steps and add the new next step."
					: "Add the new next step.",
			];
		case "complete_deal_actions":
			return [
				action.outcome
					? "Complete the reviewed actions and record the quoted outcome on each."
					: "Complete the reviewed actions.",
			];
		case "add_critical_date":
			return ["Add and open the critical date on the deal."];
		case "mark_paid":
			return ["Mark the selected invoice paid on the received date."];
	}
}

export async function visibleRecords(
	db: Transaction<DB>,
	userId: string,
	{ action, evidence, step_evidence }: z.infer<typeof storedReview>,
	result: Result | undefined,
) {
	const dealId = action.deal_id;
	const record = evidence.find(
		({ kind, id }) => kind === "deal" && id === dealId,
	);
	if (
		!record ||
		evidence.some(({ kind, id }) => kind === "deal" && id !== dealId)
	)
		return null;
	if (!(await claudeDeal(db, dealId))) return null;

	const refs = [...evidence, ...step_evidence];
	const ids = (kind: EvidenceRef["kind"]) =>
		refs.filter((entry) => entry.kind === kind).map(({ id }) => id);
	const reviewedSteps = (stepProofs(action) ?? []).flatMap((step) =>
		step ? [step.next_step_id] : [],
	);
	if (
		reviewedSteps.length !== step_evidence.length ||
		reviewedSteps.some((id) => !step_evidence.some((step) => step.id === id))
	)
		return null;
	const steps = new Set(ids("step"));
	if (result?.kind === "next_step") steps.add(result.id);
	if (result?.kind === "complete_deal_actions") {
		if (result.id !== dealId) return null;
		for (const completed of result.completed) steps.add(completed.next_step_id);
	}
	if (steps.size) {
		const visible = await claudeDealSteps(db, dealId, userId)
			.clearSelect()
			.select("s.id")
			.where("s.id", "in", [...steps])
			.execute();
		if (visible.length !== steps.size) return null;
	}

	const dates = new Set(ids("critical_date"));
	if (result?.kind === "critical_date") dates.add(result.id);
	if (dates.size) {
		const visible = await criticalDatesOf(db, sql.val(dealId))
			.clearSelect()
			.select("cd.id")
			.where("cd.id", "in", [...dates])
			.execute();
		if (visible.length !== dates.size) return null;
	}

	const paymentIds = new Set(ids("payment"));
	if (action.kind === "mark_paid") {
		paymentIds.add(action.commission_id);
		if (result && result.id !== action.commission_id) return null;
	}
	const payments = paymentIds.size
		? await dealInvoicePayments(db, dealId)
				.where("p.id", "in", [...paymentIds])
				.execute()
		: [];
	if (payments.length !== paymentIds.size) return null;

	if (result?.kind === "activity") {
		const note = await db
			.selectFrom("activity as a")
			.innerJoin("activity_about as aa", "aa.activity_id", "a.id")
			.select("a.id")
			.where("a.kind", "=", "note")
			.where("a.id", "=", result.id)
			.where("aa.deal_id", "=", dealId)
			.executeTakeFirst();
		if (!note) return null;
	}
	const current = result
		? undefined
		: await dealSaveGuidance(db, userId, dealId);
	return {
		requirements_changed:
			current === null ||
			(!result && record.requirements_hash !== current?.requirements_hash),
		requirements: current?.save_requirements ?? [],
		record,
		payment:
			action.kind === "mark_paid"
				? payments.find(
						({ commission_id }) => commission_id === action.commission_id,
					)
				: undefined,
	};
}

export function savedProjection(
	proposal_id: string,
	origin: string,
	confirmedAt: string | null,
	action: ProposalAction | undefined,
	result: Result | undefined,
	visible: boolean,
) {
	return {
		status: "saved" as const,
		proposal_id,
		...(confirmedAt && { confirmed_at: new Date(confirmedAt).toISOString() }),
		...(visible &&
			action &&
			result?.kind === resultKind[action.kind] && {
				result: {
					...result,
					href:
						result.kind === "payment"
							? `${origin}/invoices`
							: dealLink(origin, action.deal_id),
				},
			}),
	};
}

type ReviewRequest = {
	id: string;
	target: Audience;
	session: PartnerSession;
	reader: string | undefined;
	writer: string | undefined;
	auth: string | undefined;
};

export async function readProposalReview({
	id,
	target,
	session,
	reader,
	writer,
	auth,
}: ReviewRequest) {
	if (!writer || !reader || !auth)
		throw new Error("Claude review database unavailable");
	const row = await nextTransaction(writer, "job", async (tx) => {
		await setNextReadViewer(tx, session.appUserId);
		return tx
			.selectFrom("claude_proposal as p")
			.leftJoin("save_receipt as r", (join) =>
				join
					.onRef("r.idempotency_key", "=", "p.save_key")
					.onRef("r.knowledge_user_id", "=", "p.owner_user_id")
					.on("r.knowledge_item_id", "is", null)
					.on("p.status", "=", "saved"),
			)
			.select([
				"p.id",
				"p.status",
				"p.expires_at",
				"p.grant_id",
				"p.save_key",
				"p.action",
				"p.evidence",
				"p.step_evidence",
				"r.answer",
				"r.created_at as confirmed_at",
			])
			.where("p.id", "=", id)
			.where("p.owner_user_id", "=", session.appUserId)
			.where("p.issuer", "=", target.issuer)
			.where("p.resource", "=", target.resource)
			.executeTakeFirst();
	});
	if (!row) return null;
	const proposal_id = row.id;
	const terminal = (status: string) => ({
		status,
		proposal_id,
		can_decide: false as const,
	});
	if (row.status !== "pending" && row.status !== "saved")
		return terminal(row.status);
	const deadline = new Date(row.expires_at);
	if (row.status === "pending") {
		if (deadline <= new Date()) return terminal("expired");
		const live = await withClaudeStore(auth, (db) =>
			hasLiveProposalGrant(db, target, session.appUserId, row.grant_id),
		);
		if (!live) return terminal("revoked");
	}

	const stored = storedReview.safeParse(row);
	const receipt = receiptAnswer.safeParse(row.answer);
	const result = receipt.data?.result;
	const visible =
		stored.success &&
		(await nextPartnerRead(reader, session.actor.slug, (db, userId) =>
			userId === session.appUserId
				? visibleRecords(db, userId, stored.data, result)
				: Promise.resolve(null),
		));
	const invoiceHref = `${target.issuer}/invoices`;
	if (row.status === "saved") {
		return {
			...savedProjection(
				proposal_id,
				target.issuer,
				row.confirmed_at,
				stored.data?.action,
				result,
				Boolean(visible),
			),
			can_decide: false as const,
		};
	}

	if (deadline <= new Date()) return terminal("expired");
	if (!visible || !stored.success) return terminal("unavailable");

	if (visible.requirements_changed) return terminal("stale");
	const { action, evidence, step_evidence } = stored.data;
	const href = dealLink(target.issuer, action.deal_id);
	const withLink = (item: z.infer<typeof evidenceItem>) => ({
		kind: item.kind,
		id: item.id,
		label: item.label,
		href: item.kind === "payment" ? invoiceHref : href,
	});
	const { payment } = visible;
	return {
		status: "pending",
		proposal_id,
		can_decide: true,
		record: withLink(visible.record),
		action,
		evidence: evidence.map(withLink),
		step_evidence: step_evidence.map(withLink),
		effects: [
			...effects(action),
			...visible.requirements.map(
				(rule) =>
					`Required by ${rule.title} (version ${rule.version}) — ${rule.notes}`,
			),
		],
		expires_at: deadline.toISOString(),
		save_key: row.save_key,
		...(payment && {
			payment: {
				commission_id: payment.commission_id,
				invoiced_on: payment.commission_invoiced_on,
				amount: payment.gross_amount,
				href: invoiceHref,
			},
		}),
	};
}
