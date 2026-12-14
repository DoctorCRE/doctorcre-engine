import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.mjs";

const proof: unknown = await import(
  new URL("../scripts/prove-action-link-schedule-strict-instant.mjs", import.meta.url).href
);
function hasObserver(value: unknown): value is { observeActionLink(url: string): Promise<unknown[]> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "observeActionLink" in value &&
    typeof value.observeActionLink === "function"
  );
}
if (!hasObserver(proof)) throw new Error("Missing action link proof observer");
const { observeActionLink } = proof;
const bytes = await uiBundle(
  (path) => readFile(new URL("../" + path, import.meta.url), "utf8"),
  "src/ui/action-link.tsx",
);
type ActionLinkModule = Pick<typeof import("../src/ui/action-link.tsx"), "mountActionLink">;
function isActionLinkModule(value: unknown): value is ActionLinkModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountActionLink" in value &&
    typeof value.mountActionLink === "function"
  );
}
const bundle: unknown = await import("data:text/javascript;base64," + bytes.toString("base64"));
if (!isActionLinkModule(bundle)) throw new Error("Missing action link bundle export");
const { mountActionLink } = bundle;
test("impossible schedule refuses approval through public mount", { timeout: 1000 }, async () => {
  const dom = new JSDOM("<body><main></main></body>");
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
  globalThis.document = dom.window.document;
  const host = document.querySelector("main"),
    id = "11111111-1111-4111-8111-111111111111";
  if (!host) throw new Error("Missing action link host");
  const mounted = mountActionLink(host, {
    ref: "al1_synthetic",
    request: async () => ({
      kind: "payload",
      payload: {
        schema_version: "action-link-resolve.v1",
        ref: "al1_synthetic",
        card: {
          kind: "lead_draft",
          state: "pending_approval",
          id,
          lead_id: id,
          revision: 1,
          subject: "Synthetic",
          body: "Synthetic",
          scheduled_for: "2026-02-31T10:00:00Z",
          time_zone: "America/Chicago",
          actions: [{ action: "approve", verb: "approve-lead-draft", args: { draft_id: id, revision: 1 } }],
        },
      },
    }),
  });
  try {
    if (host.textContent.includes("Opening draft")) {
      await new Promise<void>((resolve) => {
        const observer = new dom.window.MutationObserver(() => {
          if (host.textContent.includes("Opening draft")) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(host, { childList: true, subtree: true, characterData: true });
      });
    }
    assert.match(host.textContent, /could not be opened/);
    assert.equal(host.querySelector("time"), null);
    assert.equal(host.querySelector("button")?.textContent, "Reload draft");
  } finally {
    mounted.dispose();
    dom.window.close();
  }
});
for (const zone of ["UTC", "Pacific/Honolulu", "Asia/Tokyo"]) {
  test(`strict schedule mount transitions in ${zone}`, async () => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    const dom = new JSDOM("<body></body>");
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
    globalThis.document = dom.window.document;
    try {
      assert.ok((await observeActionLink("data:text/javascript;base64," + bytes.toString("base64"))).length > 50);
    } finally {
      dom.window.close();
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
}
