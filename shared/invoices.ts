type InvoiceTrackerEntry = {
	deal_id: string | null;
	name: string | null;
	owner: string | null;
	phase: string | null;
	lane: string | null;
	outcome: string | null;
	closed_on: string | null;
	invoiced_on: string | null;
	commission_id: string | null;
	gross_amount: string | number | null;
	status: string | null;
	base_version: string | number | null;
	commission_invoiced_on: string | null;
	received_on: string | null;
	due_on: string | null;
	as_of: string | null;
};

export type InvoiceTracker = {
	schema_version: "invoice-tracker.v1";
	actor: string;
	entries: InvoiceTrackerEntry[];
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
