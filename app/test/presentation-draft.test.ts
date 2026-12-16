import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { CandidateBatch, PresentationCommand } from "../../shared/presentation-wire.ts";
import { clientPortalNodes } from "../src/ui/deal-client-portal.ts";
import { mountPresentationDraft } from "../src/ui/presentation/draft.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";

const deal = crypto.randomUUID();
const property = crypto.randomUUID();
const empty = {
  revision: 0,
  presentation: { candidates: {}, websiteOrder: [], brand: { kind: "practice" } },
  properties: [{ id: property, address: "Example Arcade", name: "Example Suites" }],
};
const candidate = {
  source: { kind: "partner", rowKey: "one", attestation: "Partner entry" },
  identity: { address: { street: "Example Arcade" }, suite: "A" },
  propertyId: property,
  offering: "lease",
  facts: {},
  media: [],
} satisfies CandidateBatch["candidates"][number];
const path = `/api/engine/deals/${deal}/presentation`;

test("Manage includes Build presentation alongside the existing sharing controls", () => {
  const { window } = new JSDOM();
  const root = window.document.createElement("div");
  root.append(...clientPortalNodes(window.document, { deal, url: null, clientName: null }));
  assert.equal(root.querySelector("deal-presentation-draft")?.getAttribute("data-deal"), deal);
  assert.ok(root.querySelector("deal-client-portal-access"));
  assert.ok(root.querySelector("deal-client-portal-sharing"));
  assert.match(root.textContent ?? "", /Prepare shortlist/);
});

test("a linked property and suite use the same candidate batch contract as imports", async () => {
  const { window } = new JSDOM();
  let sent: PresentationCommand | undefined;
  const workspace = createPresentationWorkspace(deal, async (url, options) => {
    assert.equal(url, path);
    if (options?.method !== "POST") return Response.json(empty);
    assert.equal(typeof options.body, "string");
    sent = JSON.parse(String(options.body));
    return Response.json({ revision: 1, presentation: empty.presentation });
  });
  const host = window.document.createElement("div");
  mountPresentationDraft(host, workspace);
  await workspace.load();
  const linked = host.querySelector<HTMLSelectElement>('[name="property"]');
  const suite = host.querySelector<HTMLInputElement>('[name="suite"]');
  assert.ok(linked && suite && linked.form);
  linked.value = property;
  linked.dispatchEvent(new window.Event("change"));
  suite.value = "A";
  const saved = new Promise<void>((resolve) =>
    workspace.subscribe((draft) => {
      if (draft.revision === 1) resolve();
    }),
  );
  linked.form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await saved;
  assert.equal(sent?.command, "stageCandidates");
  assert.deepEqual(sent?.batch.candidates[0]?.identity, candidate.identity);
  assert.equal(sent?.batch.candidates[0]?.propertyId, property);
  workspace.close();
});

test("subscribers get saved revisions, retries reuse a receipt key, and conflicts refresh for deliberate reapply", async () => {
  const keys: string[] = [];
  const revisions: number[] = [];
  let current = 0;
  const workspace = createPresentationWorkspace(deal, async (_url, options) => {
    if (options?.method !== "POST") return Response.json({ ...empty, revision: current });
    const command: PresentationCommand = JSON.parse(String(options.body));
    keys.push(command.idempotencyKey);
    if (keys.length === 1) throw new Error("Connection closed");
    if (keys.length === 2) {
      current = 2;
      return Response.json({ error: "version_conflict", latestRevision: current }, { status: 409 });
    }
    assert.equal(command.baseRevision, current);
    return Response.json({ revision: ++current, presentation: empty.presentation });
  });
  workspace.subscribe(({ revision }) => revisions.push(revision));
  await workspace.load();
  const batch: CandidateBatch = { schemaVersion: 1, candidates: [candidate] };
  await assert.rejects(workspace.stage(batch));
  await assert.rejects(workspace.stage(batch), { status: 409 });
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(revisions, [0, 2]);
  await workspace.stage(batch);
  assert.notEqual(keys[2], keys[1]);
  assert.deepEqual(revisions, [0, 2, 3]);
  workspace.close();
});
