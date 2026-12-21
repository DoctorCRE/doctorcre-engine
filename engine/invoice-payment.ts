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

// The business runs on Central time, so "today" is the Central calendar day.
const centralToday = sql<string>`(now() at time zone 'America/Chicago')::date::text`;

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
		.select(centralToday.as("today"))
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

const isInstallmentAmount = (value: unknown): value is string =>
	typeof value === "string" &&
	/^0*\d{1,12}(?:\.\d{1,2})?$/.test(value) &&
	Number(value) > 0;

const installment = {
	idempotency_key: isUuid,
	base_version: orNull(isChangeId),
	amount: isInstallmentAmount,
	invoiced_on: orNull(isCalendarDate),
	due_on: clearable(isCalendarDate),
};

type Installment = Fitted<typeof installment> & { deal_id: string };

function installmentDaysRefusal(
	{
		invoiced_on,
		due_on,
		received_on,
	}: Record<"invoiced_on" | "due_on" | "received_on", string | null>,
	today: string,
): Refusal | null {
	if (invoiced_on !== null && invoiced_on > today)
		return new Refusal(422, "invoice_date_in_future");
	if (invoiced_on !== null && due_on !== null && due_on < invoiced_on)
		return new Refusal(422, "due_date_before_invoice");
	if (
		received_on !== null &&
		(invoiced_on === null || received_on < invoiced_on || received_on > today)
	)
		return new Refusal(422, "payment_date_out_of_range");
	return null;
}

async function checkGross(tx: Transaction<DB>) {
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
}

async function addCommissionInstallment(
	tx: Transaction<DB>,
	request: Installment,
) {
	const { deal_id, amount, base_version, invoiced_on, due_on = null } = request;
	const deal = await tx
		.selectFrom("deal")
		.select(centralToday.as("today"))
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
	const refused = installmentDaysRefusal(
		{ invoiced_on, due_on, received_on: null },
		deal.today,
	);
	if (refused) throw new SaveRefusal(refused);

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
	await checkGross(tx);
	const saved = await tx
		.selectFrom("change")
		.select("id")
		.where("table_name", "=", "commission_payment")
		.where("record", "=", { id: payment.id })
		.orderBy("id", "desc")
		.executeTakeFirstOrThrow();
	return { ok: true, id: payment.id, base_version: Number(saved.id) };
}

// An undone receipt stays recorded, so the nightly job never applies it again.
async function releaseReceipts(
	tx: Transaction<DB>,
	paymentId: string,
	detach: boolean,
) {
	await tx
		.updateTable("payment_receipt_email")
		.set(
			detach
				? { status: "undone", deal_id: null, payment_id: null }
				: { status: "undone" },
		)
		.where("payment_id", "=", paymentId)
		.$if(!detach, (query) =>
			query.where("status", "in", ["applied", "attached"]),
		)
		.execute();
}

export async function deleteInstallment(
	tx: Transaction<DB>,
	paymentId: string,
) {
	// An attached invoice shares its application's installment, so an applied one marks every active invoice.
	const invoice = await tx
		.selectFrom("invoice_email")
		.select("id")
		.where("payment_id", "=", paymentId)
		.where("status", "in", ["captured", "applied"])
		.limit(1)
		.executeTakeFirst();
	if (invoice)
		throw new SaveRefusal(new Refusal(422, "installment_has_invoice_email"));
	await tx
		.updateTable("invoice_email")
		.set({ payment_id: null })
		.where("payment_id", "=", paymentId)
		.execute();
	await releaseReceipts(tx, paymentId, true);
	await tx
		.deleteFrom("commission_payment")
		.where("id", "=", paymentId)
		.execute();
}

export async function clearInstallmentPayment(
	tx: Transaction<DB>,
	paymentId: string,
) {
	await releaseReceipts(tx, paymentId, false);
	await tx
		.updateTable("commission_payment")
		.set({ received_on: null })
		.where("id", "=", paymentId)
		.execute();
}

const installmentChange = {
	idempotency_key: isUuid,
	base_version: orNull(isChangeId),
};

const installmentEdit = {
	...installmentChange,
	amount: isInstallmentAmount,
	invoiced_on: orNull(isCalendarDate),
	due_on: orNull(isCalendarDate),
	received_on: orNull(isCalendarDate),
};

type InstallmentTarget = Fitted<typeof installmentChange> & {
	deal_id: string;
	payment_id: string;
};

async function lockInstallment(
	tx: Transaction<DB>,
	{ deal_id, payment_id, base_version }: InstallmentTarget,
) {
	const payment = await tx
		.selectFrom("commission_payment")
		.select("received_on")
		.select(centralToday.as("today"))
		.where("id", "=", payment_id)
		.where("deal_id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!payment) throw new SaveRefusal(new Refusal(404, "invoice_not_found"));
	const current = await latestChange(tx, "commission_payment", payment_id);
	if (base_version !== current)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version: current }),
		);
	return payment;
}

async function editInstallment(
	tx: Transaction<DB>,
	request: InstallmentTarget & Fitted<typeof installmentEdit>,
) {
	const { payment_id, amount, invoiced_on, due_on, received_on } = request;
	const payment = await lockInstallment(tx, request);
	const refused = installmentDaysRefusal(request, payment.today);
	if (refused) throw new SaveRefusal(refused);
	if (received_on === null && payment.received_on !== null)
		await releaseReceipts(tx, payment_id, false);
	await tx
		.updateTable("commission_payment")
		.set({ amount, invoiced_on, due_on, received_on })
		.where("id", "=", payment_id)
		.execute();
	await checkGross(tx);
	return {
		ok: true,
		id: payment_id,
		base_version: await latestChange(tx, "commission_payment", payment_id),
	};
}

async function removeInstallment(
	tx: Transaction<DB>,
	request: InstallmentTarget,
) {
	await lockInstallment(tx, request);
	await deleteInstallment(tx, request.payment_id);
	return { ok: true, id: request.payment_id };
}

const editFields = [
	"idempotency_key",
	"base_version",
	"amount",
	"invoiced_on",
	"due_on",
	"received_on",
] as const;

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
	})
	.post("/deals/:deal/commission-installments/:payment", async (c) => {
		const deal_id = c.req.param("deal");
		const payment_id = c.req.param("payment");
		if (!isUuid(deal_id) || !isUuid(payment_id))
			return refuse(c, new Refusal(404, "invoice_not_found"));
		return answerNextSave(
			c,
			"edit-commission-installment",
			(body) => {
				if (body.amount !== undefined && !isInstallmentAmount(body.amount))
					return new Refusal(422, "invalid_amount");
				const parsed = fit(body, installmentEdit, editFields);
				return parsed instanceof Refusal
					? parsed
					: { ...parsed, deal_id, payment_id };
			},
			editInstallment,
		);
	})
	.post("/deals/:deal/commission-installments/:payment/remove", async (c) => {
		const deal_id = c.req.param("deal");
		const payment_id = c.req.param("payment");
		if (!isUuid(deal_id) || !isUuid(payment_id))
			return refuse(c, new Refusal(404, "invoice_not_found"));
		return answerNextSave(
			c,
			"remove-commission-installment",
			(body) => {
				const parsed = fit(body, installmentChange, [
					"idempotency_key",
					"base_version",
				]);
				return parsed instanceof Refusal
					? parsed
					: { ...parsed, deal_id, payment_id };
			},
			removeInstallment,
		);
	});
