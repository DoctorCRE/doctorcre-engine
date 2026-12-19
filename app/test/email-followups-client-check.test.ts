import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type Proposal = {
  id: string;
  deal: string | null;
  kind: string;
  version: number;
  status: string;
  subject_id: string;
  subject_type: string;
  source: { activity_id: string; evidence_quote: string };
  preview: { text: string; next_date: string | null; owner: string } | null;
  reply_draft?: { to: string[]; cc: string[]; owner: string; subject: string; body: string };
  preview_error?: unknown;
  submitted_email?: unknown;
  note?: string;
};
type List = { schema_version: string; send: boolean; proposals: Proposal[]; more: boolean; next_cursor: string | null };
type Confirmation = {
  status: string;
  version: number;
  subject: string;
  body: string;
  to: string[];
  cc: string[];
  subject_id: string;
  deferred_until: string;
};
type Request = Record<string, unknown>;
type Command = (args: Request, options?: { activityId: string }) => Promise<Confirmation>;
type EmailClient = {
  listEmailProposals(args?: Request): Promise<List>;
  previewEmailNextStep(args: Request): Promise<{ proposal_digest: string }>;
  previewEmailDealProgress(args: Request): Promise<{ proposal_digest: string }>;
  confirmEmailNextStep: Command;
  confirmEmailDealProgress: Command;
  dismissEmailProposal: Command;
  confirmEmailFiling: Command;
  previewEmailFiling: Command;
  snoozeEmailProposal: Command;
  handleEmailProposal: Command;
  submitEmailDraft: Command;
  editEmailDraft: Command;
  patchDealField: Command;
  getPendingEmailAction(id: string): { method: string; request: Request } | null;
};
type FetchImpl = (path: string, init: { body: string; headers: Record<string, string> }) => Promise<Response>;
const retainedMethods: readonly ["confirmEmailFiling", "snoozeEmailProposal", "handleEmailProposal"] = [
  "confirmEmailFiling",
  "snoozeEmailProposal",
  "handleEmailProposal",
];
type FixtureClientModule = {
  createFixtureClient: (options: {
    seedUrl: string;
    emailReplyDrafts?: boolean;
    emailNonDealProposals?: boolean;
  }) => Promise<EmailClient>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClientModule;

type LiveClientModule = {
  createLiveClient: (options: { selfActor?: string; fetchImpl: FetchImpl }) => EmailClient;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClientModule)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClientModule;

const methods = {
  listEmailProposals: "list-email-proposals",
  previewEmailNextStep: "preview-email-next-step",
  confirmEmailNextStep: "confirm-email-next-step",
  previewEmailDealProgress: "preview-email-deal-progress",
  confirmEmailDealProgress: "confirm-email-deal-progress",
  dismissEmailProposal: "dismiss-email-proposal",
};
function isEmailMethod(value: string): value is keyof typeof methods {
  return Object.hasOwn(methods, value);
}
const seedUrl = `data:application/json;base64,${Buffer.from(await readFile(new URL("../data/board-seed.json", import.meta.url))).toString("base64")}`;

test("filing confirmation retains its request and binds retries to the reviewed session", async () => {
  const calls: { params: ReturnType<typeof rpcParams>; csrf: string | undefined }[] = [];
  let lost = true;
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      calls.push({ params: rpcParams(init.body), csrf: init.headers["x-carr-csrf"] });
      if (lost) {
        lost = false;
        throw Error("lost response");
      }
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                status: "confirmed",
                disposition: "handled",
                proposal_id: rpcParams(init.body).arguments.proposal_id,
                version: baseVersion(rpcParams(init.body).arguments.base_version) + 1,
                note: rpcParams(init.body).arguments.note,
                activity_id: "synthetic-activity",
              }),
            },
          ],
        },
      });
    },
  });
  const args = {
    proposal_id: "10000000-0000-4000-8000-000000000001",
    base_version: 1,
    proposal_digest: `sha256:${"a".repeat(64)}`,
    idempotency_key: "filing-once",
  };
  await assert.rejects(live.confirmEmailFiling(args));
  assert.equal((await live.confirmEmailFiling(args)).status, "confirmed");
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(required(calls[0]).csrf, "synthetic-session");
  assert.deepEqual(required(calls[0]).params.arguments, args);
});

test("filing refuses confirmation after the reviewed actor changes", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  const live = createLiveClient({
    selfActor: "synthetic-reviewer",
    fetchImpl: async (path, init) => {
      if (path === "/auth/session")
        return Response.json({ actor: { slug: "synthetic-other" }, csrf_token: "synthetic-other-session" });
      calls.push(rpcParams(init.body));
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                status: "confirmed",
                disposition: "handled",
                proposal_id: rpcParams(init.body).arguments.proposal_id,
                version: baseVersion(rpcParams(init.body).arguments.base_version) + 1,
                note: rpcParams(init.body).arguments.note,
                activity_id: "synthetic-activity",
              }),
            },
          ],
        },
      });
    },
  });
  await assert.rejects(
    live.confirmEmailFiling({
      proposal_id: "10000000-0000-4000-8000-000000000001",
      base_version: 1,
      proposal_digest: `sha256:${"a".repeat(64)}`,
      idempotency_key: "changed-actor-filing",
    }),
    { code: "session_changed" },
  );
  assert.deepEqual(calls, [], "no filing confirmation is dispatched under the other actor");
});

test("filing refuses confirmation and unknown-outcome recovery after the session expires", async () => {
  for (const retry of [false, true]) {
    const calls: ReturnType<typeof rpcParams>[] = [];
    let expired = false;
    const live = createLiveClient({
      selfActor: "synthetic-reviewer",
      fetchImpl: async (path, init) => {
        if (path === "/auth/session")
          return expired
            ? Response.json({ error: "authentication_required" }, { status: 401 })
            : Response.json({ actor: { slug: "synthetic-reviewer" }, csrf_token: "synthetic-reviewed-session" });
        calls.push(rpcParams(init.body));
        if (retry && calls.length === 1) throw Error("lost filing response");
        return Response.json({
          result: {
            content: [
              {
                text: JSON.stringify({
                  ok: true,
                  status: "confirmed",
                  disposition: "handled",
                  proposal_id: rpcParams(init.body).arguments.proposal_id,
                  version: baseVersion(rpcParams(init.body).arguments.base_version) + 1,
                  note: rpcParams(init.body).arguments.note,
                  activity_id: "synthetic-activity",
                }),
              },
            ],
          },
        });
      },
    });
    const args = {
      proposal_id: "10000000-0000-4000-8000-000000000001",
      base_version: 1,
      proposal_digest: `sha256:${"a".repeat(64)}`,
      idempotency_key: "expired-session-filing",
    };
    if (retry) await assert.rejects(live.confirmEmailFiling(args), /lost filing response/);
    expired = true;
    await assert.rejects(live.confirmEmailFiling(args), {
      status: 401,
      message: "Sign in again before checking this write.",
    });
    assert.equal(calls.length, retry ? 1 : 0, "expiration dispatches no additional filing confirmation");
    if (retry) assert.deepEqual(calls, [{ name: "confirm-email-filing", arguments: args }]);
  }
});

test("filing cannot replay an unknown confirmation under a different session", async () => {
  for (const changedActor of [false, true]) {
    const calls: { params: ReturnType<typeof rpcParams>; csrf: string | undefined }[] = [];
    const reviewed = { actor: { slug: "synthetic-reviewer" }, csrf_token: "synthetic-reviewed-session" };
    let session = reviewed;
    const live = createLiveClient({
      fetchImpl: async (path, init) => {
        if (path === "/auth/session") return Response.json(session);
        calls.push({ params: rpcParams(init.body), csrf: init.headers["x-carr-csrf"] });
        if (calls.length === 1) throw Error("lost filing response");
        return Response.json({
          result: {
            content: [
              {
                text: JSON.stringify({
                  ok: true,
                  status: "confirmed",
                  disposition: "handled",
                  proposal_id: rpcParams(init.body).arguments.proposal_id,
                  version: baseVersion(rpcParams(init.body).arguments.base_version) + 1,
                  note: rpcParams(init.body).arguments.note,
                  activity_id: "synthetic-activity",
                }),
              },
            ],
          },
        });
      },
    });
    const args = {
      proposal_id: "10000000-0000-4000-8000-000000000001",
      base_version: 1,
      proposal_digest: `sha256:${"a".repeat(64)}`,
      idempotency_key: "cross-session-filing",
    };
    await assert.rejects(live.confirmEmailFiling(args), /lost filing response/);
    session = {
      actor: { slug: changedActor ? "synthetic-other" : "synthetic-reviewer" },
      csrf_token: "synthetic-new-session",
    };
    await assert.rejects(live.confirmEmailFiling(args), { code: "session_changed" });
    assert.deepEqual(
      calls,
      [{ params: { name: "confirm-email-filing", arguments: args }, csrf: reviewed.csrf_token }],
      "the original filing request is never dispatched under the new session",
    );
    session = reviewed;
    assert.equal((await live.confirmEmailFiling(args)).status, "confirmed");
    assert.deepEqual(calls[1], calls[0], "the original session can still reconcile the exact retained filing request");
  }
});

test("both adapters expose the deployed email review verbs and live forwards exact arguments", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      calls.push(params);
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify(
                params.name.startsWith("confirm-email")
                  ? {
                      ok: true,
                      contract:
                        params.name === "confirm-email-next-step" ? "email-next-step.v1" : "email-deal-progress.v1",
                      status: "confirmed",
                      requires_confirmation: false,
                      ...params.arguments,
                    }
                  : { ok: true },
              ),
            },
          ],
        },
      });
    },
  });
  const fixture = await createFixtureClient({ seedUrl });
  for (const [method, verb] of Object.entries(methods)) {
    if (!isEmailMethod(method)) throw new Error("Unexpected method");
    assert.equal(typeof fixture[method], "function", method);
    const args =
      method === "listEmailProposals"
        ? {}
        : { proposal_id: "10000000-0000-4000-8000-000000000001", idempotency_key: method };
    await live[method](args);
    assert.deepEqual(calls.at(-1), { name: verb, arguments: args });
  }
});

test("synthetic email proposals preview, refuse stale digests, confirm once, and dismiss at the observed version", async () => {
  const client = await createFixtureClient({ seedUrl });
  const list = await client.listEmailProposals();
  assert.equal(list.schema_version, "email-proposals.v1");
  assert.equal(list.send, false);
  assert.equal(list.proposals.length, 2);
  const row = required(list.proposals.find((item) => item.kind === "next_step"));
  const args = {
    deal: row.deal,
    activity_id: row.source.activity_id,
    evidence_quote: row.source.evidence_quote,
    text: required(row.preview).text,
    next_date: required(row.preview).next_date,
    owner: required(row.preview).owner,
  };
  const preview = await client.previewEmailNextStep(args);
  await assert.rejects(
    client.confirmEmailNextStep({ ...args, proposal_digest: `sha256:${"0".repeat(64)}`, idempotency_key: "stale" }),
  );
  const request = { ...args, proposal_digest: preview.proposal_digest, idempotency_key: "confirm-once" };
  const confirmed = await client.confirmEmailNextStep(request);
  assert.equal(confirmed.status, "confirmed");
  assert.deepEqual(await client.confirmEmailNextStep(request), confirmed);
  assert.equal((await client.listEmailProposals()).proposals.length, 1);
  const remaining = required((await client.listEmailProposals()).proposals[0]);
  await assert.rejects(
    client.dismissEmailProposal({
      proposal_id: remaining.id,
      base_version: 99,
      reason: "Already handled",
      idempotency_key: "conflict",
    }),
  );
  await client.dismissEmailProposal({
    proposal_id: remaining.id,
    base_version: remaining.version,
    reason: "Already handled",
    idempotency_key: "dismiss",
  });
  assert.deepEqual((await client.listEmailProposals()).proposals, []);
});

test("live confirmations recognize the producer receipt without ok and retain exact requests on transport loss", async () => {
  const requests: unknown[] = [];
  let lost = true;
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      requests.push(params);
      if (lost) {
        lost = false;
        throw Error("lost response");
      }
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                contract: "email-next-step.v1",
                status: "confirmed",
                requires_confirmation: false,
                deal: "20000000-0000-4000-8000-000000000001",
                source: { activity_id: "30000000-0000-4000-8000-000000000001" },
                proposal_digest: params.arguments.proposal_digest,
              }),
            },
          ],
        },
      });
    },
  });
  const args = {
    deal: "20000000-0000-4000-8000-000000000001",
    activity_id: "30000000-0000-4000-8000-000000000001",
    evidence_quote: "Please send the revised plan by November 3.",
    text: "Send the revised plan",
    next_date: "2026-11-03",
    owner: "joe",
    proposal_digest: `sha256:${"a".repeat(64)}`,
    idempotency_key: "retained-email-confirm",
  };
  await assert.rejects(live.confirmEmailNextStep(args));
  assert.equal((await live.confirmEmailNextStep(args)).status, "confirmed");
  assert.deepEqual(requests[0], requests[1]);
});

test("synthetic phase preview refuses tour evidence after the phase has advanced and list keeps a dismissible stale row", async () => {
  const client = await createFixtureClient({ seedUrl });
  const row = required((await client.listEmailProposals()).proposals.find((item) => item.kind === "phase_move"));
  const args = { deal: row.deal, activity_id: row.source.activity_id, evidence_quote: row.source.evidence_quote };
  const preview = await client.previewEmailDealProgress(args);
  await client.confirmEmailDealProgress({
    ...args,
    proposal_digest: preview.proposal_digest,
    idempotency_key: "phase-once",
  });
  await assert.rejects(client.previewEmailDealProgress(args));
  const fresh = await createFixtureClient({ seedUrl });
  await fresh.patchDealField({
    deal: row.deal,
    field: "phase",
    value: "Negotiation",
    base_event_id: null,
    idempotency_key: "advance-elsewhere",
    change_reason: "human_stated",
    human_quote: "The synthetic deal moved ahead.",
  });
  const stale = required((await fresh.listEmailProposals()).proposals.find((item) => item.id === row.id));
  assert.equal(stale.preview, null);
  assert.ok(stale.preview_error);
});

test("an unknown confirmation does not adopt or block a different source email on the same deal", async () => {
  const requests: unknown[] = [];
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const args = rpcParams(init.body).arguments;
      requests.push(args);
      if (requests.length === 1) throw Error("lost response");
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ...args,
                source: { activity_id: args.activity_id },
                contract: "email-next-step.v1",
                status: "confirmed",
                requires_confirmation: false,
              }),
            },
          ],
        },
      });
    },
  });
  const first = {
    deal: "20000000-0000-4000-8000-000000000001",
    activity_id: "30000000-0000-4000-8000-000000000001",
    evidence_quote: "Please send the revised plan by November 3.",
    text: "Send the revised plan",
    next_date: "2026-11-03",
    owner: "joe",
    proposal_digest: `sha256:${"a".repeat(64)}`,
    idempotency_key: "first-email",
  };
  await assert.rejects(live.confirmEmailNextStep(first));
  const second = { ...first, activity_id: "30000000-0000-4000-8000-000000000002", idempotency_key: "second-email" };
  assert.equal((await live.confirmEmailNextStep(second)).status, "confirmed");
  assert.equal((await live.confirmEmailNextStep(first)).status, "confirmed");
  assert.deepEqual(requests, [first, second, first]);
});

test("synthetic deal filtering happens before pagination and rejects a cross-deal cursor", async () => {
  const client = await createFixtureClient({ seedUrl });
  const proposals = (await client.listEmailProposals()).proposals;
  const first = required(proposals[0]),
    second = required(proposals[1]);
  const selected = await client.listEmailProposals({ deal: second.deal, limit: 1 });
  assert.deepEqual(
    selected.proposals.map((row) => row.id),
    [second.id],
  );
  assert.equal(selected.more, false);
  assert.equal(selected.next_cursor, null);
  await assert.rejects(
    client.listEmailProposals({ deal: second.deal, limit: 1, cursor: first.id }),
    (error: unknown) => errorField(error, "error") === "email_proposals_cursor_invalid",
  );
  await client.dismissEmailProposal({
    proposal_id: second.id,
    base_version: second.version,
    reason: "Synthetic review complete",
    idempotency_key: "scope-dismiss",
  });
  assert.deepEqual((await client.listEmailProposals({ deal: second.deal, limit: 1, cursor: second.id })).proposals, []);
  assert.deepEqual((await client.listEmailProposals({ deal: "unknown-deal", limit: 1 })).proposals, []);
  assert.deepEqual(
    (await client.listEmailProposals()).proposals.map((row) => row.id),
    [first.id],
  );
});

test("live reply submission sends the owned draft version and exact text with session binding and retained retry", async () => {
  const calls: (ReturnType<typeof rpcParams> & { headers: Record<string, string> })[] = [];
  let lose = true;
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      calls.push({ ...params, headers: init.headers });
      if (lose) {
        lose = false;
        throw Error("lost");
      }
      const args = params.arguments;
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                proposal_id: args.proposal_id,
                version: 2,
                status: "approved_to_send",
                subject: args.subject,
                body: args.body,
                sha256: "a".repeat(64),
                to: ["sender@example.test"],
                cc: ["partner@example.test"],
              }),
            },
          ],
        },
      });
    },
  });
  const args = {
    proposal_id: "10000000-0000-4000-8000-000000000003",
    base_version: 1,
    subject: "Re: Demo reply",
    body: "My edited message.\nThank you.",
    to: ["sender@example.test"],
    cc: ["partner@example.test"],
    idempotency_key: "reply-once",
  };
  await assert.rejects(live.submitEmailDraft(args));
  assert.equal((await live.submitEmailDraft(args)).status, "approved_to_send");
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(required(calls[0]).name, "submit-email-draft");
  assert.deepEqual(required(calls[0]).arguments, args);
  assert.equal(required(calls[0]).headers["x-carr-csrf"], "synthetic-session");
});

test("synthetic reply submissions are owned, versioned, exact and idempotent without sending", async () => {
  const client = await createFixtureClient({ seedUrl, emailReplyDrafts: true });
  const draft = (await client.listEmailProposals()).proposals.find((row) => row.kind === "reply_draft");
  assert.ok(draft, "fixture supplies a reply draft");
  assert.equal(required(draft.reply_draft).owner, "joe");
  const args = {
    proposal_id: draft.id,
    base_version: draft.version,
    subject: "Re: Demo revised",
    body: "  This is the exact edited message.  ",
    to: required(draft.reply_draft).to,
    cc: required(draft.reply_draft).cc,
    idempotency_key: "fixture-reply",
  };
  await assert.rejects(
    client.submitEmailDraft({ ...args, base_version: 99, idempotency_key: "stale-draft" }),
    (error: unknown) => errorField(error, "error") === "version_conflict",
  );
  assert.deepEqual(required(draft.reply_draft).to, ["demo-correspondent@example.test"]);
  assert.deepEqual(required(draft.reply_draft).cc, ["demo-dell@example.test"]);
  await assert.rejects(
    client.submitEmailDraft({ ...args, cc: ["changed@example.test"], idempotency_key: "changed-recipients" }),
    (error: unknown) => errorField(error, "error") === "email_draft_recipients_mismatch",
  );
  const result = await client.submitEmailDraft(args);
  assert.equal(result.status, "approved_to_send");
  assert.equal(result.subject, "Re: Demo revised");
  assert.equal(result.body, "  This is the exact edited message.  ");
  assert.deepEqual(result.to, ["demo-correspondent@example.test"]);
  assert.deepEqual(result.cc, ["demo-dell@example.test"]);
  assert.deepEqual(await client.submitEmailDraft(args), result);
  assert.equal(
    (await client.listEmailProposals()).proposals.some((row) => row.id === draft.id),
    false,
  );
});

test("synthetic non-deal proposals opt into the same review and retain confirmation receipts", async () => {
  const client = await createFixtureClient({ seedUrl, emailNonDealProposals: true });
  assert.equal((await client.listEmailProposals()).proposals.length, 2);
  const rows = (await client.listEmailProposals({ include_non_deal: true })).proposals.filter(
    (row) => row.deal === null,
  );
  assert.deepEqual(
    rows.map((row) => row.subject_type),
    ["client", "lead", "vendor"],
  );
  for (const row of rows) {
    const args = {
      deal: null,
      activity_id: row.source.activity_id,
      evidence_quote: row.source.evidence_quote,
      text: required(row.preview).text,
      next_date: required(row.preview).next_date,
      owner: required(row.preview).owner,
    };
    const preview = await client.previewEmailNextStep(args);
    const request = { ...args, proposal_digest: preview.proposal_digest, idempotency_key: `non-deal-${row.id}` };
    const confirmed = await client.confirmEmailNextStep(request);
    assert.equal(confirmed.status, "confirmed");
    assert.equal(confirmed.subject_id, row.subject_id);
    assert.deepEqual(await client.confirmEmailNextStep(request), confirmed);
  }
  assert.equal((await client.listEmailProposals({ include_non_deal: true })).proposals.length, 2);
});

test("fixture draft save persists exact text and version without submission", async () => {
  const client = await createFixtureClient({ seedUrl, emailReplyDrafts: true });
  const row = required((await client.listEmailProposals()).proposals.find((row) => row.kind === "reply_draft"));
  const request = {
    proposal_id: row.id,
    base_version: row.version,
    subject: "  Demo edited subject  ",
    body: "  Demo saved text\n  ",
    idempotency_key: "save-only",
  };
  const receipt = await client.editEmailDraft(request);
  assert.equal(receipt.version, row.version + 1);
  assert.deepEqual(await client.editEmailDraft(request), receipt);
  const saved = required((await client.listEmailProposals()).proposals.find((item) => item.id === row.id));
  assert.equal(saved.status, "pending");
  assert.equal(required(saved.reply_draft).subject, request.subject);
  assert.equal(required(saved.reply_draft).body, request.body);
  assert.deepEqual(required(saved.reply_draft).to, required(row.reply_draft).to);
  assert.equal(saved.submitted_email, undefined);
  await assert.rejects(
    client.editEmailDraft({ ...request, idempotency_key: "stale-save" }),
    (error: unknown) => errorField(error, "error") === "version_conflict",
  );
});

test("live draft save binds session, retains unknown requests, and rejects malformed receipts", async () => {
  const calls: (ReturnType<typeof rpcParams> & { headers: Record<string, string> })[] = [];
  let response = "lost";
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      calls.push({ ...params, headers: init.headers });
      if (response === "lost") throw Error("synthetic loss");
      const args = params.arguments;
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                proposal_id: args.proposal_id,
                version: response === "malformed" ? 99 : 4,
                subject: args.subject,
                body: args.body,
              }),
            },
          ],
        },
      });
    },
  });
  const request = {
    proposal_id: "10000000-0000-4000-8000-000000000003",
    base_version: 3,
    subject: "Demo subject",
    body: "Demo body",
    idempotency_key: "retained-save",
  };
  await assert.rejects(
    live.editEmailDraft(request),
    (error: unknown) => field(field(error, "pendingRequest"), "idempotency_key") === request.idempotency_key,
  );
  response = "malformed";
  await assert.rejects(live.editEmailDraft(request));
  response = "valid";
  assert.equal((await live.editEmailDraft(request)).version, 4);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(required(calls[0]).name, "edit-email-draft");
  assert.equal(required(calls[0]).headers["x-carr-csrf"], "synthetic-session");
});

test("exact-target filing and snooze use the public live command seam with retained retries", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  let lost = true;
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      calls.push(params);
      if (params.name === "snooze-email-proposal" && lost) {
        lost = false;
        throw Error("lost");
      }
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                proposal_id: params.arguments.proposal_id,
                version: baseVersion(params.arguments.base_version) + 1,
                note: params.arguments.note,
                status: params.name === "snooze-email-proposal" ? "pending" : "confirmed",
                disposition: params.name === "snooze-email-proposal" ? "deferred" : "handled",
                deferred_until: params.arguments.deferred_until,
                deal: params.arguments.deal,
                activity_id: "synthetic-activity",
              }),
            },
          ],
        },
      });
    },
  });
  await live.previewEmailFiling({ proposal_id: "p", deal: "d" });
  const request = {
    proposal_id: "p",
    base_version: 3,
    deferred_until: "2026-11-04T15:00:00.000Z",
    note: "Call later",
    idempotency_key: "once",
  };
  await assert.rejects(live.snoozeEmailProposal(request));
  await live.snoozeEmailProposal(request);
  assert.deepEqual(
    calls.map((call) => call.name),
    ["preview-email-filing", "snooze-email-proposal", "snooze-email-proposal"],
  );
  assert.deepEqual(calls[1], calls[2]);
});

test("fixture deferral hides a pending follow-up until its exact stored return instant", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-01T12:00:00Z") });
  const client = await createFixtureClient({ seedUrl });
  const row = required((await client.listEmailProposals()).proposals[0]);
  const request = {
    proposal_id: row.id,
    base_version: row.version,
    deferred_until: "2026-11-01T15:00:00.000Z",
    note: "Review later",
    idempotency_key: "fixture-defer-once",
  };
  const receipt = await client.snoozeEmailProposal(request);
  assert.equal(receipt.deferred_until, request.deferred_until);
  assert.equal(
    (await client.listEmailProposals()).proposals.some((item) => item.id === row.id),
    false,
  );
  assert.deepEqual(await client.snoozeEmailProposal(request), receipt);
  t.mock.timers.setTime(new Date("2026-11-01T15:00:00Z").getTime());
  const returned = required((await client.listEmailProposals()).proposals.find((item) => item.id === row.id));
  assert.equal(returned.version, row.version + 1);
  assert.equal(returned.note, request.note);
});

test("pending email actions block a different target and method until explicit recovery", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  let lost = true;
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const params = rpcParams(init.body);
      calls.push(params);
      if (lost) {
        lost = false;
        throw Error("synthetic lost response");
      }
      return Response.json({
        result: {
          content: [
            {
              text: JSON.stringify({
                ok: true,
                proposal_id: params.arguments.proposal_id,
                version: baseVersion(params.arguments.base_version) + 1,
                note: params.arguments.note,
                status: params.name === "snooze-email-proposal" ? "pending" : "confirmed",
                disposition: params.name === "snooze-email-proposal" ? "deferred" : "handled",
                deferred_until: params.arguments.deferred_until,
                deal: params.arguments.deal,
                activity_id: "synthetic-activity",
              }),
            },
          ],
        },
      });
    },
  });
  const request = {
    proposal_id: "p",
    deal: "original",
    base_version: 3,
    note: "Original note",
    idempotency_key: "original-key",
  };
  await assert.rejects(client.confirmEmailFiling(request));
  const pending = client.getPendingEmailAction("p");
  assert.deepEqual(pending, { method: "confirmEmailFiling", request });
  required(pending).request.note = "Mutated copy";
  assert.equal(required(client.getPendingEmailAction("p")).request.note, request.note);
  for (const method of retainedMethods) {
    await assert.rejects(
      client[method]({ ...request, deal: "different", idempotency_key: "different-key" }),
      (error: unknown) => {
        assert.equal(field(error, "pendingMethod"), "confirmEmailFiling");
        assert.deepEqual(field(error, "pendingRequest"), request);
        return true;
      },
    );
  }
  assert.equal(calls.length, 1);
  await client.confirmEmailFiling(required(client.getPendingEmailAction("p")).request);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(client.getPendingEmailAction("p"), null);
});

for (const method of retainedMethods) {
  for (const field of [
    "proposal_id",
    "version",
    "note",
    ...(method === "confirmEmailFiling"
      ? ["deal", "activity_id"]
      : method === "snoozeEmailProposal"
        ? ["deferred_until", "disposition"]
        : ["status", "disposition"]),
  ]) {
    test(`retained ${method} keeps malformed ${field} discoverable until exact replay`, async () => {
      const calls: ReturnType<typeof rpcParams>[] = [];
      let malformed = true;
      const request: Request & { proposal_id: string } = {
        proposal_id: "synthetic-proposal",
        base_version: 3,
        note: "Original note",
        idempotency_key: "original-key",
        ...(method === "confirmEmailFiling"
          ? { deal: "original-deal", disposition: "filed" }
          : method === "snoozeEmailProposal"
            ? { deferred_until: "2099-11-04T15:00:00.000Z" }
            : {}),
      };
      const client = createLiveClient({
        fetchImpl: async (path, init) => {
          if (path === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
          calls.push(rpcParams(init.body));
          const receipt: Record<string, unknown> = {
            ok: true,
            proposal_id: request.proposal_id,
            version: 4,
            note: request.note,
            status: method === "snoozeEmailProposal" ? "pending" : "confirmed",
            disposition:
              method === "snoozeEmailProposal" ? "deferred" : method === "confirmEmailFiling" ? "filed" : "handled",
            deal: request.deal,
            activity_id: "original-activity",
            deferred_until: request.deferred_until,
          };
          if (malformed) receipt[field] = field === "version" ? 99 : "wrong";
          return Response.json({ result: { content: [{ text: JSON.stringify(receipt) }] } });
        },
      });
      await assert.rejects(client[method](request, { activityId: "original-activity" }));
      assert.deepEqual(client.getPendingEmailAction(request.proposal_id), { method, request });
      await assert.rejects(client.handleEmailProposal({ ...request, idempotency_key: "new-key" }), {
        code: "unresolved_command",
      });
      assert.equal(calls.length, 1);
      malformed = false;
      await client[method](required(client.getPendingEmailAction(request.proposal_id)).request, {
        activityId: "changed-on-remount",
      });
      assert.deepEqual(calls[1], calls[0]);
      assert.equal(client.getPendingEmailAction(request.proposal_id), null);
    });
  }
}

function rpcParams(body: string) {
  const value: unknown = JSON.parse(body);
  if (
    typeof value !== "object" ||
    value === null ||
    !("params" in value) ||
    typeof value.params !== "object" ||
    value.params === null ||
    !("name" in value.params) ||
    typeof value.params.name !== "string" ||
    !("arguments" in value.params) ||
    typeof value.params.arguments !== "object" ||
    value.params.arguments === null
  ) {
    throw new Error("Expected MCP request");
  }
  return {
    ...value.params,
    name: value.params.name,
    arguments: Object.fromEntries<unknown>(Object.entries(value.params.arguments)),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

function errorField(error: unknown, key: string): unknown {
  return field(field(error, "payload"), key);
}

function baseVersion(value: unknown): number {
  if (value === undefined) return NaN;
  if (typeof value !== "number") throw new Error("Expected version in email request");
  return value;
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
