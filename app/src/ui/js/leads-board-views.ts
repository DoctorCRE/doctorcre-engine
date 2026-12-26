import type { NextLeadWorkspace } from "../../../../shared/leads.ts";
import { type Child, dom } from "../dom.ts";
import { hasLeadVersion } from "./leads-client.ts";
import {
  BOARD_STAGES,
  eligibleLead,
  FILTER_STAGES,
  LANE_STAGES,
  type LeadRecord,
  leadMarket,
  leadTitle,
  normalizedStage,
  stageLabel,
} from "./leads-model.ts";
import { partnerName } from "./visual-system.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FOCUS_CONTAINERS =
  "#leadBoard, #detailBody, #leadPaneActions, #marketCounts, #territoryMapFrame, #ownerScope, #leadChips";
const FOCUS_ATTRS = [
  "data-reach-out",
  "data-draft-opener",
  "data-call-evidence",
  "data-select-lead",
  "data-claim",
  "data-not-fit",
  "data-undo",
  "data-link",
  "data-open",
  "data-lead-id",
  "data-market",
  "data-owner",
  "data-chip",
  "data-expand-stage",
  "data-map-lead",
  "data-map-marker",
] as const;

type El = ReturnType<typeof dom>["el"];

export const LANE_LIMIT = 5;
export const readOnlyMessage = "Can't edit right now. Refresh to try again.";

export type BoardLead = LeadRecord &
  Pick<NextLeadWorkspace["leads"][number], "insight_source_id"> & {
    revision?: string | null | undefined;
    base_version?: number | undefined;
    prospect_client_version?: number | undefined;
  };

export type AttentionBadge = { readonly label: string; readonly tone: string };

export type BoardAttention = {
  readonly priority: number;
  readonly urgent: boolean;
  readonly commitment: string;
  readonly badge: AttentionBadge | null;
};

export type RankedLead<Lead extends BoardLead> = {
  readonly lead: Lead;
  readonly attention: BoardAttention;
};

export type FocusIdentity = {
  container?: string;
  attr?: string;
  value?: string | null;
  client?: string | undefined;
  id?: string;
};

export type LeadsBoardViewState = {
  readonly board: unknown;
  readonly readFailed: boolean;
  readonly identityReady: boolean;
  readonly selectedId: string | null;
  readonly view: "board" | "list" | "calls";
  readonly quiet: { readonly error?: string } | null;
  readonly filters: {
    readonly quiet: boolean;
    readonly reachability: string;
    readonly search: string;
    readonly owner: string;
    readonly stage: string;
    readonly market: string;
    readonly specialty: string;
  };
};

export type LeadsBoardViewPorts<Lead extends BoardLead, Calls> = {
  readonly doc: Document;
  readonly state: LeadsBoardViewState;
  readonly selectionOn: boolean;
  readonly expandedStages: ReadonlySet<string>;
  readonly groupLabels: ReadonlyMap<string, string>;
  readonly getGroup: () => string | null;
  readonly isPhone: () => boolean;
  readonly inquiryCard: (lead: Lead) => string;
  readonly paintCalls: (calls: Calls) => void;
  readonly resetFilters: () => void;
  readonly refresh: () => unknown;
};

export const ownerName = (owner: unknown) => (owner ? partnerName(owner) : "Unclaimed");

export const claimButton = (el: El, lead: Pick<BoardLead, "id" | "owner" | "do_not_contact" | "stage">) =>
  !lead.owner && normalizedStage(lead) !== "archived"
    ? el("button", { class: "v2-btn v2-btn--secondary", type: "button", "data-claim": lead.id }, "Claim")
    : "";

export const canSelectLead = (lead: BoardLead) =>
  eligibleLead(lead) &&
  !lead.owner &&
  BOARD_STAGES.some(([stage]) => stage === normalizedStage(lead)) &&
  typeof lead.revision === "string" &&
  Boolean(lead.revision) &&
  UUID.test(lead.id);

export function focusIdentity(focused: Element | null | undefined): FocusIdentity | null {
  const container = focused?.closest?.(FOCUS_CONTAINERS);
  if (focused && container) {
    const attr = FOCUS_ATTRS.find((name) => focused.hasAttribute(name));
    if (attr) {
      return {
        container: container.id,
        attr,
        value: focused.getAttribute(attr),
        client: focused.getAttribute("data-client-id") ?? undefined,
      };
    }
  }
  return focused?.id ? { id: focused.id } : null;
}

export function attentionOf<A>(attentionById: ReadonlyMap<string, A>, lead: Pick<BoardLead, "id">): A {
  const attention = attentionById.get(lead.id);
  if (!attention) throw new TypeError(`Missing attention for lead ${lead.id}`);
  return attention;
}

const skeletonCard = (el: El) =>
  el(
    "div",
    { class: "v2-card lead-skeleton", "aria-hidden": "true" },
    el("span", { class: "skeleton-line" }),
    el("span", { class: "skeleton-line" }),
  );

export function createLeadsBoardViews<Lead extends BoardLead, Calls>(ports: LeadsBoardViewPorts<Lead, Calls>) {
  const {
    doc,
    state,
    selectionOn,
    expandedStages,
    groupLabels,
    getGroup,
    isPhone,
    inquiryCard,
    paintCalls,
    resetFilters,
    refresh,
  } = ports;
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;
  const $ = (id: string) => doc.getElementById(id);

  function node(id: string): HTMLElement {
    const found = doc.getElementById(id);
    if (!found) throw new Error(`Missing lead workspace element #${id}`);
    return found;
  }

  function nodeAs<E extends HTMLElement>(id: string, type: { new (): E; prototype: E }): E {
    const found = node(id);
    if (!(found instanceof type)) throw new Error(`Unexpected lead workspace element #${id}`);
    return found;
  }

  const dialogNode = (id: string) => nodeAs(id, win.HTMLDialogElement);
  const buttonNode = (id: string) => nodeAs(id, win.HTMLButtonElement);

  function selectionControl(lead: Lead) {
    return selectionOn && state.identityReady && canSelectLead(lead)
      ? el(
          "label",
          { class: "directory-select" },
          el("input", {
            type: "checkbox",
            id: `select-${lead.id}`,
            "data-select-lead": lead.id,
            "aria-label": `Select ${leadTitle(lead)}`,
          }),
        )
      : "";
  }

  // The v2 tag's markup, built on this page's document so a mounted test document works too.
  const badge = (label: string, status: string | null | undefined, id: string | null | undefined) =>
    el(
      "span",
      { class: "v2-tag lead-badge", "data-status": status ?? null, id: id ?? null },
      status ? el("span", { class: "v2-status-glyph", "aria-hidden": "true" }) : "",
      label,
    );

  // A state, not an action: an outlined tag that never reads as the filled Claim button.
  const unclaimedTag = (id?: string) =>
    el("span", { class: "v2-tag lead-unclaimed", id: id ?? null, title: "Unclaimed" }, "Unclaimed");

  const leadStatus = (status: AttentionBadge | null | undefined, id: string) =>
    status ? badge(status.label, status.tone, id) : "";

  const leadSource = (lead: Lead): Child[] => {
    const offer = inquiryCard(lead);
    if (offer) return [offer];
    const specialty = lead.specialty || lead.vertical,
      place = leadMarket(lead);
    return [
      specialty && el("span", { class: "lead-specialty" }, specialty),
      specialty && place ? " " : "",
      place && el("span", { class: "lead-place" }, place),
    ].filter(Boolean);
  };

  function ownerMark(lead: Lead, id = `lead-owner-${lead.id}`) {
    if (lead.owner) {
      const name = ownerName(lead.owner);
      return el(
        "span",
        { class: "lead-owner", id: id ?? null },
        el("span", { class: "v2-avatar", "aria-hidden": "true" }, name.slice(0, 1)),
        el("span", { class: "sr-only" }, name),
      );
    }
    return claimButton(el, lead) || unclaimedTag(id);
  }

  function card(lead: Lead, attentionBadge: AttentionBadge | null | undefined) {
    const editable = hasLeadVersion(lead);
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const owner = ownerMark(lead, `lead-owner-${lead.id}`);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    const select = selectionControl(lead);
    const tags = select || status ? el("div", { class: "lead-tags" }, status, select) : "";
    const sourceId = `lead-source-${lead.id}`;
    // Claim has no ID and stays a separate control.
    const describedBy =
      [status ? status.id : "", owner.id, source.length && sourceId].filter(Boolean).join(" ") || null;
    return el(
      "article",
      {
        class: `v2-card lead-card${selected ? " is-selected" : ""}`,
        "data-lead-id": lead.id,
        "data-insight-source-id": lead.insight_source_id || null,
        "data-shortcut-card": "",
        draggable: editable,
        "data-status": attentionBadge?.tone === "danger" ? "danger" : null,
      },
      tags,
      el(
        "h3",
        { class: "v2-card-title" },
        el(
          "button",
          {
            type: "button",
            class: "lead-open",
            "data-open": lead.id,
            "data-shortcut-open": "",
            "aria-pressed": selected,
            "aria-describedby": describedBy,
          },
          el("span", { id: `lead-name-${lead.id}`, "data-lead-name": "" }, leadTitle(lead)),
        ),
      ),
      el("div", { class: "v2-card-meta" }, owner),
      source.length ? el("p", { class: "lead-source", id: sourceId }, ...source) : "",
      editable ? "" : el("p", { class: "lead-source" }, readOnlyMessage),
    );
  }

  // As on a card, an unclaimed lead shows Claim or the Unclaimed tag, never both.
  function row(lead: Lead, attentionBadge: AttentionBadge | null | undefined, stageName = "") {
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const claim = claimButton(el, lead);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    return el(
      "li",
      {
        class: "lead-row",
        "data-lead-id": lead.id,
        "data-insight-source-id": lead.insight_source_id || null,
        "data-shortcut-card": "",
      },
      status,
      el(
        "button",
        {
          type: "button",
          class: `v2-row lead-open${selected ? " is-selected" : ""}`,
          "data-open": lead.id,
          "data-shortcut-open": "",
          "aria-pressed": selected,
          "aria-describedby": [status ? status.id : "", `lead-meta-${lead.id}`].filter(Boolean).join(" "),
        },
        el("span", { class: "v2-row-title", "data-lead-name": "" }, leadTitle(lead)),
      ),
      el(
        "span",
        { class: "v2-row-meta", id: `lead-meta-${lead.id}` },
        ...[
          stageName ? el("span", { class: "lead-row-stage" }, stageName) : "",
          lead.owner ? el("span", { class: "lead-owner-name" }, ownerName(lead.owner)) : claim ? "" : unclaimedTag(),
          source.length ? el("span", { class: "lead-source" }, ...source) : "",
        ]
          .filter(Boolean)
          .flatMap((part, index) => (index ? [" ", part] : [part])),
      ),
      selectionControl(lead),
      claim,
    );
  }

  function restoreFocus(identity: FocusIdentity | null) {
    if (!identity) return;
    const target = identity.id
      ? $(identity.id)
      : [...node(String(identity.container)).querySelectorAll<HTMLElement>(`[${identity.attr}]`)].find(
          (candidate) =>
            candidate.getAttribute(String(identity.attr)) === identity.value &&
            candidate.dataset.clientId === identity.client,
        );
    (
      target ||
      node(
        ["detailBody", "leadPaneActions"].includes(String(identity.container))
          ? "closeDetail"
          : identity.container === "leadChips"
            ? "leadFilter"
            : "refreshBoard",
      )
    ).focus({ preventScroll: true });
  }

  function paintBoardStatus(shown: readonly Lead[], resultsReady: boolean) {
    const loading = !state.board && !state.readFailed;
    node("leadBoard").toggleAttribute("data-unavailable", !state.board && state.readFailed);
    const count = `${shown.length} ${shown.length === 1 ? "lead" : "leads"}`;
    const quietStatus = node("quietStatus");
    quietStatus.textContent =
      state.quiet?.error || (resultsReady && state.filters.quiet ? `Showing ${count} needing attention` : "");
    quietStatus.hidden = !quietStatus.textContent;
    node("leadCount").textContent = resultsReady ? count : loading ? "Loading leads…" : "";
    buttonNode("leadPaneToggle").disabled = !resultsReady || (!shown.length && !dialogNode("leadDetail").open);
    node("filterSummary").textContent = resultsReady
      ? `${shown.length} matching ${shown.length === 1 ? "lead" : "leads"}`
      : "";
    return loading;
  }

  function stageLane(shown: readonly RankedLead<Lead>[], key: string, text: string) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key),
      expanded = expandedStages.has(key);
    const more = rows.length - LANE_LIMIT;
    return el(
      "section",
      {
        class: "v2-lane stage-column",
        "data-stage": key,
        "aria-labelledby": `lane-${key}`,
        ...(rows.length ? null : { "data-empty": "" }),
      },
      el(
        "h2",
        { class: "v2-lane-heading", id: `lane-${key}` },
        text,
        " ",
        el("span", { class: "v2-count" }, rows.length),
      ),
      el(
        "div",
        { class: "lead-stack", id: `leads-${key}` },
        rows.length
          ? (expanded ? rows : rows.slice(0, LANE_LIMIT)).map(({ lead, attention }) => card(lead, attention.badge))
          : el("p", { class: "stage-empty" }, "No leads"),
        more > 0
          ? el(
              "button",
              {
                class: "v2-btn v2-btn--ghost",
                type: "button",
                "data-expand-stage": key,
                "aria-expanded": expanded,
                "aria-controls": `leads-${key}`,
                "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads`,
              },
              expanded ? "Show fewer" : `Show all ${rows.length}`,
            )
          : "",
      ),
    );
  }

  // A phone keeps each stage to the board's five leads too, so the first screen reaches past New.
  function stageGroup(shown: readonly RankedLead<Lead>[], key: string, text: string) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key),
      expanded = expandedStages.has(key);
    const more = isPhone() && !state.filters.stage ? rows.length - LANE_LIMIT : 0;
    return rows.length
      ? el(
          "section",
          { class: "lead-group", "data-stage": key, "aria-labelledby": `group-${key}` },
          el(
            "h2",
            { class: "lead-group-heading", id: `group-${key}` },
            text,
            " ",
            el("span", { class: "v2-count" }, rows.length),
          ),
          el(
            "ul",
            { class: "lead-rows", role: "list", id: `leads-${key}` },
            (more > 0 && !expanded ? rows.slice(0, LANE_LIMIT) : rows).map(({ lead, attention }) =>
              row(lead, attention.badge),
            ),
          ),
          more > 0
            ? el(
                "button",
                {
                  class: "v2-btn v2-btn--ghost lead-group-more",
                  type: "button",
                  "data-expand-stage": key,
                  "aria-expanded": expanded,
                  "aria-controls": `leads-${key}`,
                  "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads`,
                },
                expanded ? "Show fewer" : `Show all ${rows.length}`,
              )
            : "",
        )
      : "";
  }

  const listView = () => Boolean(getGroup()) || state.view !== "board" || Boolean(state.filters.stage) || isPhone();

  function rankedRows(ordered: readonly RankedLead<Lead>[]) {
    return ordered.length
      ? el(
          "ul",
          { class: "lead-rows", role: "list" },
          ordered.map(({ lead, attention }) => row(lead, attention.badge, stageLabel(String(normalizedStage(lead))))),
        )
      : "";
  }

  function stageList(ordered: readonly RankedLead<Lead>[]) {
    if (state.filters.quiet) return rankedRows(ordered);
    const urgent = state.filters.stage ? [] : ordered.filter(({ attention }) => attention.urgent);
    const remaining = ordered.slice(urgent.length);
    return [rankedRows(urgent), ...FILTER_STAGES.map(([key, text]) => stageGroup(remaining, key, text))];
  }

  function paintEmptyBoard(board: HTMLElement) {
    if (Object.values(state.filters).some(Boolean)) {
      board.replaceChildren(
        fragment(
          el(
            "div",
            { class: "filtered-empty" },
            el("p", null, "No leads match these filters."),
            el("button", { id: "resetFilters", class: "v2-btn v2-btn--secondary", type: "button" }, "Reset filters"),
          ),
        ),
      );
      node("resetFilters").addEventListener("click", resetFilters);
      return;
    }
    const activeGroup = getGroup();
    if (activeGroup) {
      board.replaceChildren(
        fragment(el("div", { class: "filtered-empty" }, el("p", null, `No leads in ${groupLabels.get(activeGroup)}.`))),
      );
      return;
    }
    board.replaceChildren(
      fragment(
        el(
          "div",
          { class: "filtered-empty" },
          el("p", null, "No active leads are on the board."),
          el("button", { id: "refreshEmptyBoard", class: "v2-btn v2-btn--secondary", type: "button" }, "Refresh leads"),
        ),
      ),
    );
    node("refreshEmptyBoard").addEventListener("click", () => refresh());
  }

  function paintBoardRows(
    shown: readonly Lead[],
    { loading, resultsReady }: { loading: boolean; resultsReady: boolean },
    attentionById: ReadonlyMap<string, BoardAttention>,
    calls: Calls | null,
  ) {
    const board = node("leadBoard");
    if (calls && resultsReady) return paintCalls(calls);
    board.dataset.view = listView() ? "list" : "board";
    if (loading) {
      board.replaceChildren(
        fragment([
          el("span", { class: "sr-only", role: "status" }, "Loading leads…"),
          el(
            "div",
            { class: "stage-columns", "aria-hidden": "true" },
            LANE_STAGES.map(() =>
              el(
                "section",
                { class: "v2-lane stage-column" },
                el("div", { class: "v2-lane-heading" }, el("span", { class: "skeleton-line" })),
                el("div", { class: "lead-stack" }, skeletonCard(el), skeletonCard(el)),
              ),
            ),
          ),
        ]),
      );
      return;
    }
    if (!resultsReady) {
      board.replaceChildren();
      return;
    }
    if (!shown.length) {
      paintEmptyBoard(board);
      return;
    }
    const ordered = shown
      .map((lead) => ({ lead, attention: attentionOf(attentionById, lead) }))
      .sort(
        ({ attention: a }, { attention: b }) => a.priority - b.priority || a.commitment.localeCompare(b.commitment),
      );
    board.replaceChildren(
      fragment(
        listView()
          ? el("div", { class: "lead-list" }, stageList(ordered))
          : el(
              "div",
              { class: "stage-columns" },
              LANE_STAGES.map(([key, text]) => stageLane(ordered, key, text)),
            ),
      ),
    );
  }

  return {
    selectionControl,
    badge,
    unclaimedTag,
    leadStatus,
    leadSource,
    ownerMark,
    card,
    row,
    restoreFocus,
    paintBoardStatus,
    stageLane,
    stageGroup,
    listView,
    rankedRows,
    stageList,
    paintBoardRows,
  };
}
