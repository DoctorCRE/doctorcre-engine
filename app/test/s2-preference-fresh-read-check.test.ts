import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { BUSINESS_TIME_ZONE, meetingTime } from "../src/ui/js/business-date.ts";
import { openDom } from "./jsdom-harness.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const model: unknown = await import(import.meta.resolve("../src/ui/js/notifications-model.ts"));
if (typeof model !== "object" || model === null) throw new Error("Expected notification model exports");

type PreferenceApi = {
  view: { preference: unknown };
  setDraft(version: number): void;
  setClient(client: {
    notificationPreferences(): Promise<unknown>;
    setNotificationPreference(): Promise<unknown>;
  }): void;
  savePreference(args: {
    device_opt_in: boolean;
    quiet_hours_start?: string;
    quiet_hours_end?: string;
  }): Promise<unknown>;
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
const navigation: unknown = await import(import.meta.resolve("../src/ui/js/navigation.ts"));
if (!isNavigation(navigation)) throw new Error("Missing expected exports from ../src/ui/js/navigation.ts");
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
const shell: unknown = await import(import.meta.resolve("../src/ui/js/shell.ts"));
if (!isShell(shell)) throw new Error("Missing expected exports from ../src/ui/js/shell.ts");
const { renderNotificationBadge } = shell;

type Uuid = {
  uuidv4: () => string;
};
function isUuid(value: unknown): value is Uuid {
  return typeof value === "object" && value !== null && "uuidv4" in value && typeof value.uuidv4 === "function";
}
const uuid: unknown = await import(import.meta.resolve("../src/ui/js/uuid.ts"));
if (!isUuid(uuid)) throw new Error("Missing expected exports from ../src/ui/js/uuid.ts");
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
const commandFeedback: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedback(commandFeedback))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { performCommand } = commandFeedback;

const html = await readFile(new URL("../settings.html", import.meta.url), "utf8");
const source = stripTypeScriptTypes(
  (await readFile(new URL("../src/ui/js/notifications.ts", import.meta.url), "utf8"))
    .replace(/^import[\s\S]*?from ["'][^"']+["'];/gm, "")
    .replace(/^void boot\(\);$/m, "")
    .replace(/^export \{ view \};$/m, ""),
);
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
  const latest = { ...old, version: 4, device_opt_in: true, quiet_hours_start: "22:00", quiet_hours_end: "06:00" };
  let writes = 0;
  prefApi.view.preference = { state: "read", payload: old };
  prefApi.setDraft(3);
  required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked = false;
  required(w.document.querySelector<HTMLInputElement>("#quietStart")).value = "9:00 PM";
  prefApi.setClient({
    notificationPreferences: async () => latest,
    setNotificationPreference: async () => {
      writes++;
      return { ok: true };
    },
  });
  await prefApi.savePreference({ device_opt_in: false, quiet_hours_start: "9:00 PM", quiet_hours_end: "6:00 AM" });
  assert.equal(writes, 0);
  assert.equal(required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked, false);
  assert.equal(required(w.document.querySelector<HTMLInputElement>("#quietStart")).value, "9:00 PM");
  const summaryText = required(required(w.document.getElementById("prefSummary")).textContent);
  assert.match(summaryText, /Quiet hours 10:00 PM to 6:00 AM/);
  assert.doesNotMatch(summaryText, /device push/i);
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
  const latest = { ...old, version: 4, device_opt_in: true, quiet_hours_start: "22:00", quiet_hours_end: "06:00" };
  let reads = 0,
    writes = 0;
  prefApi.view.preference = { state: "read", payload: old };
  prefApi.setDraft(3);
  required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked = false;
  required(w.document.querySelector<HTMLLabelElement>('label[for="deviceOptIn"]')).hidden = false;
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
    /Device push on/,
    "current saved preference includes device push when the control is shown",
  );
  assert.match(required(required(w.document.getElementById("prefMessage")).textContent), /review|changed|not saved/i);
});
