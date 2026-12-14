import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate as flushTasks } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import replyFixture from "./fixtures/action-link-reply.v2.json" with { type: "json" };

const startDeadline = setTimeout,
  clearDeadline = clearTimeout;
const bundle = await uiBundle((path) => readFile(new URL("../" + path, import.meta.url), "utf8"));

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type ActionLinkModule = Pick<typeof import("../src/ui/action-link.tsx"), "mountActionLink">;
function isActionLinkModule(value: unknown): value is ActionLinkModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountActionLink" in value &&
    typeof value.mountActionLink === "function"
  );
}
const actionLinkModule: unknown = await import("data:text/javascript;base64," + bundle.toString("base64"));
if (!isActionLinkModule(actionLinkModule)) throw new Error("Missing mountActionLink");
const { mountActionLink } = actionLinkModule;
type RequestAction = Parameters<typeof mountActionLink>[1]["request"];
type Args = Parameters<RequestAction>[1];
type Call = { name: string; args: Args };

const id = "11111111-1111-4111-8111-111111111111";
const ref = "al1_bGQ6MTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTEx";
const payload = () => ({
  schema_version: "action-link-resolve.v1",
  ref,
  card: {
    kind: "lead_draft",
    id,
    lead_id: "22222222-2222-4222-8222-222222222222",
    state: "pending_approval",
    revision: 3,
    subject: "Synthetic clinic introduction",
    body: "Hello <script>unsafe</script>\nA synthetic draft.",
    scheduled_for: "2026-11-04T15:00:00Z",
    time_zone: "America/Chicago",
    actions: [{ action: "approve", verb: "approve-lead-draft", args: { draft_id: id, revision: 3 } }],
  },
});
function setup(request: RequestAction, linkRef = ref) {
  const dom = new JSDOM('<div id="view"></div>', { url: `https://app.doctorcre.com/a/${ref}` });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const root = required(dom.window.document.querySelector<HTMLElement>("#view"));
  const mounted = mountActionLink(root, { ref: linkRef, request });
  return { root, dom, mounted };
}
const answer = (payload: unknown) => ({ kind: "payload", payload, isError: false });
async function until(root: HTMLElement, check: () => void) {
  let observer: MutationObserver | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const inspect = () => {
        try {
          check();
          resolve();
        } catch {}
      };
      observer = new (required(root.ownerDocument.defaultView).MutationObserver)(inspect);
      observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
      timer = startDeadline(() => {
        try {
          check();
          resolve();
        } catch (error) {
          reject(error);
        }
      }, 1000);
      inspect();
    });
  } finally {
    required(observer).disconnect();
    clearDeadline(timer);
  }
}

test("opening one linked draft is read-only; approval binds the displayed revision and confirms no send", async () => {
  const calls: Call[] = [];
  const { root, mounted } = setup(async (name, args) => {
    calls.push({ name, args });
    return answer(
      name === "resolve-action-link" ? payload() : { ok: true, draft_id: id, revision: 3, approved: true, sent: false },
    );
  });
  await until(root, () => assert.match(required(root.textContent), /Synthetic clinic introduction/));
  assert.equal(calls.length, 1);
  assert.equal(required(calls[0]).name, "resolve-action-link");
  assert.deepEqual(required(calls[0]).args, { ref });
  assert.equal(root.querySelector("script"), null);
  assert.match(required(root.textContent), /<script>unsafe<\/script>/);
  const approve = required(root.querySelector("button"));
  approve.click();
  approve.click();
  await until(root, () => assert.match(required(root.textContent), /Draft approved/));
  assert.equal(calls.length, 2);
  assert.equal(required(calls[1]).name, "approve-lead-draft");
  assert.equal(required(calls[1]).args.draft_id, id);
  assert.equal(required(calls[1]).args.revision, 3);
  const key = required(calls[1]).args.idempotency_key;
  if (typeof key !== "string") throw new Error("Expected an idempotency key");
  assert.match(key, /^[0-9a-f-]{36}$/i);
  assert.match(required(root.textContent), /Nothing was sent/);
  mounted.dispose();
});

test("lost approval receipts retry the same key and do not claim success", async () => {
  const writes: Args[] = [];
  const { root, mounted } = setup(async (name, args) => {
    if (name === "resolve-action-link") return answer(payload());
    writes.push(args);
    return writes.length === 1
      ? { kind: "unconfirmed", reason: "network" }
      : answer({ ok: true, draft_id: id, revision: 3, approved: true, sent: false });
  });
  await until(root, () => assert.ok(root.querySelector("button")));
  required(root.querySelector("button")).click();
  await until(root, () => assert.match(required(root.textContent), /Approval has not been confirmed/));
  assert.doesNotMatch(required(root.textContent), /Draft approved/);
  required(root.querySelector("button")).click();
  await until(root, () => assert.match(required(root.textContent), /Draft approved/));
  assert.deepEqual(writes[1], writes[0]);
  mounted.dispose();
});

test("malformed producer cards, wrong action targets and failed reads never offer approval", async () => {
  const changes: ((draft: ReturnType<typeof payload>) => void)[] = [
    (p) => {
      p.schema_version = "old";
    },
    (p) => {
      required(p.card.actions[0]).args.draft_id = "other";
    },
    (p) => {
      p.card.time_zone = "invalid";
    },
    (p) => {
      p.ref = "other";
    },
    (p) => {
      p.card.scheduled_for = "not a date";
    },
  ];
  for (const change of changes) {
    const value = payload();
    change(value);
    const { root, mounted } = setup(async () => answer(value));
    await until(root, () => assert.match(required(root.textContent), /could not be opened/));
    assert.equal(
      [...root.querySelectorAll("button")].some((button) => button.textContent === "Approve draft"),
      false,
    );
    mounted.dispose();
  }
});

test("unknown and foreign links are indistinguishable; stale links offer no approval", async () => {
  const cases: [string, RegExp][] = [
    ["action_link_not_found", /unavailable for your account/],
    ["action_link_no_longer_actionable", /no longer awaiting approval/],
  ];
  for (const [code, copy] of cases) {
    const { root, mounted } = setup(async () => ({ kind: "payload", payload: { error: code }, isError: true }));
    await until(root, () => assert.match(required(root.textContent), copy));
    assert.equal(root.querySelector("button"), null);
    mounted.dispose();
  }
});

test("a stale revision clears the old draft until a fresh review", async () => {
  let reads = 0;
  const { root, mounted } = setup(async (name) => {
    if (name === "resolve-action-link") {
      reads++;
      return answer(payload());
    }
    return { kind: "payload", payload: { error: "stale_draft_revision" }, isError: true };
  });
  await until(root, () => assert.match(required(root.textContent), /Synthetic clinic/));
  required(root.querySelector("button")).click();
  await until(root, () => assert.match(required(root.textContent), /changed/));
  assert.doesNotMatch(required(root.textContent), /Synthetic clinic/);
  required(root.querySelector("button")).click();
  await until(root, () => assert.match(required(root.textContent), /Synthetic clinic/));
  assert.equal(reads, 2);
  mounted.dispose();
});

test("a mismatched approval receipt remains unconfirmed", async () => {
  const { root, mounted } = setup(async (name) =>
    answer(
      name === "resolve-action-link" ? payload() : { ok: true, draft_id: id, revision: 2, approved: true, sent: false },
    ),
  );
  await until(root, () => assert.ok(root.querySelector("button")));
  required(root.querySelector("button")).click();
  await until(root, () => assert.match(required(root.textContent), /not been confirmed/));
  assert.doesNotMatch(required(root.textContent), /Draft approved/);
  mounted.dispose();
});

test("sign-in retains the exact link, and disposal ignores late private reads", async () => {
  const signedOut = setup(async () => ({ kind: "authorization", status: 401 }));
  await until(signedOut.root, () => assert.match(required(signedOut.root.textContent), /Sign in to open/));
  assert.equal(
    new URL(required(signedOut.root.querySelector<HTMLAnchorElement>(".btn")).href).searchParams.get("return_to"),
    `/a/${ref}`,
  );
  signedOut.mounted.dispose();
  const pending = Promise.withResolvers<unknown>();
  const { root, mounted } = setup(() => pending.promise);
  mounted.dispose();
  pending.resolve(answer(payload()));
  await flushTasks();
  assert.equal(root.textContent, "");
});

const reply = replyFixture;
const replySetup = (request: RequestAction) => setup(request, reply.ref);
const replyReceipt = () => ({
  ok: true,
  proposal_id: reply.card.id,
  version: 2,
  status: "approved_to_send",
  subject: reply.card.subject,
  body: reply.card.body,
  to: reply.card.to,
  cc: reply.card.cc,
  sha256: "a".repeat(64),
});
const cloneReply = () => structuredClone(reply);
const click = (root: HTMLElement) => required(root.querySelector("button")).click();

test("the reply fixture opens its exact review without writing", async () => {
  const calls: Call[] = [];
  const { root, mounted } = replySetup(async (name, args) => {
    calls.push({ name, args });
    return answer(reply);
  });
  try {
    await until(root, () => assert.match(required(root.textContent), /Review reply draft/));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { name: "resolve-action-link-v2", args: { ref: reply.ref } });
    assert.match(required(root.textContent), new RegExp(reply.card.id));
    assert.match(required(root.textContent), /To: sender@example.test/);
    assert.match(required(root.textContent), /CC: dell@example.test/);
  } finally {
    mounted.dispose();
  }
});

test("reply rejects mismatched ref kind action identity version content and recipients", async () => {
  const changes: ((draft: typeof reply) => void)[] = [
    (p) => (p.ref = "al1_foreign"),
    (p) => (p.card.kind = "arbitrary"),
    (p) => (p.card.id = id),
    (p) => (p.card.source_version = 2),
    (p) => (required(p.card.actions[0]).verb = "send-email"),
    (p) => (required(p.card.actions[0]).args.proposal_id = id),
    (p) => (required(p.card.actions[0]).args.base_version = 2),
    (p) => (required(p.card.actions[0]).args.subject = "other"),
    (p) => (required(p.card.actions[0]).args.body = "other"),
    (p) => (required(p.card.actions[0]).args.to = ["other@example.test"]),
    (p) => (required(p.card.actions[0]).args.cc = ["other@example.test"]),
    (p) => Object.assign(p.card, { extra: true }),
  ];
  for (const change of changes) {
    const value = cloneReply();
    change(value);
    let writes = 0;
    const { root, mounted } = replySetup(async (name) => {
      if (name !== "resolve-action-link-v2") writes++;
      return answer(value);
    });
    try {
      await until(root, () => assert.match(required(root.textContent), /could not be opened/));
      assert.doesNotMatch(required(root.textContent), /Synthetic body/);
      assert.equal(root.querySelector("button"), null);
      assert.equal(writes, 0);
    } finally {
      mounted.dispose();
    }
  }
});

test("reply submit freezes reviewed payload double click starts once and unknown retry reuses intent", async () => {
  const writes: Args[] = [];
  const pending = Promise.withResolvers<unknown>();
  const { root, mounted } = replySetup(async (name, args) => {
    if (name === "resolve-action-link-v2") return answer(reply);
    writes.push(structuredClone(args));
    return writes.length === 1 ? pending.promise : answer(replyReceipt());
  });
  try {
    await until(root, () => assert.match(required(root.textContent), /Review reply draft/));
    click(root);
    click(root);
    await until(root, () => assert.equal(writes.length, 1));
    assert.equal(required(root.querySelector("button")).disabled, true);
    assert.deepEqual(writes[0], {
      ...required(reply.card.actions[0]).args,
      idempotency_key: required(writes[0]).idempotency_key,
    });
    pending.resolve({ kind: "unconfirmed" });
    await until(root, () => assert.match(required(root.textContent), /Submission has not been confirmed/));
    assert.doesNotMatch(required(root.textContent), /Reply submitted for sending/);
    click(root);
    await until(root, () => assert.match(required(root.textContent), /Reply submitted for sending/));
    assert.deepEqual(writes[0], writes[1]);
    assert.match(required(root.textContent), /Delivery is not yet confirmed/);
  } finally {
    mounted.dispose();
  }
});

test("reply lost timeout and near miss receipts remain unconfirmed", async () => {
  for (const result of [
    () => {
      throw Error("timeout");
    },
    () => ({ kind: "unconfirmed" }),
    ...["proposal_id", "version", "subject", "body", "to", "cc", "status", "sha256"].map((key) => () => {
      const r = replyReceipt();
      return answer({ ...r, [key]: key === "version" ? 1 : "near miss" });
    }),
  ]) {
    const { root, mounted } = replySetup(async (name) =>
      name === "resolve-action-link-v2" ? answer(reply) : result(),
    );
    try {
      await until(root, () => assert.match(required(root.textContent), /Review reply draft/));
      click(root);
      await until(root, () => assert.match(required(root.textContent), /Submission has not been confirmed/));
      assert.doesNotMatch(required(root.textContent), /Reply submitted for sending/);
    } finally {
      mounted.dispose();
    }
  }
});

test("reply expired resolved replayed and stale submit refuses without implicit reapproval", async () => {
  for (const code of [
    "action_link_not_found",
    "action_link_no_longer_actionable",
    "action_link_stale",
    "email_draft_already_submitted",
    "email_draft_failure_not_resubmittable",
    "email_draft_source_missing",
    "email_draft_copy_address_missing",
    "email_draft_not_pending",
    "version_conflict",
    "key_reuse",
    "email_draft_recipients_mismatch",
  ])
    for (const stage of ["open", "submit"]) {
      let writes = 0;
      const { root, mounted } = replySetup(async (name) => {
        if (name === "resolve-action-link-v2" && stage === "submit") return answer(reply);
        if (name !== "resolve-action-link-v2") writes++;
        return { kind: "payload", payload: { error: code }, isError: true };
      });
      try {
        if (stage === "submit") {
          await until(root, () => assert.match(required(root.textContent), /Review reply draft/));
          click(root);
        }
        await until(root, () => assert.match(required(root.textContent), /unavailable|no longer|changed/));
        assert.doesNotMatch(required(root.textContent), /Synthetic body/);
        assert.equal(writes, stage === "submit" ? 1 : 0);
        assert.equal(
          root.querySelector("button")?.textContent,
          code === "version_conflict" ? "Reload draft" : undefined,
        );
      } finally {
        mounted.dispose();
      }
    }
});

test("reply transport reload is manual and fresh resolve replaces prior data", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const newer = cloneReply();
  newer.card.subject = "Fresh subject";
  required(newer.card.actions[0]).args.subject = "Fresh subject";
  const { root, mounted } = replySetup(async () => {
    if (++reads === 1) throw Error("network");
    return answer(newer);
  });
  try {
    await until(root, () => assert.match(required(root.textContent), /could not be opened/));
    t.mock.timers.tick(30);
    await flushTasks();
    assert.equal(reads, 1);
    click(root);
    await until(root, () => assert.match(required(root.textContent), /Fresh subject/));
    assert.doesNotMatch(required(root.textContent), /Synthetic subject/);
    assert.equal(reads, 2);
  } finally {
    mounted.dispose();
  }
});

test("reply signed out retains exact return path and retirement clears every phase and late result", async () => {
  const signed = replySetup(async () => ({ kind: "authorization" }));
  await until(signed.root, () => assert.match(required(signed.root.textContent), /Sign in to open/));
  assert.equal(
    new URL(required(signed.root.querySelector<HTMLAnchorElement>(".btn")).href).searchParams.get("return_to"),
    `/a/${reply.ref}`,
  );
  assert.doesNotMatch(required(signed.root.textContent), /Synthetic/);
  signed.mounted.dispose();
  for (const phase of ["opening", "idle", "submitting", "unconfirmed", "confirmed", "unavailable"]) {
    const pending: { signal?: AbortSignal; finish?: (value: unknown) => void } = {};
    const { root, mounted } = replySetup(async (name, _args, options) => {
      pending.signal = options.signal;
      if (phase === "opening" || (name !== "resolve-action-link-v2" && phase === "submitting"))
        return new Promise((resolve) => {
          pending.finish = resolve;
        });
      if (phase === "unavailable")
        return { kind: "payload", payload: { error: "action_link_not_found" }, isError: true };
      return name === "resolve-action-link-v2"
        ? answer(reply)
        : phase === "unconfirmed"
          ? { kind: "unconfirmed" }
          : answer(replyReceipt());
    });
    if (phase === "unavailable") {
      await until(root, () => assert.match(required(root.textContent), /unavailable for your account/));
    } else if (phase !== "opening") {
      await until(root, () => assert.match(required(root.textContent), /Review reply draft/));
      if (phase !== "idle") {
        click(root);
        await until(root, () =>
          assert.match(
            required(root.textContent),
            phase === "submitting"
              ? /Submitting…/
              : phase === "unconfirmed"
                ? /has not been confirmed/
                : /Reply submitted for sending/,
          ),
        );
      }
    }
    mounted.dispose();
    assert.equal(required(pending.signal).aborted, true);
    assert.equal(root.textContent, "");
    pending.finish?.(answer(reply));
    await flushTasks();
    assert.equal(root.textContent, "");
  }
});

test("confirmed reply reopening refuses consumed producer reference without another write", async () => {
  let consumed = false,
    writes = 0;
  const request: RequestAction = async (name) => {
    if (name === "resolve-action-link-v2")
      return consumed
        ? { kind: "payload", payload: { error: "action_link_no_longer_actionable" }, isError: true }
        : answer(reply);
    consumed = true;
    writes++;
    return answer(replyReceipt());
  };
  const first = replySetup(request);
  await until(first.root, () => assert.match(required(first.root.textContent), /Review reply draft/));
  click(first.root);
  await until(first.root, () => assert.match(required(first.root.textContent), /Reply submitted for sending/));
  first.mounted.dispose();
  const reopened = replySetup(request);
  try {
    await until(reopened.root, () => assert.match(required(reopened.root.textContent), /no longer awaiting approval/));
    assert.equal(reopened.root.querySelector("button"), null);
    assert.equal(writes, 1);
  } finally {
    reopened.mounted.dispose();
  }
});
