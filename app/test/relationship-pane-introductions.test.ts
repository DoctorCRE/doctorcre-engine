import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { mountRelationshipPane } from "../src/ui/relationship-pane.ts";

test("the pane shows the exact filed quote and passes only the reviewed identity and version to confirm", async () => {
  const { window } = new JSDOM('<main id="pane"></main>', { url: "https://example.test/relationships" });
  Object.assign(globalThis, {
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLDialogElement: window.HTMLDialogElement,
    Element: window.Element,
  });
  const host = window.document.getElementById("pane");
  assert.ok(host);
  const row = {
    id: "10000000-0000-4000-8000-000000000001",
    version: "a".repeat(64),
    maker: "Joe",
    from: "Norah Example",
    to: "Avery Reed",
    direction: "team",
    recipients: ["Norah Example", "Avery Reed"],
    date: "2026-11-02",
    deal: "Example Suite",
    quote: "Looping in my lender  Avery Reed.",
  };
  const key = "party:10000000-0000-4000-8000-000000000002";
  const originalFetch = globalThis.fetch;
  const confirmed: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, `/api/engine/relationships/mail-introductions?record=${encodeURIComponent(key)}`);
    assert.equal(init?.credentials, "same-origin");
    return Response.json({ suggestions: confirmed.length ? [] : [row] });
  };
  try {
    const pane = mountRelationshipPane({
      host,
      onSelect() {},
      onClose() {},
      onReviewIntroduction() {},
      onReadAgain() {},
      onConfirmFiledIntroduction: async (id, version) => {
        confirmed.push({ id, version });
        return true;
      },
    });
    pane.show(
      { kind: "Lender", name: row.to, facts: [], hold: false, offers: [], connections: [], filedIntroductions: true },
      key,
      { touch: false },
    );
    await setImmediate();
    const proof = host.querySelector("blockquote");
    assert.equal(proof?.textContent, row.quote);
    const button = [...host.querySelectorAll("button")].find((value) => value.textContent === "Confirm introduction");
    assert.ok(button);
    button.click();
    assert.deepEqual(confirmed, [{ id: row.id, version: row.version }]);
    pane.close();
    assert.equal(host.querySelector("blockquote"), null);
  } finally {
    globalThis.fetch = originalFetch;
    window.close();
  }
});
