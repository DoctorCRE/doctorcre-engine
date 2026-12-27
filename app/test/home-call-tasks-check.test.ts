import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { moduleExports, required, type Scope } from "./home-check-support.ts";

type Candidate = {
  candidateId: string;
  sessionId: string;
  dealId: string;
  dealName: string;
  evidence: string;
  createdAt?: string;
} & (
  | { kind: "assigned_action"; owner: string; description: string; dueOn: string | null }
  | { kind: "email_draft"; subject: string; recipientRef: string }
);
type CandidateDecision = { candidate_id: string; accept: boolean; idempotency_key: string };
type ResolveCandidate = (args: CandidateDecision) => Promise<unknown>;
type CallTaskView = {
  read: { state: string };
  tasks: Candidate[];
  actor: string;
  scope: Scope;
  signedOut: boolean;
  busy: boolean;
};
const { mountHomeCallTasks, readHomeCallFollowups } = moduleExports<{
  readHomeCallFollowups(client: { getPostCallFollowups(): Promise<unknown> }): Promise<Candidate[]>;
  mountHomeCallTasks(options: {
    document: Document;
    host: HTMLElement;
    client: { resolvePostCallCandidate?: ResolveCandidate };
    onChanged(): Promise<void>;
    openReport?(session: string): Promise<boolean>;
  }): { update(view: CallTaskView): void; dispose(): void };
}>(await import(import.meta.resolve("../src/ui/js/home-call-tasks.ts")), {
  mountHomeCallTasks: "function",
  readHomeCallFollowups: "function",
});

const task: Extract<Candidate, { kind: "assigned_action" }> = {
  kind: "assigned_action",
  candidateId: "demo-candidate",
  sessionId: "demo-session",
  dealId: "demo-deal",
  dealName: "Demo deal",
  createdAt: "2026-10-01T14:00:00Z",
  owner: "joe",
  description: "Call the demo lender",
  dueOn: null,
  evidence: "Joe will call the demo lender.",
};
const wire = {
  id: task.candidateId,
  session_id: task.sessionId,
  kind: "assigned_action",
  deal_id: task.dealId,
  deal_name: task.dealName,
  payload: { deal_id: task.dealId, assignee: task.owner, action: task.description, due_on: null },
  evidence_quote: task.evidence,
  created_at: "2026-10-01T14:00:00Z",
};
const envelope = (candidates: unknown[]) => ({ schema_version: "post-call-followups.v1", send: false, candidates });
const ready: CallTaskView = {
  read: { state: "read" },
  tasks: [task],
  actor: "joe",
  scope: "team",
  signedOut: false,
  busy: false,
};
const receipt = { ok: true, candidate_id: task.candidateId, status: "confirmed", ref: "demo-action", assignee: "joe" };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function mount(resolvePostCallCandidate: ResolveCandidate = async () => receipt) {
  const dom = new JSDOM('<a id="homePrimaryAction" href="/deals">Deals</a><section id="tasks"></section>');
  const host = required(dom.window.document.getElementById("tasks"));
  let changed = 0;
  const controller = mountHomeCallTasks({
    document: dom.window.document,
    host,
    client: { resolvePostCallCandidate },
    onChanged: async () => {
      changed++;
    },
  });
  controller.update(ready);
  return {
    dom,
    host,
    controller,
    get changed() {
      return changed;
    },
    close() {
      controller.dispose();
      dom.window.close();
    },
  };
}

test("a changed Home actor retires the previous task review lifetime", async () => {
  const writes: CandidateDecision[] = [],
    h = mount(async (args) => {
      writes.push(args);
      return receipt;
    });
  const stale = required(h.host.querySelector("button"));
  h.controller.update({ ...ready, actor: "dell", tasks: [{ ...task, owner: "dell" }] });
  stale.click();
  h.host.querySelector("button")?.click();
  await settle();
  assert.equal(h.host.hidden, true);
  assert.deepEqual(writes, []);
  h.close();
});

test("follow-up reads preserve tasks and pending email metadata", async () => {
  const email = {
    ...wire,
    id: "demo-email",
    kind: "email_draft",
    payload: {
      deal_id: task.dealId,
      recipient_party_id: "demo-recipient",
      recipient_ref: "DEMO-P-01",
      subject: "Demo email",
      body_sha256: "a".repeat(64),
    },
  };
  assert.deepEqual(await readHomeCallFollowups({ getPostCallFollowups: async () => envelope([wire, email]) }), [
    task,
    {
      kind: "email_draft",
      candidateId: "demo-email",
      sessionId: task.sessionId,
      dealId: task.dealId,
      dealName: task.dealName,
      createdAt: wire.created_at,
      subject: "Demo email",
      recipientRef: "DEMO-P-01",
      evidence: task.evidence,
    },
  ]);
  for (const payload of [
    { ...envelope([wire]), schema_version: "post-call-followups.v2" },
    { ...envelope([wire]), send: true },
    envelope([wire, wire]),
    envelope([{ ...wire, payload: { ...wire.payload, deal_id: "other-deal" } }]),
    envelope([{ ...wire, payload: { ...wire.payload, due_on: "2026-02-30" } }]),
    envelope([{ ...wire, payload: { ...wire.payload, assignee: "unknown" } }]),
    envelope([{ ...wire, payload: { ...wire.payload, assignee: "toString" } }]),
    envelope([{ ...email, payload: null }]),
  ])
    await assert.rejects(readHomeCallFollowups({ getPostCallFollowups: async () => payload }), {
      code: "malformed_response",
    });
});

test("Home names the contact on task and email follow-ups", async () => {
  const email = {
    ...wire,
    id: "demo-email",
    kind: "email_draft",
    contact_name: "Alex Jones",
    payload: {
      deal_id: task.dealId,
      recipient_party_id: "demo-recipient",
      recipient_ref: "DEMO-P-01",
      subject: "Demo email",
      body_sha256: "a".repeat(64),
    },
  };
  const tasks = await readHomeCallFollowups({
    getPostCallFollowups: async () => envelope([{ ...wire, contact_name: "Pat Smith" }, email]),
  });
  const h = mount();
  h.controller.update({ ...ready, tasks });
  assert.equal(required(h.host.querySelector("[data-call-task] h3")).textContent, "Pat Smith · Demo deal");
  assert.equal(required(h.host.querySelector("[data-call-draft] h3")).textContent, "Alex Jones · Demo deal");
  h.close();
});

test("an uncertain task decision keeps its key and blocks the opposite decision after a fresh pending read", async () => {
  const writes: CandidateDecision[] = [];
  const h = mount(async (args) => {
    writes.push(args);
    if (writes.length === 1) throw new TypeError("Synthetic response loss");
    return receipt;
  });
  required(h.host.querySelector<HTMLButtonElement>('[data-call-task-accept="true"]')).click();
  await settle();
  h.controller.update({ ...ready, tasks: [] });
  assert.match(required(h.host.textContent), /Task outcome is unconfirmed/);
  assert.equal(required(h.host.querySelector('[data-call-task-accept="false"]')).getAttribute("aria-disabled"), "true");
  required(h.host.querySelector<HTMLButtonElement>('[data-call-task-accept="true"]')).click();
  await settle();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(required(writes[1]).accept, true);
  assert.match(required(h.host.textContent), /Task added/);
  h.close();
});

test("already resolved proposals refresh without claiming a task was added", async () => {
  const h = mount(async () => ({ ok: true, candidate_id: task.candidateId, already: "confirmed", ref: "demo-action" }));
  required(h.host.querySelector<HTMLButtonElement>("button")).click();
  await settle();
  assert.match(required(h.host.textContent), /already resolved/);
  assert.doesNotMatch(required(h.host.textContent), /Task added/);
  assert.equal(h.changed, 1);
  h.close();
});

test("malformed receipts retain an unconfirmed decision instead of a success claim", async (t) => {
  for (const result of [
    { ...receipt, ok: false },
    { ...receipt, candidate_id: "other" },
    { ...receipt, status: "skipped" },
    { ...receipt, ref: null },
    { ...receipt, assignee: "dell" },
    { ok: true, candidate_id: task.candidateId, already: true },
  ]) {
    await t.test(JSON.stringify(result), async () => {
      const h = mount(async () => result);
      required(h.host.querySelector<HTMLButtonElement>("button")).click();
      await settle();
      assert.match(required(h.host.textContent), /Task outcome is unconfirmed/);
      assert.doesNotMatch(required(h.host.textContent), /Task added/);
      assert.equal(h.changed, 1);
      h.close();
    });
  }
});

test("loading and session invalidation disable stale Home task controls", async () => {
  const writes: CandidateDecision[] = [],
    h = mount(async (args) => {
      writes.push(args);
      return receipt;
    });
  h.controller.update({ ...ready, busy: true, read: { state: "loading" } });
  assert.equal(required(h.host.querySelector("button")).getAttribute("aria-disabled"), "true");
  required(h.host.querySelector<HTMLButtonElement>("button")).click();
  h.controller.update(ready);
  const stale = required(h.host.querySelector("button"));
  h.dom.window.dispatchEvent(new h.dom.window.Event("doctorcre-session-invalidated"));
  stale.click();
  await settle();
  assert.deepEqual(writes, []);
  assert.equal(h.host.hidden, true);
  h.close();
});

test("focus stays on the task button during a Home refresh", async () => {
  const h = mount();
  const key = required(h.host.querySelector<HTMLElement>('[data-call-task-accept="true"]')).dataset.callTaskKey;
  required(h.host.querySelector<HTMLElement>('[data-call-task-accept="true"]')).focus();
  h.controller.update({ ...ready, busy: true, read: { state: "loading" } });
  const during = required(h.host.querySelector(`[data-call-task-key="${key}"]`));
  assert.equal(h.dom.window.document.activeElement, during);
  assert.equal(during.getAttribute("aria-disabled"), "true");
  assert.equal(during.hasAttribute("disabled"), false);
  h.controller.update(ready);
  const after = required(h.host.querySelector(`[data-call-task-key="${key}"]`));
  assert.equal(h.dom.window.document.activeElement, after);
  assert.notEqual(after.getAttribute("aria-disabled"), "true");
  h.close();
});

test("focus stays on the task button while a decision submits and after it resolves", async () => {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const writes: CandidateDecision[] = [];
  const h = mount(async (args) => {
    writes.push(args);
    await released;
    return receipt;
  });
  const doc = h.dom.window.document;
  required(h.host.querySelector<HTMLElement>('[data-call-task-accept="true"]')).focus();
  required(h.host.querySelector<HTMLButtonElement>('[data-call-task-accept="true"]')).click();
  await settle();
  const submitting = required(h.host.querySelector<HTMLButtonElement>('[data-call-task-accept="true"]'));
  assert.equal(doc.activeElement, submitting);
  assert.equal(submitting.getAttribute("aria-disabled"), "true");
  submitting.click();
  await settle();
  assert.equal(writes.length, 1);
  release();
  await settle();
  assert.equal(doc.activeElement, h.host.querySelector('[data-call-task-accept="true"]'));
  h.close();
});

test("the notice clears once the last proposal has resolved", async () => {
  const h = mount();
  required(h.host.querySelector<HTMLButtonElement>("button")).click();
  await settle();
  assert.match(required(h.host.textContent), /Task added/);
  h.controller.update({ ...ready, tasks: [] });
  assert.doesNotMatch(required(h.host.textContent), /Task added/);
  assert.equal(h.host.hidden, false);
  h.close();
});

test("the notice clears on the first completed read even while other proposals remain", async () => {
  const h = mount();
  const sibling = { ...task, candidateId: "demo-sibling" };
  h.controller.update({ ...ready, tasks: [task, sibling] });
  required(h.host.querySelector<HTMLButtonElement>("button")).click();
  await settle();
  assert.match(required(h.host.textContent), /Task added/);
  h.controller.update({ ...ready, tasks: [sibling] });
  assert.doesNotMatch(required(h.host.textContent), /Task added/);
  assert.equal(h.host.querySelectorAll("[data-call-task]").length, 1);
  h.close();
});

test("repeated updates keep the unconfirmed alert and notice nodes stable", async () => {
  const h = mount(async () => {
    throw new TypeError("Synthetic response loss");
  });
  required(h.host.querySelector<HTMLButtonElement>("button")).click();
  await settle();
  const alert = h.host.querySelector('[role="alert"]');
  assert.ok(alert);
  for (const next of [
    { ...ready, busy: true, read: { state: "loading" } },
    { ...ready, busy: true, read: { state: "loading" } },
    ready,
    ready,
    { ...ready, tasks: [] },
  ]) {
    h.controller.update(next);
    assert.equal(h.host.querySelector('[role="alert"]'), alert);
  }
  assert.equal(alert.isConnected, true);
  h.close();
});

test("Home offers the exact email call report without making a decision", async () => {
  const writes: CandidateDecision[] = [],
    opened: string[] = [];
  const dom = new JSDOM('<section id="tasks"></section>');
  const host = required(dom.window.document.getElementById("tasks"));
  const controller = mountHomeCallTasks({
    document: dom.window.document,
    host,
    client: {
      resolvePostCallCandidate: async (args) => {
        writes.push(args);
      },
    },
    openReport: async (session) => {
      opened.push(session);
      return true;
    },
    onChanged: async () => {},
  });
  const draft: Candidate = {
    kind: "email_draft",
    candidateId: "demo-email",
    sessionId: "older-demo-call",
    dealId: task.dealId,
    dealName: task.dealName,
    subject: "Demo <lender> follow-up",
    recipientRef: "DEMO-P-01",
    evidence: "Ask the demo lender.",
  };
  controller.update({ ...ready, tasks: [task, draft] });
  assert.match(required(host.textContent), /Demo <lender> follow-up.*DEMO-P-01.*Draft only/s);
  assert.equal(host.querySelector("lender"), null);
  required(host.querySelector<HTMLButtonElement>("[data-call-draft-id]")).click();
  await settle();
  assert.deepEqual(opened, ["older-demo-call"]);
  assert.deepEqual(writes, []);
  controller.update({ ...ready, tasks: [task, draft], scope: "mine" });
  assert.equal(host.querySelector("[data-call-draft-id]"), null);
  controller.update({ ...ready, tasks: [draft], busy: true });
  required(host.querySelector<HTMLButtonElement>("[data-call-draft-id]")).click();
  await settle();
  assert.equal(opened.length, 1);
  controller.update({ ...ready, tasks: [draft] });
  const stale = required(host.querySelector<HTMLButtonElement>("[data-call-draft-id]"));
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  stale.click();
  await settle();
  assert.equal(opened.length, 1);
  assert.equal(host.hidden, true);
  controller.dispose();
  dom.window.close();
});

test("an unavailable draft report explains where to review it", async () => {
  const dom = new JSDOM('<section id="tasks"></section>');
  const host = required(dom.window.document.getElementById("tasks"));
  const controller = mountHomeCallTasks({
    document: dom.window.document,
    host,
    client: {},
    openReport: async () => false,
    onChanged: async () => {},
  });
  controller.update({
    ...ready,
    tasks: [
      {
        kind: "email_draft",
        candidateId: "demo-email",
        sessionId: "demo-call",
        dealId: "demo-deal",
        dealName: "Demo deal",
        subject: "Demo email",
        recipientRef: "DEMO-P-01",
        evidence: "",
      },
    ],
  });
  required(host.querySelector<HTMLButtonElement>("[data-call-draft-id]")).click();
  await settle();
  assert.match(required(host.textContent), /Open Call Mode on the Mac that recorded this call/);
  assert.equal(required(host.querySelector("[data-call-draft-id]")).getAttribute("aria-disabled"), null);
  controller.dispose();
  dom.window.close();
});

test("call follow-ups show source call time separately from proposal and due dates", async () => {
  const email = {
    ...wire,
    id: "demo-source-email",
    kind: "email_draft",
    payload: {
      deal_id: task.dealId,
      recipient_party_id: "demo-recipient",
      recipient_ref: "DEMO-P-01",
      subject: "Demo email",
      body_sha256: "a".repeat(64),
    },
  };
  const tasks = await readHomeCallFollowups({
    getPostCallFollowups: async () =>
      envelope([
        {
          ...wire,
          source_call_started_at: "2026-10-01T14:00:00Z",
          source_call_label_key: wire.session_id,
          payload: { ...wire.payload, due_on: "2026-10-05" },
        },
        { ...email, source_call_started_at: "2026-10-01T14:00:00Z", source_call_label_key: wire.session_id },
      ]),
  });
  const h = mount();
  h.controller.update({ ...ready, tasks });
  for (const article of h.host.querySelectorAll("article")) {
    assert.match(required(article.textContent), /From Monday review.*ago/);
    assert.equal(
      required(article.querySelector<HTMLTimeElement>(".home-call-source time")).dateTime,
      "2026-10-01T14:00:00Z",
    );
  }
  assert.equal(
    required(h.host.querySelector<HTMLTimeElement>("[data-call-task] .home-call-task-controls time")).dateTime,
    "2026-10-05",
  );
  h.close();
});

test("call review labels its source age, due date and empty/loading states", () => {
  const h = mount();
  h.controller.update({ ...ready, tasks: [{ ...task, dueOn: "2026-10-02" }] });
  assert.match(required(h.host.textContent), /Source call unavailable/);
  assert.match(required(required(h.host.querySelector(".home-call-task-controls")).textContent), /Due Oct 2/);
  h.controller.update({ ...ready, tasks: [] });
  assert.equal(h.host.hidden, false);
  assert.match(required(h.host.textContent), /No call follow-ups/);
  h.controller.update({ ...ready, tasks: [], busy: true });
  assert.ok(h.host.querySelector(".home-followup-skeleton"));
  h.close();
});

test("follow-ups name and age their own call despite a newer call for the same deal", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-02T14:00:00Z") });
  const tasks = await readHomeCallFollowups({
    getPostCallFollowups: async () =>
      envelope([
        {
          ...wire,
          source_call_started_at: "2026-10-26T14:00:00Z",
          source_call_label_key: wire.session_id,
          created_at: "2026-10-31T14:00:00Z",
        },
        {
          ...wire,
          id: "newer-card",
          session_id: "newer-call",
          source_call_started_at: "2026-10-31T14:00:00Z",
          source_call_label_key: "newer-call",
        },
      ]),
  });
  const h = mount();
  try {
    h.controller.update({ ...ready, tasks });
    const sources = [...h.host.querySelectorAll(".home-call-source")];
    assert.match(required(required(sources[0]).textContent), /From Monday review.*Oct 26.*9:00 AM.*7d ago/);
    assert.match(required(required(sources[1]).textContent), /From Monday review.*Oct 31.*9:00 AM.*2d ago/);
    assert.doesNotMatch(required(required(sources[0]).textContent), /with Demo deal/);
    assert.equal(
      required(required(sources[0]).querySelector<HTMLTimeElement>("time")).dateTime,
      "2026-10-26T14:00:00Z",
    );
  } finally {
    h.close();
  }
});

test("missing source provenance never substitutes proposal time or the deal name", () => {
  const h = mount();
  try {
    assert.match(required(h.host.textContent), /Source call unavailable/);
    assert.equal(h.host.querySelector(".home-call-source time"), null);
    assert.doesNotMatch(required(h.host.textContent), /call with/);
  } finally {
    h.close();
  }
});

test("invalid source timestamps and mismatched session keys fail the read", async () => {
  for (const source of [
    { source_call_started_at: "invalid" },
    { source_call_started_at: "2026-10-26T14:00:00Z", source_call_label_key: "another-session" },
  ])
    await assert.rejects(
      readHomeCallFollowups({ getPostCallFollowups: async () => envelope([{ ...wire, ...source }]) }),
      { code: "malformed_response" },
    );
});
