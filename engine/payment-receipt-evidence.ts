import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { PaymentReceiptUndoReceipt } from "../shared/invoices.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import {
	clearInstallmentPayment,
	deleteInstallment,
} from "./invoice-payment.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import {
	type Fitted,
	fit,
	isInstant,
	isStoredText,
	isUuid,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange } from "./seen-change.ts";

const captureRequest = {
	idempotency_key: isUuid,
	evidence_ref: isStoredText,
	sender: isStoredText,
	deal_or_client_name: isStoredText,
	amount: (value: unknown): value is string =>
		typeof value === "string" &&
		/^0*\d{1,12}(?:\.\d{1,2})?$/.test(value) &&
		Number(value) > 0,
	occurred_at: isInstant,
};

const applyRequest = {
	idempotency_key: isUuid,
	deal_id: isUuid,
	payment_id: orNull(isUuid),
};

type Target = Pick<Fitted<typeof applyRequest>, "deal_id" | "payment_id">;
const receiptState = [
	"id as receipt_id",
	"deal_id",
	"payment_id",
	"status",
	"application_id",
] as const;

async function createReceivedInstallment(
	tx: Transaction<DB>,
	receipt: { deal_id: string; amount: string; email_date: string },
) {
	const { deal_id, amount, email_date } = receipt;
	await tx
		.insertInto("commission")
		.values({ deal_id, gross: null, changed_at: sql<string>`now()` })
		.onConflict((conflict) => conflict.column("deal_id").doNothing())
		.execute();
	const {
		rows: [payment],
	} = await sql<{ id: string }>`
		insert into commission_payment (deal_id, amount, invoiced_on, received_on)
		select deal_id, ${amount}::numeric, invoiced_on, ${email_date}::date
		from deal_invoiced where deal_id = ${deal_id}
		returning id
	`.execute(tx);
	if (!payment) throw new SaveRefusal(new Refusal(422, "receipt_needs_review"));
	return payment.id;
}

async function applyReceipt(
	tx: Transaction<DB>,
	{ receipt_id, deal_id, payment_id }: Target & { receipt_id: string },
) {
	const receipt = await tx
		.selectFrom("payment_receipt_email")
		.select([...receiptState, "amount"])
		.select(sql<string>`to_char(email_date, 'YYYY-MM-DD')`.as("email_date"))
		.where("id", "=", receipt_id)
		.forUpdate()
		.executeTakeFirst();
	if (!receipt) throw new SaveRefusal(new Refusal(404, "not_found"));
	const { amount, email_date, ...saved } = receipt;
	if (saved.status !== "captured") {
		if (saved.deal_id !== deal_id || saved.payment_id !== payment_id)
			throw new SaveRefusal(new Refusal(422, "receipt_target_changed"));
		return saved;
	}

	await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	const payment =
		payment_id === null
			? undefined
			: await tx
					.selectFrom("commission_payment")
					.select("received_on")
					.where("id", "=", payment_id)
					.where("deal_id", "=", deal_id)
					.forUpdate()
					.executeTakeFirst();

	const {
		rows: [target],
	} = await sql<Target>`
		select matched.deal_id, matched.payment_id from payment_receipt_email r
		cross join lateral payment_receipt_email_target(r) matched where r.id = ${receipt_id}
	`.execute(tx);
	if (!target) throw new SaveRefusal(new Refusal(422, "receipt_needs_review"));
	if (
		target.deal_id !== deal_id ||
		target.payment_id !== payment_id ||
		(payment_id !== null && !payment)
	)
		throw new SaveRefusal(new Refusal(422, "receipt_target_changed"));

	let state: {
		status: "applied" | "attached";
		payment_id: string;
		application_id: string | null;
		created_payment?: true;
	};
	if (payment_id === null) {
		const id = await createReceivedInstallment(tx, {
			deal_id,
			amount,
			email_date,
		});
		state = {
			status: "applied",
			payment_id: id,
			application_id: null,
			created_payment: true,
		};
	} else if (payment?.received_on) {
		const application = await tx
			.selectFrom("payment_receipt_email")
			.select("id")
			.where("payment_id", "=", payment_id)
			.where("status", "=", "applied")
			.where("email_date", "=", email_date)
			.where("amount", "=", amount)
			.orderBy("created_at")
			.orderBy("id")
			.executeTakeFirst();
		state = {
			status: "attached",
			payment_id,
			application_id: application?.id ?? null,
		};
	} else {
		await tx
			.updateTable("commission_payment")
			.set({ received_on: email_date })
			.where("id", "=", payment_id)
			.execute();
		state = { status: "applied", payment_id, application_id: null };
	}

	return tx
		.updateTable("payment_receipt_email")
		.set({ deal_id, ...state })
		.where("id", "=", receipt_id)
		.returning(receiptState)
		.executeTakeFirstOrThrow();
}

// The receipt's own save: its history row and whether that save created the installment, which
// receipts applied before `created_payment` existed show only in history.
async function receiptApplication(
	tx: Transaction<DB>,
	receipt_id: string,
	payment_id: string,
) {
	const {
		rows: [application],
	} = await sql<{ id: string; created_payment: boolean }>`
		select applied.id, exists (
			select from change inserted
			where inserted.table_name = 'commission_payment' and inserted.record = jsonb_build_object('id', ${payment_id}::uuid)
				and inserted.action = 'insert' and inserted.changed_by_job = 'lead_stage' and inserted.saved_in = applied.saved_in
		) as created_payment
		from change applied
		where applied.table_name = 'payment_receipt_email' and applied.record = jsonb_build_object('id', ${receipt_id}::uuid)
			and applied.action = 'update' and applied.new_value ->> 'status' = 'applied'
		order by applied.id desc limit 1
	`.execute(tx);
	return application;
}

async function undoReceipt(
	tx: Transaction<DB>,
	receipt_id: string,
): Promise<PaymentReceiptUndoReceipt> {
	const receipt = await tx
		.selectFrom("payment_receipt_email")
		.select(["status", "payment_id", "created_payment"])
		.where("id", "=", receipt_id)
		.forUpdate()
		.executeTakeFirst();
	if (!receipt) throw new SaveRefusal(new Refusal(404, "not_found"));
	const { payment_id } = receipt;
	if (receipt.status !== "applied" || !payment_id)
		throw new SaveRefusal(new Refusal(422, "receipt_not_applied"));
	await tx
		.selectFrom("commission_payment")
		.select("id")
		.where("id", "=", payment_id)
		.forUpdate()
		.executeTakeFirstOrThrow();
	const application = await receiptApplication(tx, receipt_id, payment_id);
	const latest = await latestChange(tx, "commission_payment", payment_id);
	// Any later save to the installment stands; only the receipt's own effect is reversed.
	if (!application || (latest ?? 0) > Number(application.id))
		throw new SaveRefusal(new Refusal(422, "receipt_superseded"));

	const created = receipt.created_payment || application.created_payment;
	if (created) await deleteInstallment(tx, payment_id);
	else await clearInstallmentPayment(tx, payment_id);
	return { ok: true, receipt_id, payment_id, payment_removed: created };
}

export const paymentReceiptUndo = new Hono<NextSaveEnv>().post(
	"/payment-receipt-emails/:id/undo",
	async (c) => {
		const receipt_id = c.req.param("id");
		if (!isUuid(receipt_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"undo-payment-receipt-email",
			(body) => {
				const request = fit(body, { idempotency_key: isUuid }, [
					"idempotency_key",
				]);
				return request instanceof Refusal
					? request
					: { ...request, receipt_id };
			},
			(tx, request) => undoReceipt(tx, request.receipt_id),
		);
	},
);

export const paymentReceiptEvidence = new Hono<NextSaveEnv>()
	.get("/payment-receipt-emails/senders", async (c) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		if (!stamp.for_user)
			return refuse(c, new Refusal(422, "actor_not_provisioned"));
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const result = await nextTransaction(
				reader.connectionString,
				"read",
				async (tx) => {
					await stampNextSave(tx, stamp);
					return tx
						.selectFrom("payment_receipt_mailbox")
						.select(
							sql<
								string[]
							>`coalesce(array_agg(address::text order by address), '{}')`.as(
								"senders",
							),
						)
						.executeTakeFirstOrThrow();
				},
			);
			return c.json(result);
		} catch (error) {
			return refuse(
				c,
				error instanceof SaveRefusal
					? error.refusal
					: new Refusal(503, "database_unavailable"),
			);
		}
	})
	.post("/payment-receipt-emails", async (c) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		if (!stamp.for_user)
			return refuse(c, new Refusal(422, "actor_not_provisioned"));
		return answerNextSave(
			c,
			"capture-payment-receipt-email",
			(body) =>
				fit(body, captureRequest, [
					"idempotency_key",
					"evidence_ref",
					"sender",
					"deal_or_client_name",
					"amount",
					"occurred_at",
				]),
			async (
				tx,
				{ evidence_ref, sender, deal_or_client_name, amount, occurred_at },
			) => {
				const {
					rows: [inserted],
				} = await sql<{ receipt_id: string }>`
					insert into payment_receipt_email
						(evidence_ref, sender, deal_or_client_name, amount, occurred_at, email_date)
					values (${evidence_ref}, ${sender.trim().toLowerCase()}, ${deal_or_client_name},
						${amount}, ${occurred_at}, ${occurred_at.slice(0, 10)})
					on conflict (evidence_ref) do nothing returning id as receipt_id
				`.execute(tx);
				const saved =
					inserted ??
					(await tx
						.selectFrom("payment_receipt_email")
						.select("id as receipt_id")
						.where("evidence_ref", "=", evidence_ref)
						.executeTakeFirstOrThrow());
				return { ...saved, evidence_ref };
			},
		);
	})
	.get("/payment-receipt-emails", async (c) => {
		if (c.get("stamp").job !== "lead_stage")
			return refuse(c, new Refusal(403, "unknown_job"));
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const rows = await nextTransaction(
				reader.connectionString,
				"read",
				(tx) =>
					tx
						.selectFrom("payment_receipt_email")
						.leftJoinLateral(
							sql<Target>`payment_receipt_email_target(payment_receipt_email)`.as(
								"matched",
							),
							(join) => join.onTrue(),
						)
						.leftJoin("deal", "deal.id", "matched.deal_id")
						.leftJoin("app_user", "app_user.id", "deal.owner_user_id")
						.select([
							"payment_receipt_email.id as receipt_id",
							"evidence_ref",
							"sender",
							"deal_or_client_name",
							"amount",
							"matched.deal_id",
							"matched.payment_id",
							"app_user.slug as for_user",
						])
						.select((eb) => [
							isoMillis(eb.ref("occurred_at")).as("occurred_at"),
							sql<string>`to_char(email_date, 'YYYY-MM-DD')`.as("email_date"),
						])
						.where("payment_receipt_email.status", "=", "captured")
						.orderBy("payment_receipt_email.occurred_at")
						.orderBy("payment_receipt_email.id")
						.execute(),
			);
			return c.json({
				receipts: rows.map(
					({ deal_id, payment_id, for_user, ...evidence }) => ({
						...evidence,
						target:
							deal_id && for_user ? { deal_id, payment_id, for_user } : null,
					}),
				),
			});
		} catch {
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	})
	.post("/payment-receipt-emails/:id/apply", async (c) => {
		const stamp = c.get("stamp");
		if (stamp.job !== "lead_stage")
			return refuse(c, new Refusal(403, "unknown_job"));
		if (!stamp.for_user)
			return refuse(c, new Refusal(422, "actor_not_provisioned"));
		const receipt_id = c.req.param("id");
		if (!isUuid(receipt_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"apply-payment-receipt-email",
			(body) => {
				const request = fit(body, applyRequest, [
					"idempotency_key",
					"deal_id",
					"payment_id",
				]);
				return request instanceof Refusal
					? request
					: {
							...request,
							receipt_id: receipt_id.toLowerCase(),
							deal_id: request.deal_id.toLowerCase(),
							payment_id: request.payment_id?.toLowerCase() ?? null,
						};
			},
			applyReceipt,
		);
	});
