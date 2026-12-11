import { type EvidenceItem, resultLine } from "./deal-plan-model.ts";
import { dom } from "./dom.ts";

type Status = "complete" | "received" | "not_recorded" | "due" | "overdue" | "upcoming" | "skipped";
type Todo = {
  id: string;
  label: string;
  status: Status;
  due_on?: string | null;
  evidence_ref?: string | null;
  result_summary?: string | null;
  evidence_items?: readonly EvidenceItem[];
  position?: number;
};
type Phase = { slug: string; label: string };
type Place = "done" | "current" | "ahead";
export type PathView = {
  phases: readonly Phase[];
  current: string | null;
  checklist: unknown;
  showTodos?: boolean;
  today: string;
  canMove: boolean;
  focusedItem: string | null;
};

const STATUSES = new Set<unknown>(["complete", "received", "not_recorded", "due", "overdue", "upcoming", "skipped"]);
const FINISHED = new Set<Status>(["complete", "received"]);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTodo = (v: unknown): v is Todo =>
  record(v) && typeof v.id === "string" && typeof v.label === "string" && STATUSES.has(v.status);

/** Each checklist group's to-dos under the phase of the same meaning; Invoice's go under Closed. */
export function todosByPhase(checklist: unknown): Map<string, Todo[]> | null {
  if (!record(checklist) || checklist.schema_version !== "deal-checklist.v1" || !Array.isArray(checklist.phases))
    return null;
  if (checklist.template_state === "unavailable" || checklist.template_state === "source_changed") return null;
  const byPhase = new Map<string, Todo[]>();
  for (const group of checklist.phases) {
    if (!record(group) || typeof group.id !== "string" || !Array.isArray(group.items)) return null;
    const phase = group.id === "invoice" ? "closed" : group.id;
    // Critical dates have their own row above the path.
    const todos = group.items.filter(isTodo).filter((todo) => !todo.id.startsWith("critical-date:"));
    byPhase.set(phase, [...(byPhase.get(phase) ?? []), ...todos]);
  }
  return byPhase;
}

function dayWords(day: string, today: string) {
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

// A tile shows its first unfinished to-dos. The rest fold into one short row.
const SHOWN = 2;
type ElementBuilder = ReturnType<typeof dom>["el"];

function workflowTodoHtml(el: ElementBuilder, todo: Todo, status: string, folded: boolean) {
  const result = folded ? resultLine(todo) : null;
  return el(
    "li",
    { "data-todo": todo.id, "data-state": status },
    el(
      "button",
      { class: "workflow-open", type: "button", "data-workflow-todo": todo.id, title: todo.label },
      el("span", null, todo.label),
      todo.status === "skipped" ? el("small", null, "Skipped") : "",
      result ? el("span", { class: "workflow-result", title: result }, result) : "",
    ),
  );
}

function todoHtml(el: ElementBuilder, todo: Todo, today: string, focused: boolean, folded: boolean) {
  const finished = FINISHED.has(todo.status);
  const status = finished ? "done" : todo.status === "overdue" ? "late" : "open";
  if (todo.position != null) return workflowTodoHtml(el, todo, status, folded);
  const when = todo.due_on && !finished ? dayWords(todo.due_on, today) : "";
  const line = !when ? "" : todo.status === "overdue" ? `Was due ${when}` : `Due ${when}`;
  const detail = todo.evidence_ref || (finished ? "Recorded." : "Not filed yet.");
  return el(
    "li",
    { "data-todo": todo.id, "data-state": status },
    el(
      "details",
      { ...(focused ? { open: "", "data-focused": "" } : null) },
      el("summary", { title: todo.label }, el("span", null, todo.label), line ? el("small", null, line) : ""),
      el("p", null, detail),
    ),
  );
}

function todoListHtml(el: ElementBuilder, todos: Todo[], view: PathView) {
  const items = (list: Todo[], folded = false) =>
    list.length
      ? el(
          "ul",
          null,
          list.map((todo) => todoHtml(el, todo, view.today, todo.id === view.focusedItem, folded)),
        )
      : "";
  const unfinished = todos.filter((todo) => !FINISHED.has(todo.status));
  const workflow = todos.some((todo) => todo.position != null);
  const ordered = workflow ? todos : [...unfinished, ...todos.filter((todo) => FINISHED.has(todo.status))];
  const shown = (workflow ? unfinished : ordered).slice(0, SHOWN);
  const rest = ordered.filter((todo) => !shown.includes(todo));
  if (!rest.length) return items(shown);
  const open = rest.some((todo) => todo.id === view.focusedItem) ? "" : null;
  return [
    items(shown),
    el(
      "details",
      { class: "deal-path-more", open },
      el("summary", null, rest.length, " more"),
      el(
        "div",
        { class: "deal-path-list-panel" },
        el("button", { type: "button", "data-path-less": "" }, "Show less"),
        items(rest, true),
      ),
    ),
  ];
}

function tileHtml(el: ElementBuilder, phase: Phase, place: Place, todos: Todo[] | undefined, view: PathView) {
  const name =
    view.canMove && place !== "current"
      ? el(
          "button",
          {
            type: "button",
            class: "deal-path-name",
            "data-path-phase": phase.slug,
            title: phase.label,
            "aria-expanded": "false",
          },
          phase.label,
        )
      : el("span", { class: "deal-path-name", title: phase.label }, phase.label);
  const done = todos?.filter((todo) => FINISHED.has(todo.status)).length ?? 0;
  const count = place === "current" && todos?.length ? el("small", null, done, " of ", todos.length) : "";
  const check = place === "done" ? el("span", { class: "deal-path-check", "aria-label": "Finished" }, "✓") : "";
  const list = todos?.length
    ? todoListHtml(el, todos, view)
    : todos
      ? el("p", { class: "deal-path-empty" }, "Nothing listed")
      : "";
  return el(
    "li",
    {
      class: "deal-path-tile",
      "data-phase": phase.slug,
      "data-place": place,
      ...(place === "current" ? { "aria-current": "step" } : null),
    },
    el("div", { class: "deal-path-head" }, name, check, count),
    list,
  );
}

/** The drawn chevron a deal page disclosure shows in place of the browser's triangle; it turns when open. */
export function disclosureChevron(document: Document) {
  const { svg } = dom(document);
  return svg(
    "svg",
    {
      class: "disclosure-chevron",
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    svg("path", { d: "M6 3.5L10.5 8 6 12.5" }),
  );
}

function phaseFold(document: Document, tiles: HTMLLIElement[], timing: "earlier" | "later", open: boolean) {
  if (!tiles.length) return "";
  const { el } = dom(document);
  return el(
    "li",
    { class: "deal-path-fold" },
    el(
      "details",
      { name: "deal-path-phases", ...(open ? { open: "" } : null) },
      el(
        "summary",
        null,
        disclosureChevron(document),
        tiles.length,
        " ",
        timing,
        " ",
        tiles.length === 1 ? "phase" : "phases",
      ),
      el("ol", null, tiles),
    ),
  );
}

export function dealPath(document: Document, view: PathView) {
  const { el } = dom(document);
  const showTodos = view.showTodos !== false;
  const byPhase = showTodos ? todosByPhase(view.checklist) : null;
  const at = view.phases.findIndex((phase) => phase.slug === view.current);
  const tiles = view.phases.map((phase, i) => {
    const place: Place = i === at ? "current" : at >= 0 && i < at ? "done" : "ahead";
    return tileHtml(el, phase, place, byPhase ? (byPhase.get(phase.slug) ?? []) : undefined, view);
  });
  const pending = record(view.checklist) && view.checklist.template_state === "approval_pending";
  const unread = !showTodos
    ? ""
    : pending
      ? el("p", { class: "deal-path-note", role: "status" }, "Workflow is waiting for approval.")
      : !byPhase
        ? el("p", { class: "deal-path-note", role: "status" }, "Checklist is unavailable. Refresh the deal.")
        : "";
  const first = Math.max(0, at - 1);
  const last = Math.min(tiles.length, Math.max(0, at) + 2);
  const focused = view.phases.findIndex((phase) =>
    byPhase?.get(phase.slug)?.some((todo) => todo.id === view.focusedItem),
  );
  return el(
    "section",
    { class: "deal-path-section", "aria-label": "Deal path" },
    el(
      "ol",
      { class: "deal-path" },
      phaseFold(document, tiles.slice(0, first), "earlier", focused >= 0 && focused < first),
      tiles.slice(first, last),
      phaseFold(document, tiles.slice(last), "later", focused >= last),
    ),
    unread,
  );
}

export function pathQuestion(document: Document, phase: Phase, today: string) {
  const { el } = dom(document);
  const buttons = (submit: string) => [
    el("p", { role: "status", "data-path-status": "" }),
    el(
      "div",
      { class: "deal-path-actions" },
      el("button", { class: "btn btn-primary", type: "submit" }, submit),
      el("button", { class: "btn btn-quiet", type: "button", "data-path-cancel": "" }, "Cancel"),
    ),
  ];
  const advisories = el("div", { "data-path-advisories": "", class: "field-hint", hidden: "" });
  if (phase.slug === "closed")
    return el(
      "form",
      { class: "deal-path-ask", "data-path-move": "closed", "aria-label": "Close this deal", novalidate: "" },
      el("p", { class: "deal-path-ask-title" }, "Close this deal"),
      advisories,
      el(
        "fieldset",
        { class: "deal-path-outcome" },
        el("legend", { class: "sr-only" }, "Outcome"),
        el(
          "label",
          { class: "chip" },
          el("input", { type: "radio", name: "outcome", value: "won" }),
          " ",
          el("span", null, "Won"),
        ),
        el(
          "label",
          { class: "chip" },
          el("input", { type: "radio", name: "outcome", value: "lost" }),
          " ",
          el("span", null, "Lost"),
        ),
      ),
      el("label", null, "Closed on", el("input", { type: "date", name: "closedOn", value: today, max: today })),
      el(
        "label",
        { "data-when": "won" },
        "Closed value (optional)",
        el("input", {
          type: "number",
          name: "wonValue",
          min: "0",
          step: "any",
          inputmode: "decimal",
          autocomplete: "off",
        }),
      ),
      el(
        "label",
        { "data-when": "lost" },
        "Reason the deal was lost",
        el("input", { name: "lostReason", maxlength: "500", autocomplete: "off" }),
      ),
      el(
        "label",
        { "data-when": "won" },
        "Reason for moving (optional)",
        el("input", { name: "reason", maxlength: "500", autocomplete: "off" }),
      ),
      buttons("Close deal"),
    );
  return el(
    "form",
    {
      class: "deal-path-ask",
      "data-path-move": phase.slug,
      "aria-label": `Move this deal to ${phase.label}?`,
      novalidate: "",
    },
    el("p", { class: "deal-path-ask-title" }, "Move this deal to ", phase.label, "?"),
    advisories,
    el("input", {
      name: "reason",
      maxlength: "500",
      autocomplete: "off",
      placeholder: "What changed (optional)",
      "aria-label": "What changed (optional)",
    }),
    buttons(`Move to ${phase.label}`),
  );
}
