import type { InvoiceStatus } from "../../shared/invoices.ts";

type InvoiceFacts = {
	gross: string | null;
	ladder: boolean;
	occurrences: readonly { invoiced_on: string }[];
	installments: readonly { amount: string; received_on: string | null }[];
};

export function invoiceStatusOf({
	gross,
	ladder,
	occurrences,
	installments,
}: InvoiceFacts): InvoiceStatus {
	// Each numeric(14, 2) amount fits in a safe integer number of cents.
	const cents = (amount: string) => Math.round(Number(amount) * 100);
	const complete =
		gross !== null &&
		installments.reduce((sum, payment) => sum + cents(payment.amount), 0) ===
			cents(gross);
	const received = installments.filter(
		(payment) => payment.received_on !== null,
	).length;
	return {
		invoiced_on:
			occurrences.map((invoice) => invoice.invoiced_on).sort()[0] ?? null,
		schedule: gross === null ? "unknown" : complete ? "complete" : "partial",
		received:
			received === 0
				? "none"
				: complete && received === installments.length
					? "all"
					: "partial",
		allocation: gross !== null && ladder ? "ready" : "pending",
	};
}
