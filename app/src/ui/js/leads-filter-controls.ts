import { type Child, dom } from "../dom.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import { type BoardLead, ownerName } from "./leads-board-views.ts";
import { projectCallList, renderCallList } from "./leads-call-list.ts";
import { hasLeadVersion } from "./leads-client.ts";
import { stamp } from "./leads-detail-views.ts";
import {
  eligibleLead,
  FILTER_STAGES,
  leadReachability,
  leadTitle,
  marketCounts,
  marketKey,
  ownerOrder,
  specialtyKey,
  stageLabel,
  visibleLeads,
} from "./leads-model.ts";
import type { mountTerritoryMap } from "./leads-territory-map.ts";
import type { EngagementRequest, EngagementWriter } from "./prospect-engagement.ts";

export type LeadView = "board" | "list" | "calls";
export type Filters = {
  quiet: boolean;
  reachability: string;
  search: string;
  owner: string;
  stage: string;
  market: string;
  specialty: string;
};

type Calls<Lead extends BoardLead> = ReturnType<typeof projectCallList<Lead>>;
type TerritoryMap = NonNullable<Awaited<ReturnType<typeof mountTerritoryMap>>>;

export type LeadsFilterControlState<Lead extends BoardLead> = {
  board: {
    generated_at: string;
    last_search_at?: unknown;
    left_out?: number;
    leads: readonly Lead[];
    suggested_targets?: unknown;
  } | null;
  readFailed: boolean;
  actor: string | null;
  view: LeadView;
  filters: Filters;
  selectedId: string | null;
  detail: Lead | null;
  detailId: string | null;
  pending: { kind: "claim" | "link" | "stage"; lead: Lead } | null;
  commandFeedback: string | null;
  connectionFeedback: string | null;
  writing: boolean;
  identityReady: boolean;
  map: Pick<TerritoryMap, "locate" | "update"> | null;
};

type LeadsFilterControlPorts<Lead extends BoardLead> = {
  readonly doc: Document;
  readonly state: LeadsFilterControlState<Lead>;
  readonly quietFilter: HTMLButtonElement;
  readonly groupLabels: ReadonlyMap<string, string>;
  readonly getGroup: () => string | null;
  readonly isPhone: () => boolean;
  readonly glyph: (name: "close") => Child;
  readonly followUp: (lead: Lead) => { days_overdue: number } | null | undefined;
  readonly foldMarkets: () => void;
  readonly ownerMark: (lead: Lead) => Child;
  readonly resetFilters: () => void;
  readonly showBoard: () => void;
  readonly draftCall: (entry: Calls<Lead>[number]) => void;
  readonly isReadOnly: () => boolean;
  readonly canEditLead: (detail: Lead | null) => boolean;
  readonly leadById: (id: string | undefined) => Lead | undefined;
  readonly activationNode: () => HTMLFormElement | null;
  readonly activationReason: (form: HTMLFormElement) => HTMLInputElement;
  readonly engagement: Pick<EngagementWriter, "get" | "values">;
  readonly refresh: () => unknown;
  readonly executePending: () => void;
  readonly executeEngagement: (request: EngagementRequest | undefined) => void;
};

type El = ReturnType<typeof dom>["el"];
const options = (el: El, rows: readonly (readonly [string, string])[], selected: string, all: string) => [
  el("option", { value: "" }, all),
  rows.map(([key, text]) => el("option", { value: key, ...(key === selected ? { selected: "" } : null) }, text)),
];
export const emptyFilters = (): Filters => ({
  quiet: false,
  reachability: "",
  search: "",
  owner: "",
  stage: "",
  market: "",
  specialty: "",
});
export const leadFilters = ({ quiet: _quiet, ...filters }: Filters) => filters;
const isText = (value: unknown): value is string => typeof value === "string" && Boolean(value);

export function createLeadsFilterControls<Lead extends BoardLead>({
  doc,
  state,
  quietFilter,
  groupLabels,
  getGroup,
  isPhone,
  glyph,
  followUp,
  foldMarkets,
  ownerMark,
  resetFilters,
  showBoard,
  draftCall,
  isReadOnly,
  canEditLead,
  leadById,
  activationNode,
  activationReason,
  engagement,
  refresh,
  executePending,
  executeEngagement,
}: LeadsFilterControlPorts<Lead>) {
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;
  const $ = (id: string) => doc.getElementById(id);

  function node(id: string): HTMLElement {
    const found = $(id);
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
  const selectNode = (id: string) => nodeAs(id, win.HTMLSelectElement);

  function paintMarketFilters(cohort: readonly Lead[], owners: string[], markets: string[], specialties: string[]) {
    node("ownerScope").replaceChildren(
      fragment(
        [["", "All"], ...owners.map((k) => [k, ownerName(k)]), ["unclaimed", "Unclaimed"]].map(([key, text]) =>
          el(
            "button",
            { class: "v2-segment", type: "button", "data-owner": key, "aria-pressed": state.filters.owner === key },
            text,
          ),
        ),
      ),
    );
    const groups = marketCounts(cohort, leadFilters(state.filters), state.map?.locate, followUp);
    node("marketFilter").replaceChildren(
      fragment(
        options(
          el,
          markets.map((k) => [k, k]),
          state.filters.market,
          "All markets",
        ),
      ),
    );
    node("specialtyFilter").replaceChildren(
      fragment(
        options(
          el,
          specialties.map((k) => [k, k]),
          state.filters.specialty,
          "All specialties",
        ),
      ),
    );
    node("clearMarket").hidden = !state.filters.market;
    const marketsContent = groups.length
      ? groups.map((g) =>
          el(
            "button",
            {
              class: "v2-btn v2-btn--secondary",
              type: "button",
              "data-market": g.key,
              "aria-pressed": g.key === state.filters.market,
            },
            el("span", null, g.key),
            el("span", { class: "v2-count" }, g.count),
          ),
        )
      : state.board
        ? [el("p", { class: "empty" }, "No leads in these markets")]
        : [];
    node("marketCounts").replaceChildren(...marketsContent);
    foldMarkets();
    state.map?.update(groups, state.selectedId ?? "");
  }

  // Chosen filters show as chips in the band; each one clears with its own remove button.
  function paintFilterChips() {
    const group = getGroup();
    const { owner } = state.filters;
    const chosen = (
      [
        ["group", group === null ? undefined : groupLabels.get(group)],
        ["owner", isPhone() && owner && (owner === "unclaimed" ? "Unclaimed" : ownerName(owner))],
        ["market", state.filters.market],
        ["specialty", state.filters.specialty],
        ["stage", state.filters.stage && stageLabel(state.filters.stage)],
        [
          "reachability",
          state.filters.reachability && (state.filters.reachability === "reachable" ? "Reachable" : "Research"),
        ],
      ] as const
    ).filter(([, label]) => label);
    node("leadChips").replaceChildren(
      fragment(
        chosen.map(([key, label]) =>
          el(
            "span",
            { class: "v2-chip" },
            label,
            el("button", { type: "button", "data-chip": key, "aria-label": `Remove filter: ${label}` }, glyph("close")),
          ),
        ),
      ),
    );
    node("leadFilter").setAttribute("aria-pressed", String(chosen.length > 0));
  }

  function paintBoardFreshness() {
    // The time states the snapshot on screen, as Deals does: a failed refresh
    // that keeps the board keeps its time beside the reconnecting line, and
    // only a failed read with nothing to show is "Unavailable".
    const updated = nodeAs("boardUpdated", win.HTMLTimeElement);
    updated.textContent = state.board
      ? updatedLabel(state.board.generated_at, BUSINESS_TIME_ZONE)
      : state.readFailed
        ? "Unavailable"
        : "Updating…";
    updated.dateTime = state.board?.generated_at || "";
    node("searchUpdated").textContent = state.board?.last_search_at
      ? `New-lead search ${stamp(state.board.last_search_at)}`
      : "";
  }

  function filterOptions(leads: readonly Lead[]) {
    const group = getGroup();
    const owners = ownerOrder([
      ...leads.filter(eligibleLead).map((l) => l.owner),
      group && state.filters.owner !== "unclaimed" && state.filters.owner ? state.filters.owner : undefined,
    ]);
    const markets = [
      ...new Set([...leads.filter(eligibleLead).map(marketKey), group && state.filters.market].filter(isText)),
    ].sort();
    const specialties = [
      ...new Set([...leads.filter(eligibleLead).map(specialtyKey), state.filters.specialty].filter(isText)),
    ].sort();
    if (state.board && state.filters.owner !== "unclaimed" && !owners.includes(state.filters.owner))
      state.filters.owner = "";
    if (state.board && !markets.includes(state.filters.market)) state.filters.market = "";
    return { owners, markets, specialties };
  }

  function paintQuietFilter(attentionCount: number | null) {
    quietFilter.replaceChildren(
      el("span", { class: "v2-status-glyph", "data-status": "warn", "aria-hidden": "true" }),
      "Needs attention",
      ...(attentionCount === null ? [] : [" ", el("span", { class: "v2-count" }, String(attentionCount))]),
    );
    quietFilter.setAttribute(
      "aria-label",
      attentionCount === null ? "Needs attention" : `Needs attention, ${attentionCount}`,
    );
    quietFilter.setAttribute("aria-pressed", String(state.filters.quiet));
    quietFilter.disabled = attentionCount === null && !state.filters.quiet;
  }

  function paintReachabilityFilter(cohort: readonly Lead[]) {
    const contactCohort = visibleLeads(cohort, { ...leadFilters(state.filters), reachability: "" });
    const hasReachability = (classification: string) =>
      contactCohort.some((lead) => leadReachability(lead) === classification);
    const reachability = selectNode("reachabilityFilter");
    reachability.value = state.filters.reachability;
    const reachabilityField = reachability.parentElement;
    if (!reachabilityField) throw new Error("Missing reachability field");
    reachabilityField.hidden =
      !state.filters.reachability && !(hasReachability("reachable") && hasReachability("research"));
  }

  function paintCalls(entries: Calls<Lead>) {
    const board = node("leadBoard");
    const scroll = board.querySelector(".lead-calls")?.scrollTop ?? 0;
    const content = renderCallList(el, entries, {
      selectedId: state.selectedId,
      owner: ownerMark,
      filtered: Object.values(state.filters).some(Boolean),
      reset: resetFilters,
      showBoard,
      draft: draftCall,
    });
    board.dataset.view = "calls";
    board.replaceChildren(content);
    content.scrollTop = scroll;
  }

  function scopedCalls(leads: readonly Lead[], needsAttention: (lead: Lead) => boolean) {
    return getGroup() || state.view !== "calls"
      ? null
      : projectCallList(
          state.board?.suggested_targets,
          new Map(leads.map((lead) => [lead.id, lead])),
          leadFilters(state.filters),
          state.filters.quiet ? needsAttention : undefined,
        );
  }

  function paintStageFilter(cohort: readonly Lead[], resultsReady: boolean) {
    const stageCount = (stage: string) =>
      resultsReady ? ` · ${visibleLeads(cohort, { ...leadFilters(state.filters), stage }).length}` : "";
    node("stageFilter").replaceChildren(
      fragment(
        options(
          el,
          FILTER_STAGES.map(([key, label]) => [key, label + stageCount(key)] as const),
          state.filters.stage,
          `All stages${stageCount("")}`,
        ),
      ),
    );
  }

  function paintViewToggle() {
    const controls = node("leadView");
    controls.hidden = Boolean(getGroup());
    const view = isPhone() && state.view !== "calls" ? "list" : state.view;
    for (const control of controls.querySelectorAll<HTMLElement>("[data-lead-view]"))
      control.setAttribute("aria-pressed", String(control.dataset.leadView === view));
  }

  function paintWriteControls() {
    const disabled = !state.identityReady || state.writing || Boolean(state.pending) || isReadOnly();
    const detailEditable = canEditLead(state.detail);
    for (const control of node("leadBoard").querySelectorAll<HTMLButtonElement>("[data-claim]")) {
      control.disabled = disabled || !hasLeadVersion(leadById(control.dataset.claim));
    }
    for (const control of node("leadBoard").querySelectorAll<HTMLButtonElement>("[data-draft-opener]")) {
      control.disabled = disabled;
    }
    for (const control of [
      ...node("detailBody").querySelectorAll<HTMLButtonElement>("[data-link], [data-undo], #detailStage"),
      ...node("leadPaneActions").querySelectorAll<HTMLButtonElement>("[data-claim], [data-not-fit]"),
    ]) {
      control.disabled = disabled || !detailEditable;
    }
    const note = $("leadReadOnly");
    if (note) note.hidden = detailEditable;
    const activationForm = activationNode();
    if (activationForm) {
      activationReason(activationForm).disabled = !detailEditable;
      activationButton(activationForm).disabled =
        !state.identityReady ||
        !detailEditable ||
        Boolean(engagement.get(String(state.detail?.prospect_client_id), state.actor)?.sending);
    }
    buttonNode("checkDetailPending").disabled = state.writing;
  }
  function activationButton(form: HTMLFormElement) {
    const button = form.querySelector("button");
    if (!button) throw new Error("Missing activation button");
    return button;
  }
  function paintCommandFeedback() {
    paintWriteControls();
    const box = node("leadBoardError");
    const pending = state.pending;
    node("leadDetailRecovery").hidden = !(
      dialogNode("leadDetail").open &&
      pending &&
      pending.kind !== "stage" &&
      pending.lead.id === state.detailId
    );
    const command = state.pending
      ? [
          "Confirmation pending ",
          el("button", { type: "button", class: "v2-btn v2-btn--secondary", id: "checkPending" }, "Check outcome"),
        ]
      : state.commandFeedback;
    const engagements = engagement.values(state.actor).map((pending) => [
      leadTitle(
        state.board?.leads.find((lead) => lead.prospect_client_id === pending.request.client_id) || {
          name: "Prospect",
        },
      ),
      ": Confirmation pending ",
      el(
        "button",
        { "data-check-engagement": pending.request.client_id, ...(pending.sending ? { disabled: "" } : null) },
        "Check outcome",
      ),
    ]);
    const leftOut = state.board?.left_out;
    const leftOutNote = leftOut ? `${leftOut} ${leftOut === 1 ? "lead" : "leads"} couldn't be shown` : "";
    box.hidden =
      !state.pending && !engagements.length && !state.commandFeedback && !state.connectionFeedback && !leftOut;
    box.replaceChildren(
      fragment(
        [command, ...engagements, state.connectionFeedback, leftOutNote]
          .filter(Boolean)
          .flatMap((item, index) => [index ? " · " : "", item]),
      ),
    );
    if (!state.actor && state.connectionFeedback === "Sign-in required")
      box.append(
        fragment([
          " · ",
          el(
            "a",
            { href: `/auth/login?return_to=${encodeURIComponent(win.location.pathname + win.location.search)}` },
            "Sign in",
          ),
        ]),
      );
    if (state.readFailed && state.connectionFeedback && state.connectionFeedback !== "Sign-in required") {
      box.append(
        fragment([
          " ",
          el("button", { type: "button", class: "v2-btn v2-btn--secondary", id: "retryLeadRead" }, "Retry"),
        ]),
      );
      node("retryLeadRead").addEventListener("click", () => refresh());
    }
    $("checkPending")?.addEventListener("click", executePending);
    for (const button of box.querySelectorAll<HTMLElement>("[data-check-engagement]"))
      button.addEventListener("click", () =>
        executeEngagement(engagement.get(String(button.dataset.checkEngagement), state.actor)?.request),
      );
    const form = activationNode(),
      activation = engagement.get(String(state.detail?.prospect_client_id), state.actor);
    if (form) {
      const reason = activationReason(form);
      reason.readOnly = Boolean(activation);
      if (activation) reason.value = String(activation.request.reason);
      activationButton(form).textContent = activation ? "Check outcome" : "Mark active";
    }
    if (state.pending && dialogNode("stageDialog").open) {
      buttonNode("saveStage").textContent = "Check outcome";
      buttonNode("saveStage").disabled = state.writing;
      for (const input of node("stageQuestions").querySelectorAll("textarea")) input.disabled = true;
    }
  }

  return {
    paintMarketFilters,
    paintFilterChips,
    paintBoardFreshness,
    filterOptions,
    paintQuietFilter,
    paintReachabilityFilter,
    paintCalls,
    scopedCalls,
    paintStageFilter,
    paintViewToggle,
    paintWriteControls,
    paintCommandFeedback,
  };
}
