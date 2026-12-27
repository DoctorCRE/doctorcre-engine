import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type RecorderFetch = (
  path: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
type PostCallMethod = "publishCallContext" | "getStatus" | "syncStatus" | "createOutlookDraft" | "resolveQuestion";
type PostCallOperation = (first: string, second?: string, third?: string) => Promise<unknown>;
type PostCallStatus = {
  session?: string;
  status: string;
  report?: unknown;
  weekly?: boolean;
  contextReady?: boolean;
  contextAttempted?: boolean;
};
type PostCallClient = {
  getStatus?: (() => Promise<{ status: string | undefined; report: unknown }>) | PostCallOperation | undefined;
  syncStatus?: () => Promise<unknown>;
  createOutlookDraft?: () => Promise<unknown>;
  publishCallContext?(context: unknown): Promise<unknown>;
};
type CallModeOptions = {
  root: Document;
  requestTimeoutMs?: number;
  fetchImpl?: RecorderFetch | undefined;
  toast?(message: string): void;
  postCallClient: PostCallClient | Record<PostCallMethod, PostCallOperation>;
  client(): { getCallContext?(): Promise<unknown> };
  now?(): number;
  setTimeout?(fn: () => void, ms: number): number;
  clearTimeout?(id: number): void;
  setInterval(): number;
  clearInterval(): void;
  agendaDeals?(): { id: string }[];
  scope?(): { workspace_kind: string };
};
type CallMode = {
  state: {
    eligibility: string;
    callMode: { state: string };
    postCall: PostCallStatus;
    pollTimer: number | null;
    recorderUncertain: boolean;
  };
  checkEligibility(): Promise<unknown>;
  start(mode: string): Promise<boolean>;
  stop(): Promise<unknown>;
  refresh(): Promise<unknown>;
  refreshPostCall(): Promise<unknown>;
  startPolling(session: string, options: { weekly: boolean }): void;
  render(): void;
  handleClick(target: Element | null): Promise<unknown>;
  open(): Promise<unknown>;
  dispose(): void;
};
type RecoveryOptions = {
  fetchImpl?: RecorderFetch;
  getStatus?: () => Promise<{ status: string | undefined; report: unknown }>;
} & Partial<Pick<CallModeOptions, "postCallClient" | "client" | "agendaDeals" | "scope">>;

const postCallMethods: PostCallMethod[] = [
  "publishCallContext",
  "getStatus",
  "syncStatus",
  "createOutlookDraft",
  "resolveQuestion",
];
const recorderActions: ("stop" | "refresh")[] = ["stop", "refresh"];

type CallModeModule = {
  createCallMode: (options: CallModeOptions) => CallMode;
};
function isCallModeModule(value: unknown): value is CallModeModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createCallMode" in value &&
    typeof value.createCallMode === "function"
  );
}
const callModeModule: unknown = await import(import.meta.resolve("../src/ui/js/call-mode.ts"));
if (!isCallModeModule(callModeModule)) throw new Error("Missing expected exports from ../src/ui/js/call-mode.ts");
const { createCallMode } = callModeModule;

type PostCallReviewClientModule = {
  createPostCallClient: (options: {
    timeoutMs?: number;
    fetchImpl: RecorderFetch;
  }) => Record<PostCallMethod, PostCallOperation>;
};
function isPostCallReviewClientModule(value: unknown): value is PostCallReviewClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createPostCallClient" in value &&
    typeof value.createPostCallClient === "function"
  );
}
const postCallReviewClientModule: unknown = await import(
  import.meta.resolve("../src/ui/js/post-call-review-client.ts")
);
if (!isPostCallReviewClientModule(postCallReviewClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/post-call-review-client.ts");
const { createPostCallClient } = postCallReviewClientModule;

test("an unreadable or failed recorder response gives the same recovery advice", async () => {
  for (const response of [new Response("invalid"), Response.json({}, { status: 503 })]) {
    const client = createPostCallClient({ fetchImpl: async () => response });
    await assert.rejects(client.getStatus("synthetic-session"), { message: "The recorder didn't answer. Try again." });
  }
});

for (const phase of ["fetch", "json"])
  for (const method of postCallMethods) {
    test(`F12 ${method} bounds hung ${phase}, including transports ignoring abort`, { timeout: 1000 }, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let signal: AbortSignal | undefined;
      const client = createPostCallClient({
        timeoutMs: 10,
        fetchImpl: async (_url, init) => {
          signal = init.signal;
          if (phase === "fetch") return new Promise<never>(() => {});
          return { ok: true, json: () => new Promise<never>(() => {}) };
        },
      });
      const call = client[method]("synthetic-session", "synthetic-draft", "synthetic-hash");
      t.mock.timers.tick(10);
      await assert.rejects(call, /The recorder didn't answer\. Try again\./);
      assert.equal(required(signal).aborted, true);
    });
  }

test("F12 recorder start timeout is visible, settles controls, then reads state before another start", {
  timeout: 1000,
}, async (t) => {
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const requests: (string | undefined)[] = [],
    messages: string[] = [];
  const attempted = Promise.withResolvers<void>();
  let count = 0;
  const ui = createCallMode({
    root: dom.window.document,
    requestTimeoutMs: 10,
    toast: (m) => messages.push(m),
    fetchImpl: async (url) => {
      requests.push(url.split("/").at(-1));
      if (url.endsWith("/start")) {
        attempted.resolve();
        return new Promise<never>(() => {});
      }
      return {
        ok: true,
        json: async () =>
          ++count === 1 ? { state: "idle" } : { state: "recording", mode: "other_call", session: "demo-session" },
      };
    },
    setInterval: () => 1,
    clearInterval: () => {},
    postCallClient: {},
    client: () => ({}),
  });
  try {
    await ui.checkEligibility();
    required(dom.window.document.querySelector<HTMLInputElement>("#callModeConsent")).checked = true;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const starting = ui.start("other_call");
    await attempted.promise;
    t.mock.timers.tick(10);
    await starting;
    assert.match(messages.join(" "), /outcome unknown/i);
    assert.equal(
      required(dom.window.document.querySelector<HTMLButtonElement>("[data-call-mode-start=other_call]")).disabled,
      false,
    );
    required(dom.window.document.querySelector<HTMLInputElement>("#callModeConsent")).checked = true;
    await ui.start("other_call");
    assert.deepEqual(requests, ["state", "start", "state"]);
    assert.equal(ui.state.callMode.state, "recording");
  } finally {
    ui.dispose();
    dom.window.close();
  }
});

for (const action of recorderActions)
  test(`F12 recorder ${action} timeout leaves a visible error and releases its control`, {
    timeout: 1000,
  }, async (t) => {
    const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
    let calls = 0;
    const attempted = Promise.withResolvers<void>();
    const ui = createCallMode({
      root: dom.window.document,
      requestTimeoutMs: 10,
      fetchImpl: async () => {
        if (++calls === 1)
          return { ok: true, json: async () => ({ state: "recording", mode: "other_call", session: "demo-session" }) };
        attempted.resolve();
        return new Promise<never>(() => {});
      },
      setInterval: () => 1,
      clearInterval: () => {},
      postCallClient: {},
      client: () => ({}),
    });
    try {
      await ui.checkEligibility();
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const pending = ui[action]();
      await attempted.promise;
      t.mock.timers.tick(10);
      await pending;
      const notice = required(dom.window.document.querySelector<HTMLElement>("#callModePermission"));
      assert.equal(notice.hidden, false);
      assert.match(required(notice.textContent), /The recorder didn't answer\. Try again\./);
      assert.equal(required(dom.window.document.querySelector<HTMLButtonElement>("#callModeStop")).disabled, false);
    } finally {
      ui.dispose();
      dom.window.close();
    }
  });

test("F12 an uncertain Outlook draft is checked against the report without creating it twice", async () => {
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const report = {
    draft_proposals: [
      { draft_id: "demo-draft", candidate_id: "demo-candidate", content_hash: "demo-hash", status: "confirmed" },
    ],
  };
  let creates = 0,
    reads = 0;
  const postCallClient = {
    syncStatus: async () => ({}),
    createOutlookDraft: async () => {
      creates++;
      throw Object.assign(new Error("Timed out. Outcome unknown."), { outcomeUnknown: true });
    },
    getStatus: async () => {
      reads++;
      return {
        status: "review_ready",
        report: { draft_proposals: report.draft_proposals.map((d) => ({ ...d, status: "created" })) },
      };
    },
  };
  const ui = createCallMode({
    root: dom.window.document,
    postCallClient,
    client: () => ({}),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  try {
    ui.state.postCall = { ...ui.state.postCall, session: "demo-session", status: "review_ready", report };
    ui.state.eligibility = "available";
    ui.render();
    await ui.handleClick(dom.window.document.querySelector("[data-create-outlook-draft]"));
    assert.match(
      required(required(dom.window.document.querySelector("[data-create-outlook-draft]")).textContent),
      /Check draft outcome/,
    );
    await ui.handleClick(dom.window.document.querySelector("[data-create-outlook-draft]"));
    assert.equal(creates, 1);
    assert.ok(reads > 0);
    assert.match(
      required(required(dom.window.document.querySelector("[data-create-outlook-draft]")).textContent),
      /Created in Outlook/,
    );
  } finally {
    ui.dispose();
    dom.window.close();
  }
});

test("F12 a timed-out report stops waiting and provides report recovery", async () => {
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const ui = createCallMode({
    root: dom.window.document,
    postCallClient: createPostCallClient({ timeoutMs: 10, fetchImpl: () => new Promise<never>(() => {}) }),
    client: () => ({}),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  try {
    ui.state.eligibility = "available";
    ui.state.postCall = { ...ui.state.postCall, session: "demo-session", status: "waiting_for_transcript" };
    await ui.refreshPostCall();
    assert.equal(ui.state.postCall.status, "failed");
    assert.match(
      required(required(dom.window.document.querySelector("#postCallStatus")).textContent),
      /The recorder didn't answer\. Try again\./,
    );
    assert.ok(dom.window.document.querySelector("[data-refresh-post-call]"));
  } finally {
    ui.dispose();
    dom.window.close();
  }
});

test("F12 malformed post-call report is unavailable rather than waiting for transcription", async () => {
  const client = createPostCallClient({ fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  await assert.rejects(client.getStatus("demo-session"), /unavailable|invalid/i);
});

async function recoveryController({ fetchImpl, getStatus, ...deps }: RecoveryOptions) {
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const pending = new Map<number, { fn: () => void; at: number }>();
  let next = 0,
    time = Date.now();
  const ui = createCallMode({
    root: dom.window.document,
    requestTimeoutMs: 10,
    fetchImpl,
    postCallClient: { getStatus },
    client: () => ({}),
    ...deps,
    now: () => time,
    setTimeout: (fn, ms) => {
      pending.set(++next, { fn, at: time + ms });
      return next;
    },
    clearTimeout: (id) => pending.delete(id),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  return {
    ui,
    dom,
    pending,
    async tick() {
      const [id, job] = required([...pending].sort((a, b) => a[1].at - b[1].at)[0]);
      time = job.at;
      pending.delete(id);
      job.fn();
      await new Promise(setImmediate);
    },
    dispose() {
      ui.dispose();
      dom.window.close();
    },
  };
}

test("a lost Stop reply resumes report polling after state reconciliation without another Stop", async () => {
  const requests: (string | undefined)[] = [];
  let reads = 0;
  const h = await recoveryController({
    fetchImpl: async (url) => {
      requests.push(url.split("/").at(-1));
      if (url.endsWith("/stop")) return new Promise<never>(() => {});
      return {
        ok: true,
        json: async () => ({
          state: requests.length === 1 ? "recording" : "transcribing",
          mode: "weekly_deal_call",
          session: "demo-session",
        }),
      };
    },
    getStatus: async () => ({ status: ++reads === 1 ? "waiting_for_transcript" : "review_ready", report: null }),
  });
  try {
    await h.ui.checkEligibility();
    h.ui.state.postCall = {
      ...h.ui.state.postCall,
      session: "demo-session",
      status: "context_ready",
      weekly: true,
      contextReady: true,
    };
    await h.ui.stop();
    assert.equal(h.ui.state.recorderUncertain, true);
    await h.ui.stop();
    await new Promise(setImmediate);
    assert.deepEqual(requests, ["state", "stop", "state"]);
    assert.equal(h.ui.state.recorderUncertain, false);
    assert.ok(h.ui.state.pollTimer);
    assert.equal(reads, 1);
    await h.tick();
    assert.equal(h.ui.state.postCall.status, "review_ready");
    assert.equal(h.ui.state.pollTimer, null);
    assert.equal(h.pending.size, 0);
  } finally {
    h.dispose();
  }
});

for (const lostReply of [false, true])
  test(`a ${lostReply ? "reconciled" : "confirmed"} Stop recovers the report after weekly context fails`, async () => {
    const requests: (string | undefined)[] = [];
    let reads = 0;
    const h = await recoveryController({
      fetchImpl: async (url) => {
        const action = url.split("/").at(-1);
        requests.push(action);
        if (action === "stop" && lostReply) return new Promise<never>(() => {});
        return {
          ok: true,
          json: async () => ({
            state: action === "start" ? "recording" : requests.includes("stop") ? "transcribing" : "idle",
            mode: "weekly_deal_call",
            session: "demo-session",
          }),
        };
      },
      getStatus: async () => ({ status: ++reads === 1 ? "waiting_for_transcript" : "review_ready", report: null }),
      client: () => ({
        getCallContext: async () => {
          throw Object.assign(new Error("Synthetic context unavailable"), { status: 503 });
        },
      }),
      agendaDeals: () => [{ id: "demo-deal" }],
    });
    try {
      await h.ui.checkEligibility();
      required(h.dom.window.document.querySelector<HTMLInputElement>("#callModeConsent")).checked = true;
      assert.equal(await h.ui.start("weekly_deal_call"), true);
      assert.match(
        required(required(h.dom.window.document.querySelector("#postCallStatus")).textContent),
        /Synthetic context unavailable/,
      );
      assert.ok(h.dom.window.document.querySelector("[data-retry-call-context]"));
      await h.ui.stop();
      if (lostReply) {
        assert.equal(h.ui.state.recorderUncertain, true);
        await h.ui.stop();
      }
      await new Promise(setImmediate);
      assert.equal(reads, 1, "Stop must read the report even when context failed");
      assert.ok(h.ui.state.pollTimer);
      await h.tick();
      assert.equal(h.ui.state.postCall.status, "review_ready");
      assert.equal(h.ui.state.pollTimer, null);
      assert.equal(h.pending.size, 0);
      assert.equal(requests.filter((action) => action === "stop").length, 1);
    } finally {
      h.dispose();
    }
  });

test("a successful nonterminal report retry resumes polling until ready", async () => {
  let reads = 0;
  const h = await recoveryController({
    getStatus: async () => {
      reads++;
      if (reads === 1) throw Error("Synthetic report failure");
      return { status: ["failed", "waiting_for_transcript", "extracting", "review_ready"][reads - 1], report: null };
    },
  });
  try {
    h.ui.state.eligibility = "available";
    h.ui.startPolling("demo-session", { weekly: true });
    await new Promise(setImmediate);
    assert.equal(h.ui.state.pollTimer, null);
    await h.ui.handleClick(h.dom.window.document.querySelector("[data-refresh-post-call]"));
    await new Promise(setImmediate);
    assert.equal(h.ui.state.postCall.status, "waiting_for_transcript");
    assert.ok(h.ui.state.pollTimer);
    await h.tick();
    assert.equal(h.ui.state.postCall.status, "extracting");
    await h.tick();
    assert.equal(h.ui.state.postCall.status, "review_ready");
    assert.equal(reads, 4);
    assert.equal(h.ui.state.pollTimer, null);
    assert.equal(h.pending.size, 0);
  } finally {
    h.dispose();
  }
});

for (const state of ["recording", "transcribing"])
  test(`reopening a new other-call ${state} session clears the completed weekly call context`, async () => {
    const publications: unknown[] = [];
    let reads = 0,
      contextReads = 0;
    let snapshot: { state: string; mode?: string; session?: string } = { state: "idle" };
    const h = await recoveryController({
      fetchImpl: async (url) => {
        if (url.endsWith("/start"))
          snapshot = { state: "recording", mode: "weekly_deal_call", session: "weekly-session" };
        if (url.endsWith("/stop")) snapshot = { ...snapshot, state: "transcribing" };
        return { ok: true, json: async () => snapshot };
      },
      postCallClient: {
        publishCallContext: async (context: unknown) => {
          publications.push(context);
        },
        getStatus: async () => {
          reads++;
          return { status: "review_ready", report: { report: { summary: "Synthetic weekly summary" } } };
        },
      },
      client: () => ({
        getCallContext: async () => {
          contextReads++;
          return { deals: [{ id: "demo-deal", name: "Demo deal", operating_state: "active", participants: [] }] };
        },
      }),
      agendaDeals: () => [{ id: "demo-deal" }],
      scope: () => ({ workspace_kind: "team" }),
    });
    try {
      await h.ui.checkEligibility();
      required(h.dom.window.document.querySelector<HTMLInputElement>("#callModeConsent")).checked = true;
      assert.equal(await h.ui.start("weekly_deal_call"), true);
      await h.ui.stop();
      await new Promise(setImmediate);
      assert.equal(h.ui.state.postCall.status, "review_ready");
      assert.equal(publications.length, 1);
      assert.equal(reads, 1);
      snapshot = { state, mode: "other_call", session: "other-session" };
      await h.ui.open();
      await new Promise(setImmediate);
      assert.equal(publications.length, 1, "An unrelated call must not receive weekly context");
      assert.equal(contextReads, 1);
      assert.equal(reads, 1, "An unrelated call must not inherit weekly report polling");
      assert.equal(h.ui.state.postCall.session, "other-session");
      assert.equal(h.ui.state.postCall.weekly, false);
      assert.equal(h.ui.state.postCall.contextReady, false);
      assert.equal(h.ui.state.postCall.contextAttempted, false);
      assert.equal(h.ui.state.postCall.report, null);
      assert.equal(h.ui.state.pollTimer, null);
      assert.equal(h.pending.size, 0);
      assert.doesNotMatch(
        required(required(h.dom.window.document.querySelector("#postCallReport")).textContent),
        /Synthetic weekly summary/,
      );
    } finally {
      h.dispose();
    }
  });
