import type { Child, dom } from "../dom.ts";
import { uuid } from "../party-search.ts";
import { isEmailActivity, recentDay, type vendorEmailThread } from "../plain-activity.ts";
import type { vendorOutreachAction } from "../vendor-relationship.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import { compareInstants } from "./change-receipts.ts";
import { vendorActivity } from "./record-activity-model.ts";
import { phoneLabel, withoutRecordCodes } from "./visual-system.ts";
import {
  contactEmailHref,
  contactPhoneLinks,
  recordRequestUrl,
  shortNote,
  type VendorConversationEntry,
  type VendorHistory,
  validVendorHistory,
  vendorNote,
} from "./workspace-business-model.ts";

type ContactPerson = {
  company?: { name: string } | null;
  contact: { id: string; name: string; email?: string | null; phone?: string | null; cell?: string | null };
  office?: {
    street_address: string;
    city: string;
    state: string;
    source: string;
    observed_at: string;
    expires_on?: string | null;
  } | null;
};
type Introduction = {
  id: string;
  kind: string;
  from_name: string;
  to_name: string;
  note?: string | null;
  occurred_at?: string | null;
};
type RelationshipStats = {
  last_contacted_at?: string | null;
  recent_entries?: VendorConversationEntry[];
  introductions?: Introduction[];
  deals_referred?: number | null;
  deals_worked?: number | null;
  win_rate?: number | null;
  won?: number;
  lost?: number;
  last_contact_note?: string | null;
};
// Display-only dates the knowledge read reports for a term.
type TermDates = Partial<Record<"effective_on" | "last_checked_on" | "expires_on", string | null>>;
type LoanTerm = TermDates & {
  item_id: string;
  version: string | number;
  title: string;
  unit?: string | null;
  amount?: number | string | null;
  upper_amount?: number | string | null;
  sources: { locator?: string | null; document_id?: string | null; observed_on?: string | null }[];
};
export type LoanProgramDetails = {
  deals_chosen: number;
  deals_closed: number;
  programs?: { loan_program: string; terms: LoanTerm[] }[];
};
type ClientNeed = {
  deal_name: string;
  client_name?: string | null;
  description: string;
  applicability: string;
  source_ref: string;
  source_revision: string;
};
export type VendorSectionRecord = {
  id: string;
  name: string;
  party_id?: string | null;
  party_kind?: string | null;
  people?: ContactPerson[];
  email?: string | null;
  relationship?: RelationshipStats | null;
  conversation_history?: VendorHistory;
  offers?: string | null;
  loan_programs?: string[] | null;
  loan_program_details?: LoanProgramDetails | null;
  client_needs?: ClientNeed[] | null;
};

export type VendorThread = ReturnType<typeof vendorEmailThread>;

type SectionDom = Pick<ReturnType<typeof dom>, "el">;
type SectionClock = { window: { Date: DateConstructor } };
type SectionMoment = SectionDom & SectionClock;

export type VendorSectionsContext = SectionMoment & {
  window: { location: Pick<Location, "href"> };
  view: {
    filedEmail?: string | null | undefined;
    record: { emailThread?: VendorThread | undefined };
  };
  fetchRead?: (path: string, init: RequestInit) => Promise<Response>;
  vendorLiveQuery: boolean;
  openingOutreach: { recordId: string } | null;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function formatMoment(workspace: SectionClock, value: string) {
  if (DATE_ONLY.test(value)) return formatDay(value);
  const date = new workspace.window.Date(value || NaN);
  if (Number.isNaN(date.valueOf())) return "an unknown time";
  return date.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: BUSINESS_TIME_ZONE,
    hour12: true,
  });
}

export function formatDay(value: string) {
  const calendarDay = DATE_ONLY.test(value);
  const date = new Date(calendarDay ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.valueOf()) || (calendarDay && date.toISOString().slice(0, 10) !== value)) return null;
  return date.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: calendarDay ? "UTC" : BUSINESS_TIME_ZONE });
}

const winRate = (stats: RelationshipStats) =>
  Number.isFinite(stats?.win_rate) ? `${Math.round(Number(stats.win_rate) * 100)}%` : "—";

function vendorField(workspace: SectionDom, label: string, value: Child | null | undefined) {
  const { el } = workspace;
  return value ? el("div", { class: "record-field" }, el("dt", null, label), el("dd", null, value)) : "";
}

export function contactPhoneValue(workspace: SectionDom, raw: string | null | undefined, who?: string): Child {
  const { el } = workspace;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  const display = phoneLabel(text);
  const links = contactPhoneLinks(text);
  if (!links) return display;
  const callLabel = who ? `Call ${who} at ${display}` : `Call ${display}`;
  const textLabel = who ? `Text ${who} at ${display}` : `Text ${display}`;
  return el(
    "span",
    { class: "contact-phone-actions" },
    el("a", { class: "contact-link contact-call", href: links.tel, "aria-label": callLabel }, display),
    el("a", { class: "contact-sms", href: links.sms, "aria-label": textLabel }, "Text"),
  );
}

export function contactEmailValue(workspace: SectionDom, raw: string | null | undefined): Child {
  const { el } = workspace;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  const href = contactEmailHref(raw);
  return href ? el("a", { class: "contact-link contact-email", href }, text) : text;
}
function loanProgramsHtml(workspace: SectionDom, record: VendorSectionRecord) {
  const { el } = workspace;
  const details = record.loan_program_details;
  if (!details)
    return record.loan_programs?.length
      ? [
          el("h3", null, "Loan programs"),
          el(
            "ul",
            null,
            record.loan_programs.map((program) => el("li", null, program)),
          ),
        ]
      : "";
  if (!details.programs?.length) return "";
  const usd = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
  const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
  const numeral = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
  const date = (value: string | null | undefined) => (value ? formatDay(value) : "");
  return el(
    "div",
    { class: "loan-programs" },
    el("h3", null, "Loan programs"),
    el("p", null, details.deals_chosen, " deals chosen · ", details.deals_closed, " closed"),
    "\n    ",
    details.programs.map(({ loan_program, terms }) =>
      el(
        "details",
        { class: "record-details", "data-details-key": `program:${loan_program}` },
        el("summary", null, loan_program),
        "\n      ",
        terms.length
          ? el(
              "ul",
              null,
              terms.map((term) => {
                const format = term.unit === "usd" ? usd : term.unit === "fraction" ? percent : numeral;
                const value = [term.amount, term.upper_amount]
                  .filter((amount) => amount != null)
                  .map((amount) => format.format(Number(amount)))
                  .join("–");
                const unit =
                  term.unit && !["usd", "fraction"].includes(term.unit) ? ` ${term.unit.replaceAll("_", " ")}` : "";
                const dates = [
                  term.effective_on && `Effective ${date(term.effective_on)}`,
                  term.last_checked_on && `Checked ${date(term.last_checked_on)}`,
                  term.expires_on && `Expires ${date(term.expires_on)}`,
                ].filter(Boolean);
                const href = `/knowledge?item=${encodeURIComponent(term.item_id)}&version=${encodeURIComponent(term.version)}`;
                return el(
                  "li",
                  null,
                  el("strong", null, term.title),
                  " · Version ",
                  term.version,
                  "\n          ",
                  value ? el("p", null, value + unit) : "",
                  dates.length ? el("p", null, dates.join(" · ")) : "",
                  "\n          ",
                  term.sources.length
                    ? el(
                        "ul",
                        { "aria-label": "Sources" },
                        term.sources.map((source) => {
                          const url = URL.parse(source.locator ?? "");
                          const label = source.locator || (source.document_id ? "Filed document" : "Recorded activity");
                          const sourceHref = source.document_id
                            ? `/api/engine/documents/${encodeURIComponent(source.document_id)}`
                            : url?.protocol === "https:" || url?.protocol === "http:"
                              ? url.href
                              : null;
                          return el(
                            "li",
                            null,
                            sourceHref ? el("a", { href: sourceHref }, label) : label,
                            source.observed_on ? ` · ${date(source.observed_on)}` : "",
                          );
                        }),
                      )
                    : "",
                  el("a", { href: `${href}&edit=1` }, "Propose term edit"),
                );
              }),
            )
          : el("p", null, "No sourced terms yet."),
        "\n    ",
      ),
    ),
  );
}

export function outreachHref(workspace: Pick<VendorSectionsContext, "vendorLiveQuery">, chatId: string) {
  const query = new URLSearchParams({ chat: chatId });
  if (workspace.vendorLiveQuery) query.set("mode", "live");
  return `/doc-chats?${query}`;
}

function addVendorEmailHtml(workspace: SectionDom, record: VendorSectionRecord) {
  const { el } = workspace;
  const contacts = record.people?.filter(({ contact }) => !contact.email) ?? [];
  const button = (id: string, label: string) =>
    el("button", { type: "button", class: "action secondary-action", "data-add-vendor-email": id }, label);
  if (contacts.length <= 1) {
    return button(
      contacts[0]?.contact.id ?? (record.party_kind === "person" ? (record.party_id ?? record.id) : ""),
      "Add email",
    );
  }
  return el(
    "details",
    { class: "record-details", "data-details-key": "add-email" },
    el("summary", null, "Add email"),
    el(
      "div",
      { class: "vendor-email-contacts" },
      contacts.map(({ contact }) => button(contact.id, withoutRecordCodes(contact.name))),
    ),
  );
}

export function vendorOutreachHtml(
  workspace: Pick<VendorSectionsContext, "el" | "vendorLiveQuery" | "openingOutreach">,
  record: VendorSectionRecord,
  action: ReturnType<typeof vendorOutreachAction>,
) {
  const { el } = workspace;
  if (!action) return "";
  let content: Child;
  switch (action.kind) {
    case "blocked":
      content = el("p", null, "Do not contact", action.reason ? `: ${action.reason}` : "");
      break;
    case "add_email":
      content = [el("p", null, "No email on file"), addVendorEmailHtml(workspace, record)];
      break;
    case "launch":
      content = el(
        "button",
        {
          type: "button",
          class: "action primary-action",
          "data-launch-vendor-email": "",
          ...(workspace.openingOutreach?.recordId === record.id ? { disabled: "" } : null),
        },
        "Draft email",
      );
      break;
    case "reopen": {
      const words: Record<string, string> = { working: "Working", needs_input: "Needs input", done: "Done" };
      const status = words[action.state];
      const date = action.state === "done" && action.completedAt && formatDay(action.completedAt);
      content = el(
        "a",
        { class: "action primary-action", href: outreachHref(workspace, action.chatId) },
        "Draft email",
        status ? ` · ${status}` : "",
        date ? ` ${date}` : "",
      );
      break;
    }
  }
  return el("div", { class: "vendor-outreach" }, content);
}

export function vendorContactsHtml(workspace: SectionMoment, record: VendorSectionRecord) {
  const { el } = workspace;
  const vendorName = withoutRecordCodes(record.name);
  const contacts = (record.people || []).map(({ company, contact, office }) => {
    const companyName = company ? withoutRecordCodes(company.name) : "";
    const contactName = withoutRecordCodes(contact.name);
    return el(
      "li",
      null,
      el("h4", null, contactName),
      "\n      ",
      companyName && companyName !== vendorName ? el("p", { class: "note-summary" }, companyName) : "",
      "\n      ",
      el(
        "dl",
        null,
        "\n        ",
        vendorField(workspace, "Email", contactEmailValue(workspace, contact.email)),
        "\n        ",
        vendorField(workspace, "Phone", contactPhoneValue(workspace, contact.phone, contactName)),
        "\n        ",
        vendorField(workspace, "Mobile", contactPhoneValue(workspace, contact.cell, contactName)),
        "\n        ",
        vendorField(workspace, "Office", office && `${office.street_address}, ${office.city}, ${office.state}`),
        "\n      ",
      ),
      "\n      ",
      office
        ? el(
            "p",
            { class: "observed" },
            office.source,
            " · ",
            formatMoment(workspace, office.observed_at),
            office.expires_on ? ` · Expires ${office.expires_on}` : "",
          )
        : "",
      "\n    ",
    );
  });
  if (!contacts.length) return "";
  return el(
    "section",
    { class: "record-section vendor-contacts-section", "aria-label": "Vendor contacts" },
    el("h3", null, "Contacts & offices"),
    el("ul", { class: "vendor-contacts" }, contacts),
  );
}

export function activityTime(workspace: SectionMoment, at: string) {
  const { el } = workspace;
  return el("time", { datetime: at, title: formatMoment(workspace, at) }, recentDay(at));
}

export function vendorEmailThreadHtml(workspace: SectionMoment, thread: VendorThread | undefined) {
  const { el } = workspace;
  const messages = thread?.messages
    .filter((message) => message.body || message.folded?.trim())
    .map((message) =>
      el(
        "article",
        null,
        el(
          "p",
          null,
          "From ",
          message.sender || "an unknown sender",
          " · ",
          el("time", { datetime: message.occurredAt }, formatMoment(workspace, message.occurredAt)),
        ),
        message.body ? el("p", { class: "entry-detail" }, message.body) : "",
        message.folded?.trim()
          ? el(
              "details",
              { class: "record-details" },
              el("summary", null, "Earlier text"),
              el("p", { class: "entry-detail" }, message.folded.trim()),
            )
          : "",
      ),
    );
  const fallback =
    thread === undefined
      ? "Loading the conversation…"
      : thread === null
        ? "This email couldn't be loaded."
        : "This email's text isn't in your mailbox.";
  return thread && messages?.length
    ? [thread.subject ? el("p", null, thread.subject) : "", messages]
    : el("p", { role: "status" }, fallback);
}

function conversationDetails(
  workspace: SectionMoment,
  entry: VendorConversationEntry,
  mail: boolean,
  note: string,
  summary: string,
) {
  const { el } = workspace;
  const detail = mail ? entry.detail : vendorNote(entry.detail);
  const fullNote = !mail && summary !== note && note !== detail ? note : "";
  if (!detail && !fullNote) return "";
  return el(
    "details",
    { class: "record-details", "data-details-key": `entry-${entry.id}` },
    el("summary", null, "Details"),
    mail ? el("p", null, entry.summary) : "",
    mail && entry.when ? el("time", { datetime: entry.when }, formatMoment(workspace, entry.when)) : "",
    fullNote ? el("p", { class: "entry-detail" }, fullNote) : "",
    detail ? el("p", { class: "entry-detail" }, detail) : "",
  );
}

type HistoryContext = Pick<VendorSectionsContext, "el" | "window" | "view" | "fetchRead">;

function emailLink(workspace: HistoryContext, id: string, label: string) {
  const href = new URL(workspace.window.location.href);
  href.searchParams.set("email", id);
  return workspace.el("a", { href: href.pathname + href.search }, label);
}

function historyRows(workspace: HistoryContext, record: VendorSectionRecord, page: VendorHistory) {
  const { el, view } = workspace;
  return page.groups.flatMap(({ entries }) => {
    const newest = entries[0];
    if (!newest) return [];
    const { id, kind, when } = newest;
    const note = vendorNote(newest.summary);
    const mail = isEmailActivity(kind);
    const summary = shortNote(mail ? vendorActivity(record, note) : note);
    if (!mail)
      return [
        el(
          "li",
          { "data-vendor-entry": id },
          el("p", { class: "note-summary" }, summary),
          activityTime(workspace, when),
          conversationDetails(workspace, newest, false, note, summary),
        ),
      ];
    const selected = view.filedEmail;
    const linked = selected && entries.some((entry) => entry.id === selected || entry.open_ids.includes(selected));
    return [
      el(
        "li",
        { "data-vendor-entry": linked ? selected : id },
        el(
          "details",
          { class: "record-details", "data-details-key": `entry-${linked ? selected : id}` },
          el(
            "summary",
            null,
            summary || "Email",
            " · ",
            activityTime(workspace, when),
            entries.length > 1 ? ` · ${entries.length} messages` : "",
          ),
          linked
            ? el("div", { "data-vendor-thread": "" }, vendorEmailThreadHtml(workspace, view.record.emailThread))
            : "",
          el(
            "ol",
            { class: "network-list" },
            entries.map((entry) =>
              el(
                "li",
                null,
                el(
                  "p",
                  null,
                  [entry.direction, entry.sender].filter(Boolean).map((part) => `${part} · `),
                  el("time", { datetime: entry.when }, formatMoment(workspace, entry.when)),
                ),
                entry.open_ids.map((openId, index) =>
                  openId === selected
                    ? ""
                    : [" ", emailLink(workspace, openId, index ? "Open another copy" : "Open email")],
                ),
              ),
            ),
          ),
        ),
      ),
    ];
  });
}

function historySection(workspace: HistoryContext, record: VendorSectionRecord, page: VendorHistory) {
  const { el, fetchRead, view } = workspace;
  const rows = historyRows(workspace, record, page);
  const selected = view.filedEmail;
  const linked =
    selected && !rows.some((row) => row.dataset.vendorEntry === selected)
      ? linkedEmailRow(workspace, record, selected)
      : null;
  if (rows.length === 0 && !page.next_page && !linked) return "";
  const list = el("ol", { class: "network-list" }, linked, rows);
  const more = el("button", { type: "button", class: "action secondary-action" }, "Load more conversations");
  const notice = el("p", { role: "status" });
  let next = page.next_page;
  if (fetchRead)
    more.addEventListener("click", async () => {
      if (!next || more.disabled) return;
      more.disabled = true;
      notice.textContent = "";
      const url = new URL(recordRequestUrl("vendors", record.id), workspace.window.location.href);
      url.searchParams.set("history_page", String(next));
      try {
        const response = await fetchRead(url.pathname + url.search, {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        if (!response.ok) throw new Error("History read failed");
        const answer: unknown = await response.json();
        const history =
          answer &&
          typeof answer === "object" &&
          "record" in answer &&
          answer.record &&
          typeof answer.record === "object" &&
          "conversation_history" in answer.record
            ? answer.record.conversation_history
            : null;
        if (!validVendorHistory(history) || (history.next_page !== null && history.next_page !== next + 1))
          throw new Error("Invalid history page");
        const older = historyRows(workspace, record, history);
        // A directly opened email already has its own reading slot until its page arrives.
        if (linked && older.some((row) => row.dataset.vendorEntry === selected)) linked.remove();
        list.append(...older);
        next = history.next_page;
        notice.textContent = next ? "Older conversations loaded" : "All conversations loaded";
        if (!next) {
          notice.tabIndex = -1;
          if (more.isConnected) notice.focus();
          more.remove();
        }
      } catch {
        notice.textContent = "Older conversations couldn’t be loaded. Try again.";
      } finally {
        more.disabled = false;
      }
    });
  return el(
    "section",
    { class: "record-section record-conversations" },
    el("h3", null, "Conversations"),
    list,
    fetchRead && next ? [more, notice] : "",
  );
}

function linkedEmailRow(workspace: HistoryContext, record: VendorSectionRecord, email: string) {
  const { el, view } = workspace;
  const filed = record.relationship?.recent_entries?.find((entry) => entry.id === email);
  const details = el(
    "details",
    { class: "record-details", "data-details-key": `entry-${email}` },
    el(
      "summary",
      null,
      filed ? vendorActivity(record, vendorNote(filed.summary)) : "Filed email",
      filed?.when ? [" ", activityTime(workspace, filed.when)] : "",
    ),
    el("div", { "data-vendor-thread": "" }, vendorEmailThreadHtml(workspace, view.record.emailThread)),
  );
  return el("li", { "data-vendor-entry": email }, details);
}

export function conversationsHtml(
  workspace: Pick<VendorSectionsContext, "el" | "view" | "window" | "fetchRead">,
  record: VendorSectionRecord,
) {
  const { el, view, window } = workspace;
  if (record.conversation_history) return historySection(workspace, record, record.conversation_history);
  const entries = record.relationship?.recent_entries || [];
  const email = view.filedEmail;
  const linked = email ? linkedEmailRow(workspace, record, email) : "";
  const recent = entries
    .filter((entry) => entry.id !== email)
    .sort((a, b) => compareInstants(a.when, b.when))
    .map((entry) => {
      const mail = isEmailActivity(entry.kind);
      const note = vendorNote(entry.summary);
      const summary = note ? shortNote(mail ? vendorActivity(record, note) : note) : "";
      const href = new URL(window.location.href);
      href.searchParams.set("email", entry.id);
      return el(
        "li",
        { "data-vendor-entry": entry.id },
        mail && uuid.test(entry.id)
          ? el("p", { class: "note-summary" }, el("a", { href: href.pathname + href.search }, summary || "Open email"))
          : summary
            ? el("p", { class: "note-summary" }, summary)
            : "",
        entry.when ? activityTime(workspace, entry.when) : "",
        conversationDetails(workspace, entry, mail, note, summary),
      );
    });
  return linked || recent.length
    ? el(
        "section",
        { class: "record-section record-conversations" },
        el("h3", null, "Conversations"),
        el("ol", { class: "network-list" }, linked, recent),
      )
    : "";
}

export function partnershipHtml(workspace: SectionMoment, record: VendorSectionRecord) {
  const { el } = workspace;
  const stats: RelationshipStats = record.relationship || {};
  const intro = stats.introductions || [];
  const list = (kind: "made" | "suggested") => {
    const items = intro
      .filter((item) =>
        kind === "made"
          ? ["intro", "intro_received", "introduced"].includes(item.kind)
          : ["can_introduce", "intro_requested"].includes(item.kind),
      )
      .sort((a, b) => compareInstants(a.occurred_at, b.occurred_at));
    return items.length
      ? el(
          "ol",
          { class: "network-list" },
          items.map((item) =>
            el(
              "li",
              null,
              item.from_name,
              " → ",
              item.to_name,
              el("p", { class: "note-summary" }, shortNote(vendorNote(item.note))),
              item.occurred_at ? el("time", null, formatDay(item.occurred_at)) : "",
              kind === "suggested" ? el("span", { class: "observed" }, "Suggested · not yet made") : "",
              item.note
                ? el(
                    "details",
                    { class: "record-details", "data-details-key": `intro-${item.id}` },
                    el("summary", null, "Details"),
                    el("p", { class: "entry-detail" }, vendorNote(item.note)),
                  )
                : "",
            ),
          ),
        )
      : "";
  };
  const allMetrics: [string, Child][] = [
    ["Deals referred", stats.deals_referred],
    ["Deals worked", stats.deals_worked],
    [
      stats.win_rate == null
        ? "Win rate"
        : `Win rate · ${stats.won} won / ${Number(stats.won) + Number(stats.lost)} resolved`,
      stats.win_rate == null ? null : winRate(stats),
    ],
    ["Last contacted", stats.last_contacted_at && activityTime(workspace, stats.last_contacted_at)],
  ];
  const metrics = allMetrics.filter(([, value]) => value != null && value !== 0);
  const note = vendorNote(stats.last_contact_note);
  const contactNote = note && shortNote(vendorActivity(record, note));
  return [
    metrics.length || contactNote
      ? el(
          "section",
          { class: "record-section relationship-section", "aria-labelledby": "partnershipTitle" },
          el("h3", { id: "partnershipTitle" }, "Partnership"),
          "\n    ",
          metrics.length
            ? el(
                "div",
                { class: "relationship-metrics" },
                metrics.map(([label, value]) =>
                  el("div", { class: "relationship-metric" }, el("strong", null, value), el("span", null, label)),
                ),
              )
            : "",
          "\n    ",
          contactNote ? el("p", { class: "note-summary" }, contactNote) : "",
        )
      : "",
    record.offers || record.loan_programs?.length || record.loan_program_details?.programs?.length
      ? el(
          "section",
          { class: "record-section" },
          el("h3", null, "Services & products"),
          record.offers ? el("p", { class: "note-summary" }, shortNote(vendorNote(record.offers))) : "",
          record.offers
            ? el(
                "details",
                { class: "record-details", "data-details-key": "offers" },
                el("summary", null, "Details"),
                el("p", { class: "entry-detail" }, vendorNote(record.offers)),
              )
            : "",
          loanProgramsHtml(workspace, record),
        )
      : "",
    intro.length
      ? el(
          "section",
          { class: "record-section" },
          el("h3", null, "Networking"),
          el(
            "div",
            { class: "network-grid" },
            el("div", null, el("h4", null, "Introductions made"), list("made")),
            el("div", null, el("h4", null, "Suggested introductions"), list("suggested")),
          ),
        )
      : "",
  ];
}

export function vendorClientNeedsHtml(workspace: SectionDom, record: VendorSectionRecord) {
  const { el } = workspace;
  if (!record.client_needs?.length) return "";
  const needs = record.client_needs.map((need) =>
    el(
      "li",
      null,
      el("h4", null, need.deal_name),
      "\n    ",
      need.client_name ? el("p", null, need.client_name) : "",
      "\n    ",
      el("p", { class: "entry-detail" }, need.description),
      el(
        "dl",
        null,
        el("div", { class: "record-field" }, el("dt", null, "Why it matches"), el("dd", null, need.applicability)),
        el("div", { class: "record-field" }, el("dt", null, "Source"), el("dd", null, need.source_ref)),
        el("div", { class: "record-field" }, el("dt", null, "Source version"), el("dd", null, need.source_revision)),
      ),
    ),
  );
  return el(
    "section",
    { class: "record-section client-needs", "aria-labelledby": "vendorClientNeedsTitle" },
    el("h3", { id: "vendorClientNeedsTitle" }, "Approved client needs"),
    el("ul", { class: "client-needs-list" }, needs),
  );
}
