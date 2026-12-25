import type * as Activity from "../deal-activity.ts";
import type { emailConversation } from "../deal-suggestion-email.ts";
import { type Child, dom, revealHorizontalChild } from "../dom.ts";
import { linkedRecordNodes } from "../record-links.ts";
import type { filedSendOutcome } from "../send-outcome.ts";
import { readWithDeadline } from "./current-read.ts";
import type { SuggestionRow } from "./deal-suggestions.ts";
import { isEngineDealDetail } from "./local-deals-model.ts";

type ActivityDetail = {
  deal: { id: string };
  next_deal_saves?: boolean | undefined;
  record_links?: unknown;
  email_follow_ups?: readonly SuggestionRow[] | undefined;
};
type ActivityThread = ReturnType<typeof emailConversation>;
type ActivityRead = (path: string, init: { signal: AbortSignal }) => Promise<Response>;
type ActivityHandle = { dispose(): void };

type DealActivityPanePorts<Detail extends ActivityDetail> = {
  document: Document;
  getPanelBody: () => HTMLElement;
  getActivityDialog: () => HTMLElement;
  getPanelDetail: () => Detail | null;
  getPanelDeal: () => string | null;
  getNoteDraft: (dealId: string) => string;
  canNote: () => boolean;
  isReadOnly: () => boolean;
  planTours: () => boolean;
  escapeSelector: (value: string) => string;
  activityPorts: Activity.ActivityPorts;
  foldEmailBody: (body: string, sender: string | null) => { text: string };
  renderDealActivity: (
    document: Document,
    detail: Detail,
    options: Parameters<typeof Activity.renderDealActivity>[2],
  ) => { element: HTMLElement; filter: string; open: string | null };
  showActivityFilter: typeof Activity.showActivityFilter;
  openActivityFind: typeof Activity.openActivityFind;
  suggestionHtml: (row: SuggestionRow, today: string, canDecide: boolean | undefined) => Child;
  emailConversation: typeof emailConversation;
  filedSendOutcome: typeof filedSendOutcome;
  fetchRead: ActivityRead;
  sessionFetch: ActivityRead;
  mountDealSharedNote: (detail: Detail) => void;
  mountActivityAttribution: (pane: HTMLElement) => ActivityHandle;
  mountActivityEmailQuote: typeof Activity.mountActivityEmailQuote;
};

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

function requiredClosest<T extends Element = HTMLElement>(node: Element, selector: string): T {
  const ancestor = node.closest<T>(selector);
  if (!ancestor) throw new TypeError(`Missing ${selector}`);
  return ancestor;
}

// How far to scroll so a box clears both edges with a little room.
export function clearance({ top, bottom }: { top: number; bottom: number }, floor: number, ceiling: number) {
  if (top < floor + 8) return top - floor - 8;
  if (bottom > ceiling - 8) return bottom - ceiling + 8;
  return 0;
}

export function createDealActivityPane<Detail extends ActivityDetail>(ports: DealActivityPanePorts<Detail>) {
  const { document } = ports;
  const { el, fragment } = dom(document);
  // Null marks a conversation read in progress. A failed read can be retried.
  const activityThreads = new Map<string, ActivityThread | "failed" | null>();
  let activityFilter = "all";
  let activityOpen: string | null = null,
    activityFullEmails = false,
    activityAttributionPane: ActivityHandle | null = null,
    activityQuotePane: ActivityHandle | null = null,
    activityChipScroll = 0;
  let closeActivityFind: ReturnType<typeof Activity.openActivityFind> | undefined;

  function activityPanel(detail: Detail, planTours: boolean) {
    const view = ports.renderDealActivity(document, detail, {
      planTours,
      now: new Date(),
      fold: ports.foldEmailBody,
      filter: activityFilter,
      note: ports.getNoteDraft(detail.deal.id),
      canNote: ports.canNote(),
      readOnly: ports.isReadOnly(),
      link: (text) => linkedRecordNodes(document, text, detail.record_links),
      open: activityOpen,
      emailNodes: (id) => activityEmailHtml(detail, id),
      ports: ports.activityPorts,
    });
    activityFilter = view.filter;
    activityOpen = view.open;
    return view.element;
  }

  function showActivityFind() {
    const deal = ports.getPanelDeal();
    if (!ports.getPanelDetail() || !deal || closeActivityFind) return;
    const scroller = requiredChild(ports.getActivityDialog(), ".dialog-body");
    const top = scroller.scrollTop;
    const list = () => document.getElementById("workspace-activity")?.querySelector(".activity-list");
    const listTop = list()?.scrollTop ?? 0;
    closeActivityFind = ports.openActivityFind({
      deal,
      ports: ports.activityPorts,
      read: async (path, signal) => {
        const response = await ports.fetchRead(path, { signal });
        if (!response.ok) throw new Error("Activity unavailable");
        return response.json();
      },
      onClose: (restore) => {
        closeActivityFind = undefined;
        if (!restore) return;
        if (document.activeElement === document.body)
          document
            .getElementById("workspace-activity")
            ?.querySelector<HTMLElement>("[data-activity-find]")
            ?.focus({ preventScroll: true });
        scroller.scrollTop = top;
        const activityList = list();
        if (activityList) activityList.scrollTop = listTop;
      },
    });
  }
  const threadKey = (detail: Detail, id: string) => `${detail.deal.id}:${id}`;
  function activityEmailHtml(detail: Detail, id: string) {
    const today = ports.activityPorts.businessDay(new Date());
    // An opened email is already filed to this deal, so filing it again is never offered.
    const suggestions = (detail.email_follow_ups ?? [])
      .filter((row) => row.email?.activity_id === id && row.kind !== "file_to_deal")
      .map((row) => ports.suggestionHtml(row, today, detail.next_deal_saves));
    return [
      suggestions.length ? el("ul", { class: "deal-suggestions activity-suggestions" }, suggestions) : null,
      el("div", { "data-activity-thread": id }, activityThreadHtml(activityThreads.get(threadKey(detail, id)))),
    ];
  }
  function activityThreadHtml(thread: ActivityThread | "failed" | null | undefined) {
    if (thread === undefined || thread === null) return el("p", { role: "status" }, "Loading the conversation…");
    if (thread === "failed") {
      const button = el("button", { class: "btn", type: "button" }, "Retry");
      button.dataset.activityRetry = "";
      return [el("p", { role: "status" }, "The conversation couldn't be loaded."), button];
    }
    if (!thread.length) return el("p", null, "This email's text isn't in your mailbox.");
    const earlier = thread.some((message) => message.earlier.length);
    return [
      thread.map((message) => {
        const mark = ports.filedSendOutcome(document, message.sendOutcome, message.id);
        return el(
          "article",
          { class: "activity-message" },
          el(
            "p",
            { class: "deal-suggestion-from" },
            "From ",
            message.sender,
            " · ",
            el("time", { datetime: message.occurredAt }, message.sent),
            mark ? [" ", mark] : null,
          ),
          el(
            "div",
            { class: "activity-message-body", "data-email-quote-source": message.id },
            message.paragraphs.map((text) => el("p", null, text)),
          ),
          message.earlier.length
            ? el(
                "div",
                {
                  class: "activity-earlier",
                  "data-email-quote-source": message.id,
                  "data-email-quote-part": "folded",
                  ...(activityFullEmails ? null : { hidden: "" }),
                },
                message.earlier.map((text) => el("p", null, text)),
              )
            : "",
        );
      }),
      earlier
        ? el(
            "button",
            { class: "btn btn-quiet", type: "button", "data-activity-full": "", "aria-expanded": activityFullEmails },
            activityFullEmails ? "Hide the full emails" : "Show the full emails",
          )
        : "",
    ];
  }
  function mountActivityQuotes(
    pane: HTMLElement | null | undefined,
    detail: Detail,
    emailId: string,
    thread: ActivityThread | "failed" | null | undefined,
  ) {
    activityQuotePane?.dispose();
    activityQuotePane = null;
    if (!pane || !Array.isArray(thread) || !thread.length) return;
    const subject = pane.querySelector("#activityPaneTitle")?.textContent?.trim() || null;
    activityQuotePane = ports.mountActivityEmailQuote(pane, {
      dealId: detail.deal.id,
      emailId,
      subject,
      messages: thread,
    });
  }
  async function loadActivityThread(detail: Detail) {
    const pane = ports.getPanelBody().querySelector<HTMLElement>(".activity-pane");
    const id = pane?.querySelector<HTMLElement>("[data-activity-thread]")?.dataset.activityThread;
    const key = id && threadKey(detail, id);
    if (!key) return;
    if (activityThreads.has(key) && activityThreads.get(key) !== "failed") {
      mountActivityQuotes(pane, detail, id, activityThreads.get(key));
      return;
    }
    activityThreads.set(key, null);
    const path = `/api/engine/deals/${encodeURIComponent(detail.deal.id)}/emails/${encodeURIComponent(id)}`;
    const thread = await readWithDeadline(async (signal) => {
      const response = await ports.sessionFetch(path, { signal });
      if (!response.ok) throw Error("Email unavailable");
      return ports.emailConversation(await response.json());
    }).catch((): "failed" => "failed");
    activityThreads.set(key, thread);
    const activePane = ports.getPanelBody().querySelector<HTMLElement>(".activity-pane");
    const slot = activePane?.querySelector(`[data-activity-thread="${ports.escapeSelector(id)}"]`);
    if (slot && ports.getPanelDetail()?.deal.id === detail.deal.id) {
      slot.replaceChildren(fragment(activityThreadHtml(thread)));
      mountActivityQuotes(activePane, detail, id, thread);
    }
  }
  function disposeActivityPane() {
    activityAttributionPane?.dispose();
    activityAttributionPane = null;
    activityQuotePane?.dispose();
    activityQuotePane = null;
  }
  function mountActivityPane(detail: Detail) {
    ports.mountDealSharedNote(detail);
    disposeActivityPane();
    const pane = ports.getPanelBody().querySelector<HTMLElement>(".activity-pane");
    if (!pane || !isEngineDealDetail(detail)) return;
    if (pane.querySelector("[data-attribution-id]")) activityAttributionPane = ports.mountActivityAttribution(pane);
    void loadActivityThread(detail);
  }
  function showActivityItem(key: string | null) {
    const current = ports.getPanelBody().querySelector('[data-detail-read="activity"]');
    const detail = ports.getPanelDetail();
    if (!current || !detail) return;
    const scroll = current.querySelector(".activity-list")?.scrollTop ?? 0;
    // A phone hides the filters while an item is open, so their slide is kept from the last time they showed.
    const chips = current.querySelector(".chip-bar");
    if (chips?.checkVisibility()) activityChipScroll = chips.scrollLeft;
    if (key !== activityOpen) activityFullEmails = false;
    activityOpen = key;
    disposeActivityPane();
    const template = document.createElement("div");
    template.replaceChildren(fragment(activityPanel(detail, ports.planTours())));
    const fresh = requiredChild(template, ":scope > *");
    current.replaceWith(fresh);
    requiredChild(fresh, ".activity-list").scrollTop = scroll;
    showChosenFilter(fresh.querySelector<HTMLElement>(".chip-bar"));
    mountActivityPane(detail);
    const target = key
      ? document.getElementById("activityPaneTitle")
      : fresh.querySelector<HTMLElement>(
          `[data-activity-open="${ports.escapeSelector(current.querySelector<HTMLElement>(".activity-open[aria-current]")?.dataset.activityOpen ?? "")}"]`,
        );
    target?.focus({ preventScroll: true });
    if (key) revealOpenedItem(target);
    else if (target) revealRow(target);
  }
  function showChosenFilter(chips: HTMLElement | null) {
    if (!chips?.checkVisibility()) return;
    chips.scrollLeft = activityChipScroll;
    revealHorizontalChild(chips, chips.querySelector('.chip[aria-pressed="true"]'));
  }
  function revealOpenedItem(target: Element | null) {
    if (!target) return;
    const body = requiredChild(ports.getActivityDialog(), ".dialog-body");
    body.scrollTop += clearance(
      target.getBoundingClientRect(),
      body.getBoundingClientRect().top,
      body.getBoundingClientRect().bottom,
    );
  }

  function revealRow(row: Element) {
    const list = requiredClosest(row, ".activity-list");
    const scroller =
      list.scrollHeight > list.clientHeight ? list : requiredChild(ports.getActivityDialog(), ".dialog-body");
    const frame = scroller.getBoundingClientRect();
    const heading =
      scroller === list
        ? (row.closest("section")?.querySelector(":scope > h3")?.getBoundingClientRect().height ?? 0)
        : 0;
    scroller.scrollTop += clearance(row.getBoundingClientRect(), frame.top + heading, frame.bottom);
  }

  function toggleFullEmails(detail: Detail) {
    activityFullEmails = !activityFullEmails;
    const slot = requiredChild(ports.getPanelBody(), "[data-activity-thread]");
    slot.replaceChildren(
      fragment(activityThreadHtml(activityThreads.get(threadKey(detail, String(slot.dataset.activityThread))))),
    );
    slot.querySelector<HTMLElement>("[data-activity-full]")?.focus();
  }

  return {
    activityPanel,
    chooseFilter(root: ParentNode, filter: string) {
      activityFilter = ports.showActivityFilter(root, filter);
    },
    closeFind() {
      closeActivityFind?.();
    },
    disposeActivityPane,
    focusOpenItem() {
      if (activityOpen) document.getElementById("activityPaneTitle")?.focus();
    },
    hasOpenItem: () => Boolean(activityOpen),
    loadActivityThread,
    mountActivityPane,
    reset(key: string | null) {
      activityFilter = "all";
      activityOpen = key;
      activityFullEmails = false;
      activityChipScroll = 0;
    },
    showActivityFind,
    showActivityItem,
    toggleFullEmails,
  };
}
