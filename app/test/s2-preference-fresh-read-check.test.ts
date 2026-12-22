import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createNotificationsController } from "../src/ui/js/notifications.ts";
import { openDom } from "./jsdom-harness.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const html = await readFile(new URL("../settings.html", import.meta.url), "utf8");

test("S2 preference submission checks current version, keeps the draft and requires another reviewed save", async () => {
  const { window: w } = openDom(html, { url: "https://example.test/settings" });
  const prefApi = createNotificationsController(w);
  prefApi.mountEditor();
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
  let reads = 0;
  let writes = 0;
  prefApi.setClient("fixture", {
    notificationPreferences: async () => (++reads <= 1 ? old : latest),
    setNotificationPreference: async () => {
      writes++;
      return { ok: true };
    },
  });
  await prefApi.takePreference();
  const deviceOptIn = required(w.document.querySelector<HTMLInputElement>("#deviceOptIn"));
  deviceOptIn.checked = false;
  const quietStart = required(w.document.querySelector<HTMLInputElement>("#quietStart"));
  quietStart.value = "9:00 PM";
  quietStart.dispatchEvent(new w.Event("input", { bubbles: true }));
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
  const { window: w } = openDom(html, { url: "https://example.test/settings" });
  const prefApi = createNotificationsController(w);
  prefApi.mountEditor();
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
  let reads = 0;
  let writes = 0;
  prefApi.setClient("fixture", {
    notificationPreferences: async () => (++reads <= 2 ? old : latest),
    setNotificationPreference: async () => {
      writes++;
      throw Object.assign(new Error("Version changed"), { payload: { error: "version_conflict", current_version: 4 } });
    },
  });
  await prefApi.takePreference();
  const deviceOptIn = required(w.document.querySelector<HTMLInputElement>("#deviceOptIn"));
  deviceOptIn.checked = false;
  deviceOptIn.dispatchEvent(new w.Event("input", { bubbles: true }));
  await prefApi.savePreference({ device_opt_in: false });
  assert.equal(writes, 1);
  assert.equal(
    required(w.document.querySelector<HTMLInputElement>("#deviceOptIn")).checked,
    false,
    "the unsaved choice survives the authoritative conflict",
  );
  const summaryText = required(required(w.document.getElementById("prefSummary")).textContent);
  assert.match(summaryText, /Quiet hours 10:00 PM to 6:00 AM/);
  assert.doesNotMatch(summaryText, /device push/i);
  assert.match(required(required(w.document.getElementById("prefMessage")).textContent), /review|changed|not saved/i);
});
