import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

const vendorId = "00000000-0000-4000-8000-000000000001";
const partyId = "00000000-0000-4000-8000-000000000301";
const activityId = "00000000-0000-4000-8000-000000000050";
const summary = "Discussed synthetic financing options.";
const html = await readFile(new URL("../business.html", import.meta.url), "utf8");
await ensureBrowserAssets();
const { directoryFixture } = await import("./fixtures/vendor-directory.synthetic.ts");
const {
  outputFiles: [entry],
} = await build({
  entryPoints: [fileURLToPath(new URL("../src/ui/js/workspace-business.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "iife",
  define: { "import.meta.url": '"http://localhost/js/ui-workspace-business.generated.js"' },
  loader: { ".css": "empty" },
});
assert.ok(entry);
const script = entry.text;

async function openVendor(t: TestContext) {
  const { window } = new JSDOM(html, {
    url: `http://localhost/vendors?mode=live&record=${vendorId}`,
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const { document } = window;
  for (const flag of [
    "data-clients-vendors-from-engine",
    "data-deals-saves-from-engine",
    "data-home-today-from-engine",
  ]) {
    document.documentElement.setAttribute(flag, "");
  }
  document.documentElement.dataset.partnerSignIn = "engine";
  const writes: string[] = [];
  // The activity section on screen when the latest activity read was answered.
  let answeredActivity: Element | null | undefined;
  Object.defineProperty(window, "crypto", { value: webcrypto });
  Object.assign(window, {
    Headers,
    Response,
    TextDecoder,
    TextEncoder,
    matchMedia: () => Object.assign(new window.EventTarget(), { matches: false }),
    requestIdleCallback: () => 0,
    fetch: async (path: string, init: RequestInit) => {
      const url = new URL(path, window.location.href);
      if (String(init.body).includes('"find-and-catch-up"'))
        answeredActivity = document.querySelector("#recordActivity");
      if (url.pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
      if (url.pathname.startsWith("/api/v1/business/vendors")) {
        const payload = directoryFixture(url.href);
        if (payload.record && typeof payload.record === "object") Object.assign(payload.record, { party_id: partyId });
        return Response.json(payload);
      }
      if (url.pathname === "/api/engine/activities" && init.method === "POST") {
        assert.equal(typeof init.body, "string");
        writes.push(String(init.body));
        return Response.json({ activity_id: activityId }, { status: 201 });
      }
      return Response.json({}, { status: 404 });
    },
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};

  function waitFor<T>(read: () => T | null): Promise<T> {
    const ready = read();
    if (ready !== null) return Promise.resolve(ready);
    return new Promise((resolve) => {
      const observer = new window.MutationObserver(() => {
        const value = read();
        if (value === null) return;
        observer.disconnect();
        resolve(value);
      });
      observer.observe(document.body, { attributes: true, childList: true, subtree: true });
      t.after(() => observer.disconnect());
    });
  }

  window.eval(script);
  const form = await waitFor(() =>
    document.querySelector<HTMLFormElement>("#recordBody form.activity-note:not([hidden])"),
  );
  return {
    select(label: string) {
      const action = [...document.querySelectorAll<HTMLButtonElement>("#recordFooter button")].find(
        (button) => button.textContent === label,
      );
      assert.ok(action);
      action.click();
    },
    async save(expected: object) {
      const field = form.querySelector("textarea");
      const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
      assert.ok(field && button);
      const previousWrites = writes.length;
      answeredActivity = undefined;
      field.value = summary;
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      button.click();
      await waitFor(() => (button.disabled ? null : true));
      // Saving reloads the activity list; it must settle before the test closes the window.
      await waitFor(() => {
        const section = document.querySelector("#recordActivity");
        return answeredActivity !== undefined &&
          section !== answeredActivity &&
          !section?.querySelector('[data-state="loading"]')
          ? true
          : null;
      });
      assert.equal(writes.length, previousWrites + 1);
      const body = writes.at(-1);
      assert.ok(body, form.querySelector('[role="status"]')?.textContent ?? "Expected an activity POST");
      const posted: unknown = JSON.parse(body);
      assert.ok(posted && typeof posted === "object" && "idempotency_key" in posted);
      assert.equal(typeof posted.idempotency_key, "string");
      assert.deepEqual(posted, { ...expected, summary, idempotency_key: posted.idempotency_key });
    },
  };
}

const call = { kind: "call", about: [{ party_id: partyId }] };
const note = { kind: "note", target: { kind: "vendor", id: vendorId } };

test("Log a call files an activity on the vendor and resets the form after saving", { timeout: 5000 }, async (t) => {
  const vendor = await openVendor(t);
  vendor.select("Log a call");
  await vendor.save(call);
  await vendor.save(note);
});

test("Add note files a note after switching from Log a call", { timeout: 5000 }, async (t) => {
  const vendor = await openVendor(t);
  vendor.select("Log a call");
  vendor.select("Add note");
  await vendor.save(note);
});
