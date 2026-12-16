import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import type {
	InvoicePaidReceipt,
	MarkInvoicePaid,
} from "../shared/invoices.ts";
import { Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import {
	clearable,
	type Fitted,
	fit,
	isChangeId,
	isUuid,
	orNull,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange } from "./seen-change.ts";

const receipt = {
	idempotency_key: isUuid,
	commission_id: isUuid,
	base_version: orNull(isChangeId),
	received_on: isCalendarDate,
};

export async function markInvoicePaid(
	tx: Transaction<DB>,
	{
		commission_id,
		base_version,
		received_on,
	}: Omit<MarkInvoicePaid, "idempotency_key">,
	dealId?: string,
): Promise<InvoicePaidReceipt> {
	const payment = await tx
		.selectFrom("commission_payment")
		.select(["id", "deal_id", "invoiced_on", "received_on"])
		.select(sql<string>`current_date`.as("today"))
		.where("id", "=", commission_id)
		.forUpdate()
		.executeTakeFirst();
	if (!payment || (dealId !== undefined && payment.deal_id !== dealId))
		throw new SaveRefusal(new Refusal(404, "invoice_not_found"));

	const current = await latestChange(tx, "commission_payment", payment.id);
	if (base_version !== current)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version: current }),
		);
	if (!payment.invoiced_on || payment.received_on)
		throw new SaveRefusal(new Refusal(422, "invoice_not_unpaid"));
	if (received_on < payment.invoiced_on || received_on > payment.today)
		throw new SaveRefusal(new Refusal(422, "payment_date_out_of_range"));

	await tx
		.updateTable("commission_payment")
		.set({ received_on })
		.where("id", "=", payment.id)
		.execute();
	return {
		ok: true,
		id: payment.id,
		received_on,
		base_version: await latestChange(tx, "commission_payment", payment.id),
	};
}

const installment = {
	idempotency_key: isUuid,
	base_version: orNull(isChangeId),
	amount: (value: unknown): value is string =>
		typeof value === "string" &&
		/^0*\d{1,12}(?:\.\d{1,2})?$/.test(value) &&
		Number(value) > 0,
	invoiced_on: orNull(isCalendarDate),
	due_on: clearable(isCalendarDate),
};

type Installment = Fitted<typeof installment> & { deal_id: string };

async function addCommissionInstallment(
	tx: Transaction<DB>,
	request: Installment,
) {
	const { deal_id, amount, base_version, invoiced_on, due_on = null } = request;
	const deal = await tx
		.selectFrom("deal")
		.select(sql<string>`current_date::text`.as("today"))
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "deal_not_found"));

	const { current_version } = await tx
		.selectFrom("change as c")
		.select(sql<number | null>`max(c.id)::float8`.as("current_version"))
		.where("c.table_name", "=", "commission_payment")
		.where(sql<boolean>`(
			c.new_value @> jsonb_build_object('deal_id', ${deal_id}::uuid)
			or c.old_value @> jsonb_build_object('deal_id', ${deal_id}::uuid)
			or c.record in (select jsonb_build_object('id', id) from commission_payment where deal_id = ${deal_id})
		)`)
		.executeTakeFirstOrThrow();
	if (base_version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
	if (invoiced_on !== null && due_on !== null && due_on < invoiced_on)
		throw new SaveRefusal(new Refusal(422, "due_date_before_invoice"));
	if (invoiced_on !== null && invoiced_on > deal.today)
		throw new SaveRefusal(new Refusal(422, "invoice_date_in_future"));

	await tx
		.insertInto("commission")
		.values({ deal_id, gross: null, changed_at: sql<string>`now()` })
		.onConflict((conflict) => conflict.column("deal_id").doNothing())
		.execute();
	const payment = await tx
		.insertInto("commission_payment")
		.values({
			deal_id,
			amount,
			invoiced_on,
			due_on,
			changed_at: sql<string>`now()`,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	try {
		await sql`set constraints commission_adds_up immediate`.execute(tx);
	} catch (error) {
		if (
			error instanceof pg.DatabaseError &&
			error.constraint === "commission_payments_within_gross"
		)
			throw new SaveRefusal(new Refusal(422, "payments_exceed_gross"));
		throw error;
	}
	const saved = await tx
		.selectFrom("change")
		.select("id")
		.where("table_name", "=", "commission_payment")
		.where("record", "=", { id: payment.id })
		.orderBy("id", "desc")
		.executeTakeFirstOrThrow();
	return { ok: true, id: payment.id, base_version: Number(saved.id) };
}

export const invoicePayment = new Hono<NextSaveEnv>()
	.post("/invoices/mark-paid", (c) =>
		answerNextSave(
			c,
			"record-commission-receipt",
			(body) =>
				fit(body, receipt, [
					"idempotency_key",
					"commission_id",
					"base_version",
					"received_on",
				]),
			(tx, request) => markInvoicePaid(tx, request),
		),
	)
	.post("/deals/:deal/commission-installments", async (c) => {
		const deal_id = c.req.param("deal");
		if (!isUuid(deal_id)) return refuse(c, new Refusal(404, "deal_not_found"));
		return answerNextSave(
			c,
			"record-commission-installment",
			(body) => {
				if (body.amount !== undefined && !installment.amount(body.amount))
					return new Refusal(422, "invalid_amount");
				const parsed = fit(body, installment, [
					"idempotency_key",
					"base_version",
					"amount",
					"invoiced_on",
				]);
				return parsed instanceof Refusal ? parsed : { ...parsed, deal_id };
			},
			addCommissionInstallment,
		);
	});
