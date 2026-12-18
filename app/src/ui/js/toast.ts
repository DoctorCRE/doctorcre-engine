// Visible about five seconds in all: the hold, then the fade.
const SUCCESS_HOLD_MS = 4_910;
const FADE_MS = 90;

type ToastState = {
  node: HTMLElement;
  timers: Parameters<typeof clearTimeout>[0][];
  undo?: HTMLButtonElement;
  observer?: MutationObserver;
};
export type ToastOptions = {
  eventId?: string | null | undefined;
  onUndo?: (() => void) | null | undefined;
  error?: boolean | undefined;
  preserveUndo?: boolean | undefined;
};

let active: ToastState | null = null;

function unrefTimer(handle: unknown): void {
  if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") {
    handle.unref();
  }
}

function timer(callback: () => void, delay: number, state: ToastState) {
  // eslint-disable-next-line no-restricted-syntax -- Each toast schedules a max of two callbacks: 4910ms hold then 90ms fade, or one 5000ms undo expiry; replacement calls clearTimeout for all handles.
  const handle = setTimeout(callback, delay);
  unrefTimer(handle);
  state.timers.push(handle);
  return handle;
}

function remove(state: ToastState) {
  for (const handle of state.timers) clearTimeout(handle);
  state.timers.length = 0;
  state.observer?.disconnect();
  state.node.remove();
  if (active === state) active = null;
}

function place(state: ToastState, doc: Document) {
  const modals = [...doc.querySelectorAll("dialog[open]")].filter((dialog) => dialog.matches(":modal"));
  const focused = modals.find((dialog) => dialog.contains(doc.activeElement));
  const host = focused || modals.at(-1) || doc.body;
  if (state.node.parentElement !== host) host.append(state.node);
  // A popover escapes the detail panel's transformed, scrolling containing block.
  // It stays a modal descendant so its actions remain in the modal focus scope.
  if (typeof state.node.showPopover === "function" && !state.node.matches(":popover-open")) state.node.showPopover();
}

function toastButton(doc: Document, text: string) {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "receipt-undo v2-btn v2-btn--ghost";
  button.textContent = text;
  return button;
}

function addUndo(state: ToastState, doc: Document, eventId: string | null | undefined, onUndo: (() => void) | null) {
  const receiptUndo = eventId !== null && eventId !== undefined && String(eventId);
  if (!receiptUndo && !onUndo) return null;
  const undo = toastButton(doc, "Undo");
  if (receiptUndo) undo.dataset.undo = String(eventId);
  else
    undo.addEventListener(
      "click",
      () => {
        remove(state);
        onUndo?.();
      },
      { once: true },
    );
  state.node.append(undo);
  state.undo = undo;
  return undo;
}

function addClose(state: ToastState, doc: Document) {
  const close = toastButton(doc, "Close");
  close.dataset.toastClose = "";
  close.setAttribute("aria-label", "Dismiss notification");
  close.addEventListener("click", () => remove(state), { once: true });
  state.node.append(close);
}

function toastNode(doc: Document, message: unknown, error: boolean) {
  const node = doc.createElement("div");
  node.id = "toast";
  node.dataset.transient = "";
  node.className = "toast show v2-toast";
  node.dataset.tone = error ? "danger" : "ok";
  node.dataset.status = error ? "danger" : "ok";
  node.setAttribute("role", error ? "alert" : "status");
  node.setAttribute("aria-atomic", "true");
  const glyph = doc.createElement("span");
  glyph.className = "v2-status-glyph";
  glyph.setAttribute("aria-hidden", "true");
  const text = doc.createElement("span");
  text.textContent = String(message ?? "");
  node.append(glyph, text);
  return node;
}

function schedule(state: ToastState, error: boolean, undo: HTMLButtonElement | null) {
  if (!error) {
    timer(
      () => {
        if (active !== state) return;
        state.node.classList.add("is-leaving");
        timer(() => remove(state), FADE_MS, state);
      },
      SUCCESS_HOLD_MS,
      state,
    );
  } else if (undo)
    timer(
      () => {
        if (active === state) undo.disabled = true;
      },
      SUCCESS_HOLD_MS + FADE_MS,
      state,
    );
}

/** `eventId` offers the change-receipt Undo; `onUndo` offers an Undo the caller performs. */
export function showToast(
  message: string,
  { eventId = null, onUndo = null, error = false, preserveUndo = false }: ToastOptions = {},
): HTMLElement | null {
  const doc = globalThis.document;
  if (!doc?.body) return null;
  if (preserveUndo && !eventId && !error && active?.undo && !active.undo.disabled) return active.node;
  if (active) remove(active);
  doc.querySelectorAll(".toast").forEach((node) => {
    node.remove();
  });

  const state: ToastState = { node: toastNode(doc, message, error), timers: [] };
  active = state;
  const undo = addUndo(state, doc, eventId, onUndo);
  if (error) addClose(state, doc);

  if (typeof state.node.showPopover === "function") state.node.setAttribute("popover", "manual");
  place(state, doc);
  const observer = new (doc.defaultView ?? globalThis).MutationObserver(() => place(state, doc));
  state.observer = observer;
  // childList: a dialog removed while still open would otherwise take the toast with it.
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  schedule(state, error, undo);
  return state.node;
}
