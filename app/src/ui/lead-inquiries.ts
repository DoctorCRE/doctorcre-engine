import { z } from "zod";
import { BUSINESS_TIME_ZONE } from "../../js/business-date.js";
import { dom } from "./dom.ts";
import { words } from "./knowledge-values.tsx";
import { platformLabels } from "./marketing-ads-model.ts";

const path = "/api/engine/marketing/inquiries";
const inquiryId = z.uuid();
const party = z.object({ party_id: z.uuid(), name: z.string() });
const match = party.extend({ matched_on: z.enum(["email", "phone"]) });
const timing = z.enum(["within_12_months", "one_to_three_years", "over_three_years", "not_sure"]);
const timingLabels: Record<z.infer<typeof timing>, string> = {
  within_12_months: "Within 12 months",
  one_to_three_years: "1–3 years",
  over_three_years: "More than 3 years",
  not_sure: "Not sure",
};
const inquiry = z.object({
  id: inquiryId,
  received_at: z.iso.datetime({ offset: true }),
  offer: z.object({ label: z.string() }),
  name: z.string(),
});
const detailInquiry = inquiry.extend({
  outcome: z.enum(["new_lead", "known_contact"]),
  seen: z.boolean(),
  source: z.object({
    platform: z.string(),
    ad_id: z.uuid().nullable(),
    ad_name: z.string().nullable(),
    post_name: z.string().nullable(),
  }),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  practice_name: z.string().nullish(),
  city: z.string().nullish(),
  timing: timing.nullish(),
  note: z.string().nullish(),
});
const leadHistory = z.array(detailInquiry);
const unseenInquiries = z.object({
  inquiries: z.array(
    z.discriminatedUnion("outcome", [
      inquiry.extend({ outcome: z.literal("new_lead"), party }),
      inquiry.extend({ outcome: z.literal("known_contact"), party }),
      inquiry.extend({ outcome: z.literal("needs_review"), matches: z.array(match) }),
    ]),
  ),
});
const summary = z.object({
  offer_label: z.string(),
  paid: z.boolean(),
});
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

type Inquiry = z.infer<typeof unseenInquiries>["inquiries"][number];
type LeadInquirySummary = { inquiry?: unknown; new_inquiry?: unknown };
type SeenAttempt = { key: string; pending: boolean };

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
  const close = el("button", { type: "button", "aria-label": "Close inquiries" }, "×");
  const title = el("h2", { id: "inquiryPaneTitle", tabindex: -1 }, "Inquiries");
  const list = el("div", null);
  const notice = el("p", { role: "status" });
  const pane = el(
    "dialog",
    { id: "inquiryPane", class: "detail-dialog", "data-view": "beside", "aria-labelledby": title.id },
    el("div", { class: "dialog-heading" }, title, close),
    notice,
    list,
  );
  leadDialog.after(pane);
  const breakpoint = doc.defaultView?.matchMedia?.("(max-width: 1023px)");
  function showPane() {
    if (breakpoint?.matches) pane.showModal();
    else pane.show();
    trigger.setAttribute("aria-expanded", "true");
    title.focus();
  }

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
    const button = el("button", { type: "button", "data-inquiry-seen": id }, "Mark seen");
    button.disabled = attempts.get(id)?.pending === true;
    const status = el("span", { role: "status" });
    button.addEventListener("click", () => {
      void saveSeen(id, button, status);
    });
    return el("div", { class: "inquiry-actions" }, button, status);
  }

  function recordLink(record: z.infer<typeof party>, label: string, newLead = false) {
    const id = leadId(record.party_id);
    const href =
      id || newLead
        ? `/leads?${new URLSearchParams({ lead: id ?? record.party_id })}`
        : `/relationships?${new URLSearchParams({ node: `party:${record.party_id}` })}`;
    const link = el("a", { href, class: "btn" }, label);
    if (id)
      link.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        pane.close();
        openLead(id, trigger);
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
      el("p", null, outcome),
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
      markSeen(row.id),
    );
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
    if (active && !active.isConnected) {
      const next = [...list.querySelectorAll<HTMLButtonElement>("[data-inquiry-seen]")].find(
        (button) => button.dataset.inquirySeen === focusedId && !button.disabled,
      );
      (next ?? title).focus({ preventScroll: true });
    }
  }

  async function refresh() {
    trigger.disabled = false;
    listRead?.abort();
    const read = new AbortController();
    listRead = read;
    try {
      const response = await request(path, {
        signal: AbortSignal.any([read.signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok) throw new Error("Inquiry list unavailable");
      const payload = unseenInquiries.parse(await response.json());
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
      rows = rows?.filter((row) => row.id !== id);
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
    card(lead: LeadInquirySummary) {
      const source = summary.safeParse(lead.inquiry);
      if (!source.success && lead.new_inquiry !== true) return "";
      return el(
        "div",
        { class: "lead-inquiry-chips" },
        source.success
          ? el(
              "span",
              { class: "lead-inquiry-source" },
              source.data.offer_label,
              " · ",
              source.data.paid ? "Paid" : "Organic",
            )
          : "",
        lead.new_inquiry === true ? el("span", { class: "lead-email-badge" }, "New inquiry") : "",
      );
    },
    detail(lead: { inquiries?: unknown; email?: string | null; phone?: string | null }) {
      const parsed = leadHistory.safeParse(lead.inquiries);
      if (!parsed.success || !parsed.data.length) return "";
      return el(
        "section",
        { class: "detail-panel", "aria-labelledby": "leadInquiriesTitle" },
        el("h3", { id: "leadInquiriesTitle" }, "Inquiries"),
        el(
          "ol",
          { class: "inquiry-list" },
          parsed.data.sort(newestFirst).map((row) => {
            const { ad_id, ad_name, post_name, platform } = row.source;
            const paid = ad_id !== null;
            const name = (paid ? ad_name : post_name) ?? platformLabels[platform] ?? words(platform);
            const known = row.outcome === "known_contact";
            const fields = [
              ["Practice", row.practice_name],
              ["City", row.city],
              ["Lease timing", row.timing && timingLabels[row.timing]],
              ["Email", known && row.email?.toLowerCase() !== lead.email?.toLowerCase() && row.email],
              ["Phone", known && phoneDigits(row.phone) !== phoneDigits(lead.phone) && row.phone],
            ];
            return el(
              "li",
              null,
              el("strong", null, row.offer.label),
              receivedTime(row),
              el("p", null, paid ? "Paid" : "Organic", " · ", name),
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
