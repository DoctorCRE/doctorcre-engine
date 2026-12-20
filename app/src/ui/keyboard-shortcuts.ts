import { reportAppFailure } from "./failure-report.ts";
import { navigationItems, switcherUtilityPages } from "./js/routes.ts";
import { blocksShortcut } from "./keyboard-input.ts";

// One owner for the app shell's single-key shortcuts: 'g' sequences, '/',
// '?' and the j/k card traversal. The ⌘/Ctrl+K search key stays in the
// app shell's capture listener; it is listed here only so the help dialog
// shows every shortcut.
const SEQUENCE_MS = 1000;
const GO_TO = { h: "Home", d: "Deals", l: "Leads", c: "Calendar", v: "Vendors" } as const;

const destinations = Object.entries(GO_TO).map(([key, label]) => {
  const item = [...navigationItems, ...switcherUtilityPages].find((page) => page.label === label);
  if (!item) throw new Error(`Missing navigation item ${label}`);
  return { key, label, href: item.href };
});

type Shortcut = { keys: string[]; sequence?: boolean; or?: boolean; description: string };

const shortcuts: Shortcut[] = [
  ...destinations.map(({ key, label }) => ({ keys: ["g", key], sequence: true, description: `Go to ${label}` })),
  { keys: ["/"], description: "Search this page, or open the quick switcher" },
  { keys: ["N"], description: "Quick add" },
  { keys: ["Alt", "J"], description: "Ask Doc about this page" },
  { keys: ["?"], description: "Show keyboard shortcuts" },
  { keys: ["⌘/Ctrl", "K"], description: "Open search" },
  // Reopen last record uses Cmd+Shift+T (or Ctrl+Shift+T off Mac) outside editors and modals.
  { keys: ["⌘/Ctrl", "Shift", "T"], description: "Reopen last record" },
  { keys: ["j", "↓"], or: true, description: "Next card (Home, Deals)" },
  { keys: ["k", "↑"], or: true, description: "Previous card (Home, Deals)" },
  // Enter is the focused open control's own activation: listed, not handled.
  { keys: ["Enter"], description: "Open the selected card" },
  { keys: ["Space"], description: "Open the reading pane" },
  { keys: ["E"], description: "Take the selected action" },
  { keys: ["F"], description: "Open filters" },
  { keys: ["S"], description: "Snooze (Home)" },
];

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"]);

const visible = (element: HTMLElement): boolean =>
  element.getClientRects().length > 0 && !(element instanceof HTMLInputElement && element.disabled);

// Pages mark a card with [data-shortcut-card] and its open control with
// [data-shortcut-open]. A card counts only while its open control is shown.
const CARD = "[data-shortcut-card]";
const CARD_STEP = new Map<string, 1 | -1>([
  ["j", 1],
  ["ArrowDown", 1],
  ["k", -1],
  ["ArrowUp", -1],
]);
const ARROWS = new Set(["ArrowDown", "ArrowUp"]);
const shown = (element: HTMLElement): boolean =>
  element.getClientRects().length > 0 && !element.closest("details:not([open])");

function cardControls(root: Document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CARD)).flatMap((card) => {
    const control = Array.from(card.querySelectorAll<HTMLElement>("[data-shortcut-open]")).find(
      (node) => node.closest(CARD) === card,
    );
    return control && shown(control) ? [control] : [];
  });
}

// Moves focus to the next or previous card's open control, without wrapping.
// With no current card it starts at the first. Returns whether focus moved.
function stepCard(root: Document, step: 1 | -1): boolean {
  const controls = cardControls(root);
  const current = root.activeElement?.closest(CARD);
  const index = current ? controls.findIndex((control) => control.closest(CARD) === current) : -1;
  const target = index < 0 ? controls[0] : controls[index + step];
  if (!target || target === root.activeElement) return false;
  target.focus();
  return root.activeElement === target;
}

// Arrows scroll drawers and menus and belong to an open item or a lifted
// board card, so they step cards only from the page body or from a card's own
// open control. j and k are letters and keep working wherever focus is.
function arrowsStepCards(root: Document): boolean {
  const active = root.activeElement;
  if (!active || active === root.body) return true;
  const onCard = active.matches(CARD) || (active.matches("[data-shortcut-open]") && active.closest(CARD) !== null);
  return onCard && active.closest("[data-lifted]") === null;
}

// Use the row's own save control so the keyboard follows the same write path.
function homeRowShortcut(root: Document, key: string): boolean {
  const action = key === "e" || key === "E" ? "done" : key === "s" || key === "S" ? "snooze" : null;
  if (!action || !arrowsStepCards(root) || root.querySelector(".home-inline-review")) return false;
  const active = root.activeElement;
  if (!(active instanceof HTMLElement) || active === root.body) return false;
  const row = active.closest<HTMLElement>("[data-inbox-row]");
  if (!row || !shown(row)) return false;
  const control = Array.from(
    row.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      ":scope > button.home-done, :scope > .home-done > input[type=checkbox], :scope > .inbox-actions > button",
    ),
  ).find((node) => {
    const text = (node.getAttribute("aria-label") ?? node.textContent)?.replace(/\s+/g, " ").trim() ?? "";
    return (
      !node.disabled &&
      shown(node) &&
      (action === "snooze" ? text === "Snooze" : text === "Mark done" || text === "Done")
    );
  });
  if (!control) return false;
  control.click();
  return true;
}

function renderHelp(root: Document): HTMLDialogElement {
  const dialog = root.createElement("dialog");
  dialog.className = "keyboard-shortcuts";
  dialog.setAttribute("aria-labelledby", "keyboardShortcutsTitle");
  const header = root.createElement("header");
  const title = root.createElement("h2");
  title.id = "keyboardShortcutsTitle";
  title.textContent = "Keyboard shortcuts";
  const close = root.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.setAttribute("aria-label", "Close keyboard shortcuts");
  close.addEventListener("click", () => dialog.close());
  header.append(title, close);
  const table = root.createElement("table");
  const body = root.createElement("tbody");
  for (const shortcut of shortcuts) {
    const row = root.createElement("tr");
    const keys = root.createElement("td");
    shortcut.keys.forEach((key, index) => {
      if (index > 0) keys.append(shortcut.sequence ? " then " : shortcut.or ? " or " : " + ");
      const kbd = root.createElement("kbd");
      kbd.textContent = key;
      keys.append(kbd);
    });
    const description = root.createElement("td");
    description.textContent = shortcut.description;
    row.append(keys, description);
    body.append(row);
  }
  table.append(body);
  dialog.append(header, table);
  return dialog;
}

/** Single keys the shell claims outside text fields; a page that turns typing into input leaves them alone. */
export function isShellKey(key: string): boolean {
  return key === "g" || key === "/" || key === "?" || key.toLowerCase() === "n";
}

/** Tracks the shell's pending 'g'; returns true for the key that finishes that sequence, which the shell owns. */
export function shellSequenceWatcher(): (event: KeyboardEvent) => boolean {
  let pendingG: number | null = null;
  return (event) => {
    if (MODIFIER_KEYS.has(event.key)) return false;
    const live = pendingG !== null && event.timeStamp - pendingG < SEQUENCE_MS;
    pendingG = !live && event.key === "g" && !blocksShortcut(event) ? event.timeStamp : null;
    return live;
  };
}

const singleKeySetting = "doctorcre:single-key-shortcuts";

function singleKeysEnabled(win: Window): boolean {
  try {
    return win.localStorage.getItem(singleKeySetting) !== "off";
  } catch (error) {
    reportAppFailure("Could not read shortcut preference", error);
    return true;
  }
}

export function mountSingleKeySetting(root: Document) {
  const win = root.defaultView;
  const opening = root.getElementById("openOn");
  if (!win || !opening) return;
  const label = root.createElement("label");
  label.className = "setting-row";
  const text = root.createElement("span");
  text.className = "setting-text";
  const name = root.createElement("span");
  name.className = "setting-name";
  name.id = "singleKeySettingName";
  name.textContent = "Single-key shortcuts";
  const hint = root.createElement("span");
  hint.className = "setting-hint";
  hint.id = "singleKeySettingHint";
  hint.textContent = "Use J or K alone on this device";
  text.append(name, hint);
  const control = root.createElement("input");
  control.type = "checkbox";
  control.className = "setting-switch";
  control.setAttribute("role", "switch");
  control.setAttribute("aria-labelledby", name.id);
  control.setAttribute("aria-describedby", hint.id);
  control.checked = singleKeysEnabled(win);
  control.addEventListener("change", () => {
    try {
      win.localStorage.setItem(singleKeySetting, control.checked ? "on" : "off");
    } catch (error) {
      reportAppFailure("Could not save shortcut preference", error);
      control.setAttribute("aria-labelledby", name.id);
      control.setAttribute("aria-describedby", hint.id);
      control.checked = singleKeysEnabled(win);
    }
  });
  label.append(text, control);
  opening.insertBefore(label, root.getElementById("openingPageMessage"));
}

function activateShortcut(root: ParentNode, selector: string): boolean {
  const control = [...root.querySelectorAll<HTMLElement>(selector)].find(
    (node) => shown(node) && !node.matches(":disabled, [aria-disabled='true']") && !node.closest("[inert]"),
  );
  control?.click();
  return Boolean(control);
}

export function mountKeyboardShortcuts({
  root,
  openSearch,
  openAdd,
}: {
  root: Document;
  openSearch: () => unknown;
  openAdd?: (event: KeyboardEvent) => void;
}): {
  dispose(): void;
} {
  const win = root.defaultView;
  if (!win) return { dispose() {} };
  // A pending 'g' is the time it was pressed; the next key reads it against
  // SEQUENCE_MS, so no timer outlives the sequence or the session.
  let pendingG: number | null = null;
  let help: HTMLDialogElement | null = null;
  let disposed = false;

  const showHelp = () => {
    if (help) return;
    const active = root.activeElement;
    const opener = active instanceof HTMLElement && active !== root.body ? active : null;
    const dialog = renderHelp(root);
    dialog.addEventListener("close", () => {
      const restore = !root.activeElement || root.activeElement === root.body || dialog.contains(root.activeElement);
      dialog.remove();
      if (help !== dialog) return;
      help = null;
      if (!restore) return;
      const target = opener?.isConnected ? opener : root.querySelector<HTMLElement>(".quick-switcher-toggle");
      target?.focus();
    });
    help = dialog;
    root.body.append(dialog);
    dialog.showModal();
  };

  const slash = () => {
    const field = Array.from(root.querySelectorAll<HTMLElement>("[data-slash-search]")).find(visible);
    if (field) field.focus();
    else void openSearch();
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (disposed || event.defaultPrevented || MODIFIER_KEYS.has(event.key)) return;
    if (blocksShortcut(event) || (event.key.length === 1 && !singleKeysEnabled(win))) {
      pendingG = null;
      return;
    }
    const modal = root.querySelector("dialog:modal");
    if (
      !event.repeat &&
      event.key.toLowerCase() === "e" &&
      activateShortcut(modal ?? root, "[data-pane-primary]:not(.home-focus-host *)")
    ) {
      event.preventDefault();
      return;
    }
    if (modal) {
      pendingG = null;
      return;
    }
    if (event.repeat) return;
    if (pendingG !== null) {
      const live = event.timeStamp - pendingG < SEQUENCE_MS;
      pendingG = null;
      const destination = live && destinations.find(({ key }) => key === event.key);
      if (destination) {
        event.preventDefault();
        win.location.assign(destination.href);
      }
      if (live) return;
    }
    if (event.key === "g") pendingG = event.timeStamp;
    else if (event.key === "/") {
      event.preventDefault();
      slash();
    } else if (event.key.toLowerCase() === "n") openAdd?.(event);
    else if (event.key === "?") {
      event.preventDefault();
      showHelp();
    } else if (event.key.toLowerCase() === "f") {
      if (activateShortcut(root, "[data-shortcut-filter]")) event.preventDefault();
    } else if (event.key === " ") {
      const focused = root.activeElement;
      const card = focused?.closest(CARD);
      if (
        focused?.matches("[data-shortcut-pane]") ||
        (card && activateShortcut(card, "[data-shortcut-pane]")) ||
        (!focused?.closest("button, a, summary, [role='button']") && activateShortcut(root, "[data-pane-toggle]"))
      ) {
        if (focused instanceof HTMLElement && focused.matches("[data-shortcut-pane]")) focused.click();
        event.preventDefault();
      }
    } else if (homeRowShortcut(root, event.key)) event.preventDefault();
    else {
      const step = CARD_STEP.get(event.key);
      if (!step || (ARROWS.has(event.key) && !arrowsStepCards(root))) return;
      if (stepCard(root, step)) event.preventDefault();
    }
  };

  win.addEventListener("keydown", onKeydown);
  return {
    dispose() {
      disposed = true;
      pendingG = null;
      win.removeEventListener("keydown", onKeydown);
      const dialog = help;
      help = null;
      dialog?.remove();
    },
  };
}

const ARIA_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]:not([hidden])';
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

const isMac = (win: Window) => /Mac|iPhone|iPad/.test(win.navigator.platform);

export function hasOpenModal(doc: Document): boolean {
  try {
    if (doc.querySelector("dialog:modal")) return true;
  } catch (error) {
    // Some DOM engines do not implement :modal.
    if (!(doc.defaultView && error instanceof doc.defaultView.DOMException && error.name === "SyntaxError")) {
      reportAppFailure("Could not check for an open modal.", error);
    }
  }
  return Boolean(doc.querySelector(ARIA_MODAL_SELECTOR));
}

/** Matches Cmd+Shift+T (or Ctrl+Shift+T off Mac) when no editor or modal owns the keyboard. */
export function isReopenRecordShortcut(event: KeyboardEvent, doc: Document = document): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return false;
  if (!event.shiftKey || event.altKey || event.key.toLowerCase() !== "t") return false;
  const win = doc.defaultView;
  const mac = win ? isMac(win) : true;
  const chord = (event.metaKey && !event.ctrlKey) || (!mac && event.ctrlKey && !event.metaKey);
  if (!chord || hasOpenModal(doc)) return false;
  const ElementCtor = win?.Element ?? Element;
  const inEditor = (node: EventTarget | null) =>
    node instanceof ElementCtor && Boolean(node.closest(EDITABLE_SELECTOR));
  return !inEditor(event.target) && !inEditor(doc.activeElement);
}

export type ReopenLastRecordOptions<T> = {
  doc: Document;
  button?: HTMLButtonElement;
  hostKey: () => string;
  isOpen: () => boolean;
  canReopen?: () => boolean;
  reopen: (record: T) => void;
};

/** Host-scoped in-memory last-closed record slot for Cmd+Shift+T. */
export function createReopenLastRecord<T>(options: ReopenLastRecordOptions<T>) {
  const { doc } = options;
  const win = doc.defaultView;
  let slot: { hostKey: string; record: T } | null = null;

  const available = () => {
    if (!slot || options.isOpen()) return null;
    if (options.canReopen && !options.canReopen()) return null;
    return slot.hostKey === options.hostKey() ? slot : null;
  };

  const trigger = () => {
    const current = available();
    if (!current) return false;
    options.reopen(current.record);
    return true;
  };

  // Leads still supplies and refreshes its old header button.
  const refresh = () => options.button?.remove();
  refresh();
  const clear = () => {
    slot = null;
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (isReopenRecordShortcut(event, doc) && trigger()) event.preventDefault();
  };
  win?.addEventListener("keydown", onKeydown);
  win?.addEventListener("pagehide", clear);
  win?.addEventListener("doctorcre-session-invalidated", clear);

  return {
    remember(record: T, hostKey = options.hostKey()) {
      slot = { hostKey, record };
    },
    clear,
    refresh,
    dispose() {
      clear();
      win?.removeEventListener("keydown", onKeydown);
      win?.removeEventListener("pagehide", clear);
      win?.removeEventListener("doctorcre-session-invalidated", clear);
    },
  };
}
