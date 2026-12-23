import assert from "node:assert/strict";
import test from "node:test";
import { fixtureKnowledge } from "../src/ui/js/fixture-knowledge.ts";

const firstDeal = "00000000-0000-4000-8000-000000000101";
const fallbackDeal = "00000000-0000-4000-8000-000000000105";
const exampleLender = "00000000-0000-4000-8000-000000000001";
const exampleRate = "00000000-0000-4000-8000-00000000b001";
const townId = "00000000-0000-4000-8000-000000000901";
const storageKey = "doctorcre.fixture.knowledge";

test("seeds a lease workflow, two revisions, and lender programs", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { workflowDeal, client } = fixtureKnowledge("joe");
  const detail = workflowDeal(firstDeal);
  assert.ok(detail);
  assert.equal(detail.deal.name, "Example first office");
  assert.equal(detail.checklist.workflow?.version, 1);
  const research = detail.checklist.phases.find(({ id }) => id === "research");
  assert.deepEqual(
    research?.items.map(({ id, status }) => [id, status]),
    [["example_space_estimate", "not_recorded"]],
  );
  assert.equal(workflowDeal(fallbackDeal)?.checklist.template_state, "deal_type_unknown");
  assert.equal(workflowDeal("missing-deal"), null);

  const { revisions } = await client.listKnowledge();
  assert.deepEqual(
    revisions.map(({ kind, version, status, current }) => ({ kind, version, status, current })),
    [
      { kind: "lender_term", version: 1, status: "proposed", current: false },
      { kind: "workflow", version: 1, status: "approved", current: true },
    ],
  );
  const lender = await client.getFixtureLoanPrograms(exampleLender);
  assert.deepEqual(lender, {
    deals_chosen: 3,
    deals_closed: 2,
    programs: [
      { loan_program: "Example Equipment Loan", terms: [] },
      { loan_program: "Example Bridge Loan", terms: [] },
    ],
  });
  assert.equal(await client.getFixtureLoanPrograms("missing-vendor"), null);
});

test("records workflow to-do history only for a recorded change", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { workflowDeal, client } = fixtureKnowledge("joe");
  const todo = "example_space_estimate";
  const initial = workflowDeal(firstDeal)?.plan.todo_history;
  assert.ok(initial);
  await client.saveWorkflowTodo(firstDeal, todo, "reopen");
  assert.deepEqual(workflowDeal(firstDeal)?.plan.todo_history, initial);

  await client.saveWorkflowTodo(firstDeal, todo, "skip", { reason: "Example exception" });
  await client.saveWorkflowTodo(firstDeal, todo, "reopen");
  await client.saveWorkflowTodo(firstDeal, todo, "complete");
  const history = workflowDeal(firstDeal)?.plan.todo_history;
  assert.equal(history?.length, initial.length + 3);
  assert.deepEqual(
    history?.slice(0, 3).map(({ action, reason }) => ({ action, reason })),
    [
      { action: "completed", reason: null },
      { action: "reopened", reason: null },
      { action: "skipped", reason: "Example exception" },
    ],
  );
});

test("publishes the latest proposal and refuses decisions and edits to a stale revision", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { client } = fixtureKnowledge("joe");
  const approval = { decision: "approve", effective_on: "2026-11-22", last_checked_on: "2026-11-22" } as const;
  const draft = {
    revision: {
      title: "Example revised equipment financing",
      amount: 120000,
      vendor_party_id: exampleLender,
      loan_program: "Example Equipment Loan",
    },
    sources: [{ locator: "Example revised program sheet" }],
    scopes: [],
    topics: ["deal_workflow"],
  };

  assert.deepEqual(await client.decideKnowledge(exampleRate, 1, approval), {
    item_id: exampleRate,
    version: 1,
    status: "approved",
  });
  assert.deepEqual(await client.saveKnowledgeDraft(exampleRate, { ...draft, version: 1 }), {
    item_id: exampleRate,
    version: 2,
  });
  await assert.rejects(client.saveKnowledgeDraft(exampleRate, { ...draft, version: 1 }), { status: 409 });
  const beforeSubmission = (await client.getKnowledge(exampleRate, 2)).revision;
  assert.equal(beforeSubmission.status, "draft");
  assert.equal(beforeSubmission.amount, "120000");
  assert.equal(beforeSubmission.current, false);
  await client.saveKnowledgeDraft(exampleRate, { ...draft, version: 2 });
  await assert.rejects(client.decideKnowledge(exampleRate, 2, { decision: "submit" }), { status: 409 });
  assert.equal((await client.decideKnowledge(exampleRate, 3, { decision: "submit" })).status, "proposed");
  assert.equal((await client.decideKnowledge(exampleRate, 3, approval)).status, "approved");

  const old = (await client.getKnowledge(exampleRate, 1)).revision;
  assert.equal(old.current, false);
  assert.equal(old.latest_version, 3);
  const approved = (await client.getKnowledge(exampleRate, 3)).revision;
  assert.equal(approved.current, true);
  assert.equal(approved.approved_by, "joe");
  assert.equal(approved.effective_on, "2026-11-22");
  assert.equal(approved.last_checked_on, "2026-11-22");
  const lender = await client.getFixtureLoanPrograms(exampleLender);
  assert.deepEqual(
    lender?.programs[0]?.terms.map(({ version, amount }) => ({ version, amount })),
    [{ version: 3, amount: "120000" }],
  );
});

test("keeps nested revision reads isolated from callers and other fixture clients", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { client } = fixtureKnowledge("joe");
  const { revisions } = await client.listKnowledge({ kind: "lender_term" });
  const [listed] = revisions;
  assert.ok(listed);
  listed.sources.splice(0, 1);
  assert.equal((await client.getKnowledge(exampleRate, 1)).revision.sources.length, 2);

  const { revision } = await client.getKnowledge(exampleRate, 1);
  revision.scopes.length = 0;
  assert.equal((await client.getKnowledge(exampleRate, 1)).revision.scopes.length, 1);
  await client.decideKnowledge(exampleRate, 1, { decision: "approve" });
  const other = fixtureKnowledge("dell");
  assert.equal((await other.client.getKnowledge(exampleRate, 1)).revision.status, "proposed");
});

test("rehearses without consuming fingerprints and commits each accessible fingerprint once", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { client } = fixtureKnowledge("joe");
  const note = {
    locator: "Example source",
    fingerprint: "synthetic-manifest-fingerprint",
    units: [{ lesson_class: "rule" as const, unit: "procedure", detail: { label: "Example step" } }],
  };
  const manifest = {
    manifest_on: "2026-11-22",
    files: [
      { ...note, locator: "Blocked example", access: "blocked", reason: "Source unavailable" },
      note,
      { ...note, locator: "Duplicate example" },
    ],
  };

  const rehearsal = await client.rehearseKnowledgeManifest(manifest);
  assert.equal(rehearsal.manifest_on, manifest.manifest_on);
  assert.equal(rehearsal.committed, false);
  assert.deepEqual(
    rehearsal.files.map(({ outcome }) => outcome),
    ["blocked", "new", "new"],
  );
  assert.deepEqual(rehearsal.files[0], {
    locator: "Blocked example",
    outcome: "blocked",
    reason: "Source unavailable",
    units: [],
  });
  const previewUnit = rehearsal.files[1]?.units[0];
  assert.ok(previewUnit);
  assert.equal(previewUnit.kind, "procedure");
  assert.equal(previewUnit.draft, null);
  assert.deepEqual(Reflect.get(previewUnit, "detail"), note.units[0]?.detail);
  assert.notEqual(Reflect.get(previewUnit, "detail"), note.units[0]?.detail);

  const committed = await client.importKnowledgeManifest(manifest);
  assert.equal(committed.committed, true);
  assert.deepEqual(
    committed.files.map(({ outcome }) => outcome),
    ["blocked", "new", "unchanged"],
  );
  const savedDraft = committed.files[1]?.units[0]?.draft;
  assert.ok(savedDraft?.item_id);
  assert.equal(savedDraft.version, 1);
  const reopened = await fixtureKnowledge("dell").client.rehearseKnowledgeManifest({ ...manifest, files: [note] });
  assert.deepEqual(reopened.files[0], {
    locator: note.locator,
    outcome: "unchanged",
    fingerprint: note.fingerprint,
    prior_fingerprints: [],
    units: [],
  });
});

test("reads the matching town confirmation and refuses other IDs", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  const { client } = fixtureKnowledge("joe");
  const confirmation = await client.getTownConfirmation(townId);
  assert.equal(confirmation.item_id, `town_confirmation:${townId}`);
  assert.equal(confirmation.knowledge_review.city, "Example town");
  confirmation.knowledge_review.stale_reasons.length = 0;
  const { town_confirmations } = await client.getStaleKnowledge();
  assert.deepEqual(town_confirmations[0]?.stale_reasons, ["geography_changed"]);
  await assert.rejects(client.getTownConfirmation("missing-town"), { status: 404 });
});

test("works in memory when browser storage is unavailable", async (t) => {
  t.mock.getter(globalThis, "sessionStorage", () => undefined);
  t.mock.getter(globalThis, "localStorage", () => undefined);
  const { client } = fixtureKnowledge("joe");
  await client.decideKnowledge(exampleRate, 1, { decision: "approve" });
  assert.equal((await client.getKnowledge(exampleRate, 1)).revision.status, "approved");
  const reopened = fixtureKnowledge("joe");
  assert.equal((await reopened.client.getKnowledge(exampleRate, 1)).revision.status, "proposed");
});

test("reloads fixture state from session storage even when local storage throws", async (t) => {
  const entries = new Map<string, string>();
  t.mock.getter(globalThis, "sessionStorage", () => ({
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  }));
  t.mock.getter(globalThis, "localStorage", () => {
    throw new Error("Local storage denied");
  });
  const { client } = fixtureKnowledge("joe");
  await client.decideKnowledge(exampleRate, 1, { decision: "approve" });
  assert.deepEqual([...entries.keys()], [storageKey]);
  const reopened = fixtureKnowledge("dell");
  assert.equal((await reopened.client.getKnowledge(exampleRate, 1)).revision.status, "approved");
});

test("propagates an error from the session storage read or write", async (t) => {
  const unavailable = new Error("Session storage denied");
  let mayRead = false;
  t.mock.getter(globalThis, "sessionStorage", () => ({
    getItem() {
      if (!mayRead) throw unavailable;
      return null;
    },
    setItem() {
      throw unavailable;
    },
  }));
  assert.throws(() => fixtureKnowledge("joe"), unavailable);
  mayRead = true;
  await assert.rejects(
    fixtureKnowledge("joe").client.decideKnowledge(exampleRate, 1, { decision: "approve" }),
    unavailable,
  );
});
