export type InvoiceStatus = {
	invoiced_on: string | null;
	schedule: "unknown" | "partial" | "complete";
	received: "none" | "partial" | "all";
	allocation: "pending" | "ready";
};

type InvoiceTrackerEntry = {
	deal_id: string | null;
	name: string | null;
	// Optional so an App tab still reading an older Engine falls back to the deal read.
	client_name?: string | null;
	owner: string | null;
	phase: string | null;
	lane: string | null;
	outcome: string | null;
	closed_on: string | null;
	invoiced_on: string | null;
	commission_id: string | null;
	gross_amount: string | number | null;
	deal_commission?: string | null;
	// The deal commission's unbilled amount on a row with no installment, never counted as owed.
	suggested_amount?: string | null;
	status: string | null;
	base_version: string | number | null;
	commission_invoiced_on: string | null;
	received_on: string | null;
	due_on: string | null;
	as_of: string | null;
	is_national_account?: boolean;
	// The automatically applied payment receipt a partner can undo.
	payment_receipt_id?: string | null;
};

export type BillingReview = {
	earned: {
		deal_id: string;
		name: string;
		trigger: "lease_signed" | "purchase_closed";
		triggered_on: string;
		unbilled: string | null;
	}[];
	receipts: {
		name: string;
		amount: string;
		email_date: string;
		copies: number;
		status: "candidate" | "unmatched" | "recorded" | "conflict";
		payment_id: string | null;
	}[];
	invoice_emails?: (Pick<
		HeldInvoices["invoices"][number],
		| "invoice_id"
		| "deal_name"
		| "client_name"
		| "property_address"
		| "email_date"
		| "sender"
	> & {
		status: "candidate" | "unmatched" | "recorded";
		deal_id: string | null;
		payment_id: string | null;
	})[];
};

export type InvoiceTracker = {
	billing_review?: BillingReview;
	schema_version: "invoice-tracker.v1";
	actor: string;
	entries: InvoiceTrackerEntry[];
	your_take_by_deal?: Record<string, string | null>;
	invoice_status_by_deal?: Record<
		string,
		InvoiceStatus & { allocation_label: "split pending" | null }
	>;
	observed_at: string;
};

export type MarkInvoicePaid = {
	idempotency_key: string;
	commission_id: string;
	base_version: number | null;
	received_on: string;
};

export type InvoicePaidReceipt = {
	ok: true;
	id: string;
	received_on: string;
	base_version: number | null;
};

export type InvoiceApplicationReceipt = {
	invoice_id: string;
	deal_id: string | null;
	payment_id: string | null;
	status: string;
	application_id: string | null;
};

export type HeldInvoices = {
	invoices: {
		invoice_id: string;
		evidence_ref: string;
		sender: string;
		deal_name: string;
		client_name: string | null;
		property_address: string | null;
		occurred_at: string;
		email_date: string;
		status: "captured";
	}[];
	payments: {
		payment_id: string;
		amount: string;
		base_version: number | null;
	}[];
};

export type PaymentReceiptUndoReceipt = {
	ok: true;
	receipt_id: string;
	payment_id: string;
	payment_removed: boolean;
};

export type HeldInvoiceSelection = Pick<
	HeldInvoices["payments"][number],
	"payment_id" | "base_version"
>;
