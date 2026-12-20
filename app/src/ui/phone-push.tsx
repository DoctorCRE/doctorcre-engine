import { focusManager } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import type { PushState } from "./phone-push-model.ts";
import { createPhonePush } from "./phone-push-model.ts";
import { markSaveWhenChanged } from "./settings-save.ts";

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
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
function notice(element: Element, text: string) {
  const card = document.createElement("section");
  card.className = "settings-group";
  card.setAttribute("aria-labelledby", "phoneAlertsTitle");
  const heading = document.createElement("h2");
  heading.id = "phoneAlertsTitle";
  heading.textContent = "Phone alerts";
  const title = document.createElement("span");
  title.className = "setting-name";
  title.textContent = "Alerts on this device";
  const line = document.createElement("span");
  line.className = "setting-hint";
  line.textContent = text;
  const row = document.createElement("div");
  row.className = "setting-row";
  const copy = document.createElement("div");
  copy.className = "setting-text";
  copy.append(title, line);
  row.append(copy);
  card.append(heading, row);
  element.replaceChildren(card);
}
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

function setPhonePushVisible(element: Element, visible: boolean) {
  if (element instanceof HTMLElement) element.hidden = !visible;
  for (const selector of ['.settings-nav a[href="#phonePush"]', 'label[for="deviceOptIn"]']) {
    const node = document.querySelector(selector);
    if (node instanceof HTMLElement) node.hidden = !visible;
  }
  window.dispatchEvent(new CustomEvent("doctorcre-phone-push-availability", { detail: { available: visible } }));
}

async function start(element: Element) {
  const lifetime = new AbortController();
  let view: ReturnType<typeof mountPhonePush> | undefined;
  let configured = false;
  let availabilityReported = false;
  const hideUnconfigured = () => {
    element.replaceChildren();
    if (!availabilityReported) {
      availabilityReported = true;
      setPhonePushVisible(element, false);
    }
  };
  const retire = () => {
    lifetime.abort();
    if (view) view.retire();
    else if (configured) notice(element, "Session ended. Sign in again to manage this device.");
    else hideUnconfigured();
  };
  addEventListener("doctorcre-offline-session-revoked", retire);
  addEventListener("storage", (event) => {
    if (event.key === "doctorcre-session-epoch-v1") retire();
  });
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "doctorcre-session-revoked") retire();
  });
  const read = async (path: string) => {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]),
    });
    if ([401, 403].includes(response.status)) retire();
    if (!response.ok) throw Error("Unavailable");
    const value: unknown = await response.json();
    return value;
  };
  try {
    const session = await read("/auth/session");
    if (
      !object(session) ||
      !object(session.actor) ||
      typeof session.actor.slug !== "string" ||
      typeof session.csrf_token !== "string"
    )
      throw Error("Session unavailable");
    const token = session.csrf_token;
    async function call(verb: "config" | "devices" | "register" | "revoke", args?: Record<string, string | number>) {
      if (args) {
        const current = await read("/auth/session");
        if (!object(current) || current.csrf_token !== token) {
          retire();
          throw Error("Session changed");
        }
      }
      const response = await fetch(`/api/engine/phone-push/${verb}`, {
        method: args ? "POST" : "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        ...(args && {
          headers: { "content-type": "application/json", "x-carr-csrf": token },
          body: JSON.stringify(args),
        }),
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]),
      });
      if ([401, 403].includes(response.status)) retire();
      const result: unknown = await response.json();
      if (!response.ok) throw Error(object(result) && typeof result.error === "string" ? result.error : "Unavailable");
      return result;
    }
    let config: unknown;
    try {
      config = await call("config");
    } catch {
      hideUnconfigured();
      return;
    }
    if (
      !object(config) ||
      config.ok !== true ||
      config.schema_version !== "web-push-config.v1" ||
      typeof config.vapid_key_version !== "string" ||
      !/^[A-Za-z0-9_-]{1,32}$/.test(config.vapid_key_version) ||
      typeof config.public_key !== "string" ||
      !/^B[A-Za-z0-9_-]{86}$/.test(config.public_key)
    ) {
      hideUnconfigured();
      return;
    }
    if (lifetime.signal.aborted) {
      hideUnconfigured();
      return;
    }
    configured = true;
    availabilityReported = true;
    setPhonePushVisible(element, true);
    const key = Uint8Array.from(atob(config.public_key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const keyVersion = config.vapid_key_version;
    const storageKey = `doctorcre-push-installation-v1:${session.actor.slug}`;
    let installation = localStorage.getItem(storageKey);
    if (!installation || !/^[a-f0-9-]{36}$/.test(installation)) {
      installation = crypto.randomUUID();
      localStorage.setItem(storageKey, installation);
    }
    const supported = () =>
      isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in globalThis &&
      "Notification" in globalThis &&
      (!/iPad|iPhone|iPod/.test(navigator.userAgent) || matchMedia("(display-mode: standalone)").matches);
    if (supported()) {
      notice(element, "Preparing phone notifications…");
      try {
        await Promise.race([
          navigator.serviceWorker.register("/sw.js", { scope: "/" }).then(() => navigator.serviceWorker.ready),
          new Promise<never>((_, reject) => {
            AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]).addEventListener(
              "abort",
              () => reject(Error("Notification worker unavailable")),
              { once: true },
            );
          }),
        ]);
      } catch {
        if (!lifetime.signal.aborted) notice(element, "Phone notification setup failed. Reopen Settings to try again.");
        return;
      }
      if (lifetime.signal.aborted) return;
    }
    const fingerprint = async () => {
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      const data = subscription?.toJSON();
      if (!data?.endpoint || !data.keys?.p256dh || !data.keys.auth) return null;
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([data.endpoint, data.keys.p256dh, data.keys.auth])),
      );
      return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
    };
    view = mountPhonePush(element, {
      async inspect() {
        const response = await call("devices");
        if (
          !object(response) ||
          response.ok !== true ||
          response.schema_version !== "web-push-registry.v1" ||
          !Array.isArray(response.subscriptions)
        )
          throw Error("Unknown registry");
        const row: unknown = response.subscriptions.find(
          (r: unknown) => object(r) && r.installation_id === installation,
        );
        if (row === undefined) return { generation: 0, active: false, matching: false };
        if (
          !object(row) ||
          typeof row.generation !== "number" ||
          !Number.isSafeInteger(row.generation) ||
          row.generation < 1 ||
          !["active", "revoked", "expired"].includes(String(row.state))
        )
          throw Error("Unknown registry");
        const hash = await fingerprint();
        return {
          generation: row.generation,
          active: row.state === "active",
          matching: hash !== null && hash === row.subscription_hash && row.vapid_key_version === keyVersion,
        };
      },
      call,
      keyVersion,
      installation,
      supported,
      changed() {},
      permission: () => Notification.permission,
      requestPermission: () => Notification.requestPermission(),
      async subscribe() {
        const registration = await navigator.serviceWorker.ready;
        const { pushManager } = registration;
        let subscription = await pushManager.getSubscription();
        if (subscription) {
          const subscribedKey = subscription.options.applicationServerKey;
          if (
            !subscribedKey ||
            subscribedKey.byteLength !== key.length ||
            !new Uint8Array(subscribedKey).every((byte, index) => key[index] === byte)
          ) {
            if (!(await subscription.unsubscribe())) throw Error("Notification key changed");
            subscription = null;
          }
        }
        subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const data = subscription.toJSON();
        if (!data.endpoint || !data.keys?.p256dh || !data.keys.auth) throw Error("Subscription unavailable");
        return { endpoint: data.endpoint, p256dh: data.keys.p256dh, auth: data.keys.auth };
      },
      async unsubscribe() {
        return await (await navigator.serviceWorker.ready).pushManager
          .getSubscription()
          .then((subscription) => subscription?.unsubscribe() ?? true);
      },
    });
    await view.refresh();
    let foregroundReads = 0;
    const stopForeground = focusManager.subscribe((focused) => {
      if (focused && ++foregroundReads <= 20) void view?.refresh();
    });
    addEventListener("pagehide", stopForeground, { once: true });
  } catch {
    if (configured) {
      if (!lifetime.signal.aborted) notice(element, "Sign in and reconnect to manage phone notifications.");
    } else {
      hideUnconfigured();
    }
  }
}
const element =
  typeof document === "undefined"
    ? null
    : document.querySelector("html:is([data-updates-from-engine], [data-deals-saves-from-engine]) #phonePush");
if (element) void start(element);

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
