// The command dock: the one place a person sees what their last few commands
// did, and the only surface that offers the reconcile for an unanswered one.
//
// Everything decided lives in command-feedback.ts. This is the adapter: it
// keeps the per-operation summaries a page maintains, renders receipt views, and turns a click into one of three callbacks. It
// re-renders only when the rendered signature changes, so a dock that is
// already correct is left alone and a focused button keeps its focus.
//
import {
  type CommandReceiptInput,
  type CommandReceiptView,
  commandDockHtml,
  commandReceiptView,
} from "./command-feedback.ts";
import { domElements } from "./navigation.ts";
import { showToast } from "./toast.ts";

export type DockEntry = CommandReceiptInput & {
  operationKey: string;
  summary: string;
  dismissed: boolean;
};

type DockActionHandler = (operationKey: string, entry: Partial<DockEntry> & { operationKey: string }) => void;

export type CommandDockOptions = {
  root?: HTMLElement | null | undefined;
  onDispatch?: DockActionHandler | null | undefined;
  onReconcile?: DockActionHandler | null | undefined;
  onUndo?: DockActionHandler | null | undefined;
  onReload?: DockActionHandler | null | undefined;
  actionable?: ((operationKey: string | undefined) => boolean) | undefined;
};

type ElementFactory = ReturnType<typeof domElements>["el"];

function dockAction(view: CommandReceiptView): [string, string, string] | null {
  if (view.reload) return ["reload", "Reload deal", "btn-quiet"];
  if (view.state === "refused" && view.canDispatch !== false) return ["dispatch", "Try again", "btn-quiet"];
  if (view.state === "unknown") return ["reconcile", "Check outcome", "btn-secondary"];
  return null;
}

function receipt(el: ElementFactory, view: CommandReceiptView): HTMLElement {
  const attributes = { "data-op": view.operationKey };
  const action = dockAction(view);
  return el(
    "div",
    { class: "receipt", role: "status", "data-state": view.state, ...attributes },
    el("span", { class: "receipt-badge" }, view.label),
    el("div", null, el("b", null, view.summary), el("small", null, view.detail)),
    el(
      "div",
      null,
      action
        ? el(
            "button",
            {
              type: "button",
              class: `btn ${action[2]}`,
              ...attributes,
              "data-event": action[0],
            },
            action[1],
          )
        : null,
    ),
  );
}

/**
 * How many entries the dock keeps before it starts forgetting.
 *
 * Orchestrator ruling 2026-09-17: only CONFIRMED receipts are evicted, oldest
 * first. Pending, refused and unknown entries are never evicted — they are the
 * outstanding work a person still has to resolve — so the Map may exceed this
 * cap while unresolved work is outstanding.
 */
export const DOCK_ENTRY_CAP = 50;

// `actionable(operationKey)` hides an entry's action while the page cannot send
// it (a switched-off feature); the receipt itself stays visible. Call render()
// when the answer changes. Hiding is presentation: the page's dispatch still
// enforces its own gate.
export function createCommandDock({
  root,
  onDispatch = null,
  onReconcile = null,
  onUndo = null,
  onReload = null,
  actionable = () => true,
}: CommandDockOptions = {}) {
  // Insertion order IS display order: a Map preserves it, and re-recording an
  // operation updates it in place rather than moving it to the front.
  const entries = new Map<string, DockEntry>();
  let signature: string | null = null;
  let wired = false;

  const views = (): CommandReceiptView[] =>
    [...entries.values()]
      .filter((entry) => !entry.dismissed && commandReceiptView(entry).state !== "confirmed")
      .map(commandReceiptView);

  function present(): void {
    if (!root) return;
    for (const item of root.querySelectorAll<HTMLElement>(".receipt[data-op]")) {
      const op = item.dataset.op;
      const entry = op !== undefined ? entries.get(op) : undefined;
      if (!entry) continue;
      const state = commandReceiptView(entry).state;
      if (!["refused", "unknown"].includes(state) || item.querySelector("[data-dock-close]")) continue;
      const close = root.ownerDocument.createElement("button");
      close.type = "button";
      close.className = "btn btn-quiet receipt-dismiss";
      close.dataset.dockClose = "";
      close.dataset.op = entry.operationKey;
      close.setAttribute("aria-label", `Dismiss ${entry.summary || "command notification"}`);
      close.textContent = "Close";
      item.lastElementChild?.append(close);
    }
  }

  function render(): string {
    if (!root) return "";
    const current = views();
    const html = commandDockHtml(current);
    if (html !== signature) {
      signature = html;
      const { el } = domElements(root.ownerDocument);
      root.replaceChildren(...current.slice(-4).map((view) => receipt(el, view)));
    }
    present();
    for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-op][data-event]")) {
      button.hidden = !actionable(button.dataset.op);
    }
    return html;
  }

  /**
   * What the dock shows for one operation. `status` is a kernel status and
   * `state` a feedback state; a caller may pass either, and the kernel decides.
   */
  // eslint-disable-next-line no-restricted-syntax -- Only an explicit dock-button action can request retry; recording the entry does not dispatch it.
  function record(
    operationKey: string,
    {
      summary = "",
      status = null,
      state = null,
      reason = null,
      // eslint-disable-next-line no-restricted-syntax -- Parameter retains retry display metadata only; it sends no requests.
      retry = false,
      undo = false,
      reload = false,
      canDispatch = true,
      request = null,
    }: Omit<CommandReceiptInput, "status" | "state"> & {
      status?: string | null | undefined;
      state?: string | null | undefined;
    } = {},
  ): DockEntry | undefined {
    const previous = entries.get(operationKey);
    const previousState = previous?.operationKey ? commandReceiptView(previous).state : null;
    const next: DockEntry = {
      ...previous,
      operationKey,
      summary: summary || previous?.summary || "",
      status: status ?? undefined,
      state: state ?? undefined,
      reason,
      // eslint-disable-next-line no-restricted-syntax -- This entry only retains retry metadata for rendering; it sends no requests.
      retry,
      undo,
      reload,
      canDispatch,
      request: request || previous?.request || null,
      dismissed: false,
    };
    const nextState = commandReceiptView(next).state;
    entries.set(operationKey, next);
    if (nextState === "confirmed" && previousState !== "confirmed" && root) {
      showToast(next.summary || "Change confirmed", { preserveUndo: true });
    }
    evict();
    render();
    return entries.get(operationKey);
  }

  /**
   * Insertion order IS age order, so the first confirmed entry the walk finds
   * is the oldest one that may go. When nothing confirmed is left, the dock
   * stays over the cap rather than dropping work still owed an answer.
   */
  function evict(): void {
    // eslint-disable-next-line no-restricted-syntax -- Eviction removes one confirmed entry per iteration until DOCK_ENTRY_CAP (50), or returns when none remain; zero reads.
    while (entries.size > DOCK_ENTRY_CAP) {
      let oldestConfirmed: string | null = null;
      for (const [key, entry] of entries) {
        if (commandReceiptView(entry).state === "confirmed") {
          oldestConfirmed = key;
          break;
        }
      }
      if (oldestConfirmed === null) return;
      entries.delete(oldestConfirmed);
    }
  }

  function forget(operationKey: string): void {
    entries.delete(operationKey);
    render();
  }

  const handlers: Record<string, DockActionHandler | null> = {
    dispatch: onDispatch,
    reconcile: onReconcile,
    undo: onUndo,
    reload: onReload,
  };

  function handleDismiss(close: HTMLButtonElement): void {
    const operationKey = close.dataset.op;
    const entry = operationKey !== undefined ? entries.get(operationKey) : undefined;
    if (!entry || !["refused", "unknown"].includes(commandReceiptView(entry).state)) return;
    entry.dismissed = true;
    render();
  }

  function handleAction(button: HTMLButtonElement): void {
    const operationKey = button.dataset.op;
    if (operationKey === undefined) return;
    const entry = entries.get(operationKey) || { operationKey };
    const eventName = button.dataset.event ?? "";
    const handler = Object.hasOwn(handlers, eventName) ? handlers[eventName] : null;
    if (typeof handler === "function") handler(operationKey, entry);
  }

  function mount(): void {
    if (!root || wired) return;
    wired = true;
    root.addEventListener("click", (event) => {
      const elCtor = root.ownerDocument.defaultView?.Element ?? (typeof Element === "function" ? Element : null);
      const target = elCtor && event.target instanceof elCtor ? event.target : null;
      if (!target) return;
      const close = target.closest<HTMLButtonElement>("button[data-dock-close][data-op]");
      if (close && root.contains(close)) {
        handleDismiss(close);
        return;
      }
      const button = target.closest<HTMLButtonElement>("button[data-op][data-event]");
      if (button && root.contains(button)) handleAction(button);
    });
    render();
  }

  return { record, forget, render, mount, entries };
}
