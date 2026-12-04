import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import type {
	HeldInvoices,
	InvoiceApplicationReceipt,
} from "../shared/invoices.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { fit, isChangeId, isUuid, orNull } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { latestChange } from "./seen-change.ts";

const undo = { idempotency_key: isUuid };
const apply = { ...undo, deal_id: isUuid, payment_id: isUuid };

type InvoiceMove =
	| { status: "applied"; deal_id: string; payment_id: string }
	| { status: "undone" };

async function moveInvoice(
	tx: Transaction<DB>,
	invoiceId: string,
	move: InvoiceMove,
): Promise<InvoiceApplicationReceipt> {
	const invoice = await tx
		.updateTable("invoice_email")
		.set(move)
		.where("id", "=", invoiceId)
		.returning([
			"id as invoice_id",
			"deal_id",
			"payment_id",
			"status",
			"application_id",
		])
		.executeTakeFirst()
		.catch((error: unknown) => {
			if (
				error instanceof pg.DatabaseError &&
				error.constraint === "invoice_email_undo_unpaid"
			)
				throw new SaveRefusal(new Refusal(422, "invoice_already_paid"));
			throw error;
		});
	if (!invoice) throw new SaveRefusal(new Refusal(404, "not_found"));
	return invoice;
}

export const invoiceJobs = new Hono<NextSaveEnv>().post(
	"/invoice-emails/:id/apply",
	async (c) => {
		if (c.get("stamp").job !== "lead_stage")
			return refuse(c, new Refusal(403, "unknown_job"));
		const invoice_id = c.req.param("id");
		if (!isUuid(invoice_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"apply-invoice-email",
			(body) => {
				const request = fit(body, apply, [
					"idempotency_key",
					"deal_id",
					"payment_id",
				]);
				return request instanceof Refusal
					? request
					: { ...request, invoice_id };
			},
			(tx, { invoice_id, deal_id, payment_id }) =>
				moveInvoice(tx, invoice_id, { status: "applied", deal_id, payment_id }),
		);
	},
);

export const invoiceUndo = new Hono<NextSaveEnv>().post(
	"/invoice-emails/:id/undo",
	async (c) => {
		const invoice_id = c.req.param("id");
		if (!isUuid(invoice_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"undo-invoice-email",
			(body) => {
				const request = fit(body, undo, ["idempotency_key"]);
				return request instanceof Refusal
					? request
					: { ...request, invoice_id };
			},
			(tx, { invoice_id }) => moveInvoice(tx, invoice_id, { status: "undone" }),
		);
	},
);

async function readHeldInvoices(tx: Transaction<DB>, dealId: string) {
	const deal = await tx
		.selectFrom("deal")
		.select("name")
		.where("id", "=", dealId)
		.executeTakeFirst();
	if (!deal) return new Refusal(404, "not_found");

	const invoices = await tx
		.selectFrom("invoice_email")
		.select([
			"id as invoice_id",
			"evidence_ref",
			"sender",
			"deal_name",
			"client_name",
			"property_address",
		])
		.select((eb) => [
			isoMillis(eb.ref("occurred_at")).as("occurred_at"),
			sql<string>`email_date::text`.as("email_date"),
			sql<"captured">`status`.as("status"),
		])
		.where("status", "=", "captured")
		.where(sql<boolean>`invoice_name(deal_name) = invoice_name(${deal.name})`)
		.orderBy("occurred_at")
		.orderBy("id")
		.execute();
	const payments = await tx
		.selectFrom("commission_payment as payment")
		.select([
			"payment.id as payment_id",
			"payment.amount",
			sql<number | null>`(select max(id)::float8 from change
				where table_name = 'commission_payment' and record = jsonb_build_object('id', payment.id))`.as(
				"base_version",
			),
		])
		.where("payment.deal_id", "=", dealId)
		.orderBy("payment.due_on")
		.orderBy("payment.id")
		.execute();
	return { invoices, payments } satisfies HeldInvoices;
}

const heldSelection = {
	...undo,
	payment_id: isUuid,
	base_version: orNull(isChangeId),
};

export const heldInvoices = new Hono<NextSaveEnv>()
	.get("/deals/:deal/held-invoices", async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const result = await nextTransaction(
				reader.connectionString,
				"read",
				(tx) => readHeldInvoices(tx, deal),
			);
			return result instanceof Refusal ? refuse(c, result) : c.json(result);
		} catch {
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	})
	.post("/deals/:deal/held-invoices/:invoice/apply", async (c) => {
		const deal_id = c.req.param("deal");
		const invoice_id = c.req.param("invoice");
		if (!isUuid(deal_id) || !isUuid(invoice_id))
			return refuse(c, new Refusal(404, "not_found"));

		return answerNextSave(
			c,
			"apply-held-invoice",
			(body) => {
				const request = fit(body, heldSelection, [
					"idempotency_key",
					"payment_id",
					"base_version",
				]);
				return request instanceof Refusal
					? request
					: { ...request, deal_id, invoice_id };
			},
			async (tx, { invoice_id, deal_id, payment_id, base_version }) => {
				const invoice = await tx
					.selectFrom("invoice_email")
					.select("deal_name")
					.where("id", "=", invoice_id)
					.where("status", "=", "captured")
					.forUpdate()
					.executeTakeFirst();
				if (!invoice) throw new SaveRefusal(new Refusal(404, "not_found"));
				const deal = await tx
					.selectFrom("deal")
					.select("id")
					.where("id", "=", deal_id)
					.where(
						sql<boolean>`invoice_name(name) = invoice_name(${invoice.deal_name})`,
					)
					.forUpdate()
					.executeTakeFirst();
				if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
				const payment = await tx
					.selectFrom("commission_payment")
					.select("id")
					.where("id", "=", payment_id)
					.where("deal_id", "=", deal_id)
					.forUpdate()
					.executeTakeFirst();
				if (!payment)
					throw new SaveRefusal(new Refusal(404, "invoice_not_found"));
				const current = await latestChange(
					tx,
					"commission_payment",
					payment_id,
				);
				if (base_version !== current)
					throw new SaveRefusal(
						new Refusal(409, "version_conflict", { current_version: current }),
					);
				return moveInvoice(tx, invoice_id, {
					status: "applied",
					deal_id,
					payment_id,
				});
			},
		);
	});
