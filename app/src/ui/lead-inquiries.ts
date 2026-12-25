import { dom } from "./dom.ts";
import { callWindowOpen, responseCard, responseSchema } from "./inquiry-response.ts";
import { BUSINESS_TIME_ZONE } from "./js/business-date.ts";
import { relationshipMapHref } from "./js/routes.ts";
import { TOUCH_LAYOUT } from "./js/touch-layout.ts";
import { icon } from "./primitives/icons.ts";

const path = "/api/engine/marketing/inquiries";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoOffsetPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const platformLabels: Record<string, string> = {
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  x: "X",
};
const practiceTypeLabels = {
  dental: "Dental",
  medical: "Medical / Physician",
  veterinary: "Veterinary",
  optometry: "Optometry",
  physical_therapy: "Physical therapy",
  other: "Other",
};
const timingLabels = {
  within_12_months: "Within 12 months",
  twelve_to_24_months: "12–24 months",
  twenty_four_to_48_months: "24–48 months",
  over_48_months: "More than 48 months",
  not_sure: "Not sure",
  one_to_three_years: "1–3 years",
  over_three_years: "More than 3 years",
} as const;

type PracticeType = keyof typeof practiceTypeLabels;
type Timing = keyof typeof timingLabels;
type Party = { party_id: string; name: string };
type Match = Party & { matched_on: "email" | "phone" };
type BaseInquiry = {
  id: string;
  received_at: string;
  offer: { label: string };
  name: string;
  practice_type: PracticeType | undefined;
  heard_about: string | null | undefined;
  brief_opt_in: boolean;
  sms_opt_in: boolean;
  email: string | null | undefined;
  phone: string | null | undefined;
  practice_name: string | null | undefined;
  city: string | null | undefined;
  timing: Timing | undefined;
  note: string | null | undefined;
  source: { platform: string; ad_id: string | null; ad_name: string | null; post_name: string | null } | undefined;
};
type DetailInquiry = BaseInquiry & {
  fulfillment?: string | undefined;
  outcome: "new_lead" | "known_contact";
  seen: boolean;
};
type Inquiry = {
  work?:
    | {
        response: ReturnType<typeof responseSchema.parse>;
        seen: boolean;
      }
    | undefined;
} & (
  | (BaseInquiry & { outcome: "new_lead" | "known_contact"; party: Party })
  | (BaseInquiry & { outcome: "needs_review"; matches: Match[] })
);
type Summary = { offer_label: string; paid: boolean };
type LeadInquirySummary = { inquiry?: unknown; new_inquiry?: unknown };
type SeenAttempt = { key: string; pending: boolean };

function words(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asUuid(value: unknown): string | undefined {
  return typeof value === "string" && uuidPattern.test(value) ? value : undefined;
}

function asIsoDate(value: unknown): string | undefined {
  return typeof value === "string" && isoOffsetPattern.test(value) && !Number.isNaN(Date.parse(value))
    ? value
    : undefined;
}

function asNullableString(value: unknown): string | null | undefined {
  return value === null ? null : typeof value === "string" ? value : undefined;
}

function asOptionalString(value: unknown): string | null | undefined {
  return value === undefined || value === null ? value : typeof value === "string" ? value : undefined;
}

function parseParty(value: unknown): Party | undefined {
  if (!isRecord(value)) return undefined;
  const party_id = asUuid(value.party_id);
  if (!party_id || typeof value.name !== "string") return undefined;
  return { party_id, name: value.name };
}

function parseMatch(value: unknown): Match | undefined {
  const base = parseParty(value);
  if (!base || !isRecord(value)) return undefined;
  if (value.matched_on !== "email" && value.matched_on !== "phone") return undefined;
  return { ...base, matched_on: value.matched_on };
}

function isPracticeType(value: unknown): value is PracticeType {
  return typeof value === "string" && Object.hasOwn(practiceTypeLabels, value);
}

function parseBase(value: unknown): BaseInquiry | undefined {
  if (!isRecord(value) || !isRecord(value.offer)) return undefined;
  const id = asUuid(value.id);
  const received_at = asIsoDate(value.received_at);
  if (!id || !received_at || typeof value.offer.label !== "string" || typeof value.name !== "string") return undefined;
  return {
    id,
    received_at,
    offer: { label: value.offer.label },
    name: value.name,
    practice_type: isPracticeType(value.practice_type) ? value.practice_type : undefined,
    heard_about: asOptionalString(value.heard_about),
    brief_opt_in: value.brief_opt_in === true,
    sms_opt_in: value.sms_opt_in === true,
    email: asOptionalString(value.email),
    phone: asOptionalString(value.phone),
    practice_name: asOptionalString(value.practice_name),
    city: asOptionalString(value.city),
    timing: isTiming(value.timing) ? value.timing : undefined,
    note: asOptionalString(value.note),
    source:
      isRecord(value.source) && typeof value.source.platform === "string"
        ? {
            platform: value.source.platform,
            ad_id: asOptionalString(value.source.ad_id) ?? null,
            ad_name: asOptionalString(value.source.ad_name) ?? null,
            post_name: asOptionalString(value.source.post_name) ?? null,
          }
        : undefined,
  };
}

function parseUnseenInquiry(value: unknown): Inquiry | undefined {
  const base = parseBase(value);
  if (!base || !isRecord(value)) return undefined;
  if (value.outcome === "new_lead" || value.outcome === "known_contact") {
    const party = parseParty(value.party);
    return party ? { ...base, outcome: value.outcome, party } : undefined;
  }
  if (value.outcome === "needs_review" && Array.isArray(value.matches)) {
    const matches = value.matches.map(parseMatch);
    return matches.every((item): item is Match => item !== undefined)
      ? { ...base, outcome: "needs_review", matches }
      : undefined;
  }
  return undefined;
}

function parseUnseenInquiries(value: unknown): { inquiries: Inquiry[] } {
  if (!isRecord(value) || !Array.isArray(value.inquiries)) throw new Error("Invalid inquiry list");
  const inquiries = value.inquiries.map((raw: unknown) => {
    const row = parseUnseenInquiry(raw);
    if (row && isRecord(raw) && raw.response !== undefined)
      row.work = { seen: raw.seen === true, response: responseSchema.parse(raw.response) };
    return row;
  });
  if (!inquiries.every((item): item is Inquiry => item !== undefined)) throw new Error("Invalid inquiry list");
  return { inquiries };
}

function isTiming(value: unknown): value is Timing {
  return typeof value === "string" && Object.hasOwn(timingLabels, value);
}

const fulfillmentStages = ["prepared", "reviewed", "delivered"] as const;

function fulfillmentLabel(value: unknown) {
  const stage = fulfillmentStages.find((item) => item === value);
  return stage && words(stage);
}

function parseDetailInquiry(value: unknown): DetailInquiry | undefined {
  const base = parseBase(value);
  if (!base || !isRecord(value) || !isRecord(value.source)) return undefined;
  if (value.outcome !== "new_lead" && value.outcome !== "known_contact") return undefined;
  if (typeof value.seen !== "boolean" || typeof value.source.platform !== "string") return undefined;
  const ad_id = value.source.ad_id === null ? null : asUuid(value.source.ad_id);
  const ad_name = asNullableString(value.source.ad_name);
  const post_name = asNullableString(value.source.post_name);
  if (ad_id === undefined || ad_name === undefined || post_name === undefined) return undefined;
  const timing = value.timing;
  if (timing !== undefined && timing !== null && !isTiming(timing)) return undefined;
  const email = asOptionalString(value.email);
  const phone = asOptionalString(value.phone);
  const practice_name = asOptionalString(value.practice_name);
  const city = asOptionalString(value.city);
  const note = asOptionalString(value.note);
  if (
    (value.email !== undefined && email === undefined) ||
    (value.phone !== undefined && phone === undefined) ||
    (value.practice_name !== undefined && practice_name === undefined) ||
    (value.city !== undefined && city === undefined) ||
    (value.note !== undefined && note === undefined)
  )
    return undefined;
  return {
    ...base,
    outcome: value.outcome,
    seen: value.seen,
    fulfillment: fulfillmentLabel(value.fulfillment),
    source: { platform: value.source.platform, ad_id, ad_name, post_name },
    email,
    phone,
    practice_name,
    city,
    timing: timing ?? undefined,
    note,
  };
}

function parseLeadHistory(value: unknown): DetailInquiry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.map(parseDetailInquiry);
  return rows.every((item): item is DetailInquiry => item !== undefined) ? rows : undefined;
}

function parseSummary(value: unknown): Summary | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.offer_label !== "string" || typeof value.paid !== "boolean") return undefined;
  return { offer_label: value.offer_label, paid: value.paid };
}

const received = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const newestFirst = (a: { received_at: string }, b: { received_at: string }) =>
  Date.parse(b.received_at) - Date.parse(a.received_at);
const phoneDigits = (value: string | null | undefined) => value?.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

function submittedFields(row: BaseInquiry) {
  return [
    ["Practice type", row.practice_type && practiceTypeLabels[row.practice_type]],
    ["How they found us", row.heard_about],
    ["Quarterly brief", row.brief_opt_in ? "Opted in" : undefined],
    ["Text messages", row.sms_opt_in && row.phone?.trim() ? `Opted in · ${row.phone}` : undefined],
  ];
}

export function mountLeadInquiries({
  trigger,
  leadDialog,
  request,
  leadId,
  openLead,
  refreshLeads,
}: {
  trigger: HTMLButtonElement;
  leadDialog: HTMLDialogElement;
  request: (path: string, init: RequestInit) => Promise<Response>;
  leadId: (partyId: string) => string | undefined;
  openLead: (id: string, trigger: HTMLElement) => void;
  refreshLeads: () => void;
}) {
  const doc = trigger.ownerDocument;
  const { el } = dom(doc);
  const close = el(
    "button",
    { type: "button", class: "v2-btn v2-btn--quiet v2-btn--icon", "aria-label": "Close inquiries" },
    // The primitives draw icons in the global document; a page mounted in another window (a unit test) goes without them.
    globalThis.document ? doc.importNode(icon("close"), true) : "",
  );
  const title = el("h2", { id: "inquiryPaneTitle", tabindex: -1 }, "Inquiries");
  const list = el("div", null);
  const notice = el("p", { role: "status" });
  const pane = el(
    "dialog",
    { id: "inquiryPane", class: "lead-inquiry-pane", "data-view": "beside", "aria-labelledby": title.id },
    el("header", { class: "v2-pane-band" }, title, close),
    el("div", { class: "v2-pane-body" }, notice, list),
  );
  leadDialog.after(pane);
  let clock: number | undefined;
  const breakpoint = doc.defaultView?.matchMedia?.(TOUCH_LAYOUT);
  // A computer docks the tray beside the board like a lead; a phone raises it as a sheet.
  function showPane() {
    const sheet = Boolean(breakpoint?.matches);
    pane.classList.toggle("v2-sheet", sheet);
    pane.classList.toggle("v2-pane", !sheet);
    if (sheet) pane.showModal();
    else pane.show();
    trigger.setAttribute("aria-expanded", "true");
    doc.defaultView?.clearInterval(clock);
    // eslint-disable-next-line no-restricted-syntax -- Single local 15 s display clock while open. Close and page teardown clear it. No network reads.
    clock = doc.defaultView?.setInterval(updateTargets, 15000);
    title.focus();
  }

  let openOnArrival = new URLSearchParams(doc.location?.search).get("inquiries") === "1";
  let rows: Inquiry[] | undefined;
  let listRead: AbortController | undefined;
  let unavailable = false;
  const attempts = new Map<string, SeenAttempt>();
  const receivedTime = (row: { received_at: string }) =>
    el("time", { datetime: row.received_at }, received.format(new Date(row.received_at)));

  function seenControls(id: string) {
    return [pane, leadDialog].flatMap((dialog) => [
      ...dialog.querySelectorAll<HTMLButtonElement>(`[data-inquiry-seen="${id}"]`),
    ]);
  }

  function markSeen(id: string) {
    const button = el(
      "button",
      { type: "button", class: "v2-btn v2-btn--secondary", "data-inquiry-seen": id },
      "Mark seen",
    );
    button.disabled = attempts.get(id)?.pending === true;
    const status = el("span", { role: "status" });
    button.addEventListener("click", () => {
      void saveSeen(id, button, status);
    });
    return el("div", { class: "inquiry-actions" }, button, status);
  }

  function recordLink(record: Party, label: string, newLead = false) {
    const id = leadId(record.party_id);
    const href =
      id || newLead
        ? `/leads?${new URLSearchParams({ lead: id ?? record.party_id })}`
        : relationshipMapHref(record.party_id);
    const link = el("a", { href, class: "v2-btn v2-btn--secondary" }, label);
    if (id)
      link.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        pane.close();
        openLead(id, trigger);
      });
    return link;
  }

  function sourceLabel(source: NonNullable<BaseInquiry["source"]>) {
    const paid = source.ad_id !== null;
    const name =
      (paid ? source.ad_name : source.post_name) ?? platformLabels[source.platform] ?? words(source.platform);
    return `${paid ? "Paid" : "Organic"} · ${name}`;
  }

  // Submitted details stay readable; only a channel the plan offers is a link, and the clock drops a call link after hours.
  function contactDetails(row: Inquiry) {
    if (!row.email && !row.phone) return el("p", null, "No contact details submitted.");
    const plan = row.work?.response;
    const callZone = plan?.actions.includes("call") ? plan.zone : null;
    return [
      row.email &&
        el(
          "p",
          null,
          "Email: ",
          plan?.actions.includes("email") ? el("a", { href: `mailto:${row.email}` }, row.email) : row.email,
        ),
      row.phone && el("p", null, "Phone: ", callZone ? callLink(row.phone, callZone) : row.phone),
    ];
  }

  function callLink(phone: string, zone: string) {
    const link = el("a", { href: `tel:${phone}`, "data-call-zone": zone }, phone);
    link.addEventListener("click", (event) => {
      if (callWindowOpen(zone)) return;
      event.preventDefault();
      updateTargets();
    });
    return link;
  }

  function inboxRow(row: Inquiry) {
    const outcome = {
      new_lead: "New lead",
      known_contact: row.outcome === "known_contact" ? `From ${row.party.name}, already in DoctorCRE` : "",
      needs_review: "Matches more than one record",
    }[row.outcome];
    return el(
      "li",
      null,
      el("h3", null, row.name),
      el("p", null, row.offer.label, " · ", receivedTime(row)),
      row.source ? el("p", null, sourceLabel(row.source)) : "",
      el("p", null, outcome),
      contactDetails(row),
      [
        ["Practice", row.practice_name],
        ["City", row.city],
        ["Lease timing", row.timing && timingLabels[row.timing]],
      ].flatMap(([label, value]) => (value ? [el("p", null, label, ": ", value)] : [])),
      submittedFields(row).flatMap(([label, value]) => (value ? [el("p", null, label, ": ", value)] : [])),
      row.note ? el("p", { class: "original-entry" }, row.note) : "",
      row.outcome === "needs_review"
        ? el(
            "ul",
            { class: "inquiry-matches" },
            row.matches.map((record) =>
              el("li", null, el("span", null, record.name, " · same ", record.matched_on), recordLink(record, "Open")),
            ),
          )
        : el(
            "div",
            { class: "inquiry-actions" },
            recordLink(row.party, row.outcome === "new_lead" ? "Open lead" : "Open record", row.outcome === "new_lead"),
          ),
      row.work &&
        responseCard(doc, row.work.response, async (action, detail) => {
          const result = await request(`${path}/${row.id}/response`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action,
              detail,
              revision: row.work?.response.revision,
              idempotency_key: crypto.randomUUID(),
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!pane.isConnected || !rows?.some((listed) => listed.id === row.id)) return;
          if (result.status === 409)
            notice.textContent = "The request changed. Check the current owner and next action.";
          else if (!result.ok) throw new Error("Inquiry update unavailable");
          else notice.textContent = "Response recorded.";
          // The saved state outdates every listed draft and contact action until the next read lands.
          rows = undefined;
          paint();
          await refresh();
        }),
      row.work?.seen ? "" : markSeen(row.id),
    );
  }

  function updateTargets() {
    for (const call of list.querySelectorAll<HTMLAnchorElement>("a[data-call-zone]")) {
      const zone = call.dataset.callZone;
      if (!zone || !callWindowOpen(zone)) call.replaceWith(call.textContent);
    }
    for (const target of list.querySelectorAll<HTMLElement>("[data-response-target]")) {
      const remaining = Date.parse(target.dataset.responseTarget ?? "") - Date.now();
      target.textContent = remaining > 0 ? ` · ${Math.ceil(remaining / 60000)} min left` : " · Missed";
    }
  }

  function paint() {
    trigger.textContent = rows?.length ? `Inquiries (${rows.length})` : "Inquiries";
    if (!pane.open) return;
    const active = doc.activeElement;
    const focusedId = active?.getAttribute("data-inquiry-seen");
    list.replaceChildren(
      rows?.length
        ? el("ol", { class: "inquiry-list" }, rows.map(inboxRow))
        : el(
            "p",
            null,
            unavailable
              ? "Inquiries are unavailable. Refresh to try again."
              : rows
                ? "No unseen inquiries."
                : "Loading inquiries…",
          ),
    );
    updateTargets();
    if (active && !active.isConnected) {
      const next = [...list.querySelectorAll<HTMLButtonElement>("[data-inquiry-seen]")].find(
        (button) => button.dataset.inquirySeen === focusedId && !button.disabled,
      );
      (next ?? title).focus({ preventScroll: true });
    }
  }

  async function refresh() {
    trigger.disabled = false;
    if (openOnArrival && !pane.open) {
      openOnArrival = false;
      showPane();
    }
    listRead?.abort();
    const read = new AbortController();
    listRead = read;
    try {
      const response = await request(`${path}?scope=response`, {
        signal: AbortSignal.any([read.signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok) throw new Error("Inquiry list unavailable");
      const payload = parseUnseenInquiries(await response.json());
      if (read.signal.aborted) return;
      rows = payload.inquiries.sort(newestFirst);
      unavailable = false;
    } catch {
      if (read.signal.aborted) return;
      unavailable = true;
    }
    paint();
  }

  async function saveSeen(id: string, button: HTMLButtonElement, status: HTMLElement) {
    const attempt = attempts.get(id) ?? { key: crypto.randomUUID(), pending: false };
    if (attempt.pending) return;
    attempts.set(id, attempt);
    attempt.pending = true;
    button.disabled = true;
    status.textContent = "Saving…";
    try {
      const response = await request(`${path}/${id}/seen`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotency_key: attempt.key }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok || (await response.json())?.inquiry_id !== id) throw new Error("Inquiry save unavailable");
      if (attempts.get(id) !== attempt) return;
      attempts.delete(id);
      listRead?.abort();
      const pending = rows?.find((row) => row.id === id)?.work;
      if (pending) pending.seen = true;
      else rows = rows?.filter((row) => row.id !== id);
      status.textContent = "Seen";
      for (const control of seenControls(id)) control.hidden = true;
      if (pane.open) {
        notice.textContent = "Inquiry marked seen.";
        title.focus({ preventScroll: true });
      } else if (button.isConnected) {
        leadDialog.querySelector("h2")?.focus({ preventScroll: true });
      }
      paint();
      refreshLeads();
    } catch {
      if (attempts.get(id) !== attempt) return;
      attempt.pending = false;
      status.textContent = "Couldn’t mark seen. Try again.";
      for (const control of seenControls(id)) {
        control.disabled = false;
        const message = control.nextElementSibling;
        if (message) message.textContent = status.textContent;
      }
    }
  }

  trigger.addEventListener("click", () => {
    if (pane.open) return pane.close();
    notice.textContent = "";
    showPane();
    paint();
    void refresh();
  });
  close.addEventListener("click", () => pane.close());
  pane.addEventListener("close", () => {
    if (!pane.open) doc.defaultView?.clearInterval(clock);
    trigger.setAttribute("aria-expanded", "false");
    if (!leadDialog.open && (doc.activeElement === doc.body || pane.contains(doc.activeElement))) trigger.focus();
  });
  const onEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && pane.open && !pane.matches(":modal") && !doc.querySelector("dialog:modal")) {
      event.preventDefault();
      pane.close();
    }
  };
  doc.addEventListener("keydown", onEscape);
  const resize = () => {
    if (!pane.open) return;
    pane.close();
    showPane();
  };
  breakpoint?.addEventListener("change", resize);

  function clear() {
    doc.defaultView?.clearInterval(clock);
    listRead?.abort();
    attempts.clear();
    rows = undefined;
    unavailable = false;
    pane.close();
    list.replaceChildren();
    notice.textContent = "";
    trigger.disabled = true;
    paint();
  }

  return {
    refresh,
    close: () => pane.close(),
    clear,
    dispose() {
      clear();
      doc.removeEventListener("keydown", onEscape);
      breakpoint?.removeEventListener("change", resize);
    },
    /** The card's one source line: the offer that brought the lead in, and whether it was paid. */
    card(lead: LeadInquirySummary) {
      const source = parseSummary(lead.inquiry);
      return source ? `${source.offer_label} · ${source.paid ? "Paid" : "Organic"}` : "";
    },
    detail(lead: { inquiries?: unknown; email?: string | null; phone?: string | null }) {
      const parsed = parseLeadHistory(lead.inquiries);
      if (!parsed?.length) return "";
      return el(
        "section",
        { class: "detail-panel", "aria-labelledby": "leadInquiriesTitle" },
        el("h3", { id: "leadInquiriesTitle" }, "Inquiries"),
        el(
          "ol",
          { class: "inquiry-list" },
          parsed.sort(newestFirst).map((row) => {
            const known = row.outcome === "known_contact";
            const fields = [
              ["Requested review", row.fulfillment],
              ["Practice", row.practice_name],
              ["City", row.city],
              ["Lease timing", row.timing && timingLabels[row.timing]],
              ...submittedFields(row),
              ["Email", known && row.email?.toLowerCase() !== lead.email?.toLowerCase() && row.email],
              ["Phone", known && phoneDigits(row.phone) !== phoneDigits(lead.phone) && row.phone],
            ];
            return el(
              "li",
              null,
              el("strong", null, row.offer.label),
              receivedTime(row),
              row.source ? el("p", null, sourceLabel(row.source)) : "",
              el(
                "dl",
                null,
                fields.flatMap(([label, value]) => (value ? [el("dt", null, label), el("dd", null, value)] : [])),
              ),
              row.note ? el("p", { class: "original-entry" }, row.note) : "",
              row.seen ? "" : markSeen(row.id),
            );
          }),
        ),
      );
    },
  };
}
