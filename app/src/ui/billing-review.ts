import type { BillingReview, InvoiceTracker } from "../../../shared/invoices.ts";

type Earned = BillingReview["earned"][number];
type Receipt = BillingReview["receipts"][number];
type InvoiceEmail = NonNullable<BillingReview["invoice_emails"]>[number];
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const reasons = {
  recorded: "Payment already recorded",
  conflict: "Conflicting receipt dates",
  unmatched: "No single matching installment",
  candidate: "Check the invoice and receipt",
};
const invoiceEmailReasons = {
  candidate: "Check the invoice email",
  unmatched: reasons.unmatched,
  recorded: "Invoice already recorded",
};
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const amount = (value: unknown) => typeof value === "string" && /^\d{1,12}\.\d{2}$/.test(value) && Number(value) > 0;
const day = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);

function validEarned(item: Earned) {
  return (
    item &&
    text(item.deal_id) &&
    text(item.name) &&
    day(item.triggered_on) &&
    (item.unbilled === null || amount(item.unbilled)) &&
    (item.trigger === "lease_signed" || item.trigger === "purchase_closed")
  );
}

function validReceipt(item: Receipt) {
  return (
    item &&
    text(item.name) &&
    amount(item.amount) &&
    day(item.email_date) &&
    Object.hasOwn(reasons, item.status) &&
    Number.isSafeInteger(item.copies) &&
    item.copies > 0
  );
}

function billingItem(doc: Document, name: string, description: string, href?: string) {
  const li = doc.createElement("li");
  if (href) {
    const link = doc.createElement("a");
    link.href = href;
    link.textContent = name;
    li.append(link);
  } else li.append(name);
  li.append(" · ", description);
  return li;
}

function receiptGroups(doc: Document, snapshot: InvoiceTracker, receipts: Receipt[]) {
  const possible: HTMLElement[] = [];
  const review: HTMLElement[] = [];
  const entries = new Map(snapshot.entries.map((row) => [row.commission_id, row]));
  for (const item of receipts.filter(validReceipt)) {
    const entry = item.payment_id ? entries.get(item.payment_id) : undefined;
    const matches =
      item.status === "candidate" &&
      entry?.status === "invoiced" &&
      entry.name === item.name &&
      entry.outcome !== "lost" &&
      !entry.received_on &&
      entry.commission_invoiced_on &&
      entry.commission_invoiced_on <= item.email_date &&
      entry.base_version &&
      String(entry.gross_amount) === item.amount;
    const copies = item.copies > 1 ? ` · ${item.copies} messages` : "";
    const label = `${money.format(Number(item.amount))} · Email dated ${item.email_date}${copies}`;
    if (matches && item.payment_id)
      possible.push(billingItem(doc, item.name, label, `/invoices?invoice=${encodeURIComponent(item.payment_id)}`));
    else review.push(billingItem(doc, item.name, `${label} · ${reasons[item.status]}`));
  }
  return { possible, review };
}

function invoiceEmailItems(doc: Document, emails: BillingReview["invoice_emails"]) {
  if (!Array.isArray(emails)) return [];
  return emails
    .filter(
      (item: InvoiceEmail) =>
        item && text(item.deal_name) && day(item.email_date) && Object.hasOwn(invoiceEmailReasons, item.status),
    )
    .map((item: InvoiceEmail) => {
      const description = [
        item.client_name,
        item.property_address,
        `Email dated ${item.email_date}`,
        invoiceEmailReasons[item.status],
      ]
        .filter(text)
        .join(" · ");
      const href =
        item.status !== "unmatched" && text(item.deal_id)
          ? `/deals?deal=${encodeURIComponent(item.deal_id)}`
          : undefined;
      return billingItem(doc, item.deal_name, description, href);
    });
}

export function renderBillingReview(host: HTMLDetailsElement | null, snapshot: InvoiceTracker | null) {
  if (!host) return;
  if (!snapshot) host.open = false;
  host.hidden = true;
  host.replaceChildren();
  const data = snapshot?.billing_review;
  if (!snapshot || !data || !Array.isArray(data.earned) || !Array.isArray(data.receipts)) return;
  const doc = host.ownerDocument;
  const earned = data.earned.filter(validEarned).map((item) => {
    const fact = item.trigger === "lease_signed" ? "Lease signed" : "Purchase closed";
    const balance = item.unbilled ? `${money.format(Number(item.unbilled))} unbilled` : "Amount unknown";
    return billingItem(
      doc,
      item.name,
      `${fact} ${item.triggered_on} · ${balance}`,
      `/deals?deal=${encodeURIComponent(item.deal_id)}`,
    );
  });
  const { possible, review } = receiptGroups(doc, snapshot, data.receipts);
  const invoiceEmails = invoiceEmailItems(doc, data.invoice_emails);
  const count = earned.length + possible.length + review.length + invoiceEmails.length;
  if (!count) return;
  const summary = doc.createElement("summary");
  summary.textContent = `Your billing review (${count}) · All accounts`;
  host.append(summary);
  for (const [label, items] of [
    ["Awaiting billing", earned],
    ["Possible receipts", possible],
    ["Needs review", review],
    ["Invoice emails to review", invoiceEmails],
  ] as const) {
    if (!items.length) continue;
    const heading = doc.createElement("h3");
    heading.textContent = label;
    const list = doc.createElement("ul");
    list.append(...items);
    host.append(heading, list);
  }
  host.hidden = false;
}
