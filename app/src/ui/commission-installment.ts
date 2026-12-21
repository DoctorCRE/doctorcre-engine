import { dom } from "./dom.ts";

type Installment = { amount: string; invoiced_on: string | null; due_on?: string | null; base_version: number | null };
type Result =
  | { ok: true; data: { id: string; base_version: number } }
  | { ok: false; pending?: boolean; problem?: { error?: string; current_version?: unknown } };
type Ports = {
  deal: string;
  client: {
    pendingCommissionInstallment(deal: string): Installment | null;
    recordCommissionInstallment(deal: string, args: Installment | undefined): Promise<Result>;
  };
  today: () => string;
  baseVersion: () => number | null;
  onSaved: (id: string) => void;
  onConflict: () => void;
};
// Unconfirmed values to start a new installment from, such as the deal commission's unbilled amount.
type Defaults = { amount: string | null; invoiced_on: string | null };

const refusals = new Map([
  ["invalid_amount", "Enter a positive installment amount with up to two decimal places."],
  ["invoice_date_in_future", "Choose an invoice date on or before today."],
  ["due_date_before_invoice", "Choose a due date on or after the invoice date."],
  ["payments_exceed_gross", "The installments would exceed the gross commission."],
  ["version_conflict", "Installments changed. Review the latest details before saving."],
  ["deal_not_found", "This deal could not be found."],
]);

export function mountCommissionInstallment(
  host: HTMLElement,
  { client, deal, today, baseVersion, onSaved, onConflict }: Ports,
) {
  const { el: element } = dom(host.ownerDocument);
  const amount = element("input", {
    name: "amount",
    inputmode: "decimal",
    required: "",
    pattern: "[0-9]+([.][0-9]{1,2})?",
  });
  const date = element("input", { name: "invoiced_on", type: "date", max: today() });
  const due = element("input", { name: "due_on", type: "date" });
  function syncDueDate() {
    due.min = date.value;
  }
  let amountTyped = false;
  let dateTyped = false;
  date.addEventListener("input", () => {
    dateTyped = true;
    syncDueDate();
  });
  const submit = element("button", { class: "btn", type: "submit" });
  const notice = element("p", { role: "status", hidden: "" });
  const filled = element("p", { hidden: "" }, "Filled from the deal commission. Confirm before saving.");
  amount.addEventListener("input", () => {
    amountTyped = true;
    filled.hidden = true;
  });
  const form = element(
    "form",
    { class: "commission-installment-form" },
    element("label", {}, "Installment amount", amount),
    filled,
    element("label", {}, "Invoice date (optional)", date),
    element("label", {}, "Due date (optional)", due),
    submit,
    notice,
  );
  const disclosure = element(
    "details",
    { class: "commission-installment" },
    element("summary", {}, "Record installment"),
    form,
  );
  host.replaceChildren(disclosure);
  let observedVersion: number | null = null;

  function showNotice(message: string) {
    notice.textContent = message;
    notice.hidden = !message;
  }

  function updateForm() {
    const pending = client.pendingCommissionInstallment(deal);
    amount.disabled = date.disabled = due.disabled = Boolean(pending);
    submit.disabled = false;
    submit.textContent = pending ? "Check outcome" : "Save installment";
    if (!pending) return;
    filled.hidden = true;
    amount.value = pending.amount;
    date.value = pending.invoiced_on ?? "";
    due.value = pending.due_on ?? "";
    syncDueDate();
    disclosure.open = true;
  }

  // Fills only what the partner has not typed, so a live commission change never replaces their entry.
  function setDefaults(next: Defaults) {
    if (client.pendingCommissionInstallment(deal)) return;
    if (!amountTyped) {
      amount.value = next.amount ?? "";
      filled.hidden = !next.amount;
    }
    if (!dateTyped) {
      date.value = next.invoiced_on ?? "";
      syncDueDate();
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const pending = client.pendingCommissionInstallment(deal);
    const args = pending
      ? undefined
      : {
          amount: amount.value,
          invoiced_on: date.value || null,
          due_on: due.value || null,
          base_version: Math.max(baseVersion() ?? 0, observedVersion ?? 0) || null,
        };
    submit.disabled = amount.disabled = date.disabled = due.disabled = true;
    showNotice("Saving installment…");
    const result = await client.recordCommissionInstallment(deal, args);
    updateForm();
    if (result.ok) {
      observedVersion = result.data.base_version;
      form.reset();
      amountTyped = dateTyped = false;
      syncDueDate();
      filled.hidden = true;
      showNotice("Installment recorded.");
      onSaved(result.data.id);
      return;
    }
    const problem = result.problem;
    showNotice(
      result.pending
        ? "Installment confirmation pending."
        : (refusals.get(problem?.error ?? "") ?? "The installment could not be saved."),
    );
    if (problem?.error === "version_conflict") {
      const current = problem.current_version;
      if (current === null || (typeof current === "number" && Number.isSafeInteger(current) && current > 0))
        observedVersion = current;
      onConflict();
    }
  });
  updateForm();
  return { setDefaults };
}
