import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { JSDOM } from "jsdom";

import { BUSINESS_TIME_ZONE, meetingTime } from "../js/business-date.js";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const model: unknown = await import(import.meta.resolve("../js/notifications-model.js"));
if (typeof model !== "object" || model === null) throw new Error("Expected notification model exports");

type PreferenceApi = {
  view: { preference: unknown };
  setDraft(version: number): void;
  setClient(client: {
    notificationPreferences(): Promise<unknown>;
    setNotificationPreference(): Promise<unknown>;
  }): void;
  savePreference(args: { device_opt_in: boolean }): Promise<unknown>;
};
function isPreferenceApi(value: unknown): value is PreferenceApi {
  return (
    typeof value === "object" &&
    value !== null &&
    "view" in value &&
    typeof value.view === "object" &&
    value.view !== null &&
    "setDraft" in value &&
    typeof value.setDraft === "function" &&
    "setClient" in value &&
    typeof value.setClient === "function" &&
    "savePreference" in value &&
    typeof value.savePreference === "function"
  );
}

type Navigation = {
  domElements: (doc: Document) => unknown;
};
function isNavigation(value: unknown): value is Navigation {
  return (
    typeof value === "object" && value !== null && "domElements" in value && typeof value.domElements === "function"
  );
}
const navigation: unknown = await import(import.meta.resolve("../js/navigation.js"));
if (!isNavigation(navigation)) throw new Error("Missing expected exports from ../js/navigation.js");
const { domElements } = navigation;

type Shell = {
  renderNotificationBadge: (count: unknown, badge: HTMLElement | null) => void;
};
function isShell(value: unknown): value is Shell {
  return (
    typeof value === "object" &&
    value !== null &&
    "renderNotificationBadge" in value &&
    typeof value.renderNotificationBadge === "function"
  );
}
const shell: unknown = await import(import.meta.resolve("../js/shell.js"));
if (!isShell(shell)) throw new Error("Missing expected exports from ../js/shell.js");
const { renderNotificationBadge } = shell;

type Uuid = {
  uuidv4: () => string;
};
function isUuid(value: unknown): value is Uuid {
  return typeof value === "object" && value !== null && "uuidv4" in value && typeof value.uuidv4 === "function";
}
const uuid: unknown = await import(import.meta.resolve("../js/uuid.js"));
if (!isUuid(uuid)) throw new Error("Missing expected exports from ../js/uuid.js");
const { uuidv4 } = uuid;

type CommandFeedback = {
  performCommand: (...args: unknown[]) => Promise<unknown>;
};
function isCommandFeedback(value: unknown): value is CommandFeedback {
  return (
    typeof value === "object" &&
    value !== null &&
    "performCommand" in value &&
    typeof value.performCommand === "function"
  );
}
const commandFeedback: unknown = await import(import.meta.resolve("../js/command-feedback.mjs"));
if (!isCommandFeedback(commandFeedback)) throw new Error("Missing expected exports from ../js/command-feedback.mjs");
const { performCommand } = commandFeedback;

type JsdomHarnessModule = {
  openDom: (html: string, options: ConstructorParameters<typeof JSDOM>[1]) => JSDOM;
};
function isJsdomHarnessModule(value: unknown): value is JsdomHarnessModule {
  return typeof value === "object" && value !== null && "openDom" in value && typeof value.openDom === "function";
}
const jsdomHarnessModule: unknown = await import(import.meta.resolve("./jsdom-harness.mjs"));
if (!isJsdomHarnessModule(jsdomHarnessModule)) throw new Error("Missing expected exports from ./jsdom-harness.mjs");
const { openDom } = jsdomHarnessModule;
const html = await readFile(new URL("../settings.html", import.meta.url), "utf8");
const source = (await readFile(new URL("../js/notifications.js", import.meta.url), "utf8"))
  .replace(/^import[\s\S]*?from ["'][^"']+["'];/gm, "")
  .replace(/^boot\(\);$/m, "")
  .replace(/^export \{ view \};$/m, "");
test("S2 preference submission checks current version, keeps the draft and requires another reviewed save", async () => {
  const dom = openDom(html, { url: "https://example.test/settings", runScripts: "outside-only" }),
    w = dom.window;
  Object.assign(w, model, {
    domElements: () => domElements(w.document),
    performCommand,
    uuidv4,
    meetingTime,
    BUSINESS_TIME_ZONE,
    renderNotificationBadge: (count: unknown) =>
      renderNotificationBadge(count, w.document.getElementById("navUnreadBadge")),
  });
  const prefApi: unknown = w.eval(
    source +
      "\nglobalThis.prefApi={savePreference,view,setClient:value=>client=value,setDraft:version=>{dirty=true;draftBaseVersion=version;}};",
  );
  if (!isPreferenceApi(prefApi)) throw new Error("Expected preference editor controls");
  const old = {
    ok: true,
    exists: true,
    version: 3,
    device_opt_in: false,
    quiet_hours_start: null,
    quiet_hours_end: null,
    timezone: "UTC",
  };
  const latest = { ...old, version: 4, device_opt_in: true };
  let writes = 0;
  prefApi.view.preference = { state: "read", payload: old };
  prefApi.setDraft(3);
  required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked = false;
  prefApi.setClient({
    notificationPreferences: async () => latest,
    setNotificationPreference: async () => {
      writes++;
      return { ok: true };
    },
  });
  await prefApi.savePreference({ device_opt_in: false });
  assert.equal(writes, 0);
  assert.equal(required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked, false);
  assert.match(required(required(w.document.getElementById("prefSummary")).textContent), /on/);
  assert.match(required(required(w.document.getElementById("prefMessage")).textContent), /changed.*review/i);
});

test("S2 a preference CAS conflict after the fresh read keeps the draft beside current saved values", async () => {
  const dom = openDom(html, { url: "https://example.test/settings", runScripts: "outside-only" }),
    w = dom.window;
  Object.assign(w, model, {
    domElements: () => domElements(w.document),
    performCommand,
    uuidv4,
    meetingTime,
    BUSINESS_TIME_ZONE,
    renderNotificationBadge: (count: unknown) =>
      renderNotificationBadge(count, w.document.getElementById("navUnreadBadge")),
  });
  const prefApi: unknown = w.eval(
    source +
      "\nglobalThis.prefApi={savePreference,view,setClient:value=>client=value,setDraft:version=>{dirty=true;draftBaseVersion=version;}};",
  );
  if (!isPreferenceApi(prefApi)) throw new Error("Expected preference editor controls");
  const old = {
    ok: true,
    exists: true,
    version: 3,
    device_opt_in: false,
    quiet_hours_start: null,
    quiet_hours_end: null,
    timezone: "UTC",
  };
  const latest = { ...old, version: 4, device_opt_in: true };
  let reads = 0,
    writes = 0;
  prefApi.view.preference = { state: "read", payload: old };
  prefApi.setDraft(3);
  required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked = false;
  prefApi.setClient({
    notificationPreferences: async () => (++reads === 1 ? old : latest),
    setNotificationPreference: async () => {
      writes++;
      throw Object.assign(new Error("Version changed"), { payload: { error: "version_conflict", current_version: 4 } });
    },
  });
  await prefApi.savePreference({ device_opt_in: false });
  assert.equal(writes, 1);
  assert.equal(
    required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked,
    false,
    "the unsaved choice survives the authoritative conflict",
  );
  assert.match(
    required(required(w.document.getElementById("prefSummary")).textContent),
    /on/,
    "current saved preference is shown alongside the draft",
  );
  assert.match(required(required(w.document.getElementById("prefMessage")).textContent), /review|changed|not saved/i);
});
