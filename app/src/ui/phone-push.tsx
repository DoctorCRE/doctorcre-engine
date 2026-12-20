import { createRoot } from "react-dom/client";
import type { PushState } from "./phone-push-model.ts";
import { createPhonePush } from "./phone-push-model.ts";
import { markSaveWhenChanged } from "./settings-save.ts";

const messages: Record<PushState["kind"], string> = {
  off: "Off on this device",
  unsupported: "Not supported here. On iPhone or iPad, use the Home Screen app.",
  denied: "Notifications are blocked. Change this app’s notification permission in your phone or browser settings.",
  pending: "Waiting for permission and server confirmation…",
  unknown: "Registration is unconfirmed. Check the outcome before trying another registration.",
  enabled: "On for this device.",
  revoking: "Turning off this device on the server…",
  "revoke-unknown": "Revocation is unconfirmed. Check the outcome. The browser subscription is retained.",
  "local-cleanup": "Server registration is revoked. Browser cleanup needs another attempt.",
  retired: "Session ended. Sign in again to manage this device.",
};
export function mountPhonePush(element: Element, options: Parameters<typeof createPhonePush>[0]) {
  const root = createRoot(element);
  const model = createPhonePush({
    ...options,
    changed(state) {
      options.changed(state);
      render(state);
    },
  });
  function render(state: PushState) {
    const busy = ["pending", "revoking", "retired", "unsupported"].includes(state.kind);
    const disabling = ["enabled", "revoking", "revoke-unknown", "local-cleanup"].includes(state.kind);
    root.render(
      <section aria-labelledby="phoneAlertsTitle" className="settings-group">
        <h2 id="phoneAlertsTitle">Phone alerts</h2>
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-name" id="browserNotificationsName">
              Alerts on this device
            </span>
            <span className="setting-hint" role="status" aria-live="polite">
              {messages[state.kind]}
            </span>
            {state.kind === "off" && (
              <span className="setting-hint">Also turn on Device push in Notifications and save.</span>
            )}
          </div>
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            aria-describedby="browserNotificationsName"
            disabled={busy}
            onClick={() => void (disabling ? model.disable() : model.enable())}
          >
            {state.kind === "unknown" || state.kind === "revoke-unknown"
              ? "Check outcome"
              : state.kind === "local-cleanup"
                ? "Retry cleanup"
                : disabling
                  ? "Turn off"
                  : "Turn on"}
          </button>
        </div>
      </section>,
    );
  }
  render(model.state());
  return {
    refresh: model.refresh,
    retire: model.retire,
    dispose() {
      model.retire();
      root.unmount();
    },
  };
}

function hidePhonePushControls() {
  for (const selector of ["#phonePush", '.settings-nav a[href="#phonePush"]', 'label[for="deviceOptIn"]']) {
    const node = document.querySelector(selector);
    if (node instanceof HTMLElement) {
      node.hidden = true;
      if (selector === "#phonePush") node.replaceChildren();
    }
  }
}

if (typeof document !== "undefined") hidePhonePushControls();

// This bundle is the Settings page's own script, so it also marks the Notifications section's Save.
const preferences = typeof document === "undefined" ? null : document.getElementById("prefForm");
const preferenceSave = typeof document === "undefined" ? null : document.getElementById("prefSave");
if (preferences instanceof HTMLFormElement && preferenceSave instanceof HTMLButtonElement) {
  markSaveWhenChanged(
    preferences,
    preferenceSave,
    () => !preferences.querySelector('[aria-invalid="true"]') && preferenceSave.textContent === "Save preferences",
  );
}

// Chromium leaves a half-shown band link where it is when Tab reaches it; bring the whole link in.
const band = typeof document === "undefined" ? null : document.querySelector(".settings-nav");
band?.addEventListener("focusin", (event) => {
  if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: "nearest", inline: "nearest" });
});
