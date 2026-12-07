import { z } from "zod";
import type { HeldInvoiceSelection, HeldInvoices } from "../../../shared/invoices.ts";
import { mountDateInput } from "./date-input.ts";
import { docQuestionDraft } from "./device-text.ts";
import { type Child as DomChild, dom } from "./dom.ts";
import { refreshWhileVisible } from "./visible-refresh.ts";

type Child = Node | string | number | null | undefined | Child[];

function childNodes(...children: Child[]): (Node | string)[] {
  const nodes: (Node | string)[] = [];
  for (const child of children) {
    if (Array.isArray(child)) {
      for (const node of childNodes(...child)) append(node);
    } else if (child != null && child !== "") append(child);
  }
  return nodes;

  function append(node: Node | string | number) {
    const last = nodes.at(-1);
    if (typeof node === "object") nodes.push(node);
    else if (typeof last === "string") nodes[nodes.length - 1] = last + node;
    else nodes.push(String(node));
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number | null> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value != null) node.setAttribute(name, String(value));
  }
  node.append(...childNodes(...children));
  return node;
}

// Zod probes dynamic code support when it creates object schemas.
z.config({ jitless: true });

const holderSchema = z.object({
  proposal_id: z.uuid(),
  user_id: z.uuid(),
  display_name: z.string().trim().min(1),
  routing_revision: z.string().regex(/^\d+$/),
});

export function dealProposalHolders(value: unknown) {
  const holders = new Map<string, z.infer<typeof holderSchema>>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      const holder = holderSchema.safeParse(entry);
      if (holder.success) holders.set(holder.data.proposal_id, holder.data);
    }
  }
  return holders;
}

const proposalAskSchema = z.object({
  proposal_id: z.uuid(),
  ball_user_id: z.uuid(),
  routing_revision: z.string(),
  partner_ask_id: z.uuid(),
});

export function hasPendingProposalAsk(value: unknown, holder: z.infer<typeof holderSchema>) {
  const result = proposalAskSchema.safeParse(value);
  return (
    result.success &&
    result.data.proposal_id === holder.proposal_id &&
    result.data.ball_user_id === holder.user_id &&
    result.data.routing_revision === holder.routing_revision
  );
}

type Payment = { sent_on: string | null; paid_on: string | null };
export type DealInvoice = {
  trigger: "lease_signed" | "purchase_closed" | null;
  triggered_on: string | null;
  payments: Payment[];
};
/** A deal read party: `actor` is set for the partners, who are never listed under Deal contacts. */
type Party = { role: string; name: string; party_id?: string; actor?: string | null };
export type PeopleDeal = { client_id?: string | null; client_name?: string | null };
type Person = { name: string; role: string; href: string };

const GOES_OUT = { lease_signed: "the lease is signed", purchase_closed: "the purchase closes" } as const;
const ROLES: Record<string, string> = {
  contractor: "General contractor",
  landlord_rep: "Landlord's broker",
  listing_agent: "Listing side",
  listing_side: "Listing side",
};
// Every role a party plays on a deal that is not a vendor's; anything else is a vendor.
const NOT_VENDOR = [
  "client_contact",
  "referring_agent",
  "listing_agent",
  "listing_side",
  "property_owner",
  "investor",
  "capital_partner",
];

function roleLabel(role: string): string {
  const words = ROLES[role] ?? role.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Deal contacts in the owner's order: client, client contact, vendors, referring agent, listing side, then any other party. */
function rank(role: string): number {
  if (role === "client_contact") return 0;
  if (!NOT_VENDOR.includes(role)) return 1;
  if (role === "referring_agent") return 2;
  return role === "listing_agent" || role === "listing_side" ? 3 : 4;
}

/** A vendor opens its vendor record; anyone else opens the relationships card the app uses for a contact. */
function partyHref(place: number, partyId: string | undefined): string {
  if (!partyId) return "";
  const id = encodeURIComponent(partyId);
  return place === 1 ? `/vendors?record=${id}` : `/relationships?node=party:${id}`;
}

export function dealPeople(deal: PeopleDeal, parties: readonly Party[]): Person[] {
  const client = deal.client_name?.trim();
  const people: Person[] = client
    ? [
        {
          name: client,
          role: "Client",
          href: deal.client_id ? `/clients?record=${encodeURIComponent(deal.client_id)}` : "",
        },
      ]
    : [];
  const seen = new Set<string>();
  const listed = parties
    .filter((party) => !party.actor && party.name.trim())
    .map((party, order) => ({ party, order, place: rank(party.role) }))
    .sort((left, right) => left.place - right.place || left.order - right.order);
  for (const { party, place } of listed) {
    const person = {
      name: party.name.trim(),
      role: roleLabel(party.role),
      href: partyHref(place, party.party_id),
    };
    const identity = party.party_id ? `id:${party.party_id}` : `name:${person.name.toLowerCase()}`;
    const key = `${identity}|${party.role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    people.push(person);
  }
  return people;
}

function isParty(value: unknown): value is Party {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    typeof value.role === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

export function dealPeopleSection(document: Document, deal: PeopleDeal, parties: unknown) {
  const { el } = dom(document);
  const rows = dealPeople(deal, Array.isArray(parties) ? parties.filter(isParty) : []).map(({ name, role, href }) =>
    el(
      "li",
      null,
      href ? el("a", { class: "deal-person-name", href }, name) : el("span", { class: "deal-person-name" }, name),
      " ",
      el("span", { class: "deal-person-role" }, role),
    ),
  );
  return el(
    "section",
    { class: "deal-side-tile deal-people", "aria-labelledby": "deal-contacts-heading" },
    el("h2", { id: "deal-contacts-heading" }, "Deal contacts"),
    rows.length ? el("ul", null, rows) : el("p", null, "No contacts recorded on this deal."),
  );
}

function isInvoice(value: unknown): value is DealInvoice {
  return typeof value === "object" && value !== null && "payments" in value && Array.isArray(value.payments);
}

/** Before a deal closes, Overview shows its invoice only once the invoice is triggered, sent, paid or has an installment. */
export function invoiceStarted(invoice: unknown): boolean {
  return isInvoice(invoice) && (invoice.triggered_on !== null || invoice.payments.length > 0);
}

/** The three marks, or one line before any happens or once every payment is in. */
export function dealInvoiceSection(
  document: Document,
  invoice: unknown,
  dateWords: (day: string) => string,
  installments = false,
) {
  const { el } = dom(document);
  if (!isInvoice(invoice)) return null;
  const { trigger, triggered_on, payments } = invoice;
  // Payments invoiced or paid on the same day show that day once.
  const days = (key: keyof Payment) =>
    [...new Set(payments.map((payment) => payment[key]).filter((day): day is string => !!day))].sort();
  const paid = days("paid_on");
  const sent = days("sent_on");
  const head = (...children: DomChild[]) =>
    el(
      "section",
      { class: "deal-side-tile deal-invoice", "aria-labelledby": "deal-invoice-heading" },
      el("h2", { id: "deal-invoice-heading" }, "Invoice"),
      installments ? el("div", { "data-invoice-summary": "" }, children) : children,
      installments ? el("div", { id: "dealInstallment" }) : null,
    );
  if (payments.length && payments.every((payment) => payment.paid_on))
    return head(el("p", null, "Invoice paid on ", dateWords(paid.at(-1) ?? "")));
  const waiting = !triggered_on && !sent.length;
  const mark = (label: string, days: string[]) =>
    el(
      "div",
      null,
      el("dt", null, label),
      days.length ? days.map((day) => el("dd", null, dateWords(day))) : el("dd", null, "Not yet"),
    );
  const line = waiting && trigger ? el("p", null, "Goes out when ", GOES_OUT[trigger]) : "";
  return head(
    line,
    el(
      "dl",
      { class: "deal-invoice-marks" },
      mark("Triggered", triggered_on ? [triggered_on] : []),
      mark("Sent", sent),
      mark("Paid", paid),
    ),
  );
}

const heldInvoiceReview = z.object({
  invoices: z.array(
    z.object({
      invoice_id: z.uuid(),
      email_date: z.iso.date(),
      sender: z.string(),
    }),
  ),
  payments: z.array(
    z.object({
      payment_id: z.uuid(),
      amount: z.string().regex(/^\d+(?:\.\d+)?$/),
      base_version: z.number().int().nonnegative().nullable(),
    }),
  ),
}) satisfies z.ZodType<{
  invoices: Pick<HeldInvoices["invoices"][number], "invoice_id" | "email_date" | "sender">[];
  payments: HeldInvoices["payments"];
}>;

const installmentAmount = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function mountHeldInvoices(
  host: HTMLElement,
  ports: {
    read: (signal: AbortSignal) => Promise<unknown>;
    apply: (
      invoice: string,
      selection: HeldInvoiceSelection,
    ) => Promise<{ ok: true } | { ok: false; problem?: { error?: string }; pending?: boolean }>;
    dateWords: (day: string) => string;
    onApplied: () => void;
  },
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const list = document.createElement("div");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.hidden = true;
  host.append(status, list);

  let data: z.infer<typeof heldInvoiceReview> | undefined;
  let review: HTMLFormElement | undefined;
  let inFlight: AbortController | undefined;
  let rendered: Node | undefined;
  let saving = false;

  function notice(message: string) {
    status.textContent = message;
    status.hidden = !message;
  }

  function render() {
    const invoices = data?.invoices ?? [];
    const canApply = Boolean(data?.payments.length);
    const markup = invoices.length
      ? el(
          "section",
          { class: "deal-side-tile", "aria-labelledby": "held-invoice-heading" },
          "\n      ",
          el("h2", { id: "held-invoice-heading" }, "Held invoices"),
          el(
            "ul",
            null,
            invoices.map((invoice) =>
              el(
                "li",
                null,
                "\n        ",
                el(
                  "time",
                  { datetime: String(invoice.email_date ?? "") },
                  String(ports.dateWords(invoice.email_date) ?? ""),
                ),
                "\n        ",
                el("span", null, " · ", String(invoice.sender ?? "")),
                "\n        ",
                canApply
                  ? el(
                      "button",
                      { class: "btn", type: "button", "data-review-invoice": String(invoice.invoice_id ?? "") },
                      "Review invoice",
                    )
                  : "",
                "\n      ",
              ),
            ),
          ),
          canApply ? "" : el("p", null, "No installment is available for this invoice."),
        )
      : "";
    const fragment = document.createDocumentFragment();
    fragment.append(...childNodes(markup));
    if (fragment.isEqualNode(rendered ?? null)) return;
    rendered = fragment.cloneNode(true);
    list.replaceChildren(fragment);
  }

  async function refresh(keepNotice = false) {
    if (inFlight || saving || review || signal.aborted) return;
    const request = new AbortController();
    inFlight = request;
    const readSignal = AbortSignal.any([signal, request.signal]);
    try {
      const result = heldInvoiceReview.parse(await ports.read(readSignal));
      if (readSignal.aborted) return;
      data = result;
      if (!keepNotice) notice("");
      render();
    } catch {
      if (readSignal.aborted) return;
      data = undefined;
      render();
      if (!keepNotice) notice("Held invoices could not be read. Refresh the deal to try again.");
    } finally {
      if (inFlight === request) inFlight = undefined;
    }
  }

  list.addEventListener(
    "click",
    (event) => {
      const button =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-review-invoice]") : null;
      const invoice = data?.invoices.find((item) => item.invoice_id === button?.dataset.reviewInvoice);
      const payments = data?.payments;
      if (!button || !invoice || !payments?.length || review || saving) return;

      inFlight?.abort();
      inFlight = undefined;
      const form = document.createElement("form");
      review = form;
      const single = payments.length === 1 ? payments[0] : undefined;
      const label = (payment: HeldInvoices["payments"][number]) => installmentAmount.format(Number(payment.amount));
      form.replaceChildren(
        ...childNodes([
          el("p", null, "Applying this invoice date will close this deal and move it to Invoiced."),
          "\n      ",
          el("p", null, "Invoice date ", String(ports.dateWords(invoice.email_date) ?? "")),
          "\n      ",
          single
            ? el("p", null, "Installment ", String(label(single) ?? ""))
            : el(
                "label",
                null,
                "Installment\n        ",
                el(
                  "select",
                  { required: "" },
                  el("option", { value: "" }, "Choose an installment"),
                  "\n        ",
                  payments.map((payment, index) =>
                    el(
                      "option",
                      { value: String(payment.payment_id ?? "") },
                      String(label(payment) ?? ""),
                      " · Installment ",
                      index + 1,
                    ),
                  ),
                  "\n        ",
                ),
              ),
          "\n      ",
          el("button", { class: "btn", type: "submit", disabled: single ? null : "" }, "Apply invoice date"),
          "\n      ",
          el("button", { class: "btn btn-quiet", type: "button" }, "Cancel"),
        ]),
      );
      button.hidden = true;
      button.after(form);
      const select = form.querySelector("select");
      const confirm = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const cancel = form.querySelector<HTMLButtonElement>('button[type="button"]');
      const close = () => {
        form.remove();
        review = undefined;
        button.hidden = false;
        button.focus();
      };
      select?.addEventListener("change", () => {
        if (confirm) confirm.disabled = !select.value;
      });
      cancel?.addEventListener("click", close);
      (select ?? cancel)?.focus();
      form.addEventListener("submit", async (submit) => {
        submit.preventDefault();
        const payment = single ?? payments.find((item) => item.payment_id === select?.value);
        if (saving || signal.aborted || !payment) return;
        saving = true;
        for (const control of [select, confirm, cancel]) if (control) control.disabled = true;
        notice("Applying invoice date…");
        let applied = false;
        try {
          const { payment_id, base_version } = payment;
          const result = await ports.apply(invoice.invoice_id, { payment_id, base_version });
          if (signal.aborted) return;
          applied = result.ok;
          const changed = !result.ok && result.problem?.error === "version_conflict";
          if (changed) {
            data = undefined;
            render();
          }
          notice(
            result.ok
              ? "Invoice date applied."
              : changed
                ? "The installment changed. Review it again before applying the invoice date."
                : result.pending
                  ? "The save result could not be confirmed. Check the current invoice before trying again."
                  : "The invoice date could not be applied. Review the invoice and try again.",
          );
        } catch {
          if (!signal.aborted)
            notice("The save result could not be confirmed. Check the current invoice before trying again.");
        } finally {
          saving = false;
          if (!signal.aborted) {
            close();
            void refresh(true);
          }
        }
        if (applied) ports.onApplied();
      });
    },
    { signal },
  );

  return { refresh, dispose: () => lifetime.abort() };
}

const stopKind = z.enum(["status", "last_offer", "late_work", "look_closely"]);
export const tourStopLabels: Record<z.infer<typeof stopKind>, string> = {
  status: "Current status",
  last_offer: "Last offer",
  late_work: "Late work",
  look_closely: "Look closely",
};
const dealRef = z.object({ kind: z.literal("deal"), id: z.guid() });
export const tourAskContext = dealRef.extend({ tour_turn_id: z.guid(), tour_stop: stopKind });

export const dealSkill = z.enum(["client_website", "compare_lois", "requirement_email"]);
export const dealSkillSession = z.object({
  skill: dealSkill,
  title: z.string(),
  record: z.object({ ref: dealRef, label: z.string() }),
  state: z.enum(["not_started", "working", "waiting_on_you", "done"]),
  conversation_id: z.guid().nullable(),
  completed_at: z.iso.datetime({ offset: true }).nullable(),
});
export const dealSkillNames = {
  client_website: "Client portal",
  compare_lois: "LOI comparison",
  requirement_email: "Requirement email",
};
const dealSkillActions = {
  client_website: "Build client portal",
  compare_lois: "Compare LOIs",
  requirement_email: "Draft email",
};
/** What each Ask Doc to button types into Ask Doc's composer for the partner to send. */
const dealSkillPrompts = {
  client_website: "Build the client portal website for this deal.",
  compare_lois: "Compare the LOIs on this deal.",
  requirement_email: "Draft a requirement email for this deal.",
};
const skillCompletion = {
  client_website: "Built",
  compare_lois: "Filed",
  requirement_email: "Sent",
};
const skillDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });

export function mountDealSkills(
  hosts: { overview: HTMLElement; website: HTMLElement[] },
  { dealId, actor }: { dealId: string; actor: () => string | null | undefined },
  hasWebsite: () => boolean,
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const live = new URLSearchParams(location.search).get("mode") === "live";
  const chatHref = (chat: string) => `/doc-chats?chat=${chat}${live ? "&mode=live" : ""}`;
  const askHref = (skill: string) =>
    `/doc-chats?deal=${encodeURIComponent(dealId)}&skill=${skill}${live ? "&mode=live" : ""}`;
  const skills = dealSkill.options.map((skill) => {
    const path = `/api/engine/doc/skill-sessions/deal/${dealId}/${skill}`;
    const placements = skill === "client_website" ? [hosts.overview, ...hosts.website] : [hosts.overview];
    const rows = placements.map((host) => {
      const row = document.createElement("div");
      host.append(row);
      return row;
    });
    const visible = () => rows.some((row) => !row.closest("[hidden]"));
    let session: z.infer<typeof dealSkillSession> | undefined;
    let reading = false;
    let rendered: Node | undefined;

    function render() {
      const published = skill === "client_website" && hasWebsite();
      if (skill === "client_website") {
        for (const host of hosts.website) host.hidden = published;
      }
      const action = published ? "Update client portal" : dealSkillActions[skill];
      const chat = session?.conversation_id;
      const status =
        session?.state === "working"
          ? "Started"
          : session?.state === "waiting_on_you"
            ? "Needs your input"
            : session?.state === "done" && session.completed_at
              ? `${skillCompletion[skill]} ${skillDate.format(new Date(session.completed_at))}`
              : "";
      // An open chat continues where it stopped; otherwise the request waits typed in a new chat.
      const next = chat
        ? el("a", { class: "btn", href: chatHref(chat) }, status ? [action, " · ", status] : action)
        : el("a", { class: "btn", href: askHref(skill), "data-prefill-skill": skill }, action);
      const fragment = document.createDocumentFragment();
      fragment.append(next);
      if (fragment.isEqualNode(rendered ?? null)) return;
      rendered = fragment;

      for (const row of rows) {
        const focused = row.contains(document.activeElement);
        row.replaceChildren(fragment.cloneNode(true));
        if (focused && !row.closest("[hidden]")) row.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
      }
    }

    async function readSession() {
      const response = await request(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
      if (!response.ok) return undefined;
      const result = dealSkillSession.safeParse(await response.json());
      return result.success && result.data.skill === skill && result.data.record.ref.id === dealId
        ? result.data
        : undefined;
    }

    async function refresh() {
      if (signal.aborted) return;
      render();
      if (reading || !visible()) return;
      reading = true;
      // A failed read keeps the last session; the button still opens Ask Doc with the request typed.
      const [read] = await Promise.allSettled([readSession()]);
      reading = false;
      if (signal.aborted) return;
      if (read.status === "fulfilled" && read.value) session = read.value;
      render();
    }

    for (const row of rows)
      row.addEventListener(
        "click",
        (event) => {
          // Ask Doc keeps a new chat's typed question under its linked record, so the request waits for Enter.
          const partner = actor();
          if (partner && event.target instanceof Element && event.target.closest("[data-prefill-skill]"))
            docQuestionDraft(partner, dealId).write(dealSkillPrompts[skill]);
        },
        { signal },
      );
    render();
    return { refresh, working: () => session?.state === "working" };
  });
  const stop = refreshWhileVisible(
    async () => {
      await Promise.all(skills.filter((skill) => skill.working()).map((skill) => skill.refresh()));
    },
    { immediate: false, delay: () => 15_000 },
  );
  return {
    refresh: () => Promise.all(skills.map((skill) => skill.refresh())),
    dispose() {
      stop();
      lifetime.abort();
    },
  };
}

export function mountDealDate(input: HTMLInputElement, label: string, changed?: (raw: string) => void) {
  const doc = input.ownerDocument;
  const host = doc.createElement("fieldset");
  host.className = "deal-date-input field";
  host.disabled = input.disabled;
  let day: string | null | undefined = input.value || null;
  let syncing = false;
  let notify = () => {};
  mountDateInput(host, {
    label,
    value: day,
    required: input.required,
    onChange(value) {
      day = value;
      if (!syncing) notify();
    },
  });
  host.querySelector('[role="group"]')?.classList.add("field-row");
  for (const chip of host.querySelectorAll("button")) chip.classList.add("secondary");
  const field = host.querySelector('input[type="text"]');
  if (!(field instanceof HTMLInputElement)) throw new Error("Date input unavailable");
  if (changed) notify = () => changed(field.value);
  field.id = input.id;
  field.name = input.name;
  field.disabled = input.disabled;
  if (input.min) {
    field.min = input.min;
    const calendar = host.querySelector('input[type="date"]');
    if (calendar instanceof HTMLInputElement) calendar.min = input.min;
  }
  field.defaultValue = input.defaultValue;
  field.value = input.value;
  if (input.dataset.detailFocus) field.dataset.detailFocus = input.dataset.detailFocus;
  const labels = Array.from(input.labels ?? []);
  (labels.find((node) => node.contains(input)) ?? input).replaceWith(host);
  for (const node of labels) node.remove();
  return {
    field,
    get day() {
      return day;
    },
    setValue(raw: string) {
      syncing = true;
      try {
        field.value = raw;
        field.dispatchEvent(new Event("input"));
      } finally {
        syncing = false;
      }
    },
    setDisabled(disabled: boolean) {
      host.disabled = disabled;
    },
  };
}
