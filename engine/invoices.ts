import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { InvoiceTracker } from "../shared/invoices.ts";
import { answer, answerNextRead, checkFields, refuse } from "./answer.ts";
import { readBillingReview } from "./billing-review.ts";
import { trackerInvoiceStatus } from "./deals/invoice.ts";
import { selectNextDeals } from "./deals/next-board.ts";
import { invoiceFactsOf } from "./deals/next-read.ts";
import type { DB } from "./next-database.d.ts";
import { asText, type DatabaseEnv, type Reader } from "./reader.ts";

function trackerAnswer(
	actor: string,
	entries: InvoiceTracker["entries"],
): InvoiceTracker {
	return {
		schema_version: "invoice-tracker.v1",
		actor,
		entries,
		observed_at: new Date().toISOString(),
	};
}

export async function readInvoiceTracker(db: Reader, partner: string) {
	const entries = await db
		.selectFrom("v_invoice_tracker")
		.select((q) => [
			"deal_id",
			"name",
			"owner",
			"phase",
			"lane",
			"outcome",
			asText(q.ref("closed_on")).as("closed_on"),
			asText(q.ref("deal_invoiced_on")).as("invoiced_on"),
			"commission_id",
			"gross_amount",
			"status",
			"base_version",
			asText(q.ref("commission_invoiced_on")).as("commission_invoiced_on"),
			asText(q.ref("received_on")).as("received_on"),
			asText(q.ref("due_on")).as("due_on"),
			asText(sql`current_date`).as("as_of"),
			sql<boolean>`lane is not distinct from 'national'`.as(
				"is_national_account",
			),
		])
		.orderBy("name")
		.orderBy("commission_invoiced_on", (o) => o.asc().nullsLast())
		.orderBy("commission_id")
		.orderBy("deal_id")
		.execute();
	return trackerAnswer(partner, entries);
}

export function nextInvoiceEntries(db: Transaction<DB>) {
	const deals = selectNextDeals(db).where("c.party_id", "is not", null).as("d");
	return db
		.selectFrom(deals)
		.leftJoin("commission_payment as p", "p.deal_id", "d.id")
		.leftJoin("deal_invoice as i", "i.payment_id", "p.id")
		.where((eb) =>
			eb.or([
				eb("d.invoiced_on", "is not", null),
				eb.and([
					eb("d.phase", "=", "closed"),
					eb("d.outcome", "is distinct from", "lost"),
				]),
			]),
		)
		.select((eb) => [
			"d.id as deal_id",
			"d.name",
			"d.owner",
			"d.phase",
			sql<null>`null`.as("lane"),
			"d.outcome",
			"d.closed_on",
			"d.invoiced_on",
			"p.id as commission_id",
			"p.amount as gross_amount",
			eb
				.case()
				.when("p.received_on", "is not", null)
				.then("received")
				.when("i.invoiced_on", "is not", null)
				.then("invoiced")
				.when("p.id", "is not", null)
				.then("expected")
				.end()
				.as("status"),
			sql<number | null>`(select max(ch.id)::float8 from change ch
				where ch.table_name = 'commission_payment' and ch.record = jsonb_build_object('id', p.id))`.as(
				"base_version",
			),
			asText(eb.ref("i.invoiced_on")).as("commission_invoiced_on"),
			asText(eb.ref("p.received_on")).as("received_on"),
			asText(eb.ref("p.due_on")).as("due_on"),
			asText(sql`current_date`).as("as_of"),
			sql<boolean>`d.account_client_id is not null`.as("is_national_account"),
		]);
}

export function dealInvoicePayments(db: Transaction<DB>, dealId: string) {
	return nextInvoiceEntries(db)
		.where("d.id", "=", dealId)
		.where("p.invoiced_on", "is not", null);
}

export function readUnpaidDealPayments(
	db: Transaction<DB>,
	dealId: string,
	limit: number,
) {
	return dealInvoicePayments(db, dealId)
		.where("p.received_on", "is", null)
		.orderBy("p.invoiced_on")
		.orderBy("p.id")
		.limit(limit)
		.execute();
}

async function readNextInvoiceTracker(
	db: Transaction<DB>,
	partner: string,
	userId: string,
): ReturnType<typeof readInvoiceTracker> {
	const totals = db
		.selectFrom("commission_split")
		.select([
			"deal_id",
			sql<boolean>`bool_or(kind = 'closing_brokerage') and bool_and(amount is not null)`.as(
				"allocated",
			),
			sql<
				string | null
			>`(sum(amount) filter (where party_id = ${userId}))::text`.as(
				"your_take",
			),
		])
		.groupBy("deal_id");
	const rows = await nextInvoiceEntries(db)
		.leftJoin(totals.as("split"), "split.deal_id", "d.id")
		.select("split.your_take")
		.select((eb) =>
			invoiceFactsOf(eb.ref("d.id"), eb.ref("split.allocated")).as(
				"invoice_facts",
			),
		)
		.execute();
	const statuses = new Map<string, ReturnType<typeof trackerInvoiceStatus>>();
	const takes = new Map<string, string | null>();
	const entries = rows.map(({ invoice_facts, your_take, ...entry }) => {
		takes.set(entry.deal_id, invoice_facts.split_ready ? your_take : null);
		if (!statuses.has(entry.deal_id))
			statuses.set(entry.deal_id, trackerInvoiceStatus(invoice_facts));
		return entry;
	});
	return {
		...trackerAnswer(partner, entries),
		invoice_status_by_deal: Object.fromEntries(statuses),
		your_take_by_deal: Object.fromEntries(takes),
		billing_review: await readBillingReview(db, entries),
	};
}

export const invoices = new Hono<
	DatabaseEnv & { Bindings: { INVOICES_READ_SCHEMA?: string } }
>();

invoices.get("/invoices", async (c) => {
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	if (refused) return refuse(c, refused);
	const partner = c.get("partner").slug;
	return c.env.INVOICES_READ_SCHEMA === "next"
		? answerNextRead(c, "read-invoice-tracker", (db, userId) =>
				readNextInvoiceTracker(db, partner, userId),
			)
		: answer(c, "read-invoice-tracker", (db) =>
				readInvoiceTracker(db, partner),
			);
});
