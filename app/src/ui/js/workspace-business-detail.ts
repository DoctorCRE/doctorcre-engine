import type { DirectoryPhone } from "../../../../shared/directory.ts";
import { type Child, type dom, sameChildren } from "../dom.ts";
import { recentDay } from "../plain-activity.ts";
import type { vendorOutreachAction } from "../vendor-relationship.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import { READ_ONLY_REASON } from "./private-session.ts";
import {
  type ActivityRow,
  type ActivityStateResult,
  activityCopy,
  type ClientActivityRow,
} from "./record-activity-model.ts";
import { relationshipsHref } from "./routes.ts";
import { sharedNoteForm, sharedNotesOn } from "./shared-notes.ts";
import { phoneLabel, withoutRecordCodes } from "./visual-system.ts";
import {
  contactEmailHref,
  crossRoleLink,
  type DirectoryDataset,
  ownerPresentation,
  recordedCode,
  recordedValue,
  recordSections,
  refusalCopy,
  shortNote,
  type ViewQuery,
  type ViewState,
  vendorConversationContains,
  vendorNote,
  vendorRelationship,
  viewHref,
} from "./workspace-business-model.ts";
import { dealHref, relationshipShape } from "./workspace-business-table.ts";
import {
  activityTime,
  contactEmailValue,
  contactPhoneValue,
  conversationsHtml,
  formatMoment,
  partnershipHtml,
  type VendorSectionRecord,
  type VendorSectionsContext,
  vendorClientNeedsHtml,
  vendorContactsHtml,
  vendorOutreachHtml,
} from "./workspace-business-vendor-sections.ts";

export type DirectoryDetailRecord = Record<string, unknown> &
  VendorSectionRecord & {
    ref?: string | null;
    phones?: readonly DirectoryPhone[] | null | undefined;
    recorded_category?: unknown;
    recorded_category_label?: unknown;
    also_vendor?: boolean | undefined;
    also_client?: boolean | undefined;
  };

type DetailDom = Pick<ReturnType<typeof dom>, "el">;
type DetailFragmentDom = DetailDom & Pick<ReturnType<typeof dom>, "fragment">;
type ReloadButton = (area: string, label?: string, className?: string | null) => HTMLButtonElement;
type VendorRelationship = ReturnType<typeof vendorRelationship>;

type PanelStateContext = DetailFragmentDom & {
  dom: {
    panelTitle: HTMLElement | null;
    panelBody: HTMLElement | null;
  };
};

type RecordTitleContext = Pick<ReturnType<typeof dom>, "fragment"> & {
  document: Document;
  dom: { panelTitle: HTMLElement | null };
};

type ActivityClockContext = DetailDom & {
  window: { Date: DateConstructor };
};

type ActivityContext = ActivityClockContext & {
  view: {
    dataset: DirectoryDataset | null;
    activity: { id: string | null; result: ActivityStateResult | null };
  };
};

type RecordBodyContext = DetailFragmentDom &
  VendorSectionsContext &
  ActivityContext & {
    document: Document;
    readOutreachAction?: ((record: unknown) => ReturnType<typeof vendorOutreachAction>) | undefined;
  };

type DocHrefContext = {
  view: { dataset: DirectoryDataset | null };
  window: { location: Pick<Location, "search"> };
};

type AskDocContext = DetailDom & {
  view: { dataset: DirectoryDataset | null };
};

type PaneChromeContext = DetailFragmentDom & {
  dom: {
    panelOpen: HTMLAnchorElement;
    panelDoc: HTMLElement;
    panelBody: HTMLElement;
    panelFooter: HTMLElement;
  };
  view: {
    dataset: DirectoryDataset | null;
    recordId: string | null;
    recordView?: ViewState["recordView"] | undefined;
  };
};

type RecordBodyPayload<R extends DirectoryDetailRecord = DirectoryDetailRecord> = {
  record: R;
  source?: { observed_at?: string | null } | null;
};

type RecordHeadPorts = {
  paintPanelHead: (meta?: Child, actions?: Child, relationship?: Child) => void;
  recordActionsHtml: () => Child;
  relationshipControlHtml: (relationship: VendorRelationship) => Child;
};

type RecordBodyPorts<R extends DirectoryDetailRecord = DirectoryDetailRecord> = {
  partySavesOn: () => boolean;
  vendorOutreachOn: () => boolean;
  readOnly: boolean;
  clientNote: (record: R) => Child;
  directoryReloadButton: ReloadButton;
};

export function paintPanelSignedOut(
  workspace: PanelStateContext,
  { disposeSinceLastVisit, currentHref }: { disposeSinceLastVisit: () => void; currentHref: () => string },
) {
  const { dom, el, fragment } = workspace;
  disposeSinceLastVisit();
  if (dom.panelTitle) dom.panelTitle.textContent = "Your session has ended";
  if (dom.panelBody) {
    dom.panelBody.replaceChildren(
      fragment([
        el("p", { class: "attention-copy" }, refusalCopy("AUTHENTICATION_REQUIRED")),
        el(
          "a",
          {
            class: "action primary-action",
            href: `/auth/login?return_to=${encodeURIComponent(currentHref())}`,
          },
          "Sign in",
        ),
      ]),
    );
  }
}

export function paintPanelLoading(
  workspace: PanelStateContext,
  { disposeSinceLastVisit }: { disposeSinceLastVisit: () => void },
) {
  const { dom, el, fragment } = workspace;
  disposeSinceLastVisit();
  if (dom.panelTitle) dom.panelTitle.textContent = "Opening…";
  if (dom.panelBody)
    dom.panelBody.replaceChildren(
      fragment([
        el("p", { class: "attention-copy" }, "Opening this record."),
        el("div", { class: "skeleton-line" }),
        el("div", { class: "skeleton-line short" }),
      ]),
    );
}

export function paintPanelUnavailable(
  workspace: PanelStateContext,
  code: string | null | undefined,
  {
    disposeSinceLastVisit,
    directoryReloadButton,
  }: { disposeSinceLastVisit: () => void; directoryReloadButton: ReloadButton },
) {
  const { dom, el, fragment } = workspace;
  disposeSinceLastVisit();
  const unavailableTitle =
    code === "RECORD_NOT_FOUND"
      ? "Not here"
      : code === "AUTHORIZATION_REFUSED" || code === "TENANT_SCOPE_REFUSED"
        ? "Record unavailable"
        : "This did not load";
  if (dom.panelTitle) dom.panelTitle.textContent = unavailableTitle;
  if (dom.panelBody)
    dom.panelBody.replaceChildren(
      fragment([el("p", { class: "attention-copy" }, refusalCopy(code)), directoryReloadButton("record")]),
    );
}

export function paintRecordHead(
  workspace: DetailDom,
  record: DirectoryDetailRecord,
  vendor: boolean,
  { paintPanelHead, recordActionsHtml, relationshipControlHtml }: RecordHeadPorts,
) {
  const { el } = workspace;
  const owner = ownerPresentation(record);
  const relationship = vendor ? vendorRelationship(record) : null;
  const category = vendor ? recordedCode(record.recorded_category, record.recorded_category_label) : null;
  // A person vendor's firm is the company their contact line names.
  const firm =
    vendor && record.party_kind === "person" ? record.people?.find((person) => person.company)?.company?.name : null;
  paintPanelHead(
    [
      firm ? el("span", null, withoutRecordCodes(firm)) : "",
      category?.resolved ? el("span", null, category.text) : "",
      owner.known
        ? el(
            "span",
            { class: "row-fact" },
            el("span", { class: "fact-label" }, "Owner"),
            " ",
            el("span", { class: "fact-value" }, owner.text),
          )
        : "",
    ],
    recordActionsHtml(),
    relationship ? relationshipControlHtml(relationship) : "",
  );
  return relationship;
}

export function paintRecordTitle(
  workspace: RecordTitleContext,
  record: Pick<DirectoryDetailRecord, "name">,
  vendor: boolean,
  relationship: { key: string } | null,
) {
  const { dom, fragment } = workspace;
  if (dom.panelTitle) {
    const title = vendor ? withoutRecordCodes(record.name) : record.name;
    dom.panelTitle.title = title;
    dom.panelTitle.textContent = title;
  }
  if (relationship) {
    if (!dom.panelTitle) throw new TypeError("Missing #recordTitle");
    dom.panelTitle.prepend(fragment(relationshipShape(workspace, relationship.key)));
    dom.panelTitle.dataset.relationship = relationship.key;
  }
}

export function recordReference(workspace: DetailDom, record: Pick<DirectoryDetailRecord, "ref">, vendor: boolean) {
  const { el } = workspace;
  const ref = recordedValue(record.ref);
  return !vendor && ref.known
    ? el(
        "details",
        { class: "record-details", "data-details-key": "reference" },
        el("summary", null, "Details"),
        el(
          "dl",
          null,
          el("div", { class: "record-field" }, el("dt", null, "Internal reference"), el("dd", null, ref.text)),
        ),
      )
    : "";
}

function phoneDedupKey(raw: string): string {
  const trimmed = raw.trim();
  const extMatch = /(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i.exec(trimmed);
  const base = (extMatch ? trimmed.slice(0, extMatch.index) : trimmed).trim();
  const digits = base.replace(/\D/g, "");
  if (digits.length < 7) return trimmed.toLowerCase();
  const normalized = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return extMatch?.[1] ? `${normalized};ext=${extMatch[1]}` : normalized;
}

function clientPhoneLabel(kind: string, repeated: boolean): string {
  if (kind === "work") return repeated ? "Work (alt)" : "Phone";
  if (kind === "mobile") return repeated ? "Mobile (alt)" : "Mobile";
  if (kind === "home") return repeated ? "Home (alt)" : "Home";
  if (!kind || kind === "other") return "Other phone";
  const titled = kind.replaceAll("_", " ").replace(/^./, (char) => char.toUpperCase());
  return repeated ? `${titled} (alt)` : titled;
}

function shownClientPhones(
  record: DirectoryDetailRecord,
  shownFields: readonly { key: string; text: string }[],
): { seen: Set<string>; usedLabels: Set<string>; insertAt: number } {
  const seen = new Set<string>();
  const usedLabels = new Set<string>();
  let lastPhoneIndex = -1;
  for (const [index, field] of shownFields.entries()) {
    if (field.key !== "phone" && field.key !== "cell") continue;
    lastPhoneIndex = index;
    const raw = typeof record[field.key] === "string" ? record[field.key] : field.text;
    if (typeof raw === "string" && raw.trim()) seen.add(phoneDedupKey(raw));
    usedLabels.add(field.key === "phone" ? "work" : "mobile");
  }
  const contactIndex = shownFields.findIndex((field) => field.key === "contact_label");
  const insertAt = lastPhoneIndex >= 0 ? lastPhoneIndex + 1 : contactIndex >= 0 ? contactIndex + 1 : 0;
  return { seen, usedLabels, insertAt };
}

function extraClientPhoneRows(
  workspace: DetailDom,
  record: DirectoryDetailRecord,
  shownFields: readonly { key: string; text: string }[],
  recordName: string,
): { insertAt: number; rows: Child[] } {
  if (!Array.isArray(record.phones) || !record.phones.length) return { insertAt: 0, rows: [] };
  const { el } = workspace;
  const { seen, usedLabels, insertAt } = shownClientPhones(record, shownFields);
  const rows: Child[] = [];
  for (const entry of record.phones) {
    if (!entry || typeof entry.number !== "string" || !entry.number.trim()) continue;
    const key = phoneDedupKey(entry.number);
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = typeof entry.label === "string" ? entry.label.trim().toLowerCase() : "";
    const repeated = usedLabels.has(kind);
    usedLabels.add(kind);
    rows.push(
      el(
        "div",
        { class: "record-field" },
        el("dt", null, clientPhoneLabel(kind, repeated)),
        el("dd", null, contactPhoneValue(workspace, entry.number, recordName)),
      ),
    );
  }
  return { insertAt, rows };
}

export function recordSectionCards(
  workspace: DetailDom,
  dataset: DirectoryDataset,
  record: DirectoryDetailRecord,
  vendor: boolean,
) {
  const { el } = workspace;
  const hiddenFields = [
    "ETL status",
    "What this status means",
    "Version",
    "Vendor reference",
    "Client reference",
    "What they offer",
    "Last touch",
  ];
  // A person vendor's only listed contact is themself, shown under Contacts & offices with their own phone and email.
  if (vendor && record.party_kind === "person" && record.people?.length) hiddenFields.push("Phone", "Mobile", "Email");
  const recordName = withoutRecordCodes(record.name);
  const conversations = vendor ? (record.relationship?.recent_entries ?? []) : [];
  return recordSections(dataset, record)
    .filter(
      (section) =>
        ![
          "About this record",
          "Status on the record",
          "What they offer and need",
          "Introduction notes",
          "Record",
          "Recorded state",
        ].includes(section.title),
    )
    .map((section) => {
      const fields = section.fields.filter(
        (field) =>
          !hiddenFields.includes(field.label) &&
          field.known &&
          (!vendor || field.resolved) &&
          (field.key !== "intro_notes" || !vendorConversationContains(conversations, { summary: field.text })),
      );
      const extraPhones =
        !vendor && section.title === "Contact"
          ? extraClientPhoneRows(workspace, record, fields, recordName)
          : { insertAt: 0, rows: [] };
      if (!fields.length && !extraPhones.rows.length) return "";
      const renderedFields: Child[] = fields.map((field) => {
        const rawValue = record[field.key];
        const raw = typeof rawValue === "string" ? rawValue : field.text;
        const value = vendor && ["Phone", "Mobile"].includes(field.label) ? phoneLabel(field.text) : field.text;
        const mark = field.resolved ? null : el("span", { class: "unresolved-flag" }, "Not recorded");
        const note = section.title === "Notes" && vendor ? vendorNote(value) : value;
        const body: Child =
          section.title === "Notes"
            ? [
                el("p", { class: "note-summary" }, shortNote(note)),
                el(
                  "details",
                  { class: "record-details", "data-details-key": "notes" },
                  el("summary", null, "Details"),
                  el("p", { class: "entry-detail" }, note),
                ),
              ]
            : section.title === "Contact" && (field.key === "phone" || field.key === "cell")
              ? contactPhoneValue(workspace, raw, recordName)
              : section.title === "Contact" && field.key === "email"
                ? contactEmailValue(workspace, raw)
                : value;
        return el(
          "div",
          { class: `record-field${field.resolved ? "" : " unresolved"}` },
          el("dt", null, field.label),
          el("dd", null, body, mark),
        );
      });
      if (extraPhones.rows.length) renderedFields.splice(extraPhones.insertAt, 0, ...extraPhones.rows);
      return el("section", { class: "record-section" }, el("h3", null, section.title), el("dl", null, renderedFields));
    });
}

export function crossRoleLinkHtml(
  workspace: DetailDom,
  dataset: DirectoryDataset,
  record: Pick<DirectoryDetailRecord, "id" | "party_id" | "also_vendor" | "also_client">,
) {
  const { el } = workspace;
  const link = crossRoleLink(dataset, record);
  if (!link) return "";
  return el(
    "p",
    { class: "record-cross-role" },
    el("a", { class: "record-cross-role-link", href: link.href, "data-cross-role-link": "" }, link.label),
  );
}

function clientRelationships({ el }: DetailDom, id: string) {
  const host = el(
    "client-relationships-record",
    { "data-party-id": id },
    el(
      "section",
      { class: "record-section relationships-record", "aria-label": "Relationships" },
      el(
        "header",
        { class: "relationships-record-header" },
        el("h3", null, "Relationships"),
        el(
          "a",
          {
            class: "relationships-record-action",
            href: relationshipsHref({ kind: "party", id, context: "client" }, "team"),
          },
          "Open full map",
        ),
      ),
    ),
  );
  if (typeof customElements !== "undefined") {
    // Load React from the existing directory relationships entry.
    void import("../vendor-relationships.tsx").then(
      ({ defineClientRelationships }) => defineClientRelationships(),
      () => host.append(el("p", { role: "status" }, "Couldn't load relationships.")),
    );
  }
  return host;
}

export function recordBodyHtml<R extends DirectoryDetailRecord>(
  workspace: RecordBodyContext,
  dataset: DirectoryDataset,
  payload: RecordBodyPayload<R>,
  sections: ReturnType<typeof recordSectionCards>,
  referenceDetails: ReturnType<typeof recordReference>,
  { partySavesOn, vendorOutreachOn, readOnly, clientNote, directoryReloadButton }: RecordBodyPorts<R>,
) {
  const { document, el, fragment } = workspace;
  const stepSlot =
    partySavesOn() && document.documentElement.hasAttribute("data-home-today-from-engine")
      ? el("section", { class: "record-section", "data-step-slot": "" })
      : "";
  return fragment([
    crossRoleLinkHtml(workspace, dataset, payload.record),
    stepSlot,
    dataset === "vendors"
      ? [
          vendorOutreachHtml(
            workspace,
            payload.record,
            vendorOutreachOn() ? workspace.readOutreachAction?.(payload.record) : undefined,
          ),
          vendorContactsHtml(workspace, payload.record),
          conversationsHtml(workspace, payload.record),
          el("section", { id: "cardSectionSlot" }),
          partnershipHtml(workspace, payload.record),
          vendorClientNeedsHtml(workspace, payload.record),
          partySavesOn() && sharedNotesOn(document)
            ? el(
                "section",
                { class: "record-section" },
                el("h3", null, "Shared activity"),
                sharedNoteForm(document, readOnly),
              )
            : "",
        ]
      : [
          el("section", { id: "cardSectionSlot" }),
          clientRelationships(workspace, payload.record.party_id ?? payload.record.id),
        ],
    el("div", { class: "detail-columns" }, sections),
    dataset === "clients" ? clientNote(payload.record) : "",
    referenceDetails,
    activityHtml(workspace, payload.record.id, { directoryReloadButton }),
    el("p", { class: "observed" }, updatedLabel(payload.source?.observed_at, BUSINESS_TIME_ZONE)),
  ]);
}

export function paneButton(workspace: DetailDom, label: string, attrs: Record<string, string> = {}) {
  const { el } = workspace;
  return el("button", { type: "button", class: "v2-btn v2-btn--secondary", ...attrs }, label);
}

/** Client questions carry a party ID. Vendor links start outreach, so a general question names the vendor in the editable text. */
export function docHref(
  workspace: DocHrefContext,
  question: string,
  record: Pick<DirectoryDetailRecord, "id" | "party_id">,
) {
  const { view } = workspace;
  const params = new URLSearchParams();
  if (view.dataset === "clients") params.set("client", record.party_id ?? record.id);
  if (new URLSearchParams(workspace.window.location.search).get("mode") === "live") params.set("mode", "live");
  return `/doc-chats${params.size ? `?${params}` : ""}#${new URLSearchParams({ question })}`;
}

export function recordAskDoc(workspace: AskDocContext, name: string) {
  const { el, view } = workspace;
  const prompt =
    view.dataset === "clients"
      ? `What did we last promise ${name}? Check recent emails and notes.`
      : `Catch me up on ${name}: recent deals, notes and outreach.`;
  return el(
    "form",
    { class: "record-ask-doc", "data-ask-doc": "", "aria-labelledby": "recordAskDocTitle" },
    el("h3", { id: "recordAskDocTitle" }, "Ask Doc"),
    el("label", { class: "visually-hidden", for: "recordAskDocQuestion" }, `Question for Doc about ${name}`),
    el(
      "textarea",
      { class: "v2-field", id: "recordAskDocQuestion", name: "question", rows: "3", maxlength: "2000", required: "" },
      prompt,
    ),
    el("button", { type: "submit", class: "v2-btn v2-btn--primary" }, "Ask Doc"),
  );
}

/** Keep details, Doc and the same record actions together on the pane, page and phone sheet. */
export function paintPaneChrome(
  workspace: PaneChromeContext,
  record: Pick<DirectoryDetailRecord, "id" | "name" | "party_id" | "email"> | null | undefined,
  { presentQuery, readOnly }: { presentQuery: () => ViewQuery; readOnly: boolean },
) {
  const { dom, el, fragment, view } = workspace;
  dom.panelOpen.href = viewHref(presentQuery(), view.recordId, { recordView: "page" });
  dom.panelOpen.hidden = view.recordView === "page";
  const name = record ? withoutRecordCodes(record.name) : "";
  // A question being typed survives the record's redraws.
  const docKey = record ? `${view.dataset}:${record.party_id ?? record.id}:${name}` : "";
  if (dom.panelDoc.dataset.docKey !== docKey) {
    dom.panelDoc.replaceChildren(fragment(record ? recordAskDoc(workspace, name) : []));
    dom.panelDoc.dataset.docKey = docKey;
  }
  const outreach = record && dom.panelBody.querySelector("[data-launch-vendor-email]");
  const noteForm = record && dom.panelBody.querySelector("form.activity-note");
  const noNote = { disabled: "", title: readOnly ? READ_ONLY_REASON : "Notes are not saved from this record yet" };
  const recordEmailHref = contactEmailHref(record?.email);
  const actions = [
    outreach
      ? paneButton(workspace, "Email", { "data-launch-vendor-email": "" })
      : recordEmailHref
        ? el("a", { class: "v2-btn v2-btn--secondary", href: recordEmailHref }, "Email")
        : paneButton(workspace, "Email", { disabled: "", title: "No email recorded" }),
    paneButton(workspace, "Log a call", noteForm ? { "data-pane-note": "call" } : noNote),
    paneButton(workspace, "Add note", noteForm ? { "data-pane-note": "note" } : noNote),
  ];
  const content = fragment(actions);
  if (!sameChildren(dom.panelFooter, content)) dom.panelFooter.replaceChildren(content);
}

export function clientActivityList(workspace: ActivityClockContext, rows: readonly ClientActivityRow[]) {
  const { el } = workspace;
  return el(
    "ol",
    { class: "activity-list client-activity" },
    rows.map((row, index) => {
      const text = row.what;
      const link = row.dealId ? el("a", { href: dealHref(row.dealId) }, text) : null;
      const disclosure = row.email
        ? el(
            "details",
            { "data-details-key": `email-${row.when ?? ""}-${index}` },
            el("summary", null, link ? "Read email" : text),
            row.email.subject ? el("p", null, row.email.subject) : "",
            row.email.header ? el("p", null, row.email.header) : "",
            row.when ? el("time", { datetime: row.when }, formatMoment(workspace, row.when)) : "",
            el("p", { class: "entry-detail" }, row.email.body),
          )
        : null;
      const where = [row.stepOwner, row.filedOn]
        .filter(Boolean)
        .map((part) => `· ${part}`)
        .join(" ");
      const entry = [
        link || disclosure ? [link, disclosure] : text,
        where ? [" ", el("span", { class: "activity-filed" }, where)] : null,
      ];
      return el(
        "li",
        { class: "activity-row" },
        el("span", { class: "activity-dot", "aria-hidden": "true" }),
        el("div", { class: "activity-what" }, entry),
        row.when
          ? el(
              "time",
              { class: "activity-when", datetime: row.when, title: formatMoment(workspace, row.when) },
              recentDay(row.when),
              row.actor ? ` · ${row.actor}` : "",
            )
          : "",
      );
    }),
  );
}

export function clientActivity(workspace: ActivityClockContext, rows: readonly ClientActivityRow[]) {
  const { el } = workspace;
  const rest = rows.slice(3);
  return [
    clientActivityList(workspace, rows.slice(0, 3)),
    rest.length
      ? el(
          "details",
          { class: "record-details", "data-details-key": "more-activity" },
          el("summary", null, el("span", null, "Show all"), el("span", null, "Show less")),
          clientActivityList(workspace, rest),
        )
      : "",
  ];
}

/** The record's recent activity, or the plain reason none is shown. */
export function activityHtml(
  workspace: ActivityContext,
  recordId: string,
  { directoryReloadButton }: { directoryReloadButton: ReloadButton },
) {
  const { el, view } = workspace;
  const result = view.activity.id === recordId ? view.activity.result : null;
  const state: ActivityStateResult | { state: "loading" } = result || { state: "loading" };
  const hidden = state.state === "ready" && state.visibleRows?.length === 0;
  const body =
    state.state === "ready"
      ? view.dataset === "clients"
        ? clientActivity(
            workspace,
            // The activity model projects a client's rows with its filed-on and step owner fields.
            state.rows as ClientActivityRow[],
          )
        : el(
            "ol",
            { class: "activity-list" },
            // activityState shapes client rows for Clients and vendor rows for Vendors.
            ((state.visibleRows ?? state.rows) as ActivityRow[]).map((row) =>
              el(
                "li",
                { class: "activity-row", "data-kind": row.kind },
                el("span", { class: "activity-dot", "aria-hidden": "true" }),
                el(
                  "span",
                  { class: "activity-what" },
                  row.what,
                  row.owed ? [" ", el("b", null, "· owed: ", row.owed)] : "",
                ),
                el(
                  "span",
                  { class: "activity-when" },
                  row.when ? activityTime(workspace, row.when) : "an unknown time",
                  row.actor ? ` · ${row.actor}` : "",
                ),
              ),
            ),
          )
      : el(
          "p",
          { class: "record-note activity-note", "data-state": state.state },
          activityCopy(state),
          view.dataset === "clients" && state.state === "unavailable"
            ? [" ", directoryReloadButton("activity", "Retry", null)]
            : "",
        );
  return el(
    "section",
    {
      class: "record-section",
      id: "recordActivity",
      hidden: hidden ? "" : null,
      tabindex: "-1",
      "aria-labelledby": "recordActivityTitle",
      "aria-live": "polite",
    },
    el("h3", { id: "recordActivityTitle" }, "Recent activity"),
    body,
  );
}
