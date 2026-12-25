import type { Child, dom } from "../dom.ts";
import type { mountPartyEditor } from "../party-editor.ts";
import { linkedRecordNodes } from "../record-links.ts";
import type { SinceLastVisitHandle, SinceLastVisitOptions } from "../since-last-visit.tsx";
import type { mountPartyStep } from "../step-repeat.ts";
import type { RelationshipChoice, VendorRole } from "../vendor-relationship.ts";
import { pageDocContext } from "./doc-context.ts";
import { type PrivateSessionHandle, sessionFetch } from "./private-session.ts";
import { type ActivityStateResult, activityRequest, activityState } from "./record-activity-model.ts";
import type { createSharedNote, SharedNote } from "./shared-notes.ts";
import { formatCalendarDate, withoutRecordCodes } from "./visual-system.ts";
import { COPY_LINK_DONE, isRuling } from "./workspace-business-controls.ts";
import {
  activityHtml,
  type DirectoryDetailRecord,
  paintPaneChrome,
  paintPanelLoading,
  paintPanelSignedOut,
  paintPanelUnavailable,
  paintRecordHead,
  paintRecordTitle,
  recordBodyHtml,
  recordReference,
  recordSectionCards,
} from "./workspace-business-detail.ts";
import { directoryReloadButton } from "./workspace-business-list.ts";
import type { LoaderRecordPayload } from "./workspace-business-loader.ts";
import {
  acceptsResponse,
  clientNoteText,
  type DirectoryDataset,
  RELATIONSHIP_LEVELS,
  RELATIONSHIP_WORDS,
  type ViewQuery,
  type ViewState,
} from "./workspace-business-model.ts";
import { relationshipShape, wantToMeetHtml } from "./workspace-business-table.ts";
import type { VendorSectionsContext, VendorThread } from "./workspace-business-vendor-sections.ts";

type VisitHandle = Pick<SinceLastVisitHandle, "update" | "dispose">;

export type RecordPanelContext<R extends DirectoryDetailRecord = DirectoryDetailRecord> = VendorSectionsContext &
  Pick<ReturnType<typeof dom>, "el" | "fragment" | "svg"> & {
    document: Document;
    window: Pick<Window, "setTimeout" | "clearTimeout"> &
      Pick<typeof globalThis, "Date" | "HTMLElement" | "HTMLDetailsElement"> & {
        location: Pick<Location, "href" | "origin">;
        navigator: { clipboard: Pick<Clipboard, "writeText"> };
      };
    dom: {
      panel: HTMLElement | null;
      panelActions: HTMLElement | null;
      panelBody: HTMLElement;
      panelDoc: HTMLElement;
      panelFooter: HTMLElement;
      panelMeta: HTMLElement | null;
      panelOpen: HTMLAnchorElement;
      panelRelationship: HTMLElement;
      panelSinceLastVisit: HTMLElement | null;
      panelStatus: HTMLElement | null;
      panelTitle: HTMLElement | null;
    };
    view: {
      dataset: DirectoryDataset | null;
      recordId: string | null;
      recordView?: ViewState["recordView"] | undefined;
      signedOut: boolean;
      record: {
        sequence: number;
        status: string;
        code: string | null;
        payload: LoaderRecordPayload<R> | null;
        emailThread?: VendorThread | undefined;
      };
      role: { id: string | null; value: VendorRole | null };
      saveNotice: { id: string | null; text: string };
      activity: { id: string | null; sequence: number; result: ActivityStateResult | null };
    };
    readOutreachAction?: Parameters<typeof recordBodyHtml>[0]["readOutreachAction"];
    partyEditor: Pick<ReturnType<typeof mountPartyEditor>, "actionsHtml" | "setRelationship" | "vendorRole"> | null;
    copyLinkTimer: number | null;
    vendorSharedNote: (SharedNote & { id: string; actor: string }) | null | undefined;
    panelSinceLastVisit: { key: string; handle: VisitHandle | null } | null;
    panelSinceLastVisitGen: number;
  };

type ActivityPorts = {
  dealroomClient: () => Promise<{
    findAndCatchUp: (request: NonNullable<ReturnType<typeof activityRequest>>) => Promise<unknown>;
  }>;
  capturePanelState: () => void;
  restorePanelState: () => void;
  focusWithoutScrolling: (element: Element | null | undefined) => void;
};

export type RecordPanelPorts<R extends DirectoryDetailRecord = DirectoryDetailRecord> = ActivityPorts & {
  presentDataset: () => DirectoryDataset;
  presentQuery: () => ViewQuery;
  currentHref: () => string;
  applyPanelModality: () => void;
  clearCardSection: () => void;
  clearPrefetchedDeals: () => void;
  cardSectionHost: (dataset: DirectoryDataset, record: R) => HTMLElement;
  partySavesOn: () => boolean;
  vendorOutreachOn: () => boolean;
  reportDirectoryFailure: (operation: string, error: unknown) => void;
  privateSession: () => Pick<PrivateSessionHandle, "engineSignIn" | "revoked" | "readOnly" | "verify"> | null;
  loadSinceLastVisit: () => Promise<{
    mountSinceLastVisit: (host: HTMLElement, options: SinceLastVisitOptions) => VisitHandle;
  }>;
  createSharedNote: typeof createSharedNote;
  mountPartyStep: typeof mountPartyStep;
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function present<T>(node: T | null | undefined, name: string): T {
  if (node == null) throw new TypeError(`Missing ${name}`);
  return node;
}

const isReadOnly = ({ privateSession }: Pick<RecordPanelPorts, "privateSession">) =>
  Boolean(privateSession()?.readOnly);

export function clientNote(
  workspace: Pick<RecordPanelContext, "document" | "el">,
  { notes, record_links }: Record<string, unknown>,
) {
  const { document, el } = workspace;
  const note = clientNoteText(notes);
  if (!note) return "";
  return el(
    "section",
    { class: "record-section client-note" },
    el("h3", null, "Notes"),
    el("p", { class: "entry-detail" }, linkedRecordNodes(document, note, record_links)),
    el(
      "details",
      { class: "record-details", "data-details-key": "notes" },
      el("summary", null, el("span", null, "More"), el("span", null, "Less")),
    ),
  );
}

const COPY_LINK_FAILED = "Could not copy link. Copy the address from your browser.";

// The drawer's own status line: visible with the menu closed and with the page behind the drawer inert.
export function setPanelStatus(workspace: RecordPanelContext, text: string) {
  const { dom } = workspace;
  if (workspace.copyLinkTimer !== null) workspace.window.clearTimeout(workspace.copyLinkTimer);
  workspace.copyLinkTimer = null;
  if (dom.panelStatus) dom.panelStatus.textContent = text;
}

export function recordActionsHtml(workspace: RecordPanelContext) {
  const { el } = workspace;
  const copy = el(
    "button",
    { type: "button", class: "action secondary-action", "data-copy-record-link": "" },
    "Copy link",
  );
  const opening = workspace.partyEditor?.actionsHtml().includes("data-party-edit disabled");
  return el(
    "div",
    { class: "party-record-actions" },
    workspace.partyEditor
      ? [
          el(
            "button",
            { type: "button", class: "action secondary-action", "data-party-edit": "", disabled: opening ? "" : null },
            opening ? "Opening…" : "Edit",
          ),
          el("button", { type: "button", class: "action secondary-action", "data-party-link": "" }, "Link to someone"),
        ]
      : null,
    copy,
  );
}

export function recordLink(workspace: RecordPanelContext, dataset: string | null, id: string) {
  return `${workspace.window.location.origin}/${dataset}?record=${encodeURIComponent(id)}`;
}

export async function copyRecordLink(workspace: RecordPanelContext) {
  const { view } = workspace;
  const dataset = view.dataset;
  const recordId = view.recordId;
  if (!dataset || !recordId) return;
  setPanelStatus(workspace, "");
  const url = recordLink(workspace, dataset, recordId);
  try {
    await workspace.window.navigator.clipboard.writeText(url);
  } catch {
    if (view.dataset === dataset && view.recordId === recordId) setPanelStatus(workspace, COPY_LINK_FAILED);
    return;
  }
  if (view.dataset !== dataset || view.recordId !== recordId) return;
  setPanelStatus(workspace, COPY_LINK_DONE);
  // eslint-disable-next-line no-restricted-syntax -- Single 2 s status, cleared on the next copy, record change or close.
  workspace.copyLinkTimer = workspace.window.setTimeout(() => setPanelStatus(workspace, ""), 2000);
}

/** The header's status, owner, relationship and record actions; empty while nothing has loaded. */
export function paintPanelHead(
  workspace: RecordPanelContext,
  meta: Child = "",
  actions: Child = "",
  relationship: Child = "",
) {
  const { dom, fragment, view } = workspace;
  setPanelStatus(workspace, view.saveNotice.id === view.recordId ? view.saveNotice.text : "");
  if (dom.panelMeta) dom.panelMeta.replaceChildren(fragment(meta));
  if (dom.panelActions) dom.panelActions.replaceChildren(fragment(actions));
  dom.panelRelationship.replaceChildren(fragment(relationship));
  dom.panelRelationship.hidden = !relationship;
  dom.panelTitle?.removeAttribute("title");
  dom.panelTitle?.removeAttribute("data-relationship");
}

/** The record actions on a phone and the relationship choices open as menus; one closes once a choice is made. */
export function closePanelMenu(workspace: RecordPanelContext) {
  const { dom } = workspace;
  dom.panel?.querySelector<HTMLElement>(":popover-open")?.hidePopover();
}

const LEVEL_CHOICES: [string, number | null][] = [
  ...RELATIONSHIP_LEVELS.map((key, level): [string, number | null] => [key, level]).reverse(),
  ["not_rated", null],
];
const RULING_VERB: Record<"parked" | "avoid", string> = { parked: "Park", avoid: "Avoid" };

/**
 * The relationship as a button whose menu changes it. Its choices wait for the
 * stored relationship, which names what a save changes; without party saves the
 * relationship is a word, as it is on the row.
 */
export function relationshipControlHtml(
  workspace: RecordPanelContext,
  relationship: { key: string; word: string; wantToMeet: boolean },
) {
  const { el, view } = workspace;
  const shown = [relationshipShape(workspace, relationship.key), relationship.word];
  const read = view.role.id === view.recordId;
  const role = read ? view.role.value : null;
  if (!workspace.partyEditor || (read && !role)) {
    const label = [
      el("span", { class: "rel-word", "data-relationship": relationship.key }, shown),
      wantToMeetHtml(workspace, relationship),
    ];
    return workspace.partyEditor
      ? [
          label,
          el("span", { role: "alert" }, "Could not load the relationship."),
          directoryReloadButton(workspace, "relationship", "Try again"),
        ]
      : label;
  }
  const item = (attrs: Record<string, string | boolean>, label: Child, current = false) =>
    el(
      "button",
      { type: "button", class: "rel-choice", ...attrs, ...(current ? { "aria-current": "true" } : null) },
      label,
    );
  const choices = [
    ...LEVEL_CHOICES.map(([key, level]) =>
      item(
        { "data-rel-level": String(level), "data-relationship": key },
        [relationshipShape(workspace, key), RELATIONSHIP_WORDS[key]],
        key === relationship.key,
      ),
    ),
    el("hr", null),
    ...Object.entries(RULING_VERB).map(([ruling, verb]) =>
      item(
        { "data-rel-ruling": ruling, "data-relationship": ruling },
        [relationshipShape(workspace, ruling), verb, "…"],
        ruling === relationship.key,
      ),
    ),
    relationship.key === "avoid"
      ? ""
      : [el("hr", null), item({ "data-rel-target": "", "aria-pressed": role?.is_target === true }, "Want to meet")],
  ];
  const reason =
    role?.disposition && role.disposition_reason ? el("span", { class: "rel-reason" }, role.disposition_reason) : "";
  const ask = el(
    "form",
    { class: "rel-reason-form", hidden: "" },
    el("label", { for: "relReason" }),
    el("textarea", { id: "relReason", rows: "3", required: "", maxlength: "500" }),
    el(
      "div",
      { class: "rel-reason-actions" },
      el("button", { type: "button", class: "action secondary-action", "data-rel-cancel": "" }, "Cancel"),
      el("button", { type: "submit", class: "action primary-action" }),
    ),
  );
  return [
    el(
      "button",
      {
        type: "button",
        class: "rel-button",
        "data-relationship": relationship.key,
        popovertarget: "relationshipMenu",
        ...(role ? null : { disabled: "" }),
      },
      shown,
      el("span", { class: "rel-caret", "aria-hidden": "true" }, "▾"),
      el("span", { class: "visually-hidden" }, ", change relationship"),
    ),
    wantToMeetHtml(workspace, relationship),
    reason,
    el(
      "div",
      { class: "rel-menu", id: "relationshipMenu", popover: "" },
      el("div", { class: "rel-choices" }, choices),
      ask,
    ),
  ];
}

/** Park and Avoid ask why before they save: the menu shows that one question until it next opens. */
export function showRulingQuestion(
  workspace: RecordPanelContext,
  ruling: "parked" | "avoid" | null,
  ports: Pick<RecordPanelPorts, "focusWithoutScrolling">,
) {
  const { dom, view } = workspace;
  const menu = present(present(dom.panel, "#recordPanel").querySelector("#relationshipMenu"), "#relationshipMenu");
  const form = present(menu.querySelector("form"), "relationship form");
  present(menu.querySelector<HTMLElement>(".rel-choices"), ".rel-choices").hidden = Boolean(ruling);
  form.hidden = !ruling;
  if (!ruling) return form.reset();
  form.dataset.relReason = ruling;
  present(form.querySelector("label"), "relationship label").textContent =
    `Why ${RULING_VERB[ruling].toLowerCase()} ${withoutRecordCodes(view.record.payload?.record?.name ?? "")}?`;
  present(form.querySelector("[type=submit]"), "relationship submit").textContent = RULING_VERB[ruling];
  ports.focusWithoutScrolling(form.querySelector("textarea"));
}

export async function chooseRelationship(
  workspace: RecordPanelContext,
  choice: RelationshipChoice,
  ports: Pick<RecordPanelPorts, "focusWithoutScrolling">,
) {
  const { dom, view } = workspace;
  const role = view.role.id === view.recordId ? view.role.value : null;
  closePanelMenu(workspace);
  ports.focusWithoutScrolling(dom.panelRelationship.querySelector(".rel-button"));
  if (!role || !workspace.partyEditor) return;
  view.saveNotice = { id: null, text: "" };
  setPanelStatus(workspace, "Saving…");
  const problem = await workspace.partyEditor.setRelationship(role, choice);
  view.saveNotice = { id: view.recordId, text: problem ?? "" };
  setPanelStatus(workspace, view.saveNotice.text);
}

export async function loadRole<R extends DirectoryDetailRecord>(
  workspace: RecordPanelContext<R>,
  id: string | null,
  ruling: string | null,
  ports: RecordPanelPorts<R>,
) {
  const { dom, view } = workspace;
  if (!workspace.partyEditor || view.dataset !== "vendors" || view.record.status !== "ready") return;
  const sequence = view.record.sequence;
  if (view.role.id === id && !view.role.value) {
    view.role = { id: null, value: null };
    renderRecordPanel(workspace, ports);
  }
  const value = await workspace.partyEditor.vendorRole();
  if (view.recordId !== id || !acceptsResponse(view.record.sequence, sequence)) return;
  view.role = { id, value };
  renderRecordPanel(workspace, ports);
  if (ruling && value && value.disposition !== ruling) {
    dom.panelRelationship.querySelector<HTMLElement>(".rel-button")?.click();
    showRulingQuestion(workspace, isRuling(ruling) ? ruling : null, ports);
  }
}

export function disposeSinceLastVisit(workspace: RecordPanelContext) {
  const { dom } = workspace;
  ++workspace.panelSinceLastVisitGen;
  workspace.panelSinceLastVisit?.handle?.dispose();
  workspace.panelSinceLastVisit = null;
  if (dom.panelSinceLastVisit) {
    dom.panelSinceLastVisit.replaceChildren();
    dom.panelSinceLastVisit.hidden = true;
  }
}

export function syncSinceLastVisit(
  workspace: RecordPanelContext,
  recordId: string | null,
  ports: Pick<RecordPanelPorts, "privateSession" | "loadSinceLastVisit" | "reportDirectoryFailure">,
) {
  const { dom, view } = workspace;
  const host = dom.panelSinceLastVisit;
  const session = ports.privateSession();
  if (
    !host ||
    !session?.engineSignIn ||
    session.revoked ||
    view.signedOut ||
    dom.panel?.hidden ||
    !recordId ||
    !UUID.test(recordId ?? "")
  ) {
    disposeSinceLastVisit(workspace);
    return;
  }
  const recordKind = view.dataset === "vendors" ? "vendor" : "client";
  const mode = view.recordView === "page" ? "overview" : "beside";
  const key = `${recordKind}:${recordId}`;
  if (workspace.panelSinceLastVisit?.key === key) {
    workspace.panelSinceLastVisit.handle?.update({
      mode,
      visible: !present(dom.panel, "#recordPanel").hidden,
      readOnly: Boolean(session.readOnly),
    });
    return;
  }
  disposeSinceLastVisit(workspace);
  const gen = ++workspace.panelSinceLastVisitGen;
  workspace.panelSinceLastVisit = { key, handle: null };
  void ports
    .loadSinceLastVisit()
    .then(({ mountSinceLastVisit }) => {
      if (
        gen !== workspace.panelSinceLastVisitGen ||
        session.revoked ||
        view.signedOut ||
        dom.panel?.hidden ||
        view.recordId !== recordId
      )
        return;
      host.hidden = false;
      workspace.panelSinceLastVisit = {
        key,
        handle: mountSinceLastVisit(host, {
          recordKind,
          recordId,
          mode,
          visible: !present(dom.panel, "#recordPanel").hidden,
          readOnly: Boolean(session.readOnly),
          request: sessionFetch,
        }),
      };
    })
    .catch((error: unknown) => {
      if (gen !== workspace.panelSinceLastVisitGen || session.revoked) return;
      host.hidden = true;
      ports.reportDirectoryFailure("open visit history", error);
    });
}

export function placeRecordStep(
  workspace: RecordPanelContext,
  stepHost: HTMLElement | null,
  recordId: string,
  ports: Pick<RecordPanelPorts, "mountPartyStep">,
) {
  const { dom } = workspace;
  const step = dom.panelBody.querySelector<HTMLElement>("[data-step-slot]");
  if (step) {
    if (stepHost && stepHost.dataset.partyStep === recordId) step.replaceWith(stepHost);
    else ports.mountPartyStep(step, recordId, formatCalendarDate);
  }
}

export function mountRecordNote<R extends DirectoryDetailRecord>(
  workspace: RecordPanelContext<R>,
  restoreNote: ((form: HTMLFormElement) => void) | null,
  record: R,
  ports: ActivityPorts & Pick<RecordPanelPorts<R>, "privateSession" | "createSharedNote" | "reportDirectoryFailure">,
) {
  const { dom, view } = workspace;
  const form = dom.panelBody.querySelector<HTMLFormElement>("form.activity-note");
  if (form && restoreNote) restoreNote(form);
  else if (form) {
    form.hidden = true;
    void ports
      .privateSession()
      ?.verify()
      .then(({ actor }) => {
        if (!form.isConnected) return;
        if (workspace.vendorSharedNote?.id !== record.id || workspace.vendorSharedNote.actor !== actor.slug) {
          workspace.vendorSharedNote = {
            id: record.id,
            actor: actor.slug,
            ...ports.createSharedNote(
              { kind: "vendor", id: record.id },
              actor.slug,
              () => {
                if (view.recordId === record.id) void loadActivity(workspace, record.id, record, ports);
              },
              { callPartyId: record.party_id ?? record.id },
            ),
          };
        }
        workspace.vendorSharedNote.mount(form);
        form.hidden = false;
      })
      .catch((error: unknown) => {
        if (form.isConnected) ports.reportDirectoryFailure("open shared vendor note", error);
      });
  }
}

export function fitClientNote(workspace: RecordPanelContext) {
  const { dom } = workspace;
  const note = dom.panelBody.querySelector(".client-note > p");
  if (note) {
    const more = present(note.nextElementSibling, "notes disclosure");
    if (more instanceof workspace.window.HTMLDetailsElement)
      more.hidden = !more.open && note.scrollHeight <= note.clientHeight;
  }
}

export function paintRecordBody<R extends DirectoryDetailRecord>(
  workspace: RecordPanelContext<R>,
  dataset: DirectoryDataset,
  payload: LoaderRecordPayload<R>,
  sections: ReturnType<typeof recordSectionCards>,
  referenceDetails: ReturnType<typeof recordReference>,
  ports: RecordPanelPorts<R>,
) {
  const { dom } = workspace;
  // docs/screens/vendors.md orders the card: Relationships follows Conversations.
  const stepHost = dom.panelBody.querySelector<HTMLElement>("[data-party-step]");
  // Keep a mounted note form across async panel redraws (party editor, vendor role).
  const restoreNote =
    dom.panelBody.dataset.recordId === payload.record.id && workspace.vendorSharedNote?.id === payload.record.id
      ? workspace.vendorSharedNote.preserve(dom.panelBody)
      : null;
  dom.panelBody.replaceChildren(
    recordBodyHtml(workspace, dataset, payload, sections, referenceDetails, {
      partySavesOn: ports.partySavesOn,
      vendorOutreachOn: ports.vendorOutreachOn,
      readOnly: isReadOnly(ports),
      clientNote: (record) => clientNote(workspace, record),
      directoryReloadButton: (area, label, className) => directoryReloadButton(workspace, area, label, className),
    }),
  );
  dom.panelBody.dataset.recordId = payload.record.id;
  dom.panelBody.querySelector("#cardSectionSlot")?.replaceWith(ports.cardSectionHost(dataset, payload.record));
  ports.restorePanelState();
  placeRecordStep(workspace, stepHost, payload.record.id, ports);
  mountRecordNote(workspace, restoreNote, payload.record, ports);
  fitClientNote(workspace);
}

export function renderRecordPanel<R extends DirectoryDetailRecord>(
  workspace: RecordPanelContext<R>,
  ports: RecordPanelPorts<R>,
) {
  const { document, dom, view } = workspace;
  if (!dom.panel) return;
  const { record } = view;
  if (!view.signedOut) ports.capturePanelState();
  if (!view.recordId) {
    ports.clearPrefetchedDeals();
    disposeSinceLastVisit(workspace);
    ports.clearCardSection();
    closePanelMenu(workspace);
    ports.applyPanelModality();
    return;
  }
  const dataset = ports.presentDataset();
  ports.applyPanelModality();
  const chrome = { presentQuery: ports.presentQuery, readOnly: isReadOnly(ports) };
  paintPaneChrome(workspace, record.status === "ready" && !view.signedOut ? record.payload?.record : null, chrome);
  // A redraw keeps focus on the record action that had it, such as Edit after a save.
  const actions = () => [...(dom.panelActions?.querySelectorAll<Element>("button") ?? [])];
  const active = document.activeElement;
  const action = active ? actions().indexOf(active) : -1;
  const relationshipFocused = dom.panelRelationship.contains(document.activeElement);
  paintPanelHead(workspace);
  // A known sign-out empties the panel before anything else can render from it.
  if (view.signedOut) {
    paintPanelSignedOut(workspace, {
      disposeSinceLastVisit: () => disposeSinceLastVisit(workspace),
      currentHref: ports.currentHref,
    });
    return;
  }
  if (record.status === "loading") {
    paintPanelLoading(workspace, { disposeSinceLastVisit: () => disposeSinceLastVisit(workspace) });
    return;
  }
  if (record.status !== "ready" || !record.payload) {
    paintPanelUnavailable(workspace, record.code, {
      disposeSinceLastVisit: () => disposeSinceLastVisit(workspace),
      directoryReloadButton: (area, label, className) => directoryReloadButton(workspace, area, label, className),
    });
    return;
  }
  const payload = record.payload;
  const vendor = dataset === "vendors";
  const relationship = paintRecordHead(workspace, payload.record, vendor, {
    paintPanelHead: (meta, headActions, rel) => paintPanelHead(workspace, meta, headActions, rel),
    recordActionsHtml: () => recordActionsHtml(workspace),
    relationshipControlHtml: (rel) => relationshipControlHtml(workspace, rel),
  });
  if (action >= 0) ports.focusWithoutScrolling(actions()[action]);
  if (relationshipFocused) {
    ports.focusWithoutScrolling(
      dom.panelRelationship.querySelector(".rel-button:not([disabled]), [data-retry='relationship']") ??
        dom.panelRelationship,
    );
  }
  paintRecordTitle(workspace, payload.record, vendor, relationship);
  const referenceDetails = recordReference(workspace, payload.record, vendor);
  const sections = recordSectionCards(workspace, dataset, payload.record, vendor);
  if (dom.panelBody) paintRecordBody(workspace, dataset, payload, sections, referenceDetails, ports);
  paintPaneChrome(workspace, payload.record, chrome);
  syncSinceLastVisit(workspace, view.recordId, ports);
}

export function openNoteForm(workspace: RecordPanelContext, kind: string) {
  const { dom } = workspace;
  const form = dom.panelBody.querySelector<HTMLFormElement>("form.activity-note");
  const field = form?.elements.namedItem("text");
  if (!form || !(field instanceof workspace.window.HTMLElement) || form.hidden) return;
  present(workspace.vendorSharedNote, "shared vendor note").open(form, kind);
  form.scrollIntoView({ block: "nearest" });
  field.focus();
}

/** Arriving activity replaces only its own section, so the note a partner is reading or clicking stays put. */
export function paintActivity(
  workspace: RecordPanelContext,
  id: string,
  ports: Pick<RecordPanelPorts, "capturePanelState" | "restorePanelState">,
) {
  const { dom, fragment } = workspace;
  const section = dom.panelBody?.querySelector("#recordActivity");
  if (!section) return;
  ports.capturePanelState();
  section.replaceWith(
    fragment(
      activityHtml(workspace, id, {
        directoryReloadButton: (area, label, className) => directoryReloadButton(workspace, area, label, className),
      }),
    ),
  );
  ports.restorePanelState();
}

/**
 * One activity read per opened record. The answer paints only while the same
 * record is still open and no newer read has started.
 */
export async function loadActivity<R extends DirectoryDetailRecord>(
  workspace: RecordPanelContext<R>,
  id: string,
  record: R,
  ports: ActivityPorts,
) {
  const { document, dom, view } = workspace;
  const sequence = ++view.activity.sequence;
  view.activity.id = id;
  view.activity.result = null;
  const dataset = view.dataset;
  const request = activityRequest(record, dataset ?? undefined);
  const docTicket = request ? pageDocContext?.begin("businessActivity", [{ dataset: view.dataset, id }]) : null;
  const settle = (result: ActivityStateResult) => {
    if (view.activity.sequence !== sequence || view.recordId !== id) return;
    const activityHadFocus = document.activeElement === dom.panelBody?.querySelector("#recordActivity");
    view.activity.result = result;
    if (result.state === "ready" || result.state === "empty")
      pageDocContext?.finish(docTicket, {
        record,
        activities: result.rows.map(({ what, when }) => ({ what, when })),
      });
    else if (docTicket) pageDocContext?.fail(docTicket);
    paintActivity(workspace, id, ports);
    if (activityHadFocus)
      ports.focusWithoutScrolling(
        dom.panelBody?.querySelector("[data-retry='activity']") || dom.panelBody?.querySelector("#recordActivity"),
      );
  };
  if (!request) return settle({ state: "no_ref" });
  try {
    const client = await ports.dealroomClient();
    settle(activityState(record, await client.findAndCatchUp(request), dataset ?? undefined));
  } catch {
    settle({ state: "unavailable" });
  }
}
