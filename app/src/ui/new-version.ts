import { reportAppFailure } from "./failure-report.ts";

// Answered per release per tab, so a stale edge that still serves the old navigation cannot bring the notice back.
const ANSWERED_KEY = "doctorcre.app-release-answered:";

/** Offers a newer release without reloading; only the partner's click reloads the page. */
export function mountNewVersionNotice(root: Document, reload = () => root.defaultView?.location.reload()): void {
  const win = root.defaultView;
  if (!win) return;

  // The Worker stamps responses with its release ID in Server-Timing.
  const versionOf = (entry: PerformanceEntry | undefined) =>
    entry instanceof win.PerformanceResourceTiming
      ? entry.serverTiming.find((timing) => timing.name === "version")?.description
      : undefined;
  const loaded = versionOf(win.performance.getEntriesByType("navigation")[0]);
  if (!loaded) return;

  let answers: Storage;
  try {
    answers = win.sessionStorage;
  } catch (error) {
    reportAppFailure("Could not access the app release notice memory.", error);
    return;
  }

  const notice = root.createElement("p");
  notice.className = "app-new-version v2-toast";
  notice.setAttribute("role", "status");
  const reloadButton = root.createElement("button");
  reloadButton.type = "button";
  reloadButton.textContent = "Reload";
  const closeButton = root.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "Close new version notice");
  notice.append("A new version is ready · ", reloadButton, closeButton);

  const answer = () => {
    try {
      answers.setItem(ANSWERED_KEY + notice.dataset.version, "1");
    } catch (error) {
      reportAppFailure("Could not remember the app release notice answer.", error);
    }
    notice.remove();
  };
  reloadButton.addEventListener("click", () => {
    answer();
    reload();
  });
  closeButton.addEventListener("click", answer);

  new win.PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const version = versionOf(entry);
      if (!version || version === loaded || answers.getItem(ANSWERED_KEY + version) !== null) continue;
      notice.dataset.version = version;
      if (!notice.isConnected) root.body.append(notice);
    }
  }).observe({ type: "resource", buffered: true });
}
