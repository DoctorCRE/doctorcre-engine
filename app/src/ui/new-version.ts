import { reportAppFailure } from "./failure-report.ts";

// Attempted per release per tab, so a stale edge that still serves the old navigation cannot reload the tab again.
const ATTEMPTED_KEY = "doctorcre.app-release-refresh:";
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "tel", "url", "number", "password"]);
const EDITABLE_TEXT = '[contenteditable]:not([contenteditable="false"])';

/** Reloads into a newer release only while the tab is hidden and nothing the partner started would be lost. */
export function mountReleaseRefresh(root: Document, reload = () => root.defaultView?.location.reload()): void {
  const win = root.defaultView;
  if (!win) return;

  // The Worker stamps responses with its release ID in Server-Timing.
  const versionOf = (entry: PerformanceEntry | undefined) =>
    entry instanceof win.PerformanceResourceTiming
      ? entry.serverTiming.find((timing) => timing.name === "version")?.description
      : undefined;
  const loaded = versionOf(win.performance.getEntriesByType("navigation")[0]);
  if (!loaded) return;

  const isTextEntry = (node: unknown): node is HTMLElement =>
    (node instanceof win.HTMLInputElement && TEXT_INPUT_TYPES.has(node.type)) ||
    node instanceof win.HTMLTextAreaElement ||
    (node instanceof win.HTMLElement && node.matches(EDITABLE_TEXT));
  const isDraft = (field: HTMLElement) =>
    field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement
      ? field.value !== field.defaultValue
      : Boolean(field.textContent?.trim());

  // Only the partner's typing counts, so values a page fills in itself never hold a release back.
  const typed = new Set<HTMLElement>();
  root.addEventListener(
    "input",
    (event) => {
      if (isTextEntry(event.target)) typed.add(event.target);
    },
    true,
  );
  const partnerBusy = () => {
    if (root.querySelector("dialog[open]") || isTextEntry(root.activeElement)) return true;
    for (const field of typed) {
      if (!field.isConnected) typed.delete(field);
      else if (isDraft(field)) return true;
    }
    return false;
  };

  let pending: string | undefined;
  const refreshWhileHidden = () => {
    if (!pending || root.visibilityState !== "hidden" || partnerBusy()) return;
    try {
      const attempts = win.sessionStorage;
      if (attempts.getItem(ATTEMPTED_KEY + pending) !== null) return;
      attempts.setItem(ATTEMPTED_KEY + pending, "1");
    } catch (error) {
      reportAppFailure("Could not remember the app release refresh.", error);
      return;
    }
    reload();
  };

  new win.PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const version = versionOf(entry);
      if (version && version !== loaded) pending = version;
    }
    refreshWhileHidden();
  }).observe({ type: "resource", buffered: true });
  // eslint-disable-next-line no-restricted-syntax -- Reads nothing; a single listener reloads once per release.
  root.addEventListener("visibilitychange", refreshWhileHidden);
}
