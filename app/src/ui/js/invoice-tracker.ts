import { mountCommissionInstallment } from "../commission-installment.ts";
import { type InstallmentEditClient, mountInstallmentEdit } from "../commission-installment-edit.ts";
import { openDoc, setDocFocus } from "../doc-companion.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { button, icon, pane, popover, sheet, tag } from "../primitives/index.ts";
import { readInvoicePayment, renderBillingReview } from "../record-contracts.ts";
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from "./auto-refresh.ts";
import { invoiceReturnPath, resolveDealroomBoot } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import { isCalendarDay, localToday } from "./calendar-model.ts";
import { createClient } from "./client.ts";
import {
  AGES,
  dayCount,
  daysPastDue,
  invoiceDate,
  invoiceDocPrompts,
  invoiceInstallmentVersion,
  invoiceMoney,
  invoiceSummary,
  isInvoiceBaseVersion,
  type ProjectedInvoice,
  projectInvoices,
  type ValidInvoicePayload,
  validInvoiceTracker,
} from "./invoice-tracker-model.ts";
import { privateSession } from "./private-session.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { uuidv4 } from "./uuid.ts";
import { partnerName } from "./visual-system.ts";

type InvoicePayloadEntry = ValidInvoicePayload["entries"][number];

type PaymentArgs = Readonly<{
  commission_id: string;
  base_version: string | number | null;
  received_on: string;
  idempotency_key: string;
}>;

type PendingPayment = {
  args: PaymentArgs;
  readAfter: number | null;
};

type InvoicePaymentState = {
  sequence: number;
  confirmed: boolean;
  pending: PendingPayment | null;
};

type InvoiceTrackerClient = Partial<InstallmentEditClient> & {
  mode?: string;
  getInvoiceTracker(options?: { signal?: AbortSignal }): Promise<unknown>;
  markInvoicePaid(args: PaymentArgs): Promise<unknown>;
  getDeal?: (dealId: string, options?: { signal?: AbortSignal }) => Promise<{ deal?: { client_name?: unknown } }>;
  pendingCommissionInstallment?: (deal: string) => unknown;
  recordCommissionInstallment?: (deal: string, args?: Record<string, unknown> | null) => Promise<unknown>;
};

type PopoverHandle = ReturnType<typeof popover>;

const ownerLabel = (owner: string | null | undefined): string => partnerName(owner) || "Unassigned";
const missingAmounts = (count: number): string => (count ? ` · ${count} without a recorded amount` : "");
const statusLabel = (row: ProjectedInvoice): string =>
  row.status === "paid" ? "Paid" : row.status === "awaiting" ? "Awaiting invoice" : row.overdue ? "Overdue" : "Unpaid";
function ageText(row: ProjectedInvoice): string {
  if (row.closingAge !== null) return `${dayCount(row.closingAge)} since close`;
  if (row.age === null) return "—";
  return row.status === "paid" ? `Paid in ${row.age} days` : `${row.age} days open`;
}
// A unit-free share of the whole; a 4% sliver keeps a small but real part visible beside a large one.
const barPercent = (part: number, whole: number): number =>
  whole > 0 && part > 0 ? Math.max(4, (part * 100) / whole) : 0;
const isEarlierVersion = (
  version: string | number | null | undefined,
  current: string | number | null | undefined,
): boolean => current != null && (version === null || version === undefined || Number(version) < Number(current));

const errorStatus = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const errorPayloadCode = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("payload" in error)) return undefined;
  const payload = error.payload;
  return typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
    ? payload.error
    : undefined;
};

const paymentRefusals = new Map<string, string>([
  ["version_conflict", "Invoice changed before the payment could be saved."],
  ["invoice_not_unpaid", "Only unpaid invoices can be marked paid."],
  ["invalid_received_on", "Enter a valid payment date."],
  ["invalid_field_value", "Check the payment details and try again."],
  ["missing_required", "Fill in the payment details and try again."],
  ["payment_date_out_of_range", "Choose a payment date from the invoice date through today."],
  ["invoice_not_found", "This invoice could not be found."],
  ["key_reuse", "Review the invoice before trying again."],
  ["actor_not_provisioned", "Your account cannot mark this invoice paid."],
  ["database_refused_the_statement", "This payment could not be saved."],
]);

function isPaymentArgs(value: unknown): value is PaymentArgs {
  if (typeof value !== "object" || value === null) return false;
  const commissionId: unknown = Reflect.get(value, "commission_id");
  const baseVersion: unknown = Reflect.get(value, "base_version");
  const receivedOn: unknown = Reflect.get(value, "received_on");
  const idempotencyKey: unknown = Reflect.get(value, "idempotency_key");
  return (
    typeof commissionId === "string" &&
    isInvoiceBaseVersion(baseVersion) &&
    isCalendarDay(receivedOn) &&
    typeof idempotencyKey === "string" &&
    idempotencyKey.length > 0
  );
}

export function mountInvoiceTracker({
  document,
  window,
  client,
  today = localToday,
  readOnly = () => Boolean(privateSession()?.readOnly),
}: {
  document: Document;
  window: Window & typeof globalThis;
  client: InvoiceTrackerClient;
  today?: () => string;
  readOnly?: () => boolean;
}) {
  const requireEl = (id: string): HTMLElement => {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing invoice element #${id}`);
    return node;
  };
  const requireInputEl = (id: string): HTMLInputElement => {
    const node = document.getElementById(id);
    if (!(node instanceof window.HTMLInputElement)) throw new Error(`Missing invoice input #${id}`);
    return node;
  };
  const requireButtonEl = (id: string): HTMLButtonElement => {
    const node = document.getElementById(id);
    if (!(node instanceof window.HTMLButtonElement)) throw new Error(`Missing invoice button #${id}`);
    return node;
  };

  let rows: ProjectedInvoice[] | null = null;
  let status = "all";
  let age: number | null = null;
  let selected: string | null = null;
  let opener: HTMLElement | null = null;
  let disposed = false;
  let snapshot: ValidInvoicePayload | null = null;
  let readSequence = 0;
  let installmentForm: { deal: string; form: ReturnType<typeof mountCommissionInstallment> } | null = null;
  let editedInstallment: {
    key: string;
    version: number | null;
    editor: ReturnType<typeof mountInstallmentEdit>;
  } | null = null;
  let savedInstallment: { deal: string; id: string } | null = null;
  let invoiceStates = new Map<string, InvoicePaymentState>();
  const preparingPayments = new Set<string>();
  let paymentStore: string | null = null;
  let paymentActor: string | null = null;

  function loadPayments(actor: string): void {
    const key = `doctorcre:invoice-payments:v1:${client.mode || "live"}:${actor}`;
    if (paymentStore === key) return;
    const restored = new Map<string, InvoicePaymentState>();
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(key) || "[]");
    if (!Array.isArray(saved)) throw new Error("Invalid payment recovery");
    for (const args of saved) {
      if (!isPaymentArgs(args)) throw new Error("Invalid payment recovery");
      restored.set(args.commission_id, {
        sequence: 0,
        confirmed: false,
        pending: { args: Object.freeze({ ...args }), readAfter: 0 },
      });
    }
    paymentStore = key;
    paymentActor = actor;
    invoiceStates = restored;
  }

  function savePayments(): void {
    if (!paymentStore) return;
    const requests = [...invoiceStates.values()].flatMap(({ pending }) => (pending ? [pending.args] : []));
    window.sessionStorage.setItem(paymentStore, JSON.stringify(requests));
  }

  function confirmPayment(payment: InvoicePaymentState): void {
    payment.sequence = readSequence;
    payment.confirmed = true;
    payment.pending = null;
    savePayments();
  }

  function withEntry(
    tracker: ValidInvoicePayload,
    id: string,
    entry: InvoicePayloadEntry | undefined,
  ): ValidInvoicePayload {
    const entries = tracker.entries.filter((row) => row.commission_id !== id);
    if (entry) entries.push(entry);
    const { billing_review: _dropped, ...rest } = tracker;
    return { ...rest, entries };
  }

  function entriesByCommissionId(tracker: ValidInvoicePayload | null): Map<string, InvoicePayloadEntry> {
    const map = new Map<string, InvoicePayloadEntry>();
    if (!tracker) return map;
    for (const row of tracker.entries) {
      if (row.commission_id) map.set(row.commission_id, row);
    }
    return map;
  }

  function applyRead(next: ValidInvoicePayload, sequence: number, invoiceId?: string): void {
    const currentEntries = entriesByCommissionId(snapshot);
    const entries = entriesByCommissionId(next);
    // A save checks only its own invoice, even though the tracker returns the whole list.
    const ids = invoiceId ? [invoiceId] : new Set([...entries.keys(), ...currentEntries.keys()]);
    for (const id of ids) {
      const state = invoiceStates.get(id) ?? { sequence: 0, confirmed: false, pending: null };
      const entry = entries.get(id);
      const current = currentEntries.get(id);
      const stale =
        sequence <= state.sequence || (state.confirmed && isEarlierVersion(entry?.base_version, current?.base_version));
      const received = entry?.status === "received" ? state.pending : null;
      const checksSave = Boolean(received && received.readAfter !== null && sequence > received.readAfter);
      if (stale || (received && !checksSave)) {
        if (current) entries.set(id, current);
        else entries.delete(id);
        continue;
      }
      state.sequence = sequence;
      invoiceStates.set(id, state);
      if (checksSave) confirmPayment(state);
    }
    setSnapshot(
      invoiceId && snapshot
        ? withEntry(snapshot, invoiceId, entries.get(invoiceId))
        : { ...next, entries: [...next.entries.filter((row) => !row.commission_id), ...entries.values()] },
    );
  }

  const billingReviewEl = (): HTMLDetailsElement | null => {
    const node = document.getElementById("billingReview");
    return node instanceof window.HTMLDetailsElement ? node : null;
  };

  function setSnapshot(next: ValidInvoicePayload): void {
    const projected = projectInvoices(next, { today: today() });
    if (!projected) throw new Error("Invalid invoice snapshot");
    snapshot = next;
    rows = projected;
    renderBillingReview(billingReviewEl(), snapshot);
  }

  const pageParams = new URL(window.location.href).searchParams;
  const requested = pageParams.get("invoice");
  const phone = window.matchMedia?.(TOUCH_LAYOUT);
  const listening = new window.AbortController();
  const paneHost = requireEl("invoicePaneHost");
  const toggle = requireButtonEl("invoicePaneToggle");
  const filter = requireButtonEl("invoiceFilter");
  const tabs = requireEl("invoiceTabs");
  const clear = requireButtonEl("clearInvoiceFilters");
  const refreshNode = document.getElementById("appSyncRefresh");
  const refreshButton = refreshNode instanceof window.HTMLButtonElement ? refreshNode : null;
  const refreshIcon = refreshButton?.firstElementChild ?? null;
  let requestHandled = false;
  // A computer opens the first invoice beside the table once; closing the pane keeps it closed.
  let arrivalHandled = false;
  const wide = window.matchMedia?.("(min-width: 1280px)");
  let owner = "";
  let overThreshold = false;
  let scope = pageParams.get("view") === "national" ? "national" : "local";
  let visible: ProjectedInvoice[] = [];
  let lastSelected: string | null = null;
  let detail: HTMLElement | HTMLDialogElement | null = null;
  let clientRead: AbortController | null = null;
  let filterPopover: PopoverHandle | undefined;

  paneHost.hidden = !(wide?.matches && !phone?.matches);
  toggle.append(icon("pane"));
  filter.prepend(icon("filter"));
  requireEl("invoiceSearch").before(icon("search"));
  toggle.setAttribute("aria-controls", paneHost.id);

  function element<K extends keyof HTMLElementTagNameMap>(
    tagName: K,
    attributes: Record<string, string | number | boolean>,
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tagName);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    node.append(...children);
    return node;
  }

  const fields = element("div", {});
  const detailsTemplate = document.getElementById("invoiceDetails");
  if (detailsTemplate instanceof window.HTMLTemplateElement) {
    fields.append(detailsTemplate.content.cloneNode(true));
  }
  const field = (id: string): HTMLElement => {
    const node = fields.querySelector<HTMLElement>(`#${id}`);
    if (!node) throw new Error(`Missing invoice detail field #${id}`);
    return node;
  };
  const paymentFormNode = fields.querySelector("#invoicePayment");
  if (!(paymentFormNode instanceof window.HTMLFormElement)) throw new Error("Missing #invoicePayment form");
  const paymentForm = paymentFormNode;
  const paymentDateNode = fields.querySelector("#invoicePaidDate");
  if (!(paymentDateNode instanceof window.HTMLInputElement)) throw new Error("Missing #invoicePaidDate input");
  const paymentDate = paymentDateNode;
  const paymentNotice = field("invoicePaymentNotice");
  const confirmNode = fields.querySelector("#markInvoicePaid");
  if (!(confirmNode instanceof window.HTMLButtonElement)) throw new Error("Missing #markInvoicePaid button");
  const confirm = confirmNode;
  const cancelPaymentNode = fields.querySelector("#cancelInvoicePayment");
  if (!(cancelPaymentNode instanceof window.HTMLButtonElement)) throw new Error("Missing #cancelInvoicePayment button");
  const cancelPayment = cancelPaymentNode;
  const docQuestion = element("input", {
    class: "v2-field",
    "aria-label": "Ask Doc about this invoice",
    placeholder: "Ask about this invoice",
    autocomplete: "off",
  });
  const askDoc = element(
    "form",
    { id: "invoiceAskDoc", "aria-label": "Ask Doc" },
    docQuestion,
    element("button", { class: "v2-btn v2-btn--secondary", type: "submit" }, icon("spark"), "Ask Doc"),
  );
  let pickedInvoice = false;
  let clearDocFocus: (() => void) | undefined;
  let invoiceSubject = "";

  askDoc.addEventListener("submit", (event) => {
    event.preventDefault();
    const row = selectedRow();
    if (!row || disposed) return;
    openDoc(docHref(row, `About ${invoiceSubject}: ${docQuestion.value.trim()}`), { label: row.name ?? "" });
  });

  const focusVisible = (node: HTMLElement | null | undefined): void => {
    const disabled =
      (node instanceof window.HTMLButtonElement || node instanceof window.HTMLInputElement) && node.disabled;
    (node?.isConnected && !disabled && node.getClientRects().length ? node : refreshButton || toggle)?.focus();
  };

  const paint = (target: HTMLElement, ...children: Node[]): void => {
    const current = target.childNodes;
    if (current.length === children.length && children.every((child, i) => child.isEqualNode(current[i] ?? null))) {
      return;
    }
    const active = document.activeElement;
    const key =
      active instanceof window.HTMLElement && target.contains(active) ? (active.dataset.invoiceKey ?? null) : null;
    target.replaceChildren(...children);
    if (key) {
      focusVisible(
        [...target.querySelectorAll<HTMLElement>("[data-invoice-key]")].find((node) => node.dataset.invoiceKey === key),
      );
    }
  };

  // Cents read quieter than dollars; the text stays the one formatted amount.
  const money = (amount: string): (string | HTMLElement)[] => {
    const decimal = amount.lastIndexOf(".");
    return decimal < 0
      ? [amount]
      : [amount.slice(0, decimal), element("span", { class: "row-cents" }, amount.slice(decimal))];
  };

  function invoiceTag(row: ProjectedInvoice): HTMLElement {
    const statusTone: Readonly<Record<ProjectedInvoice["status"], "ok" | "info" | "hold">> = {
      paid: "ok",
      unpaid: "info",
      awaiting: "hold",
    };
    const tone = row.overdue ? "danger" : statusTone[row.status];
    return tag(statusLabel(row), tone);
  }

  function renderFreshness(): void {
    if (!refreshButton) return;
    const observed = snapshot?.observed_at;
    const stamp = updatedLabel(observed, BUSINESS_TIME_ZONE);
    refreshButton.setAttribute("aria-label", `Refresh invoices. ${stamp}`);
    const label = observed
      ? element("span", {}, "Updated ", element("time", { datetime: observed }, stamp.slice("Updated ".length)))
      : stamp;
    if (refreshIcon) refreshButton.replaceChildren(refreshIcon, label);
    else refreshButton.replaceChildren(label);
  }

  function renderSummary(owned: ProjectedInvoice[]): void {
    const totals = invoiceSummary(owned);
    const knownTotal = totals.unpaid === 0 || totals.unpaid > totals.unknown;
    requireEl("invoiceOwedLabel").textContent = totals.unknown ? "Recorded unpaid balance" : "Owed by days open";
    requireEl("invoiceOwed").replaceChildren(...money(knownTotal ? invoiceMoney(totals.owed) : "—"));
    const overdue = owned.filter((row) => row.overdue).length;
    requireEl("invoiceUnpaid").replaceChildren(
      `${totals.unpaid} unpaid`,
      ...(overdue ? [" · ", element("span", { class: "invoice-overdue" }, `${overdue} overdue`)] : []),
      missingAmounts(totals.unknown),
    );
    paint(
      requireEl("invoiceAging"),
      ...totals.buckets.map(({ label, index, count, unknown, amount }) => {
        const owed = count === 0 || count > unknown ? invoiceMoney(amount) : "—";
        const segment = element(
          "button",
          {
            type: "button",
            class: "invoice-age v2-btn v2-btn--secondary",
            "data-age": index,
            "data-invoice-key": `age:${index}`,
            "aria-pressed": age === index,
            "aria-label": `${label}, ${owed}, ${count} ${count === 1 ? "invoice" : "invoices"}${missingAmounts(unknown)}`,
          },
          element("span", { class: "invoice-age-bar", "aria-hidden": "true" }),
          element("span", { class: "invoice-age-label" }, label),
          element("strong", {}, ...money(owed)),
          element("span", { class: "invoice-age-count", "aria-hidden": "true" }, ` ${count}`),
        );
        const share = barPercent(amount, totals.owed);
        segment.style.setProperty("--bucket-color", `var(--age-${index})`);
        segment.style.setProperty("--bucket-share", `${share}%`);
        return segment;
      }),
    );
  }

  function rowCommission(row: ProjectedInvoice) {
    const amount = invoiceMoney(row.amount);
    const missing = row.status === "unpaid" && row.amount === null;
    const dealCommission = row.dealCommission === null ? "" : `Deal commission ${invoiceMoney(row.dealCommission)}`;
    const amountLabel = missing ? "Amount not recorded" : `commission ${amount}`;
    const amountContent = missing
      ? [element("span", { class: "invoice-amount-missing" }, amountLabel)]
      : dealCommission && (row.amount === null || row.amount === row.dealCommission)
        ? []
        : money(amount);
    return {
      labels: [amountContent.length ? amountLabel : "", dealCommission],
      cell: element(
        "span",
        { class: "row-money", ...(row.amount === null && !missing && !dealCommission ? { "data-empty": "true" } : {}) },
        ...amountContent,
        ...(dealCommission ? [element("small", { class: "invoice-deal-commission" }, dealCommission)] : []),
      ),
    };
  }

  function renderRow(row: ProjectedInvoice, currentYear: string): HTMLButtonElement {
    const closedOn = row.status === "awaiting" ? row.closed_on : null;
    const displayedDate = closedOn ?? row.invoiceDay;
    const displayedDay = closedOn ? `Closed ${invoiceDate(closedOn)}` : invoiceDate(displayedDate);
    const shortDay =
      closedOn && closedOn.slice(0, 4) !== currentYear ? displayedDay : displayedDay.replace(/,\s*\d{4}$/, "");
    const commission = rowCommission(row);
    const ageLabel = ageText(row);
    const partner = ownerLabel(row.owner);
    return element(
      "button",
      {
        type: "button",
        class: `invoice-row v2-row${row.key === selected ? " is-selected" : ""}`,
        "data-age": row.bucket ?? "",
        "data-invoice-key": row.key,
        "data-invoice": row.key,
        "aria-label": [
          row.name,
          partner,
          closedOn ? displayedDay : `invoiced ${displayedDay}`,
          statusLabel(row),
          ageLabel,
          ...commission.labels,
          row.splitLabel,
        ]
          .filter(Boolean)
          .join(", "),
        ...(row.key === selected ? { "aria-current": "true" } : {}),
      },
      element("strong", { class: "v2-row-title", title: row.name ?? "" }, row.name ?? ""),
      element(
        "span",
        { class: "invoice-sub v2-row-meta" },
        ...(row.splitLabel ? [element("span", { class: "invoice-split" }, row.splitLabel)] : []),
        partner,
        ...(displayedDate
          ? [
              element(
                "span",
                { class: closedOn ? "invoice-sub-date invoice-sub-closed" : "invoice-sub-date" },
                ` · ${shortDay}`,
              ),
            ]
          : []),
        ...(ageLabel === "—" ? [] : [element("span", { class: "invoice-sub-age" }, ` · ${ageLabel}`)]),
      ),
      element("span", { class: "row-date" }, displayedDay),
      element("span", { class: "invoice-state" }, invoiceTag(row)),
      element("span", { class: "row-age" }, ageLabel),
      commission.cell,
    );
  }

  function renderFilters(): void {
    const chip = (label: string, key: string, remove: () => void) => {
      const close = button({ kind: "ghost", label: `Remove filter: ${label}`, icon: "close", iconOnly: true });
      close.dataset.invoiceKey = key;
      close.addEventListener("click", () => {
        remove();
        render({ clearHiddenSelection: true });
        focusVisible(clear.hidden ? filter : clear);
      });
      return element("span", { class: "v2-chip" }, label, close);
    };
    const search = requireInputEl("invoiceSearch").value.trim();
    const chips: HTMLElement[] = [];
    if (age !== null) {
      chips.push(
        chip(AGES[age] ?? "", "filter:age", () => {
          age = null;
        }),
      );
    }
    if (overThreshold) {
      chips.push(
        chip("Over $10,000", "filter:amount", () => {
          overThreshold = false;
        }),
      );
    }
    clear.hidden = !chips.length && !search && !owner && status === "all";
    paint(requireEl("invoiceFiltered"), ...chips);
    filter.setAttribute("aria-pressed", String(overThreshold || age !== null));
    for (const control of tabs.querySelectorAll<HTMLButtonElement>("button")) {
      control.setAttribute("aria-pressed", String(control.dataset.status === status));
    }
    for (const control of requireEl("invoiceScope").querySelectorAll<HTMLButtonElement>("button")) {
      control.setAttribute("aria-pressed", String(control.dataset.scope === scope));
    }
    for (const control of requireEl("invoiceOwner").querySelectorAll<HTMLButtonElement>("button")) {
      control.setAttribute("aria-pressed", String(control.dataset.owner === owner));
    }
  }

  function matchingInvoices(owned: ProjectedInvoice[]): ProjectedInvoice[] {
    const term = requireInputEl("invoiceSearch").value.trim().toLocaleLowerCase();
    return owned.filter(
      (row) =>
        (status === "all" || row.status === status) &&
        (age === null || (row.status === "unpaid" && row.bucket === age)) &&
        (!overThreshold || (row.amount !== null && row.amount > 10000)) &&
        (row.name ?? "").toLocaleLowerCase().includes(term),
    );
  }

  function handleInitialSelection(currentRows: readonly ProjectedInvoice[]): void {
    if (requested && !requestHandled && currentRows.some((row) => row.key === requested)) {
      requestHandled = true;
      arrivalHandled = true;
      openDetail(requested);
    }
    if (arrivalHandled) return;
    arrivalHandled = true;
    const firstRow = visible[0];
    if (!selected && firstRow && wide?.matches && !phone?.matches) openDetail(firstRow.key, null, false);
    else if (!detail) paneHost.hidden = true;
  }

  function render({ clearHiddenSelection = false }: { clearHiddenSelection?: boolean } = {}): void {
    renderFreshness();
    requireEl("invoiceRows").setAttribute("aria-busy", String(!rows));
    // The strip keeps its height while loading, so the table below never moves when totals arrive.
    requireEl("invoiceSummary").toggleAttribute("data-loading", !rows);
    const asked = requested && !requestHandled ? rows?.find((row) => row.key === requested) : null;
    if (asked) scope = asked.national ? "national" : "local";
    renderFilters();
    if (!rows) {
      renderBillingReview(billingReviewEl(), null);
      renderSummary([]);
      visible = [];
      toggle.disabled = true;
      toggle.setAttribute("aria-expanded", "false");
      requireEl("invoiceCount").textContent = "";
      paint(requireEl("invoiceRows"), element("p", {}, "Updating…"));
      return;
    }
    const scoped = rows.filter((row) => row.national === (scope === "national"));
    const owned = scoped.filter((row) => !owner || row.owner === owner);
    renderSummary(owned);
    visible = matchingInvoices(owned);
    if (clearHiddenSelection && selected && !visible.some((row) => row.key === selected)) {
      dismissDetail();
    }
    requireEl("invoiceCount").textContent = `${visible.length} ${visible.length === 1 ? "invoice" : "invoices"}`;
    toggle.disabled = !selected && !visible.length;
    toggle.setAttribute("aria-expanded", String(Boolean(selected)));
    const empty = scoped.length ? "No invoices match" : `No ${scope === "national" ? "national" : "local"} invoices`;
    const currentYear = today().slice(0, 4);
    paint(
      requireEl("invoiceRows"),
      ...(visible.length ? visible.map((row) => renderRow(row, currentYear)) : [element("p", {}, empty)]),
    );
    if (selected) renderDetail();
    handleInitialSelection(rows);
  }

  const dealAvailable = (id: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id);
  const selectedRow = (): ProjectedInvoice | undefined => rows?.find((row) => row.key === selected);

  function docHref(row: ProjectedInvoice, question?: string): string {
    const params = new URLSearchParams({ deal: row.deal_id ?? "", invoice: row.key });
    if (question && pageParams.get("mode") === "live") params.set("mode", "live");
    // Keep draft context in the fragment, outside HTTP requests.
    return `/doc-chats?${params}${question ? `#${new URLSearchParams({ question })}` : ""}`;
  }

  function dueNoteText(row: ProjectedInvoice, currentDay: string): string {
    const days = daysPastDue(row, currentDay);
    if (row.overdue && days !== null) return `${dayCount(days)} overdue`;
    if (row.status === "unpaid" && days !== null) {
      if (days === 0) return "due today";
      if (days < 0) return `due in ${dayCount(-days)}`;
    }
    return "";
  }

  function installmentNumber(row: ProjectedInvoice): number | null {
    const installments = (rows ?? [])
      .filter((entry) => entry.deal_id === row.deal_id && entry.commission_id)
      .sort(
        (a, b) =>
          (a.invoiceDay ?? a.due_on ?? "9999").localeCompare(b.invoiceDay ?? b.due_on ?? "9999") ||
          (a.due_on ?? "").localeCompare(b.due_on ?? "") ||
          a.key.localeCompare(b.key),
      );
    return installments.length > 1 && row.commission_id ? installments.indexOf(row) + 1 : null;
  }

  function renderDetailDocLinks(
    activeDetail: HTMLElement | HTMLDialogElement,
    row: ProjectedInvoice,
    amount: string,
    installment: number | null,
  ): void {
    const { subject, reminder: draft, suggestions } = invoiceDocPrompts(row, installment);
    invoiceSubject = subject;
    const reminder = activeDetail.querySelector<HTMLAnchorElement>("#invoiceReminder");
    if (reminder) {
      reminder.hidden = row.status !== "unpaid";
      reminder.href = docHref(row, draft);
    }
    if (!pickedInvoice) return;
    clearDocFocus = setDocFocus({
      key: `invoice:${row.key}`,
      label: `${row.name ?? ""} · ${amount}`,
      href: docHref(row),
      suggestions,
    });
  }

  function renderDetailPayment(
    activeDetail: HTMLElement | HTMLDialogElement,
    row: ProjectedInvoice,
    amount: string,
    currentDay: string,
  ): void {
    if (!row.canMarkPaid) paymentForm.hidden = true;
    const intent = invoiceStates.get(row.key)?.pending ?? null;
    const sending = intent?.readAfter === null;
    const mark = activeDetail.querySelector<HTMLButtonElement>("#openInvoicePayment");
    if (mark) {
      mark.hidden = !row.canMarkPaid || !paymentForm.hidden;
      mark.textContent = intent ? "Review payment" : "Mark paid";
    }
    field("invoicePaymentAmount").textContent = amount;
    paymentDate.min = row.invoiceDay || "";
    paymentDate.max = currentDay;
    paymentDate.disabled = Boolean(intent);
    if (intent) paymentDate.value = intent.args.received_on;
    cancelPayment.disabled = confirm.disabled = preparingPayments.has(row.key) || sending;
    confirm.textContent = intent && !sending ? "Retry payment" : "Confirm payment";
    paymentNotice.hidden = !intent;
    if (intent) paymentNotice.textContent = sending ? "Confirming payment…" : "Payment confirmation pending.";
  }

  function renderDetail(): void {
    const row = selectedRow();
    const activeDetail = detail;
    if (!row || !activeDetail) {
      closeDetail();
      return;
    }
    const rowName = row.name ?? "";
    const rowDealId = row.deal_id ?? "";
    const amount = invoiceMoney(row.amount);
    activeDetail.querySelector(".v2-pane-title")?.replaceChildren(...money(amount));
    activeDetail.setAttribute("aria-label", rowName);
    const eyebrow = activeDetail.querySelector(".v2-pane-eyebrow");
    if (eyebrow) eyebrow.textContent = rowName;
    const open = activeDetail.querySelector<HTMLAnchorElement>("#invoiceOpenDeal");
    if (open) {
      open.hidden = !dealAvailable(rowDealId);
      if (open.hidden) open.removeAttribute("href");
      else open.href = `/deals?deal=${encodeURIComponent(rowDealId)}`;
    }
    paint(field("invoiceDetailStatus"), invoiceTag(row));
    field("invoiceDue").textContent = invoiceDate(row.due_on);
    const currentDay = today();
    const dueText = dueNoteText(row, currentDay);
    const dueNote = field("invoiceDueNote");
    dueNote.classList.toggle("invoice-overdue", row.overdue);
    dueNote.textContent = dueText;
    dueNote.hidden = !dueText;
    field("invoiceAgeLabel").hidden = field("invoiceAge").hidden = row.status !== "paid";
    field("invoiceAge").textContent = row.age !== null ? String(row.age) : "—";
    field("invoiceSplit").textContent = row.splitLabel;
    field("invoiceSplit").hidden = !row.splitLabel;
    const missing = row.status === "unpaid" && row.amount === null;
    const shown = row.suggestedAmount === null ? "" : ` Deal commission shows ${invoiceMoney(row.suggestedAmount)}.`;
    field("invoiceAmountNote").textContent = missing ? `Amount not recorded.${shown}` : "";
    field("invoiceAmountNote").hidden = !missing;
    const installment = installmentNumber(row);
    field("invoiceInstallmentLabel").hidden = field("invoiceInstallmentNumber").hidden = !installment;
    field("invoiceInstallmentNumber").textContent = installment ? String(installment) : "";
    renderDetailDocLinks(activeDetail, row, amount, installment);
    if (row.client_name !== undefined) {
      clientRead?.abort();
      showClient(row.client_name);
    }
    const timelinePairs: readonly [string, string | null][] = [
      ["Deal closed", row.closed_on ?? null],
      ["Invoice sent", row.invoiceDay],
      ["Payment received", row.received_on ?? null],
    ];
    paint(
      field("invoiceTimeline"),
      ...timelinePairs.flatMap(([label, day]) => [
        element("dt", { "data-step": day ? "done" : "pending" }, label),
        element("dd", {}, day ? element("time", { datetime: day }, invoiceDate(day)) : "—"),
      ]),
    );
    renderDetailPayment(activeDetail, row, amount, currentDay);
    renderInstallmentEdit(row);
    renderInstallment(row);
    const installmentAction = activeDetail.querySelector<HTMLButtonElement>("#openInvoiceInstallment");
    if (installmentAction) {
      installmentAction.hidden = !installmentForm;
      const disclosure = field("invoiceInstallment").firstElementChild;
      installmentAction.setAttribute(
        "aria-expanded",
        String(disclosure instanceof window.HTMLDetailsElement && disclosure.open),
      );
    }
  }

  // A deal shows either its installments or one row without any, so the selected row's defaults are the deal's.
  function renderInstallment(row: ProjectedInvoice): void {
    const deal = row.deal_id ?? "";
    const recordInstallment = client.recordCommissionInstallment;
    const writable = Boolean(recordInstallment && snapshot?.invoice_status_by_deal?.[deal]) && !readOnly();
    const defaults = { amount: row.suggested_amount ?? null, invoiced_on: row.commission_id ? null : row.invoiced_on };
    if (writable && deal === installmentForm?.deal) {
      installmentForm.form.setDefaults(defaults);
      return;
    }
    installmentForm = null;
    const host = field("invoiceInstallment");
    if (!writable || !recordInstallment) {
      host.replaceChildren();
      return;
    }
    const installmentRows = () =>
      (rows ?? []).flatMap((entry) =>
        entry.deal_id
          ? [
              {
                deal_id: entry.deal_id,
                commission_id: entry.commission_id,
                base_version: typeof entry.base_version === "number" ? entry.base_version : null,
              },
            ]
          : [],
      );
    // LiveClient exposes recordCommissionInstallment/pendingCommissionInstallment matching mountCommissionInstallment's contract.
    const installmentClient = client as unknown as Parameters<typeof mountCommissionInstallment>[1]["client"];
    const form = mountCommissionInstallment(host, {
      client: installmentClient,
      deal,
      today,
      baseVersion: () => invoiceInstallmentVersion(installmentRows(), deal),
      onSaved: (id) => {
        savedInstallment = { deal, id };
        void auto.revalidate();
      },
      onConflict: () => {
        void auto.revalidate();
      },
    });
    form.setDefaults(defaults);
    installmentForm = { deal, form };
  }

  function renderInstallmentEdit(row: ProjectedInvoice): void {
    const host = field("invoiceInstallmentEdit");
    const { editCommissionInstallment, removeCommissionInstallment, undoPaymentReceipt } = client;
    const editClient =
      editCommissionInstallment && removeCommissionInstallment && undoPaymentReceipt
        ? { editCommissionInstallment, removeCommissionInstallment, undoPaymentReceipt }
        : null;
    const { commission_id: id, deal_id: deal, base_version } = row;
    const receipt = typeof row.payment_receipt_id === "string" ? row.payment_receipt_id : null;
    const version = base_version === null ? null : Number(base_version);
    const key = editClient && id && deal && !readOnly() ? id : null;
    if (key && key === editedInstallment?.key) {
      if (version === editedInstallment.version || editedInstallment.editor.rebase(version, receipt)) {
        editedInstallment.version = version;
        return;
      }
    }
    editedInstallment = null;
    if (!key || !editClient || !id || !deal) {
      host.replaceChildren();
      return;
    }
    const editor = mountInstallmentEdit(
      host,
      {
        deal,
        id,
        amount: row.gross_amount === null ? "" : String(row.gross_amount),
        invoiced_on: row.commission_invoiced_on,
        due_on: row.due_on,
        received_on: row.received_on,
        base_version: version,
        payment_receipt_id: receipt,
      },
      // LiveClient's save results carry the ok, pending and problem fields this form reads.
      { client: editClient, today, onSaved: () => void auto.revalidate() },
    );
    editedInstallment = { key, version, editor };
  }

  function showPayment(): void {
    paymentForm.hidden = false;
    renderDetail();
    focusVisible(paymentDate.disabled ? confirm : paymentDate);
  }

  function showInstallment(): void {
    const disclosure = field("invoiceInstallment").firstElementChild;
    if (!(disclosure instanceof window.HTMLDetailsElement)) return;
    disclosure.open = !disclosure.open;
    if (disclosure.open) {
      disclosure.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus();
    }
    detail?.querySelector("#openInvoiceInstallment")?.setAttribute("aria-expanded", String(disclosure.open));
  }

  function mountDetail(focus = true): void {
    const row = selectedRow();
    if (!row) return;
    const makePane = phone?.matches ? sheet : pane;
    const view = makePane({
      docTab: false,
      record: {
        eyebrow: row.name ?? "",
        title: invoiceMoney(row.amount),
        facts: [],
        renderDetails: (body) => body.append(fields),
      },
      onClose: () => {
        if (detail === view) closeDetail();
      },
    });
    detail = view;
    view.id = "invoiceDetail";
    const titleNode = view.querySelector(".v2-pane-title");
    if (titleNode) titleNode.id = "invoiceDetailTitle";
    const close = view.querySelector<HTMLButtonElement>(".v2-pane-band > button");
    if (close) {
      close.id = "closeInvoiceDetail";
      close.setAttribute("aria-label", "Close invoice");
    }
    const mark = button({ kind: "primary", label: "Mark paid" });
    mark.id = "openInvoicePayment";
    mark.addEventListener("click", showPayment);
    const installment = button({ kind: "secondary", label: "Record installment" });
    installment.id = "openInvoiceInstallment";
    installment.setAttribute("aria-controls", "invoiceInstallment");
    const disclosure = field("invoiceInstallment").firstElementChild;
    installment.setAttribute(
      "aria-expanded",
      String(disclosure instanceof window.HTMLDetailsElement && disclosure.open),
    );
    installment.addEventListener("click", showInstallment);
    const reminder = element("a", { id: "invoiceReminder", class: "v2-btn v2-btn--secondary" }, "Draft reminder");
    view.querySelector(".v2-pane-actions")?.append(mark, installment, reminder);
    view.querySelector(".v2-pane-body")?.after(askDoc);
    close?.before(
      element("a", { id: "invoiceOpenDeal", class: "v2-btn v2-btn--quiet" }, "Open deal", icon("arrow-up-right")),
    );
    paneHost.hidden = false;
    paneHost.replaceChildren(view);
    render();
    if (phone?.matches && view instanceof window.HTMLDialogElement) view.showModal();
    if (focus) close?.focus({ preventScroll: true });
  }

  const rowButton = (key: string | null): HTMLElement | undefined =>
    key
      ? [...requireEl("invoiceRows").querySelectorAll<HTMLElement>("[data-invoice]")].find(
          (node) => node.dataset.invoice === key,
        )
      : undefined;

  function openDetail(key: string, from: HTMLElement | null = null, focus = true): void {
    const first = !detail;
    // The wide ledger previews a row on arrival. Only an intentional selection scopes Ask Doc.
    pickedInvoice = focus;
    if (selected !== key) {
      // A docked pane eases its new invoice in; the phone sheet keeps its own rise.
      const body = detail?.matches(".v2-pane:not(.v2-sheet)")
        ? detail.querySelector<HTMLElement>(".v2-pane-body")
        : null;
      if (body) {
        delete body.dataset.entering;
        void body.offsetWidth;
        body.dataset.entering = "";
      }
      docQuestion.value = "";
      const previousDeal = selectedRow()?.deal_id;
      selected = lastSelected = key;
      const row = selectedRow();
      if (row) {
        paymentForm.hidden = paymentNotice.hidden = true;
        paymentDate.value = today();
        if (row.client_name === undefined && row.deal_id && row.deal_id !== previousDeal) readClient(row.deal_id);
      }
    }
    opener = from || rowButton(key) || null;
    if (first) mountDetail(focus);
    else render();
    rowButton(key)?.scrollIntoView?.({ block: "nearest" });
  }

  function showClient(name: unknown): void {
    const shown = typeof name === "string" ? name.trim() && name : "";
    const target = field("invoiceClient");
    target.textContent = shown;
    field("invoiceClientLabel").hidden = target.hidden = !shown;
  }

  // An older Engine's ledger omits client names, so the selected deal is read instead.
  function readClient(deal: string): void {
    clientRead?.abort();
    showClient(null);
    if (!client.getDeal || !dealAvailable(deal)) return;
    const request = new window.AbortController();
    clientRead = request;
    void client
      .getDeal(deal, { signal: request.signal })
      .then((result) => {
        if (!request.signal.aborted) showClient(result?.deal?.client_name);
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) console.warn("Could not read invoice client name", { name: errorName(error) });
      });
  }

  function dismissDetail(): void {
    if (!detail && !selected) return;
    selected = null;
    detail = null;
    clearDocFocus?.();
    clearDocFocus = undefined;
    docQuestion.value = "";
    clientRead?.abort();
    const firstChild = paneHost.firstElementChild;
    if (firstChild instanceof window.HTMLDialogElement) firstChild.close();
    paneHost.replaceChildren();
    paneHost.hidden = true;
    installmentForm = editedInstallment = null;
    field("invoiceInstallment").replaceChildren();
    field("invoiceInstallmentEdit").replaceChildren();
  }

  function closeDetail(): void {
    if (!detail) return;
    const key = selected;
    dismissDetail();
    render();
    focusVisible(rowButton(key) || opener);
  }

  function placeTabs(): void {
    const destination = phone?.matches ? requireEl("invoicePhoneTabs") : toggle.parentElement;
    destination?.prepend(tabs);
    if (detail) mountDetail();
  }

  function selectSavedInstallment(deal: string | null | undefined): void {
    const installment = savedInstallment;
    if (!installment || !rows?.some((row) => row.key === installment.id)) return;
    savedInstallment = null;
    if (installment.deal === deal && !rows.some((row) => row.key === selected)) {
      selected = lastSelected = installment.id;
      docQuestion.value = "";
      paymentForm.hidden = true;
    }
  }

  async function refresh({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
    try {
      const sequence = ++readSequence;
      const next = await client.getInvoiceTracker(signal ? { signal } : {});
      if (disposed || signal?.aborted) return;
      if (!validInvoiceTracker(next)) throw new Error("Invalid invoice snapshot");
      loadPayments(next.actor);
      const selectedDeal = rows?.find((row) => row.key === selected)?.deal_id;
      applyRead(next, sequence);
      selectSavedInstallment(selectedDeal);
      requireEl("invoiceNotice").hidden = true;
      render();
    } catch (error) {
      if (disposed || signal?.aborted) return;
      const noticeEl = requireEl("invoiceNotice");
      noticeEl.hidden = false;
      renderBillingReview(billingReviewEl(), null);
      const statusCode = errorStatus(error);
      const signedOut = statusCode === 401 || statusCode === 403;
      const returnTo = invoiceReturnPath(pageParams) ?? "/invoices";
      noticeEl.replaceChildren(
        signedOut
          ? element("a", { href: `/auth/login?return_to=${encodeURIComponent(returnTo)}` }, "Sign in")
          : "Invoices temporarily unavailable",
      );
      if (signedOut) {
        snapshot = null;
        rows = null;
        invoiceStates.clear();
        paymentStore = null;
        closeDetail();
        render();
      } else if (!rows) {
        const rowsEl = requireEl("invoiceRows");
        rowsEl.replaceChildren(element("p", {}, "Invoices unavailable"));
        rowsEl.setAttribute("aria-busy", "false");
        if (!detail) paneHost.hidden = true;
      }
    }
  }

  async function preparePaymentIntent(row: ProjectedInvoice): Promise<PendingPayment | null> {
    const receivedOn = paymentDate.value;
    preparingPayments.add(row.key);
    cancelPayment.disabled = confirm.disabled = true;
    let current: ProjectedInvoice | undefined;
    try {
      const sequence = ++readSequence;
      const next = await client.getInvoiceTracker();
      if (disposed) return null;
      if (!validInvoiceTracker(next)) throw new Error("Invalid invoice snapshot");
      if (next.actor !== paymentActor) {
        snapshot = null;
        rows = null;
        invoiceStates.clear();
        paymentStore = null;
        closeDetail();
        render();
        throw new Error("Account changed");
      }
      if (!snapshot || selected !== row.key) return null;
      applyRead(next, sequence, row.key);
      current = rows?.find((item) => item.key === row.key);
      render();
      if (!current?.canMarkPaid || current.base_version !== row.base_version || current.amount !== row.amount) {
        paymentNotice.hidden = false;
        paymentNotice.textContent = "Invoice changed. Review its current details before recording payment.";
        return null;
      }
    } catch {
      if (!disposed) {
        paymentNotice.hidden = false;
        paymentNotice.textContent = "Payment not sent. Current invoice could not be verified.";
      }
      return null;
    } finally {
      preparingPayments.delete(row.key);
      if (!disposed && selected === row.key) cancelPayment.disabled = confirm.disabled = false;
    }
    if (!current.commission_id) return null;
    const intent: PendingPayment = {
      args: Object.freeze({
        commission_id: current.commission_id,
        base_version: current.base_version ?? null,
        received_on: receivedOn,
        idempotency_key: uuidv4(),
      }),
      readAfter: null,
    };
    const payment = invoiceStates.get(row.key);
    if (!payment) return null;
    payment.pending = intent;
    try {
      savePayments();
    } catch {
      payment.pending = null;
      renderDetail();
      paymentNotice.hidden = false;
      paymentNotice.textContent = "Payment not recorded. Recovery storage unavailable.";
      return null;
    }
    return intent;
  }

  function classifyPaymentError(error: unknown, replay: boolean): string | undefined {
    const code = errorPayloadCode(error);
    let refusalMessage = code ? paymentRefusals.get(code) : undefined;
    // An offline replay says nothing about the original unanswered request.
    if (!replay && code === "offline") refusalMessage = "Payment not recorded. You are offline.";
    const statusCode = errorStatus(error);
    if (!replay && (statusCode === 401 || statusCode === 403)) refusalMessage = "Payment not recorded.";
    return refusalMessage;
  }

  function settlePaymentOutcome(
    rowKey: string,
    intent: PendingPayment,
    paymentEntry: InvoicePayloadEntry | undefined,
    receipt: ReturnType<typeof readInvoicePayment>,
    refusalMessage: string | undefined,
  ): void {
    const payment = invoiceStates.get(rowKey);
    if (payment?.pending !== intent) return;
    const currentSnapshot = snapshot;
    const confirmed =
      currentSnapshot &&
      paymentEntry &&
      receipt?.id === intent.args.commission_id &&
      receipt.received_on === intent.args.received_on &&
      isEarlierVersion(intent.args.base_version, receipt.base_version) &&
      !isEarlierVersion(receipt.base_version, paymentEntry.base_version) &&
      paymentEntry.commission_invoiced_on &&
      receipt.received_on >= paymentEntry.commission_invoiced_on;
    if (confirmed) {
      const paid: InvoicePayloadEntry = {
        ...paymentEntry,
        status: "received",
        base_version: receipt.base_version,
        received_on: receipt.received_on,
      };
      confirmPayment(payment);
      setSnapshot(withEntry(currentSnapshot, rowKey, paid));
      render();
      return;
    }
    if (refusalMessage) {
      payment.pending = null;
      savePayments();
      return;
    }
    intent.readAfter = readSequence;
    if (selected === rowKey) renderDetail();
  }

  async function submitPayment(): Promise<void> {
    const row = rows?.find((item) => item.key === selected);
    if (!row?.canMarkPaid || paymentForm.hidden || disposed || preparingPayments.has(row.key)) return;
    let intent = invoiceStates.get(row.key)?.pending ?? null;
    const replay = Boolean(intent);
    if (intent?.readAfter === null || (!intent && !paymentForm.reportValidity())) return;
    if (!intent) {
      intent = await preparePaymentIntent(row);
      if (!intent) return;
    }
    intent.readAfter = null;
    renderDetail();
    const paymentEntry = snapshot?.entries.find((entry) => entry.commission_id === row.key);
    let receipt: ReturnType<typeof readInvoicePayment> = null;
    let refusalMessage: string | undefined;
    try {
      receipt = readInvoicePayment(await client.markInvoicePaid(intent.args));
    } catch (error) {
      refusalMessage = classifyPaymentError(error, replay);
    }
    if (disposed) return;
    settlePaymentOutcome(row.key, intent, paymentEntry, receipt, refusalMessage);
    await auto.revalidate();
    if (disposed || selected !== row.key) return;
    renderDetail();
    if (refusalMessage) {
      paymentNotice.hidden = false;
      paymentNotice.textContent = refusalMessage;
    }
  }

  phone?.addEventListener("change", placeTabs, { signal: listening.signal });
  placeTabs();
  document.addEventListener(
    "keydown",
    (event) => {
      const target = event.target;
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        detail &&
        !phone?.matches &&
        filter.getAttribute("aria-expanded") !== "true" &&
        !(target instanceof window.Element && target.closest("#appToolsSlot"))
      ) {
        closeDetail();
      }
    },
    { signal: listening.signal },
  );
  toggle.addEventListener("click", () => {
    if (detail) closeDetail();
    else {
      const row = visible.find((item) => item.key === lastSelected) ?? visible[0];
      if (row) openDetail(row.key, toggle);
    }
  });
  cancelPayment.addEventListener("click", () => {
    paymentForm.hidden = true;
    renderDetail();
    focusVisible(detail?.querySelector<HTMLElement>("#openInvoicePayment"));
  });
  requireEl("invoiceRows").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const control = target.closest<HTMLElement>("[data-invoice]");
    if (control?.dataset.invoice) openDetail(control.dataset.invoice, control);
  });
  tabs.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const control = target.closest<HTMLElement>("[data-status]");
    if (!control?.dataset.status) return;
    status = control.dataset.status;
    if (status === "paid" || status === "awaiting") age = null;
    render({ clearHiddenSelection: true });
  });
  requireEl("invoiceScope").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const control = target.closest<HTMLElement>("[data-scope]");
    if (!control?.dataset.scope || control.dataset.scope === scope) return;
    scope = control.dataset.scope;
    const url = new URL(window.location.href);
    if (scope === "national") url.searchParams.set("view", "national");
    else url.searchParams.delete("view");
    window.history.replaceState(window.history.state, "", url);
    render({ clearHiddenSelection: true });
  });
  requireEl("invoiceAging").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const control = target.closest<HTMLElement>("button[data-age]");
    if (!control) return;
    const index = Number(control.dataset.age);
    age = age === index ? null : index;
    if (age !== null && (status === "paid" || status === "awaiting")) status = "all";
    render({ clearHiddenSelection: true });
  });
  requireEl("invoiceSearch").addEventListener("input", () => render({ clearHiddenSelection: true }));
  requireEl("invoiceOwner").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const control = target.closest<HTMLElement>("[data-owner]");
    if (!control || control.dataset.owner === undefined) return;
    owner = control.dataset.owner;
    render({ clearHiddenSelection: true });
  });
  filter.addEventListener("click", () => {
    if (filter.getAttribute("aria-expanded") === "true") {
      filterPopover?.close();
      return;
    }
    const option = button({ kind: "quiet", label: "Over $10,000" });
    option.setAttribute("aria-pressed", String(overThreshold));
    option.addEventListener("click", () => {
      overThreshold = !overThreshold;
      filterPopover?.close();
      render({ clearHiddenSelection: true });
      filter.focus();
    });
    filterPopover = popover(filter, option);
    option.focus();
  });
  clear.addEventListener("click", () => {
    status = "all";
    age = null;
    owner = "";
    overThreshold = false;
    requireInputEl("invoiceSearch").value = "";
    render({ clearHiddenSelection: true });
    filter.focus();
  });

  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ["invoices"], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, periodic: false });
  if (refreshButton) {
    refreshButton.disabled = false;
    refreshButton.addEventListener(
      "click",
      () => {
        void auto.refresh();
      },
      { signal: listening.signal },
    );
  }
  paymentForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitPayment();
  });
  render();
  const ready = auto.refresh();
  return {
    ready,
    refresh: () => auto.refresh(),
    dispose() {
      disposed = true;
      clearDocFocus?.();
      listening.abort();
      clientRead?.abort();
      filterPopover?.close();
      liveRefresh.dispose();
      auto.dispose();
    },
  };
}

if (typeof document !== "undefined" && document.getElementById("invoiceRows")) {
  const boot = resolveDealroomBoot(window.location);
  createClient(boot.mode, { ...boot.options })
    .then((client) => {
      // LiveClient and FixtureClient both implement getInvoiceTracker/markInvoicePaid/getDeal.
      const trackerClient = client as unknown as InvoiceTrackerClient;
      return mountInvoiceTracker({ document, window, client: trackerClient });
    })
    .catch(() => {
      const host = document.getElementById("invoiceRows");
      if (host) host.textContent = "Invoices unavailable";
    });
}
