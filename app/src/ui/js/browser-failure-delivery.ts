import type { BrowserFailureReport } from "../../../../shared/browser-failure-wire.ts";

export type FailureSession = {
  readonly revoked: boolean;
  readonly readOnly: boolean;
  verify(options: { fresh: false }): Promise<{ readonly csrf_token: string }>;
};

export function browserFailureDelivery(win: Pick<Window, "fetch">, currentSession: () => FailureSession | null) {
  return async (report: BrowserFailureReport): Promise<void> => {
    const session = currentSession();
    if (!session || session.revoked || session.readOnly) return;
    const verified = await session.verify({ fresh: false });
    if (session.revoked || session.readOnly || !verified.csrf_token) return;
    // Bypasses the session boundary: a refused report must never recheck or end the partner's view.
    await win.fetch("/api/engine/browser-failures", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "x-carr-csrf": verified.csrf_token,
        "x-requested-with": "XMLHttpRequest",
      },
      body: JSON.stringify(report),
    });
  };
}
