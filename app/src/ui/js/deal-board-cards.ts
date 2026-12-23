import type { CardPill } from "../card-due.ts";
import { cardDueLabel, cardPill } from "../card-due.ts";
import type { DealListColumn, DealListGroup } from "../deals-board-controls.tsx";
import { type Child, dom } from "../dom.ts";
import { icon } from "../primitives/index.ts";
import type { Status } from "../primitives/tag.ts";
import { ACTOR_LABEL } from "./client.ts";
import { clientPortalLink } from "./client-portal-link.ts";
import { type CommandState, pendingCommand } from "./command-feedback.ts";
import {
  automaticMoveNode,
  automaticPhaseReceipt,
  dealDueDate,
  type ItemDeal,
  overdueFlagNode,
  phaseReceiptNodes,
  stepText,
} from "./deal-items.ts";
import { attentionReason, type DealReviewRow, isClosedDeal, overdueLabel, overdueSince } from "./deal-review-model.ts";
import { calendarDay, dateCaption } from "./deal-timeline.ts";
import { dealVendorNodes } from "./deal-vendors.ts";
import { cellKey } from "./field-write-reconciliation.ts";
import { type DealActionRow, ordinaryOpenSteps, PARKING_REASONS, urgencyOrder } from "./local-deals-model.ts";
import { domElements } from "./navigation.ts";
import { columnLabel, dealName, noteText } from "./pipeline-model.ts";
import { formatCalendarDate } from "./visual-system.ts";
import { type WorkCardNodeElement, workCardNode } from "./work-card.ts";

export type BoardCardDeal = ItemDeal &
  DealReviewRow & {
    id: string;
    name: string;
    phase?: string | null | undefined;
    card_attention?: Parameters<typeof cardPill>[0];
    phase_at?: string | null | undefined;
    parking_reason?: string | null | undefined;
    parking_note?: string | null | undefined;
    parked_at?: string | null | undefined;
    parked_by?: string | null | undefined;
    parked_automatically?: boolean | undefined;
    market?: string | null | undefined;
    market_id?: string | null | undefined;
    client_id?: string | null | undefined;
    client_portal_url?: string | null | undefined;
    next_critical_date?: { due_on?: string | null; label?: string | null } | null | undefined;
    last_touch?: string | null | undefined;
    open_actions?: readonly DealActionRow[] | null | undefined;
    vendors?: Parameters<typeof dealVendorNodes>[1];
    client_name?: string | null | undefined;
  };

type BoardPill = { label: string; reason: string; status: Status | null; icon?: CardPill["icon"] };
type ListNextStep = { text: string; day: string | null };
export type DealGroup<Deal extends BoardCardDeal> = { slug: string; label: string; deals: Deal[] };
type GroupedDeals<Deal extends BoardCardDeal> = {
  columns: DealGroup<Deal>[];
  unplaced: Deal[];
  parked: Deal[];
};
type Attributes = Parameters<ReturnType<typeof dom>["el"]>[1];

type DealBoardCardsState = {
  readonly boardFromEngine: boolean;
  readonly nextDealSaves: boolean;
  readonly attention: boolean;
  readonly paneOn: boolean;
  readonly selected: string | null;
  readonly lifted: string | null;
  readonly fieldWrites: CommandState;
  readonly closedOpen: boolean;
  readonly list: {
    readonly groupBy: DealListGroup;
    readonly folds: ReadonlySet<string>;
    readonly columns: ReadonlySet<DealListColumn>;
    readonly parkedOpen: boolean;
  };
};

type DealBoardCardsPorts = {
  readonly document: Document;
  readonly state: DealBoardCardsState;
  readonly closedLaneCount: () => number;
  readonly businessDay: (now?: Date | number) => string;
  readonly todayIso: () => string;
};

const listColumns: Readonly<Record<DealListColumn, string>> = {
  critical: "Next critical date",
  "step-date": "Next step date",
  market: "Market",
  activity: "Last activity",
};

export const isListColumn = (value: unknown): value is DealListColumn =>
  typeof value === "string" && Object.hasOwn(listColumns, value);

const listColumnEntries = () =>
  Object.entries(listColumns).filter((entry): entry is [DealListColumn, string] => isListColumn(entry[0]));

const actorName = (slug: string | null | undefined) => (slug && ACTOR_LABEL[slug]) || slug || "Unassigned";
const dealTitle = (deal: Pick<BoardCardDeal, "name">) => dealName(deal.name);
const dateWords = (value: string | null | undefined) =>
  value ? formatCalendarDate(value) || value : "no date recorded";

export function parkingNoteText(deal: Pick<BoardCardDeal, "parking_note">) {
  return deal.parking_note === "unverified import — 2026-10-01 records audit; revive if active"
    ? "Unconfirmed import · Oct 1"
    : deal.parking_note;
}

export function dealOwnerFirstSteps(
  deal: Pick<BoardCardDeal, "owner">,
  actions: readonly DealActionRow[] | null | undefined,
) {
  const steps = ordinaryOpenSteps(actions);
  const ownerStep = steps.find((step) => step.owner === deal.owner);
  return ownerStep ? [ownerStep, ...steps.filter((step) => step !== ownerStep)] : steps;
}

export function boardPill(
  deal: Pick<
    BoardCardDeal,
    | "operating_state"
    | "parking_reason"
    | "card_attention"
    | "attention"
    | "phase"
    | "outcome"
    | "closed_on"
    | "invoiced_on"
  >,
): BoardPill | null {
  if (deal.operating_state === "parked") {
    return {
      label:
        deal.parking_reason === "other"
          ? "Parked"
          : (deal.parking_reason && PARKING_REASONS.get(deal.parking_reason)) || "Parked",
      reason: "",
      status: null,
    };
  }
  if (deal.card_attention != null) return cardPill(deal.card_attention);
  return (deal.operating_state || "active") === "active" && !isClosedDeal(deal) && attentionReason(deal) === "Late step"
    ? cardPill({ label: "Late step", reason: "A next step is overdue." })
    : null;
}

export const closedDate = (deal: Pick<BoardCardDeal, "closed_on" | "invoiced_on" | "phase_at">) =>
  deal.closed_on || deal.invoiced_on || deal.phase_at || "";

export function createDealBoardCards<Deal extends BoardCardDeal>(ports: DealBoardCardsPorts) {
  const { document, state } = ports;
  const { el, fragment } = dom(document);
  const { el: sharedEl } = domElements(document);
  const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "nodeType" in value;
  const toChild = (value: unknown): Child => {
    if (Array.isArray(value)) return value.map(toChild);
    if (isNode(value) || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
      return value;
    return null;
  };
  const workCardEl: WorkCardNodeElement<HTMLElement> = (tag, attributes, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value != null) node.setAttribute(name, String(value));
    }
    node.append(fragment(children.map(toChild)));
    node.normalize();
    return node;
  };

  function parkingAttributionHtml(deal: Deal) {
    if (deal.parked_automatically === true) return el("p", null, "Parked automatically");
    const parker = deal.parked_by && Object.hasOwn(ACTOR_LABEL, deal.parked_by) ? actorName(deal.parked_by) : "";
    return parker ? el("p", null, "Parked by ", parker) : "";
  }

  function parkingDetailsHtml(deal: Deal) {
    const note = parkingNoteText(deal);
    const reason = deal.parking_reason && PARKING_REASONS.get(deal.parking_reason);
    const timestamp = deal.parked_at ? new Date(deal.parked_at) : null;
    const day = timestamp && Number.isFinite(timestamp.getTime()) ? ports.businessDay(timestamp) : null;
    return [
      reason ? el("p", null, reason) : el("p", null, "Parked"),
      note ? el("p", { class: "note-original" }, note) : "",
      day ? el("p", null, "Parked on ", el("time", { datetime: day }, dateWords(day))) : "",
      parkingAttributionHtml(deal),
    ];
  }

  function parkFormHtml(nextDealSaves: boolean, { trigger = true } = {}) {
    const fields = nextDealSaves
      ? [
          el(
            "label",
            null,
            "Park reason",
            el(
              "select",
              { name: "reason", required: "" },
              el("option", { value: "" }, "Choose a reason"),
              Array.from(PARKING_REASONS, ([value, label]) => el("option", { value: value }, label)),
            ),
          ),
          el("label", null, "Parking note (optional)", el("textarea", { name: "note", maxlength: "500" })),
        ]
      : el("label", null, "Park reason", el("input", { name: "reason", maxlength: "500", required: "" }));
    return el(
      "div",
      { class: "park-options" },
      trigger
        ? el(
            "button",
            {
              class: "btn park-control",
              type: "button",
              "data-open-park": "",
              "aria-haspopup": "dialog",
              "aria-controls": "detailParkDialog",
            },
            "Park deal",
          )
        : "",
      el(
        "dialog",
        { id: "detailParkDialog", class: "dialog deal-park-dialog", "aria-labelledby": "detailParkTitle" },
        el(
          "form",
          { id: "detailParkForm" },
          el("header", null, el("h2", { id: "detailParkTitle" }, "Park deal")),
          el("div", { class: "dialog-body" }, fields),
          el(
            "footer",
            null,
            el("button", { class: "btn", type: "button", "data-close-park": "" }, "Cancel"),
            el("button", { class: "btn btn-primary", type: "submit" }, "Park"),
          ),
        ),
      ),
    );
  }

  function listNextStep(deal: Deal): ListNextStep {
    const [step] = state.boardFromEngine ? dealOwnerFirstSteps(deal, deal.open_actions) : [];
    const text = state.boardFromEngine ? (step ? stepText(step) : "") : noteText(deal.next_step).trim();
    return {
      text,
      day: calendarDay(state.boardFromEngine ? step?.due_on : text ? deal.next_date : null),
    };
  }

  function listNextStepHtml(deal: Deal, { text, day }: ListNextStep) {
    const today = ports.businessDay();
    const due = day ? cardDueLabel(day, today) : null;
    const label = due
      ? el("time", { datetime: day, "data-tone": due.tone }, due.text)
      : text
        ? el("span", null, "No due date")
        : "";
    const legacyToday = state.boardFromEngine ? null : ports.todayIso();
    const overdue = legacyToday && overdueLabel(overdueSince(deal, legacyToday), legacyToday);
    const late = state.boardFromEngine && due?.tone === "late" && dealDueDate(day, today)?.late;
    const age = overdue
      ? overdueFlagNode(sharedEl, deal.id, dealTitle(deal), overdue)
      : late
        ? [el("span", null, " · "), el("span", null, late)]
        : "";
    const caption = label ? el("span", { class: "deal-row-due", "data-tone": due?.tone || "" }, label, age) : age;
    const missing = "No next step";
    return el(
      "div",
      { class: "deal-row-next" },
      el("p", { class: "next-line deal-list-next-step", ...(text ? { title: text } : null) }, text || missing),
      state.list.columns.has("step-date") ? "" : caption,
      state.attention && attentionReason(deal)
        ? el("p", { class: "deal-attention-reason" }, attentionReason(deal))
        : "",
    );
  }

  function dealAttentionHtml(deal: Deal) {
    const reason = attentionReason(deal);
    if (!reason) return "";
    return el("span", { class: "deal-attention-label", title: reason }, "Needs attention");
  }

  function ownerMarkHtml(name: string) {
    const unassigned = name === "Unassigned";
    return el(
      "span",
      { class: "owner", title: `Owner: ${name}`, ...(unassigned ? { "data-unassigned": "true" } : null) },
      unassigned
        ? [
            el("span", { class: "owner-short", "aria-hidden": "true" }, "?"),
            el("span", { class: "owner-word", "aria-hidden": "true" }, "Unassigned"),
          ]
        : el("span", { "aria-hidden": "true" }, name.slice(0, 1)),
      el("span", { class: "sr-only" }, "Owner: ", name),
    );
  }

  function ownerAvatar(slug: string | null | undefined) {
    const name = actorName(slug);
    const tone = slug === "joe" ? "1" : slug === "dell" ? "2" : null;
    return el(
      "span",
      { class: "v2-avatar owner", title: `Owner: ${name}`, "data-owner-tone": tone },
      el("span", { "aria-hidden": "true" }, name === "Unassigned" ? "?" : name.slice(0, 1)),
      el("span", { class: "sr-only" }, "Owner: ", name),
    );
  }

  function pillNode(pill: BoardPill) {
    return el(
      "span",
      {
        class: "v2-tag deal-board-badge",
        ...(pill.status ? { "data-status": pill.status } : null),
        ...(pill.reason ? { title: pill.reason } : null),
      },
      pill.icon ? icon(pill.icon, 16, document) : null,
      pill.label,
    );
  }

  // A board card is the deal's name, its owner and at most one pill (owner ruling, 2026-12-08).
  function boardCard(deal: Deal, { attributes, pill }: { attributes: Attributes; pill: BoardPill | null }) {
    const selected = state.paneOn && state.selected === deal.id;
    return el(
      "article",
      {
        class: `kanban-card deal-card v2-card${selected ? " is-selected" : ""}`,
        "data-id": deal.id,
        "data-shortcut-card": "",
        ...(selected ? { "aria-current": "true" } : null),
        ...attributes,
      },
      el(
        "h4",
        { class: "deal-card-heading" },
        el(
          "button",
          {
            class: "card-open",
            type: "button",
            title: dealTitle(deal),
            "data-open": deal.id,
            "data-shortcut-open": "",
          },
          el("span", { class: "v2-card-title" }, dealTitle(deal)),
        ),
      ),
      el("div", { class: "v2-card-meta" }, ownerAvatar(deal.owner), pill ? pillNode(pill) : ""),
    );
  }

  function cardHtml(deal: Deal) {
    const parked = deal.operating_state === "parked";
    const pending = pendingCommand(state.fieldWrites, cellKey(deal.id, "phase"));
    const moveAttrs = parked
      ? { tabindex: -1 }
      : {
          draggable: "true",
          tabindex: 0,
          "data-phase": deal.phase,
          "data-pending": pending ? "true" : null,
          "data-lifted": state.lifted === deal.id ? "true" : null,
        };
    return boardCard(deal, {
      pill: boardPill(deal),
      attributes: {
        ...moveAttrs,
        "aria-label": `${dealTitle(deal)}, ${parked ? "Parked" : columnLabel(deal.phase)}`,
      },
    });
  }

  function closedCardHtml(deal: Deal, variant: "row" | "tile") {
    const row = variant === "row";
    const label = deal.invoiced_on || deal.phase?.toLowerCase() === "invoiced" ? "Invoiced" : "Closed";
    const day = calendarDay(deal.invoiced_on || closedDate(deal));
    if (!row) {
      return boardCard(deal, {
        pill: { label: day ? `${label} ${dateCaption(day)}` : label, reason: "", status: null },
        attributes: { tabindex: -1, "data-shortcut-card": null, "aria-label": `${dealTitle(deal)}, ${label}` },
      });
    }
    const date = day ? [" · ", el("time", { datetime: day }, dateCaption(day))] : "";
    return workCardNode(workCardEl, {
      variant,
      className: "kanban-card closed-card deal-row",
      heading: "h4",
      attributes: { "data-id": deal.id, "data-shortcut-card": "", tabindex: 0 },
      title: el(
        "button",
        { class: "card-open", type: "button", "data-open": deal.id, "data-shortcut-open": "" },
        dealTitle(deal),
      ),
      meta: [el("span", { class: "deal-board-badge" }, label, date), ownerMarkHtml(actorName(deal.owner))],
    });
  }

  function parkingSummaryHtml(deal: Deal) {
    return state.nextDealSaves
      ? parkingDetailsHtml(deal)
      : [
          el(
            "p",
            { class: "next-line" },
            parkingNoteText(deal) || deal.parking_reason?.replaceAll("_", " ") || "Parked",
          ),
          state.boardFromEngine ? parkingAttributionHtml(deal) : "",
        ];
  }

  function dealListFactsHtml(deal: Deal, stepDate: string | null) {
    if (!state.list.columns.size) return "";
    const facts: Record<DealListColumn, string | null | undefined> = {
      critical: formatCalendarDate(deal.next_critical_date?.due_on),
      "step-date": formatCalendarDate(stepDate),
      market: deal.market,
      activity: formatCalendarDate(deal.last_touch),
    };
    return el(
      "div",
      { class: "deal-list-facts" },
      listColumnEntries()
        .filter(([key]) => state.list.columns.has(key))
        .map(([key, label]) => {
          const value = facts[key] || "Not recorded";
          return el(
            "div",
            { class: "deal-list-fact", title: value },
            el("span", { class: "deal-list-fact-label" }, label, ": "),
            el("span", null, value),
          );
        }),
    );
  }

  function rowHtml(deal: Deal) {
    const parked = deal.operating_state === "parked";
    const attention = attentionReason(deal);
    const parking = parked
      ? el(
          "div",
          { class: "deal-row-parking" },
          el("span", { class: "deal-stage" }, columnLabel(deal.phase)),
          parkingSummaryHtml(deal),
        )
      : "";
    const website = parked && state.nextDealSaves ? clientPortalLink(sharedEl, deal.client_portal_url, deal.id) : "";
    const revive = parked
      ? el("button", { class: "btn btn-quiet", type: "button", "data-revive": deal.id }, "Revive")
      : "";
    const move = automaticPhaseReceipt(deal, null, { showEngineMoves: state.boardFromEngine, canUndo: false });
    const receipt = phaseReceiptNodes(sharedEl, deal, move, automaticMoveNode(sharedEl, deal));
    const vendors = dealVendorNodes(sharedEl, deal.vendors, { linkRecords: true });
    const nextStep = listNextStep(deal);
    return workCardNode(workCardEl, {
      variant: "row",
      className: `kanban-card deal-row${parked && !state.boardFromEngine ? " parked-card" : ""}`,
      heading: "h4",
      attributes: { "data-id": deal.id, "data-shortcut-card": "", tabindex: 0, "data-attention": Boolean(attention) },
      title: el(
        "button",
        { class: "card-open", type: "button", "data-open": deal.id, "data-shortcut-open": "" },
        dealTitle(deal),
      ),
      meta: [ownerMarkHtml(actorName(deal.owner)), dealAttentionHtml(deal)],
      body: [listNextStepHtml(deal, nextStep), dealListFactsHtml(deal, nextStep.day)],
      actions: [receipt, parking, website, revive, vendors],
    });
  }

  function dealListGroups({ columns, unplaced }: { columns: DealGroup<Deal>[]; unplaced: Deal[] }): DealGroup<Deal>[] {
    const groupBy = state.list.groupBy;
    if (groupBy === "phase") {
      columns = columns.filter((column) => column.slug !== "pending");
      return unplaced.length ? [...columns, { slug: "unplaced", label: "Not recorded", deals: unplaced }] : columns;
    }
    const groups = new Map<string, DealGroup<Deal>>();
    for (const deal of [...columns.flatMap((column) => column.deals), ...unplaced]) {
      const [id, name] =
        groupBy === "owner"
          ? [deal.owner, actorName(deal.owner)]
          : groupBy === "market"
            ? [deal.market_id || deal.market, deal.market]
            : [deal.client_id, deal.client_name];
      const label = id && name ? name : "Not recorded";
      const slug = `${groupBy}:${id && name ? id : ""}`;
      const group = groups.get(slug) ?? { slug, label, deals: [] };
      groups.set(slug, group);
      group.deals.push(deal);
    }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label) || a.slug.localeCompare(b.slug));
  }

  function dealListGroupHtml(
    { slug, label, deals, count = deals.length }: DealGroup<Deal> & { count?: number },
    expanded: boolean,
    index: number,
  ) {
    const headingId = `deal-list-group-${index}`;
    const region = slug === "parked" ? { "aria-label": `${label} · ${count}` } : { "aria-labelledby": headingId };
    const rows = !expanded
      ? []
      : slug === "closed"
        ? deals.map((deal) => closedCardHtml(deal, "row"))
        : urgencyOrder(deals, ports.businessDay()).map(rowHtml);
    return el(
      "section",
      { class: "deal-list-phase", "data-column": slug, ...region },
      el(
        "h3",
        { id: headingId },
        el(
          "button",
          { type: "button", "data-collapse-stage": slug, "aria-expanded": expanded },
          label,
          " ",
          el("small", null, count),
        ),
      ),
      "\n    ",
      rows,
      "\n  ",
    );
  }

  function dealListFrame(groups: HTMLElement[]) {
    const columns = listColumnEntries().filter(([key]) => state.list.columns.has(key));
    const headers = columns.map(([, label]) => el("span", null, label));
    return el(
      "div",
      { class: "deal-list", "data-facts": columns.length || null },
      el(
        "div",
        { class: "deal-list-head", "aria-hidden": "true" },
        el("span", null, "Deal"),
        el("span", null, "Next step"),
        el("span", null, "Owner"),
        headers,
      ),
      groups,
    );
  }

  function dealListHtml(grouped: GroupedDeals<Deal>, closed: Deal[] | null) {
    const groups = dealListGroups(grouped).map((group, index) =>
      dealListGroupHtml(group, !state.list.folds.has(group.slug), index),
    );
    groups.push(
      dealListGroupHtml(
        { slug: "parked", label: "Parked", deals: grouped.parked },
        state.list.parkedOpen,
        groups.length,
      ),
    );
    if (closed)
      groups.push(
        dealListGroupHtml(
          { slug: "closed", label: "Closed", deals: closed, count: ports.closedLaneCount() },
          state.closedOpen,
          groups.length,
        ),
      );
    return dealListFrame(groups);
  }

  return {
    parkingAttributionHtml,
    parkingDetailsHtml,
    parkFormHtml,
    listNextStep,
    listNextStepHtml,
    dealAttentionHtml,
    ownerMarkHtml,
    ownerAvatar,
    pillNode,
    boardCard,
    cardHtml,
    closedCardHtml,
    rowHtml,
    parkingSummaryHtml,
    dealListFactsHtml,
    dealListGroups,
    dealListGroupHtml,
    dealListHtml,
    dealListFrame,
  };
}
