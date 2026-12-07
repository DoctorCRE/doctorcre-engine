import { reportAppFailure } from "./failure-report.ts";

const RELOAD_KEY = "doctorcre.app-reloaded-for:";
const DIALOGS = 'dialog[open], [role="dialog"]:not(dialog), [role="alertdialog"]:not(dialog)';
const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function mountVersionReload(root: Document, reload = () => root.defaultView?.location.reload()): void {
  const win = root.defaultView;
  if (!win) return;

  // The Worker stamps responses with its release ID in Server-Timing.
  const versionOf = (entry: PerformanceEntry | undefined) =>
    entry instanceof win.PerformanceResourceTiming
      ? entry.serverTiming.find((timing) => timing.name === "version")?.description
      : undefined;
  const loaded = versionOf(win.performance.getEntriesByType("navigation")[0]);
  if (!loaded) return;

  let reloads: Storage;
  try {
    reloads = win.sessionStorage;
  } catch (error) {
    reportAppFailure("Could not access the app reload guard.", error);
    return;
  }

  let pending: string | undefined;
  let frame: number | undefined;
  let listeners: AbortController | undefined;
  const dialogs = new win.MutationObserver(recheck);

  function recheck() {
    if (!win || !pending || frame !== undefined) return;
    // eslint-disable-next-line no-restricted-syntax -- A single frame lets focus reach its next target before we check it.
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      tryReload();
    });
  }

  function tryReload() {
    if (!win || !pending) return;
    const active = root.activeElement;
    const editing =
      (active instanceof win.HTMLElement && active.isContentEditable) ||
      (active instanceof win.HTMLTextAreaElement && !active.readOnly) ||
      (active instanceof win.HTMLInputElement && !active.readOnly && !NON_TEXT_INPUTS.has(active.type));
    if (editing || Array.from(root.querySelectorAll(DIALOGS)).some((dialog) => dialog.getClientRects().length)) return;

    const key = RELOAD_KEY + pending;
    pending = undefined;
    dialogs.disconnect();
    listeners?.abort();
    listeners = undefined;
    if (reloads.getItem(key) !== null) return;
    resources.disconnect();
    try {
      reloads.setItem(key, "1");
    } catch (error) {
      reportAppFailure("Could not record the app release attempted by this tab.", error);
      return;
    }
    reload();
  }

  const resources = new win.PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const version = versionOf(entry);
      if (version && version !== loaded && reloads.getItem(RELOAD_KEY + version) === null) pending = version;
    }
    tryReload();
    if (!pending || listeners) return;

    listeners = new win.AbortController();
    const options = { signal: listeners.signal };
    root.addEventListener("focusout", recheck, options);
    // eslint-disable-next-line no-restricted-syntax -- Rechecks only while a reload is deferred. No network reads.
    root.addEventListener("visibilitychange", recheck, options);
    // eslint-disable-next-line no-restricted-syntax -- Rechecks only while a reload is deferred. No network reads.
    win.addEventListener("focus", recheck, options);
    dialogs.observe(root.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "hidden", "role", "class", "style"],
    });
  });
  resources.observe({ type: "resource", buffered: true });
}
