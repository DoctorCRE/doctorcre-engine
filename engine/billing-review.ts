import { sql, type Transaction } from "kysely";
import type { BillingReview, InvoiceTracker } from "../shared/invoices.ts";
import { invoiceOf } from "./deals/invoice.ts";
import type { DB } from "./next-database.d.ts";

type Earned = BillingReview["earned"][number];
type Receipt = BillingReview["receipts"][number];
type InvoiceEmail = NonNullable<BillingReview["invoice_emails"]>[number];

async function earnedWork(db: Transaction<DB>) {
	// An imported invoice with no linked installment cannot tell us the remaining balance.
	const { rows } = await sql<
		Pick<Earned, "deal_id" | "name" | "unbilled"> & {
			type: string | null;
			closed_on: string | null;
			lease_executed_on: string | null;
		}
	>`select d.id as deal_id, d.name, coalesce(d.kind,d.reason) as type,
		case when s.closed_on <= knowledge_business_day() then s.closed_on::text end as closed_on,
		case when l.executed_on <= knowledge_business_day() then l.executed_on::text end as lease_executed_on,
		(c.gross - coalesce(b.amount,0))::text as unbilled
	from deal d join deal_state s on s.deal_id=d.id
	left join current_lease l on l.deal_id=d.id
	left join commission c on c.deal_id=d.id
	left join lateral (
		select sum(p.amount) as amount from commission_payment p
		where p.deal_id=d.id and p.invoiced_on is not null
	) b on true
	where d.owner_user_id=knowledge_partner() and s.cohort <> 'lost'
		and (l.executed_on <= knowledge_business_day() or s.closed_on <= knowledge_business_day())
		and exists (select from deal_party dp where dp.deal_id=d.id and dp.role='client')
		and not exists (select from deal_invoice i where i.deal_id=d.id and i.payment_id is null)
		and (b.amount is null or b.amount<c.gross)
	order by d.name,d.id`.execute(db);
	const earned: Earned[] = [];
	for (const row of rows) {
		const { trigger, triggered_on } = invoiceOf({ ...row, payments: [] });
		if (!trigger || !triggered_on) continue;
		earned.push({
			deal_id: row.deal_id,
			name: row.name,
			trigger,
			triggered_on,
			unbilled: row.unbilled,
		});
	}
	return earned.sort((a, b) => a.triggered_on.localeCompare(b.triggered_on));
}

async function capturedInvoiceEmails(db: Transaction<DB>) {
	const { rows } = await sql<InvoiceEmail>`
		select i.id as invoice_id, i.deal_name, i.client_name, i.property_address,
			i.email_date::text, i.sender, m.deal_id, m.payment_id,
			case when m.payment_id is null then 'unmatched' else 'candidate' end as status
		from invoice_email i left join lateral invoice_email_target(i) m on true
		where i.status = 'captured' and not exists (
			select from deal d where d.id = any(array[i.deal_id, m.deal_id])
				and d.owner_user_id is distinct from knowledge_partner()
		)
		order by i.email_date desc, i.occurred_at desc, i.id
	`.execute(db);
	return rows;
}

type ReceiptMatch = Omit<Receipt, "status"> & {
	conflict: boolean;
	recorded: boolean;
};

function receiptStatus(
	row: ReceiptMatch,
	entry: InvoiceTracker["entries"][number] | undefined,
): Receipt["status"] {
	if (row.recorded) return "recorded";
	if (row.conflict) return "conflict";
	return entry?.status === "invoiced" &&
		entry.outcome !== "lost" &&
		entry.base_version &&
		entry.gross_amount === row.amount
		? "candidate"
		: "unmatched";
}

export async function readBillingReview(
	db: Transaction<DB>,
	entries: InvoiceTracker["entries"],
): Promise<BillingReview> {
	const earned = await earnedWork(db);
	// Group corroborating messages by installment and calendar day. Different days for the same
	// installment need review even if either message alone would match.
	const { rows } = await sql<ReceiptMatch>`with matches as (
		select coalesce(d.name,r.deal_or_client_name) as name,r.amount,r.email_date,
			m.payment_id,p.received_on is not null as recorded
		from payment_receipt_email r left join lateral payment_receipt_email_target(r) m on true
		left join commission_payment p on p.id=m.payment_id
		left join deal d on d.id=p.deal_id
		where r.status='captured' and r.changed_by_job='mail_capture'
			and r.changed_for_user_id=knowledge_partner()
	)
	select name,amount::text,email_date::text,payment_id,recorded,count(*)::int as copies,
		payment_id is not null and count(*) over (partition by payment_id)>1 as conflict
	from matches group by name,amount,email_date,payment_id,recorded
	order by email_date desc,name,matches.amount desc,payment_id`.execute(db);
	const payments = new Map(entries.map((e) => [e.commission_id, e]));
	const receipts = rows.map((row) => {
		const status = receiptStatus(
			row,
			row.payment_id ? payments.get(row.payment_id) : undefined,
		);
		const { name, amount, email_date, copies } = row;
		return {
			name,
			amount,
			email_date,
			copies,
			status,
			payment_id: status === "candidate" ? row.payment_id : null,
		};
	});
	return { earned, receipts, invoice_emails: await capturedInvoiceEmails(db) };
}
