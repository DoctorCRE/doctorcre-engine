import { reportAppFailure } from "./failure-report.ts";

// Attempted per release per tab, so a stale edge that still serves the old navigation cannot reload the tab again.
const ATTEMPTED_KEY = "doctorcre.app-release-refresh:";
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "tel", "url", "number", "password"]);
const EDITABLE_TEXT = '[contenteditable]:not([contenteditable="false"])';

/** Refreshes an idle tab when hidden or when a script from its release is refused. */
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

  const isEditable = (node: unknown): node is HTMLElement =>
    node instanceof win.HTMLElement && node.matches(EDITABLE_TEXT);
  const isTextField = (node: unknown): node is HTMLInputElement | HTMLTextAreaElement =>
    (node instanceof win.HTMLInputElement && TEXT_INPUT_TYPES.has(node.type)) ||
    node instanceof win.HTMLTextAreaElement;
  const isFocusedField = (node: unknown) =>
    node instanceof win.HTMLInputElement ||
    node instanceof win.HTMLTextAreaElement ||
    node instanceof win.HTMLSelectElement ||
    isEditable(node);

  // Frameworks that control a field copy its edited value into defaultValue, so the value from before the first edit is the baseline.
  const baselines = new WeakMap<HTMLElement, string>();
  const typed = new Set<HTMLElement>();
  const isDraft = (field: HTMLElement) =>
    isTextField(field) ? field.value !== baselines.get(field) : Boolean(field.textContent?.trim());

  // Only the partner's typing counts, so values a page fills in itself never hold a release back.
  root.addEventListener(
    "focusin",
    (event) => {
      if (isTextField(event.target) && !typed.has(event.target)) baselines.set(event.target, event.target.value);
    },
    true,
  );
  root.addEventListener(
    "input",
    (event) => {
      const field = event.target;
      if (!isTextField(field) && !isEditable(field)) return;
      if (isTextField(field) && !baselines.has(field)) baselines.set(field, field.defaultValue);
      typed.add(field);
    },
    true,
  );
  root.addEventListener(
    "reset",
    (event) => {
      for (const field of typed)
        if (event.target instanceof win.Node && event.target.contains(field)) typed.delete(field);
    },
    true,
  );
  const partnerBusy = () => {
    if (root.querySelector("dialog[open]") || isFocusedField(root.activeElement)) return true;
    for (const field of typed) {
      if (field.isConnected && isDraft(field)) return true;
      typed.delete(field);
    }
    return false;
  };

  let pending: string | undefined;
  const attemptReload = (version: string | undefined) => {
    if (!version || partnerBusy()) return;
    try {
      const attempts = win.sessionStorage;
      if (attempts.getItem(ATTEMPTED_KEY + version) !== null) return;
      attempts.setItem(ATTEMPTED_KEY + version, "1");
    } catch (error) {
      reportAppFailure("Could not remember the app release refresh.", error);
      return;
    }
    reload();
  };
  const refreshWhileHidden = () => {
    if (root.visibilityState === "hidden") attemptReload(pending);
  };

  new win.PerformanceObserver((list) => {
    let refused: string | undefined;
    for (const entry of list.getEntries()) {
      const version = versionOf(entry);
      if (!version || version === loaded) continue;
      pending = version;
      if ("responseStatus" in entry && entry.responseStatus === 404) {
        const url = URL.parse(entry.name);
        if (url && /^\/js\/[^?#]+\.js\?v=[0-9a-f]{16}$/.test(url.pathname + url.search + url.hash)) refused = version;
      }
    }
    attemptReload(root.visibilityState === "hidden" ? pending : refused);
  }).observe({ type: "resource", buffered: true });
  // eslint-disable-next-line no-restricted-syntax -- Reads nothing; a single listener reloads once per release.
  root.addEventListener("visibilitychange", refreshWhileHidden);
}
