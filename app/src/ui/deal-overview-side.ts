import { z } from "zod";
import type { HeldInvoiceSelection, HeldInvoices } from "../../../shared/invoices.ts";
import { mountDateInput } from "./date-input.ts";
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
/** A deal read party: `actor` is set for the partners, who are never listed under People. */
type Party = { role: string; name: string; party_id?: string; actor?: string | null };
export type PeopleDeal = { client_id?: string | null; client_name?: string | null };
type Person = { name: string; role: string; href: string };

const GOES_OUT = { lease_signed: "the lease is signed", purchase_closed: "the purchase closes" } as const;
const ROLES: Record<string, string> = {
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

/** People in the owner's order: client, client contact, vendors, referring agent, listing side, then any other party. */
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
  const rows = dealPeople(deal, Array.isArray(parties) ? parties.filter(isParty) : []).map(({ name, role, href }) => {
    const label = [
      el("span", { class: "deal-person-name" }, name),
      " ",
      el("span", { class: "deal-person-role" }, role),
    ];
    return el("li", null, href ? el("a", { href: href }, label) : label);
  });
  return el(
    "section",
    { class: "deal-side-tile deal-people", "aria-labelledby": "deal-people-heading" },
    el("h2", { id: "deal-people-heading" }, "People"),
    rows.length ? el("ul", null, rows) : el("p", null, "No one recorded on this deal."),
  );
}

function isInvoice(value: unknown): value is DealInvoice {
  return typeof value === "object" && value !== null && "payments" in value && Array.isArray(value.payments);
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
const tourSource = z.object({ ref: dealRef, label: z.string(), href: z.string() });
const savedTour = z.object({
  turn_id: z.guid(),
  rewrite_suggested: z.boolean(),
  stops: z.array(
    z.object({ kind: stopKind, text: z.string(), sources: z.array(tourSource), ask_about_this: tourAskContext }),
  ),
});
const tourSession = z.object({
  record: z.object({ ref: dealRef }),
  state: z.enum(["not_started", "working", "waiting_on_you", "done"]),
  conversation_id: z.guid().nullable(),
  tour: savedTour.nullable(),
});
type Tour = z.infer<typeof savedTour>;
type TourView = Pick<Tour, "stops" | "rewrite_suggested">;
type TourStatus = "loading" | "ready" | "working" | "failed" | "unavailable";
const tourStatus = {
  loading: "Loading your tour…",
  ready: "",
  failed: "Your tour couldn’t be loaded. Try again.",
  unavailable: "Catch me up is unavailable for this deal.",
};

export function dealOverviewCatchUpSlot(
  document: Document,
  deal: { id: string; name?: string | null },
  mounted: boolean,
) {
  const { el } = dom(document);
  const inner = mounted
    ? el(
        "section",
        { class: "deal-side-tile deal-catch-up", "aria-labelledby": "deal-catch-up-heading" },
        el("h2", { id: "deal-catch-up-heading" }, "Catch me up"),
        el("div", { id: "dealCatchUp", tabindex: "-1" }),
      )
    : "";
  return el(
    "div",
    {
      class: "deal-overview-slot",
      "data-overview-slot": "pre-call-catch-up",
      "data-deal-id": deal.id,
      "data-deal-name": deal.name ?? "",
    },
    inner,
  );
}

export function dealTourNodes(tour: TourView | null, status: TourStatus, live = false): Child[] {
  const action = status === "ready" ? (tour ? (tour.rewrite_suggested ? "Rewrite" : "") : "Catch me up") : "";
  const stops = tour?.stops.map(({ kind, text, sources, ask_about_this: context }) => {
    const query = new URLSearchParams({
      deal: context.id,
      tour_turn: context.tour_turn_id,
      tour_stop: context.tour_stop,
    });
    if (live) query.set("mode", "live");
    const citations = sources.map(({ label, href }) =>
      el(
        "li",
        null,
        href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href)
          ? el("a", { href: String(href ?? "") }, String(label ?? ""))
          : String(label ?? ""),
      ),
    );
    return el(
      "li",
      { class: "deal-tour-stop" },
      el("h3", null, tourStopLabels[kind]),
      el("p", null, String(text ?? "")),
      "\n        ",
      el("ul", { "aria-label": "Sources" }, citations),
      el("a", { href: `/doc-chats?${String(query.toString() ?? "")}` }, "Ask about this"),
    );
  });
  const reload = status === "failed" ? el("button", { type: "button", class: "btn" }, "Retry") : null;
  if (reload) reload.dataset.tourRetry = "";
  return [
    action ? el("button", { type: "button", class: "btn", "data-tour-action": "" }, action) : "",
    "\n    ",
    reload,
    "\n    ",
    stops?.length ? el("ol", { class: "deal-tour-stops" }, stops) : "",
  ];
}

export function mountDealCatchUp(
  host: HTMLElement,
  dealId: string,
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const path = `/api/engine/doc/skill-sessions/deal/${encodeURIComponent(dealId)}/catch_me_up`;
  const live = new URLSearchParams(location.search).get("mode") === "live";
  let session: z.infer<typeof tourSession> | undefined;
  let status: TourStatus = "loading";
  let reading = false;
  let writing = false;
  let revision = 0;
  let pending: { idempotency_key: string; rerun: boolean } | undefined;
  let rendered: Node | undefined;
  const statusLine = document.createElement("p");
  statusLine.setAttribute("role", "status");
  const content = document.createElement("div");
  host.append(statusLine, content);

  function render(next: TourStatus) {
    status = next;
    const tour = session?.tour ?? null;
    const message =
      status === "working" ? (tour ? "Rewriting your tour…" : "Preparing your tour…") : tourStatus[status];
    if (statusLine.textContent !== message) statusLine.textContent = message;
    const fragment = document.createDocumentFragment();
    fragment.append(...childNodes(dealTourNodes(tour, status, live)));
    if (fragment.isEqualNode(rendered ?? null)) return;
    const active = host.ownerDocument.activeElement;
    const focused = content.contains(active);
    const href = active?.getAttribute("href");
    rendered = fragment.cloneNode(true);
    content.replaceChildren(fragment);
    if (focused) {
      const target = href
        ? [...content.querySelectorAll("a")].find((link) => link.getAttribute("href") === href)
        : null;
      (target ?? content.querySelector("button") ?? host).focus({ preventScroll: true });
    }
  }

  async function load(body?: typeof pending) {
    const response = await request(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Could not read the deal tour");
    const result = tourSession.parse(await response.json());
    const { record, tour } = result;
    if (
      record.ref.id !== dealId ||
      (tour &&
        (tour.stops.length !== stopKind.options.length ||
          tour.stops.some(
            ({ kind, sources, ask_about_this: ask }, index) =>
              kind !== stopKind.options[index] ||
              ask.id !== dealId ||
              ask.tour_turn_id !== tour.turn_id ||
              ask.tour_stop !== kind ||
              !sources.length ||
              sources.some(({ ref }) => ref.id !== dealId),
          )))
    )
      throw new Error("Deal tour does not match this deal");
    return result;
  }

  function apply(result: Awaited<ReturnType<typeof load>>) {
    if (!result) {
      session = undefined;
      pending = undefined;
      render("unavailable");
      return;
    }
    session = result;
    if (result.state === "working" || (result.tour && !result.tour.rewrite_suggested)) pending = undefined;
    render(result.state === "working" ? "working" : "ready");
  }

  async function refresh() {
    if (signal.aborted || reading || writing || host.closest("[hidden]")) return;
    reading = true;
    const current = revision;
    try {
      const result = await load();
      if (!signal.aborted && current === revision) apply(result);
    } catch {
      if (!signal.aborted && current === revision) render("failed");
    } finally {
      reading = false;
    }
  }

  async function start() {
    if (writing || signal.aborted) return;
    writing = true;
    ++revision;
    pending ??= { idempotency_key: crypto.randomUUID(), rerun: Boolean(session?.conversation_id) };
    render("working");
    try {
      const result = await load(pending);
      if (!signal.aborted) {
        pending = undefined;
        apply(result);
      }
    } catch {
      if (!signal.aborted) render("failed");
    } finally {
      writing = false;
    }
  }

  host.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest("[data-tour-action]")) void start();
      if (event.target.closest("[data-tour-retry]")) void (pending ? start() : refresh());
    },
    { signal },
  );
  render("loading");
  const stop = refreshWhileVisible(
    async () => {
      if (status === "working") await refresh();
    },
    { immediate: false },
  );
  return {
    refresh,
    dispose() {
      stop();
      lifetime.abort();
    },
  };
}

export const dealSkill = z.enum(["client_website", "compare_lois", "requirement_email"]);
export const dealSkillSession = tourSession.omit({ tour: true }).extend({
  skill: dealSkill,
  title: z.string(),
  record: z.object({ ref: dealRef, label: z.string() }),
  completed_at: z.iso.datetime({ offset: true }).nullable(),
});
export const dealSkillNames = {
  client_website: "Client website",
  compare_lois: "LOI comparison",
  requirement_email: "Requirement email",
};
const dealSkillActions = {
  client_website: "Build client website",
  compare_lois: "Compare LOIs",
  requirement_email: "Draft requirement email",
};
const skillCompletion = {
  client_website: "Built",
  compare_lois: "Filed",
  requirement_email: "Sent",
};
const skillDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });

export function mountDealSkills(
  hosts: { overview: HTMLElement; website: HTMLElement[] },
  dealId: string,
  hasWebsite: () => boolean,
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const live = new URLSearchParams(location.search).get("mode") === "live";
  const chatHref = (chat: string) => `/doc-chats?chat=${chat}${live ? "&mode=live" : ""}`;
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
    let starting = false;
    let key: string | undefined;
    let failed = false;
    let rendered: Node | undefined;

    function render() {
      const published = skill === "client_website" && hasWebsite();
      if (skill === "client_website") {
        for (const host of hosts.website) host.hidden = published;
      }
      const action = published ? "Update client website" : dealSkillActions[skill];
      const chat = session?.conversation_id;
      const status =
        session?.state === "working"
          ? "Started"
          : session?.state === "waiting_on_you"
            ? "Needs your input"
            : session?.state === "done" && session.completed_at
              ? `${skillCompletion[skill]} ${skillDate.format(new Date(session.completed_at))}`
              : "Open chat";
      const next =
        chat && !starting
          ? el("a", { class: "btn", href: String(chatHref(chat) ?? "") }, action, " · ", status)
          : el(
              "button",
              { class: "btn", type: "button", disabled: starting || (!session && !failed) ? "" : null },
              action,
            );
      const fragment = document.createDocumentFragment();
      fragment.append(next);
      if (failed) fragment.append(el("p", { role: "status" }, "Could not open this Doc skill. Try again."));
      if (fragment.isEqualNode(rendered ?? null)) return;
      rendered = fragment;

      for (const row of rows) {
        const focused = row.contains(document.activeElement);
        row.replaceChildren(fragment.cloneNode(true));
        if (focused && !row.closest("[hidden]"))
          row.querySelector<HTMLElement>("button:not(:disabled), a")?.focus({ preventScroll: true });
      }
    }

    async function read(startKey?: string) {
      const response = await request(path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        ...(startKey && {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idempotency_key: startKey }),
        }),
      });
      if (!response.ok) throw Error("Doc skill unavailable");
      const result = dealSkillSession.parse(await response.json());
      if (result.skill !== skill || result.record.ref.id !== dealId || (startKey && !result.conversation_id))
        throw Error("Doc skill does not match the deal");
      return result;
    }

    async function refresh() {
      if (signal.aborted) return;
      render();
      if (reading || starting || !visible()) return;
      reading = true;
      try {
        const result = await read();
        if (!signal.aborted && !starting) {
          session = result;
          failed = false;
        }
      } catch {
        if (!signal.aborted && !session) failed = true;
      } finally {
        reading = false;
        if (!signal.aborted && !starting) render();
      }
    }

    async function start(event: MouseEvent) {
      const row = event.currentTarget;
      if (!(row instanceof HTMLElement) || !(event.target instanceof HTMLButtonElement) || starting) return;
      if (!session && !key) {
        await refresh();
        return;
      }
      starting = true;
      failed = false;
      render();
      try {
        key ??= crypto.randomUUID();
        const result = await read(key);
        if (signal.aborted) return;
        session = result;
        key = undefined;
        if (result.conversation_id && !row.closest("[hidden]")) location.assign(chatHref(result.conversation_id));
      } catch {
        if (!signal.aborted) failed = true;
      } finally {
        starting = false;
        if (!signal.aborted) render();
      }
    }
    for (const row of rows) row.addEventListener("click", start, { signal });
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
