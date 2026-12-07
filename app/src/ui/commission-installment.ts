import { dom } from "./dom.ts";

type Installment = { amount: string; invoiced_on: string | null; base_version: number | null };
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

const refusals = new Map([
  ["invalid_amount", "Enter a positive installment amount with up to two decimal places."],
  ["invoice_date_in_future", "Choose an invoice date on or before today."],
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
  const submit = element("button", { class: "btn", type: "submit" });
  const notice = element("p", { role: "status", hidden: "" });
  const form = element(
    "form",
    { class: "commission-installment-form" },
    element("label", {}, "Installment amount", amount),
    element("label", {}, "Invoice date (optional)", date),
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
    amount.disabled = date.disabled = Boolean(pending);
    submit.disabled = false;
    submit.textContent = pending ? "Check outcome" : "Save installment";
    if (!pending) return;
    amount.value = pending.amount;
    date.value = pending.invoiced_on ?? "";
    disclosure.open = true;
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
          base_version: Math.max(baseVersion() ?? 0, observedVersion ?? 0) || null,
        };
    submit.disabled = amount.disabled = date.disabled = true;
    showNotice("Saving installment…");
    const result = await client.recordCommissionInstallment(deal, args);
    updateForm();
    if (result.ok) {
      observedVersion = result.data.base_version;
      form.reset();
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
}
