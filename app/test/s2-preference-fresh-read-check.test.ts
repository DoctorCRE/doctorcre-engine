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

test("Settings omits removed phone-alert, build, and source-activity controls and groups Doc tabs", () => {
  const { window: w } = openDom(html, { url: "https://example.test/settings" });
  for (const removed of [
    "#deviceOptIn",
    "#quietStart",
    "#quietEnd",
    "#prefClear",
    "#prefSummary",
    "#openingPageHint",
    "#sourceHealth",
    "#appReleaseDetails",
  ]) {
    assert.equal(w.document.querySelector(removed), null, `${removed} should be removed`);
  }
  assert.doesNotMatch(
    w.document.body.textContent ?? "",
    /Device push|Quiet hours|Applies now on this device|App build|Sweep times/i,
  );
  assert.equal(w.document.querySelector('label[for="sweepTimes"]')?.textContent, "Doc checks for work at");
  assert.equal(w.document.getElementById("sweepTimesHint")?.textContent, "8:00 AM, 12:30 PM, 4:30 PM");
  const navLinks = [...w.document.querySelectorAll(".settings-nav a")].map((link) => ({
    href: link.getAttribute("href"),
    text: link.textContent?.trim(),
  }));
  assert.deepEqual(
    navLinks.filter((link) => link.text === "Doc"),
    [{ href: "#docLinkSettings", text: "Doc" }],
  );
  assert.equal(
    navLinks.some((link) =>
      ["Assistant", "Doc preferences", "Doc approvals", "Doc link", "Standing jobs"].includes(link.text ?? ""),
    ),
    false,
  );
});

test("Settings formats Doc check times in AM/PM, saves them on the wire, and preserves draft on conflict", async () => {
  const { window: w } = openDom(html, { url: "https://example.test/settings" });
  const prefApi = createNotificationsController(w);
  prefApi.mountEditor();
  const current = {
    deviceOptIn: true,
    start: "22:00",
    end: "07:00",
    timezone: "America/Chicago",
    sweepTimes: ["08:00", "12:30", "16:30"],
    version: 3,
    quietHoursSet: true,
  };
  const latest = { ...current, version: 4, sweepTimes: ["09:00", "13:00"] };
  let reads = 0;
  const writes: Record<string, unknown>[] = [];
  prefApi.setClient("engine", {
    preferences: async () => (++reads <= 1 ? current : latest),
    savePreferences: async (request) => {
      writes.push(request);
      if (writes.length === 1) {
        throw Object.assign(new Error("Version changed"), {
          status: 409,
          payload: { error: "version_conflict", current_version: 4 },
        });
      }
      const nextTimes =
        Array.isArray(request.sweep_times) &&
        request.sweep_times.every((item): item is string => typeof item === "string")
          ? request.sweep_times
          : latest.sweepTimes;
      return {
        ok: true,
        replayed: false,
        preference: {
          ...latest,
          version: 5,
          sweepTimes: nextTimes,
        },
      };
    },
  });
  await prefApi.takePreference();
  const sweepTimes = required(w.document.querySelector<HTMLInputElement>("#sweepTimes"));
  assert.equal(sweepTimes.value, "8:00 AM, 12:30 PM, 4:30 PM");

  sweepTimes.value = "8:30 AM, 1:00 PM";
  sweepTimes.dispatchEvent(new w.Event("input", { bubbles: true }));
  await prefApi.savePreference({ sweep_times: sweepTimes.value });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.sweep_times, ["08:30", "13:00"]);
  assert.equal(writes[0]?.quiet_from, "22:00");
  assert.equal(writes[0]?.quiet_until, "07:00");
  assert.equal(writes[0]?.push_to_device, true);
  assert.equal(sweepTimes.value, "8:30 AM, 1:00 PM", "unsaved draft survives conflict");
  const conflictMessage = required(required(w.document.getElementById("prefMessage")).textContent);
  assert.match(conflictMessage, /review|changed|not saved/i);
  assert.doesNotMatch(conflictMessage, /\babove\b/i);
  assert.match(conflictMessage, /reload/i);

  await prefApi.savePreference({ sweep_times: sweepTimes.value });
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.base_version, 4);
  assert.equal(sweepTimes.value, "8:30 AM, 1:00 PM");
  assert.equal(w.document.getElementById("prefMessage")?.textContent, "Saved");
});
