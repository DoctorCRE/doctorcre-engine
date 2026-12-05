import type { Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";
import {
	type Candidate,
	day,
	hydrationUuid,
	reviewedFact,
	sourceKey,
	uuid,
} from "./reconcile.ts";

const money = z.number().positive().max(999999999999.99).multipleOf(0.01);
const input = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		kind: z.literal("commission"),
		expected: money.nullable(),
		gross: money.nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("payment"),
		id: uuid.nullable(),
		installment: sourceKey.nullable(),
		amount: money,
		invoicedOn: day.nullable(),
		dueOn: day.nullable(),
		receivedOn: day.nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("invoice_evidence"),
		ref: sourceKey,
		payment: uuid.nullable(),
		emailDay: day,
	}),
]);

export async function invoiceCandidate(
	tx: Transaction<DB>,
	raw: unknown,
): Promise<Candidate> {
	const row = input.parse(raw);
	const { deal, source, vacancy } = row;
	if (row.kind === "commission") {
		const key = { deal_id: deal };
		return {
			table: "commission",
			deal,
			source,
			key,
			vacancy,
			after: { ...key, expected: row.expected, gross: row.gross },
			check: async (locked) => {
				if (row.expected === null && row.gross === null) {
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "no exact commission amount",
					};
				}
				if (
					row.gross !== null &&
					!(await locked
						.selectFrom("deal as d")
						.innerJoin(
							"commission_tier as tier",
							"tier.user_id",
							"d.owner_user_id",
						)
						.select("tier.user_id")
						.where("d.id", "=", deal)
						.where("tier.from_deal", "=", 1)
						.executeTakeFirst())
				) {
					return {
						state: "unresolved",
						issue: "missing_prerequisite",
						reason:
							"gross commission needs the closing partner's existing ladder",
					};
				}
			},
		};
	}
	if (row.kind === "payment") {
		const key = { id: row.id ?? hydrationUuid("commission_payment", source) };
		return {
			table: "commission_payment",
			deal,
			source,
			key,
			vacancy,
			after: {
				...key,
				deal_id: deal,
				amount: row.amount,
				invoiced_on: row.invoicedOn,
				due_on: row.dueOn,
				received_on: row.receivedOn,
			},
			dependencies: [{ table: "commission", key: { deal_id: deal } }],
			check: async (locked) => {
				if (!row.installment)
					return {
						state: "unresolved",
						issue: "ambiguous_match",
						reason: "installment identity is ambiguous",
					};
				const payment = await locked
					.selectFrom("commission_payment")
					.select(["id", "invoiced_on", "received_on"])
					.where("deal_id", "=", deal)
					.where("id", "=", key.id)
					.executeTakeFirst();
				if (payment?.received_on && row.receivedOn !== payment.received_on) {
					return { state: "protected", reason: "a paid date is already saved" };
				}
				if (row.invoicedOn && !payment?.invoiced_on) {
					return {
						state: "unresolved",
						issue: "needs_partner_save",
						reason:
							"cohort-changing invoice day requires the existing partner invoice action",
					};
				}
				if (row.receivedOn && !payment?.received_on) {
					return {
						state: "unresolved",
						issue: "needs_partner_save",
						reason:
							"payment requires an exact separately recorded invoice and receipt",
					};
				}
			},
		};
	}
	const saved = await tx
		.selectFrom("invoice_email")
		.select(["id", "status", "deal_id", "payment_id", "email_date"])
		.where("evidence_ref", "=", row.ref)
		.executeTakeFirst();
	const key = { id: saved?.id ?? hydrationUuid("invoice_email", source) };
	return {
		table: "invoice_email",
		deal,
		source,
		key,
		vacancy: null,
		slots: [{ evidence_ref: row.ref }],
		after: {
			...key,
			evidence_ref: row.ref,
			email_date: row.emailDay,
			deal_id: saved?.status === "captured" ? null : deal,
			payment_id: saved?.status === "captured" ? null : row.payment,
		},
		check: async (locked) => {
			if (
				!row.payment ||
				!(await locked
					.selectFrom("commission_payment")
					.select("id")
					.where("id", "=", row.payment)
					.where("deal_id", "=", deal)
					.executeTakeFirst())
			) {
				return {
					state: "unresolved",
					issue: "missing_identity",
					reason: "invoice evidence needs an exact same-deal installment",
				};
			}
			if (!saved)
				return {
					state: "unresolved",
					issue: "missing_prerequisite",
					reason: "invoice evidence requires the existing mailbox capture",
				};
			if (saved.status === "undone")
				return { state: "protected", reason: "invoice application was undone" };
			if (
				saved.email_date !== row.emailDay ||
				(saved.status !== "captured" &&
					(saved.deal_id !== deal || saved.payment_id !== row.payment))
			) {
				return {
					state: "unresolved",
					issue: "contradictory_fact",
					reason: "captured invoice does not identify this payment and day",
				};
			}
			if (saved.status === "captured")
				return {
					state: "unresolved",
					issue: "needs_partner_save",
					reason: "captured invoice awaits the existing partner invoice action",
				};
		},
	};
}
