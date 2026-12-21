import { dom } from "./dom.ts";

type InstallmentFields = Record<"invoiced_on" | "due_on" | "received_on", string | null> & { amount: string };
type EditableInstallment = InstallmentFields & {
  deal: string;
  id: string;
  base_version: number | null;
  payment_receipt_id: string | null;
};
type Result = { ok: true } | { ok: false; pending?: boolean; problem?: { error?: unknown } };
export type InstallmentEditClient = {
  editCommissionInstallment(
    deal: string,
    payment: string,
    args: InstallmentFields & { base_version: number | null },
  ): Promise<Result>;
  removeCommissionInstallment(deal: string, payment: string, args: { base_version: number | null }): Promise<Result>;
  undoPaymentReceipt(receipt: string): Promise<Result>;
};
type Ports = { client: InstallmentEditClient; today: () => string; onSaved: () => void };

const refusals = new Map([
  ["invalid_amount", "Enter a positive installment amount with up to two decimal places."],
  ["invoice_date_in_future", "Choose an invoice date on or before today."],
  ["due_date_before_invoice", "Choose a due date on or after the invoice date."],
  ["payment_date_out_of_range", "Choose a received date from the invoice date through today."],
  ["payments_exceed_gross", "The installments would exceed the gross commission."],
  ["version_conflict", "This installment changed. Review the latest details and try again."],
  ["invoice_not_found", "This installment no longer exists."],
  ["installment_has_invoice_email", "Undo the invoice email before removing this installment."],
  ["receipt_superseded", "The installment changed after the receipt. Edit the installment instead."],
  ["receipt_not_applied", "This receipt is no longer applied."],
]);

const outcome = (result: Result, fallback: string): string => {
  if (result.ok) return "";
  if (result.pending) return "The outcome is unknown. Refresh to check before trying again.";
  return refusals.get(String(result.problem?.error ?? "")) ?? fallback;
};

export function mountInstallmentEdit(
  host: HTMLElement,
  installment: EditableInstallment,
  { client, today, onSaved }: Ports,
) {
  const { el } = dom(host.ownerDocument);
  const { deal, id } = installment;
  let { base_version } = installment;
  let conflicted = false;
  const input = (name: string, value: string | null, attributes: Record<string, string> = {}) =>
    el("input", { name, class: "v2-field", value: value ?? "", ...attributes });
  const amount = input("amount", installment.amount, {
    inputmode: "decimal",
    required: "",
    pattern: "[0-9]+([.][0-9]{1,2})?",
  });
  const invoiced = input("invoiced_on", installment.invoiced_on, { type: "date", max: today() });
  const due = input("due_on", installment.due_on, { type: "date" });
  const received = input("received_on", installment.received_on, { type: "date", max: today() });
  function syncDates() {
    due.min = received.min = invoiced.value;
    received.disabled = !invoiced.value;
  }
  invoiced.addEventListener("input", syncDates);
  syncDates();

  const save = el("button", { class: "v2-btn v2-btn--primary", type: "submit" }, "Save changes");
  const remove = el("button", { class: "v2-btn v2-btn--quiet", type: "button" }, "Remove installment");
  const notice = el("p", { class: "notice", role: "status", hidden: "" });
  const form = el(
    "form",
    { class: "commission-installment-form" },
    el("label", {}, "Installment amount", amount),
    el("label", {}, "Invoice date (optional)", invoiced),
    el("label", {}, "Due date (optional)", due),
    el("label", {}, "Received date (clear if unpaid)", received),
    el("div", { class: "invoice-payment-actions" }, remove, save),
  );
  const undo = el("button", { class: "v2-btn v2-btn--secondary", type: "button" }, "Undo receipt");
  const receiptNote = el("p", { class: "installment-receipt" }, "Paid date came from a payment receipt email. ", undo);
  let receipt = installment.payment_receipt_id;
  receiptNote.hidden = !receipt;
  host.replaceChildren(
    receiptNote,
    el("details", { class: "commission-installment" }, el("summary", {}, "Edit installment"), form),
    notice,
  );

  const controls = [amount, invoiced, due, received, save, remove, undo];
  async function run(saving: string, send: () => Promise<Result>, fallback: string, done: string) {
    for (const control of controls) control.disabled = true;
    notice.hidden = false;
    notice.textContent = saving;
    const result = await send();
    for (const control of controls) control.disabled = false;
    syncDates();
    notice.textContent = result.ok ? done : outcome(result, fallback);
    conflicted = !result.ok && result.problem?.error === "version_conflict";
    if (result.ok || result.pending || conflicted) onSaved();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(
      "Saving installment…",
      () =>
        client.editCommissionInstallment(deal, id, {
          amount: amount.value,
          invoiced_on: invoiced.value || null,
          due_on: due.value || null,
          received_on: (invoiced.value && received.value) || null,
          base_version,
        }),
      "The installment could not be saved.",
      "Installment saved.",
    );
  });
  remove.addEventListener("click", () => {
    if (remove.dataset.confirm === undefined) {
      remove.dataset.confirm = "";
      remove.textContent = "Confirm remove";
      return;
    }
    void run(
      "Removing installment…",
      () => client.removeCommissionInstallment(deal, id, { base_version }),
      "The installment could not be removed.",
      "Installment removed.",
    );
  });
  undo.addEventListener("click", () => {
    const current = receipt;
    if (!current) return;
    void run(
      "Undoing receipt…",
      () => client.undoPaymentReceipt(current),
      "The receipt could not be undone.",
      "Receipt undone.",
    );
  });

  // After a conflict the partner reviews the refreshed row and resubmits what they entered.
  return {
    rebase(version: number | null, current: string | null): boolean {
      if (!conflicted) return false;
      base_version = version;
      receipt = current;
      receiptNote.hidden = !receipt;
      return true;
    },
  };
}
