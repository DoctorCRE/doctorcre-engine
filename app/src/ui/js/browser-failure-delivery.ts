import type { BrowserFailureReport } from "../../../../shared/browser-failure-wire.ts";

export type FailureSession = {
  readonly revoked: boolean;
  readonly readOnly: boolean;
  readonly cachedCsrfToken: string | null;
};

export function browserFailureDelivery(win: Pick<Window, "fetch">, currentSession: () => FailureSession | null) {
  return async (report: BrowserFailureReport): Promise<void> => {
    const session = currentSession();
    const csrfToken = session && !session.revoked && !session.readOnly ? session.cachedCsrfToken : null;
    if (!csrfToken) return;
    // Bypasses the session boundary: a refused report must never recheck or end the partner's view.
    await win.fetch("/api/engine/browser-failures", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "x-carr-csrf": csrfToken,
        "x-requested-with": "XMLHttpRequest",
      },
      body: JSON.stringify(report),
    });
  };
}
