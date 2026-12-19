import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createPageBudget } from "../src/ui/js/read-budget.ts";
import { toursAppImports } from "./tours-app-loader.ts";

type WorkerModule = {
  handleDoctorcreRequest: (request: Request, env: object) => Promise<Response>;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleDoctorcreRequest" in value &&
    typeof value.handleDoctorcreRequest === "function"
  );
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.ts"));
if (!isWorkerModule(workerModule)) throw new Error("Missing expected exports from ../src/worker.ts");
const { handleDoctorcreRequest } = workerModule;

type FieldWriteReconciliationModule = {
  cellKey: (id: string, field: string) => string;
};
function isFieldWriteReconciliationModule(value: unknown): value is FieldWriteReconciliationModule {
  return typeof value === "object" && value !== null && "cellKey" in value && typeof value.cellKey === "function";
}
const fieldWriteReconciliationModule: unknown = await import(
  import.meta.resolve("../src/ui/js/field-write-reconciliation.ts")
);
if (!isFieldWriteReconciliationModule(fieldWriteReconciliationModule))
  throw new Error("Missing expected exports from ../src/ui/js/field-write-reconciliation.ts");
const { cellKey } = fieldWriteReconciliationModule;

type PipelineModelModule = {
  completionPlan: (...args: never[]) => unknown;
  moveIntent: (deal: { id: string; name: string; phase: string }, destination: string) => unknown;
};
function isPipelineModelModule(value: unknown): value is PipelineModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "completionPlan" in value &&
    typeof value.completionPlan === "function" &&
    "moveIntent" in value &&
    typeof value.moveIntent === "function"
  );
}
const pipelineModelModule: unknown = await import(import.meta.resolve("../src/ui/js/pipeline-model.ts"));
if (!isPipelineModelModule(pipelineModelModule))
  throw new Error("Missing expected exports from ../src/ui/js/pipeline-model.ts");
const { completionPlan, moveIntent } = pipelineModelModule;

type RetainedCommandsModule = {
  createRetainedCommands: (...args: never[]) => unknown;
};
function isRetainedCommandsModule(value: unknown): value is RetainedCommandsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createRetainedCommands" in value &&
    typeof value.createRetainedCommands === "function"
  );
}
const retainedCommandsModule: unknown = await import(import.meta.resolve("../src/ui/js/retained-commands.ts"));
if (!isRetainedCommandsModule(retainedCommandsModule))
  throw new Error("Missing expected exports from ../src/ui/js/retained-commands.ts");
const { createRetainedCommands } = retainedCommandsModule;

type CommandFeedbackModule = {
  performCommand: (...args: never[]) => unknown;
  classifyCommandOutcome: (...args: never[]) => unknown;
  pendingCommand: (...args: never[]) => unknown;
};
function isCommandFeedbackModule(value: unknown): value is CommandFeedbackModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "performCommand" in value &&
    typeof value.performCommand === "function" &&
    "classifyCommandOutcome" in value &&
    typeof value.classifyCommandOutcome === "function" &&
    "pendingCommand" in value &&
    typeof value.pendingCommand === "function"
  );
}
const commandFeedbackModule: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedbackModule(commandFeedbackModule))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { performCommand, classifyCommandOutcome, pendingCommand } = commandFeedbackModule;

type ShellModule = {
  mountPrefs: () => unknown;
};
function isShellModule(value: unknown): value is ShellModule {
  return typeof value === "object" && value !== null && "mountPrefs" in value && typeof value.mountPrefs === "function";
}
const shellModule: unknown = await import(import.meta.resolve("../src/ui/js/shell.ts"));
if (!isShellModule(shellModule)) throw new Error("Missing expected exports from ../src/ui/js/shell.ts");
const { mountPrefs } = shellModule;

type SearchModelModule = {
  usesLegacyRelationScope: (...args: never[]) => unknown;
  validSearchRecords: (...args: never[]) => unknown;
};
function isSearchModelModule(value: unknown): value is SearchModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "usesLegacyRelationScope" in value &&
    typeof value.usesLegacyRelationScope === "function" &&
    "validSearchRecords" in value &&
    typeof value.validSearchRecords === "function"
  );
}
const searchModelModule: unknown = await import(import.meta.resolve("../src/ui/js/search-model.ts"));
if (!isSearchModelModule(searchModelModule))
  throw new Error("Missing expected exports from ../src/ui/js/search-model.ts");
const { usesLegacyRelationScope, validSearchRecords } = searchModelModule;

type LiveClientModule = {
  createLiveClient: (options: {
    selfActor?: string;
    fetchImpl(path: string, init: { body: string }): Promise<Response>;
  }) => {
    getDeal(
      id: string,
    ): Promise<{ deal: { next_step: string; market: string }; thread: { text: string; kind: string }[] }>;
    createDeal(args: object): Promise<unknown>;
  };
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

type DocContextModule = {
  observeDocRead: (...args: never[]) => unknown;
  selectDocRecord: (...args: never[]) => unknown;
  setDocFilters: (...args: never[]) => unknown;
};
function isDocContextModule(value: unknown): value is DocContextModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "observeDocRead" in value &&
    typeof value.observeDocRead === "function" &&
    "selectDocRecord" in value &&
    typeof value.selectDocRecord === "function" &&
    "setDocFilters" in value &&
    typeof value.setDocFilters === "function"
  );
}
const docContextModule: unknown = await import(import.meta.resolve("../src/ui/js/doc-context.ts"));
if (!isDocContextModule(docContextModule)) throw new Error("Missing expected exports from ../src/ui/js/doc-context.ts");
const { observeDocRead, selectDocRecord, setDocFilters } = docContextModule;

type CurrentReadModule = {
  createCurrentRead: () => unknown;
};
function isCurrentReadModule(value: unknown): value is CurrentReadModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createCurrentRead" in value &&
    typeof value.createCurrentRead === "function"
  );
}
const currentReadModule: unknown = await import(import.meta.resolve("../src/ui/js/current-read.ts"));
if (!isCurrentReadModule(currentReadModule))
  throw new Error("Missing expected exports from ../src/ui/js/current-read.ts");
const { createCurrentRead } = currentReadModule;

const source = (path: string) => {
  const text = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  return path.endsWith(".ts") ? stripTypeScriptTypes(text) : text;
};
const TOUR_APP = "src/ui/tours/app.ts";
const PIPELINE = "src/ui/js/pipeline.ts";
// Pipeline slices call its module-level guards, which sit outside every slice.
const pipelineGuards = (() => {
  const text = source(PIPELINE);
  const statement = (start: string, end: string) => {
    const at = text.indexOf(start);
    assert.ok(at >= 0, start);
    return text.slice(at, text.indexOf(end, at) + end.length);
  };
  return [
    statement("function requireClient(", "\n}\n"),
    statement("function requireBoardSync(", "\n}\n"),
    statement("function requireOperation(", "\n}\n"),
    statement("const field = ", ";\n"),
  ].join("");
})();
const tourImports = await toursAppImports();
const noop = () => {};
function deferred<T = unknown>() {
  return Promise.withResolvers<T>();
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
// Execute the real page handlers against isolated transports and DOMs. No
// production module is rewritten or reimplemented by the harness.
type HandlerGlobals = {
  [name: string]: unknown;
  fetch?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
};
type CallStatus = { session: string; status?: string; weekly?: boolean; report?: null };
type RequestArgs = Record<string, unknown>;
type PostCallReport = { automatic?: { finished_at?: string } };
type StubElement = {
  value: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  listeners: Record<string, unknown>;
  addEventListener(type: string, listener: unknown): void;
  setAttribute(): void;
  replaceChildren(): void;
};
type DockOptions = { onDispatch(key: string): Promise<unknown> };

function handlers(
  path: string,
  start: string,
  end: string,
  globals: HandlerGlobals = {},
  expose: string[] = [],
): object {
  const text = source(path);
  const offset = text.indexOf(start);
  assert.ok(offset >= 0, start);
  const finish = end ? text.indexOf(end, offset + start.length) : text.length;
  assert.ok(finish > offset, end);
  const context = vm.createContext({
    createPageBudget,
    sessionFetch: (...args: Parameters<typeof fetch>) => required(globals.fetch)(...args),
    observeDocRead,
    selectDocRecord,
    setDocFilters,
    pageDocContext: null,
    createRetainedCommands,
    classifyCommandOutcome,
    appWrite: (_key: string, args: RequestArgs, send: (args: RequestArgs) => unknown) =>
      send({ ...args, idempotency_key: "key" }),
    console,
    Date,
    Map,
    Set,
    Promise,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    ...globals,
  });
  if (path === "src/ui/js/call-mode.ts") {
    context.engineSaves = false;
    context.engineSignIn = () => false;
  }
  if (path === PIPELINE) vm.runInContext(pipelineGuards, context);
  if (path === TOUR_APP) {
    vm.runInContext(tourImports, context);
    Object.assign(context, { readOnly: false }, globals);
  }
  vm.runInContext(
    `${text.slice(offset, finish).replace(/export /g, "")}\nObject.assign(globalThis, {${expose.join(",")}});`,
    context,
  );
  return context;
}
const rpc = (payload: unknown) =>
  new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }));
const elements = () => {
  const rows = new Map<string, StubElement>();
  return (key: string) => {
    if (!rows.has(key))
      rows.set(key, {
        value: "",
        textContent: "",
        hidden: false,
        disabled: false,
        listeners: {},
        addEventListener(type, listener) {
          this.listeners[type] = listener;
        },
        setAttribute: noop,
        replaceChildren: noop,
      });
    return required(rows.get(key));
  };
};

for (const terminal of ["review_ready", "failed"])
  test(`PR111 #1: overlapping slow status reads apply ${terminal}`, async () => {
    const reply = deferred();
    let reads = 0,
      stops = 0;
    const state = { postCall: { session: "A", status: "waiting_for_transcript" } };
    const h = handlers(
      "src/ui/js/call-mode.ts",
      "  async function refreshPostCall(",
      "  function startPolling(",
      {
        state,
        deps: {
          postCallClient: {
            getStatus: () => {
              reads++;
              return reply.promise;
            },
          },
        },
        stopPolling: () => stops++,
        renderPostCall: noop,
        publishOrRecord: async () => {},
        toast: noop,
        reportCandidateIds: () => [],
        now: () => 0,
        APPLY_WAIT_MS: 180000,
        automaticSettled: (report: PostCallReport | undefined) => !report || Boolean(report.automatic?.finished_at),
      },
      ["refreshPostCall"],
    );
    const first = callHandler(h, "refreshPostCall"),
      second = callHandler(h, "refreshPostCall");
    reply.resolve({ status: terminal });
    await Promise.all([first, second]);
    assert.equal(state.postCall.status, terminal);
    assert.equal(reads, 1);
    assert.equal(stops, 1);
  });

for (const fails of [false, true])
  test(`PR111 #2: late context ${fails ? "failure" : "success"} leaves the newer call alone`, async () => {
    const read = deferred();
    const state: { postCall: CallStatus; pollTimer: string } = {
      postCall: { session: "A", weekly: true },
      pollTimer: "B-timer",
    };
    let stops = 0,
      publishes = 0;
    const h = handlers(
      "src/ui/js/call-mode.ts",
      "  async function publishWeeklyCallContext(",
      "  // ----------------------------------------------------------- report poll",
      {
        state,
        readCallContextIndex: () => read.promise,
        deps: {
          client: () => ({}),
          agendaDeals: () => [],
          scope: () => ({}),
          postCallClient: {
            publishCallContext: async () => {
              publishes++;
            },
          },
        },
        now: () => 0,
        renderPostCall: noop,
        stopPolling: () => stops++,
      },
      ["publishOrRecord"],
    );
    const pending = callHandler(h, "publishOrRecord", "A");
    state.postCall = { session: "B", status: "waiting_for_transcript" };
    if (fails) read.reject(new Error("old failure"));
    else read.resolve([]);
    await pending;
    assert.equal(state.postCall.session, "B");
    assert.equal(state.postCall.status, "waiting_for_transcript");
    assert.equal(stops, 0);
    assert.equal(publishes, 0);
  });

test("Dot 4: blocked storage does not abort preference mounting", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const doc = globalThis.document;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("blocked", "SecurityError");
    },
  });
  Object.assign(globalThis, {
    document: { documentElement: { setAttribute: noop }, querySelectorAll: () => [], getElementById: () => null },
  });
  try {
    assert.doesNotThrow(() => mountPrefs());
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
    globalThis.document = doc;
  }
});

test("Dot 6: deal dates use calendar-day offsets", () => {
  class Clock extends Date {
    constructor(value = "2026-09-30T08:00:00") {
      super(value);
    }
  }
  const h = handlers(
    "src/ui/js/app.ts",
    "function daysFromNow(",
    "function relative(",
    { Date: Clock, today: () => new Clock("2026-09-30T00:00:00") },
    ["dateLabel", "daysFromNow"],
  );
  assert.equal(callHandler(h, "dateLabel", "2026-09-29"), "Sep 29 · 1d overdue");
  assert.equal(callHandler(h, "dateLabel", "2026-09-30"), "Today");
  assert.equal(callHandler(h, "dateLabel", "2026-10-01"), "Tomorrow");
});

test("Dot 7: double Reviewed advances only one agenda item", async () => {
  const pending = deferred<{ ok: boolean }>();
  const calls: RequestArgs[] = [];
  const review = {
    deals: [{ id: "A" }, { id: "B" }, { id: "C" }],
    index: 0,
    reviewed: 0,
    skipped: 0,
    sessionId: "review",
  };
  const h = handlers(
    "src/ui/js/app.ts",
    "async function advanceAgenda(",
    "async function finishAgenda(",
    {
      state: { review },
      runScreenAction: async (
        _key: string,
        args: RequestArgs,
        _method: string,
        _label: string,
        accepted: (reply: { ok: boolean }) => unknown,
      ) => {
        calls.push(args);
        return accepted(await pending.promise);
      },
      uuidv4: () => "key",
      renderAgenda: noop,
    },
    ["advanceAgenda"],
  );
  const first = callHandler(h, "advanceAgenda", "reviewed"),
    second = callHandler(h, "advanceAgenda", "reviewed");
  pending.resolve({ ok: true });
  await Promise.all([first, second]);
  assert.equal(calls.length, 1);
  assert.equal(review.index, 1);
  assert.equal(review.reviewed, 1);
});

test("Dot 23: historical next-step notes cannot replace the current action", async () => {
  const client = createLiveClient({
    fetchImpl: async () =>
      rpc({
        deal_id: "demo",
        next_step: "Call banker",
        next_action: "Call banker",
        thread: [{ kind: "next_step", text: "Call lawyer" }],
        events: [],
      }),
  });
  const page = await client.getDeal("demo");
  assert.equal(page.deal.next_step, "Call banker");
  assert.equal(page.thread[0]?.text, "Call lawyer");
  assert.equal(page.thread[0]?.kind, "archived_step");
});

test("Dot 24: producer city is displayed as the deal market", async () => {
  const client = createLiveClient({
    fetchImpl: async () => rpc({ deal_id: "demo", city: "Demo City", thread: [], events: [] }),
  });
  assert.equal((await client.getDeal("demo")).deal.market, "Demo City");
});

test("Dot 21: closing outcome uses the producer base_version", async () => {
  const writes: ReturnType<typeof rpcParams>[] = [];
  const client = createLiveClient({
    fetchImpl: async (_path, init) => {
      const req = rpcParams(init.body);
      if (req.name === "get-deal-room") return rpc({ deal_id: "demo", base_version: 7, thread: [], events: [] });
      writes.push(req);
      return rpc({ ok: true });
    },
  });
  const h = handlers(
    PIPELINE,
    "async function runOutcomeWrite(",
    "/** One follow-up",
    {
      state: { client, boardSync: { requestRefresh: noop } },
      dock: { record: noop },
      operations: new Map(),
      commandState: {},
      performCommand,
      uuidv4: () => "00000000-0000-4000-8000-000000000001",
    },
    ["runOutcomeWrite"],
  );
  await callHandler(
    h,
    "runOutcomeWrite",
    "close",
    { verb: "update-deal", summary: "Close", args: { deal: "demo", outcome: "won", closed_on: "2026-09-30" } },
    { deal: "demo", name: "Demo" },
  );
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).arguments.base_version, 7);
  assert.equal(required(writes[0]).arguments.outcome, "won");
});

test("Dot 22: creating a deal assigns its lead with a fresh version", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (_path, init) => {
      const req = rpcParams(init.body);
      calls.push(req);
      if (req.name === "new-deal") return rpc({ deal_id: "demo" });
      if (req.name === "get-deal-room") return rpc({ deal_id: "demo", base_version: 2, thread: [], events: [] });
      if (req.name === "set-lead")
        assert.equal(req.arguments.base_version, 2, "set-lead requires the fresh base_version");
      return rpc({ ok: true });
    },
  });
  await client.createDeal({
    client: "C-demo",
    name: "Demo deal",
    idempotency_key: "00000000-0000-4000-8000-000000000001",
  });
  assert.equal(required(calls.at(-1)).name, "set-lead");
});

test("PR111 #4: deal recovery retains creation receipt and exact lead request", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  let failRead = true,
    failLead = true,
    version = 2;
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (_path, init) => {
      const req = rpcParams(init.body);
      calls.push(req);
      if (req.name === "new-deal") return rpc({ deal_id: "demo" });
      if (req.name === "get-deal-room") {
        if (failRead) {
          failRead = false;
          throw new Error("read lost");
        }
        return rpc({ base_version: version });
      }
      if (failLead) {
        failLead = false;
        throw new Error("lead committed, receipt lost");
      }
      return rpc({ ok: true });
    },
  });
  const args = { client: "C-demo", name: "Demo", idempotency_key: "key-one" };
  await assert.rejects(client.createDeal(args));
  await assert.rejects(client.createDeal(args));
  version = 9;
  await client.createDeal(args);
  assert.equal(calls.filter((c) => c.name === "new-deal").length, 1);
  const lead = calls.filter((c) => c.name === "set-lead");
  assert.equal(lead.length, 2);
  assert.deepEqual(required(lead[0]).arguments, required(lead[1]).arguments);
  assert.equal(required(lead[1]).arguments.base_version, 2);
});

test("PR111 #4: malformed creation receipt replays creation with the same key", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  let creates = 0;
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (_path, init) => {
      const req = rpcParams(init.body);
      calls.push(req);
      return rpc(
        req.name === "new-deal"
          ? ++creates === 1
            ? {}
            : { deal_id: "demo" }
          : req.name === "get-deal-room"
            ? { base_version: 2 }
            : { ok: true },
      );
    },
  });
  const args = { client: "C-demo", name: "Demo", idempotency_key: "same-key" };
  await assert.rejects(client.createDeal(args));
  await client.createDeal(args);
  assert.equal(creates, 2);
  assert.equal(required(calls[0]).arguments.idempotency_key, required(calls[1]).arguments.idempotency_key);
});

function tourHarness() {
  const $ = elements();
  const replies = new Map<string | null, Promise<unknown>>();
  const state = { tour: { id: "A" }, feedbackSeq: 0, hydrationSeq: 0, cheatDirty: false };
  const h = handlers(
    TOUR_APP,
    "  async function readTourDetail(",
    "  function moveStop(",
    {
      state,
      $,
      dealContext: null,
      embedded: false,
      notify: noop,
      id: () => false,
      sheetPending: null,
      sheetConflict: null,
      sheetBusy: false,
      tourAction: null,
      restoredTourId: "",
      navigationBusy: false,
      composer: null,
      createPending: null,
      tourLoadSeq: 0,
      status: noop,
      renderComposer: noop,
      renderCreate: noop,
      validateDetail: noop,
      routeSnapshot: () => "snapshot",
      initComposer: noop,
      renderTour: noop,
      renderSelection: noop,
      loadSelectionCart: async () => {},
      loadProjectionPreview: async () => {},
      loadFeedback: async () => {},
      request: (path: string) => replies.get(new URL(path, "https://example.test").searchParams.get("tour_id")),
    },
    ["loadTour"],
  );
  return { h, state, $, replies };
}
test("Dot 1: current main serializes Tour navigation instead of applying out-of-order loads", async () => {
  const { h, state, replies } = tourHarness();
  const a = deferred(),
    b = deferred();
  replies.set("A", a.promise);
  replies.set("B", b.promise);
  const first = callHandler(h, "loadTour", "A"),
    second = callHandler(h, "loadTour", "B");
  b.resolve({ id: "B", stops: [] });
  a.resolve({ id: "A", stops: [] });
  await Promise.all([first, second]);
  assert.equal(field(h, "tourLoadSeq"), 1, "PR109 blocks a second navigation while loading");
  assert.equal(state.tour.id, "A");
});
test("Dot 3: sheet save allows typing while sending and locks only an unknown outcome, then replays its retained key", async () => {
  const $ = elements();
  $("#cheat-content").value = "First edit";
  const saved = deferred();
  const state = {
    tour: { id: "A", cheat_sheet: { revision_number: 1, content: { notes: "Saved notes" } } },
    cheatDirty: true,
    cheatDraftRevision: 1,
  };
  const requests: RequestArgs[] = [];
  let keys = 0;
  // Keep the real recovery renderer, revision parser and receipt validator in
  // the same context as saveSheet so its retained state is observed directly.
  const h = handlers(TOUR_APP, "  function canRegenerateSheet(", "  const routeEndpoints", {
    state,
    $,
    sheetPending: null,
    sheetConflict: null,
    sheetBusy: false,
    sheetGenerated: "",
    sheetRegenerating: false,
    sheetMessage: "",
    sessionBinding: "synthetic-scope",
    text: (value: string | null, fallback = "") => value || fallback,
    cheatSheetText: (value: { notes?: string } | null) => value?.notes || "",
    id: (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value),
    uuid: () => `key-${++keys}`,
    request: async () => structuredClone(state.tour),
    persistOtherWrites: noop,
    status: noop,
    loadTour: async () => {},
    post: async (_path: string, body: RequestArgs) => {
      requests.push(structuredClone(body));
      return requests.length === 1
        ? saved.promise
        : { cheat_sheet_revision_id: "00000000-0000-4000-8000-000000000001" };
    },
  });
  const tourSource = source(TOUR_APP);
  vm.runInContext(
    tourSource.slice(tourSource.indexOf("  let sheetAutosaveTimer"), tourSource.indexOf("  const otherWritesKey")),
    h,
  );
  vm.runInContext(
    `${tourSource.slice(
      tourSource.indexOf("  async function saveSheet("),
      tourSource.indexOf("  async function action("),
    )}\nglobalThis.saveSheet=saveSheet;`,
    h,
  );
  const pending = callHandler(h, "saveSheet");
  await tick();
  assert.equal($("#cheat-content").disabled, false);
  assert.equal($("#save-sheet").disabled, true);
  saved.reject(new Error("Committed save; reply lost"));
  await pending;
  assert.equal($("#cheat-content").value, "First edit");
  assert.equal($("#cheat-content").disabled, true);
  assert.equal(state.cheatDirty, true);
  assert.match($("#sheet-state").textContent, /unknown/i);
  await callHandler(h, "saveSheet");
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(required(requests[0]).expected_revision_number, 1);
  assert.equal(keys, 1);
  assert.equal(field(h, "sheetPending"), null);
  assert.equal($("#cheat-content").disabled, false);
});

test("Dot 11: a blocked second rename cannot replace the retained recovery intent", async () => {
  const calls: RequestArgs[] = [];
  const operations = new Map<string, { args: RequestArgs; summary: string; send: typeof send }>();
  const h = handlers(
    "src/ui/js/conversations.ts",
    "async function dispatch(",
    "function rename",
    {
      performCommand,
      commandState: {},
      uuidv4: () => "00000000-0000-4000-8000-000000000001",
      operations,
      dock: { record: noop },
      announce: noop,
      load: async () => {},
      createOperationKey: () => "create",
      open: noop,
      sendAllowed: () => true,
      FEATURE_DISABLED: "feature_disabled",
      suggestionGate: null,
    },
    ["dispatch"],
  );
  const send = async (args: RequestArgs) => {
    calls.push(args);
    if (calls.length === 1) throw new Error("lost response");
    return { ok: true };
  };
  await callHandler(h, "dispatch", "rename:A", { name: "First" }, "Rename", send);
  await callHandler(h, "dispatch", "rename:A", { name: "Second" }, "Rename", send);
  const saved = required(operations.get("rename:A"));
  await callHandler(h, "dispatch", "rename:A", saved.args, saved.summary, saved.send);
  assert.equal(calls.length, 2);
  assert.equal(required(calls[1]).name, "First");
  assert.equal(required(calls[0]).idempotency_key, required(calls[1]).idempotency_key);
});

function searchHarness() {
  const view: { query: string; kinds: string[]; payload?: { label: string } | null; status?: string } = {
    query: "Alpha",
    kinds: [],
  };
  const replies = new Map<string, Promise<unknown>>();
  const globals = {
    view,
    idleTimer: null,
    clearTimeout,
    client: { find: (args: { q: string }) => replies.get(args.q) },
    queryIsSendable: (q: string) => q.trim().length > 0,
    render: noop,
    pushAddress: noop,
    searchReads: createCurrentRead(),
    usesLegacyRelationScope,
    validSearchRecords,
    validSearchPayload: () => true,
    buildFindArguments: (q: string) => ({ q }),
    classifySearchFailure: () => "unknown",
    parseSearchAddress: (query: string) => ({
      query: new URLSearchParams(query).get("q") || "",
      kinds: [],
      present: true,
    }),
    location: { search: "?q=Alpha" },
    history: { pushState: noop, replaceState: noop },
    searchAddress: () => "",
  };
  const h = handlers(
    "src/ui/js/search.ts",
    "async function read(",
    "/* ------------------------------------------------------------------ the wiring",
    globals,
    ["read", "restoreFromAddress"],
  );
  return { h, view, replies };
}
test("Dot 12: Back restores results for the restored query", async () => {
  const { h, view, replies } = searchHarness();
  replies.set("Alpha", Promise.resolve({ label: "Alpha results" }));
  replies.set("Beta", Promise.resolve({ label: "Beta results" }));
  await callHandler(h, "read");
  view.query = "Beta";
  await callHandler(h, "read");
  callHandler(h, "restoreFromAddress");
  await tick();
  assert.equal(view.query, "Alpha");
  assert.equal(required(view.payload).label, "Alpha results");
});

test("Dot 13: clearing Search invalidates its pending query", async () => {
  const { h, view, replies } = searchHarness();
  const answer = deferred();
  replies.set("Alpha", answer.promise);
  const pending = callHandler(h, "read");
  view.query = "";
  await callHandler(h, "read");
  answer.resolve({ label: "Alpha results" });
  await pending;
  assert.equal(view.status, "idle");
  assert.equal(view.payload, null);
});

test("Dot 15: an old call status cannot replace the new session review pack", async () => {
  const old = deferred();
  const state: { postCall: CallStatus } = { postCall: { session: "A" } };
  let stops = 0;
  const h = handlers(
    "src/ui/js/call-mode.ts",
    "  async function refreshPostCall(",
    "  function startPolling(",
    {
      state,
      deps: { postCallClient: { getStatus: () => old.promise } },
      stopPolling: () => stops++,
      renderPostCall: noop,
      publishOrRecord: async () => {},
      toast: noop,
      reportCandidateIds: () => [],
      now: () => 0,
      APPLY_WAIT_MS: 180000,
      automaticSettled: (report: PostCallReport | undefined) => !report || Boolean(report.automatic?.finished_at),
    },
    ["refreshPostCall"],
  );
  const pending = callHandler(h, "refreshPostCall");
  state.postCall = { session: "B", status: "waiting", report: null };
  old.resolve({ status: "review_ready", report: { session: "A" } });
  await pending;
  assert.equal(state.postCall.session, "B");
  assert.equal(state.postCall.report, null);
  assert.equal(stops, 0);
});

test("Calendar uses the partner session before serving assets", async () => {
  const { FixtureHtmlRewriter } = await import("./fixtures/worker-html.ts");
  Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });
  const calls: string[] = [];
  const env = {
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    PARTNER_APP: {
      fetch: async (request: Request) => {
        calls.push(new URL(request.url).pathname);
        return new Response(null);
      },
    },
    ASSETS: { fetch: async (request: Request) => new Response(new URL(request.url).pathname) },
  };
  const response = await handleDoctorcreRequest(new Request("https://app.example.test/calendar"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "/calendar.html");
  assert.deepEqual(calls, ["/auth/session"]);
});

test("Dot 9: phase reconciliation resumes the originally requested follow-up writes", async () => {
  const operations = new Map(),
    followUps: { verb: string; args: { fields: { closed_on: string } } }[] = [];
  let phaseCalls = 0;
  const fieldWrites: Record<string, { request: { deal: string; field: string; value: string }; status: string }> = {};
  const state = { fieldWrites, deals: new Map([["demo", { name: "Demo" }]]), boardSync: { requestRefresh: noop } };
  const request = { deal: "demo", field: "phase", value: "Legal" };
  const h = handlers(
    PIPELINE,
    "async function runMove(",
    "async function runUndo(",
    {
      state,
      operations,
      completionPlan,
      cellKey,
      pendingCommand,
      moveSummary: () => "Demo to Legal",
      dock: { record: noop },
      renderBoard: noop,
      fieldWriteMessage: () => "",
      fieldLabel: () => "Phase",
      columnLabel: () => "Legal",
      showConflict: noop,
      showToast: noop,
      say: noop,
      announce: noop,
      confirmLocalWrite: noop,
      refreshPanel: noop,
      fieldPatch: (field: string, value: unknown) => ({ [field]: value }),
      sendFieldWrite: async () => ({ status: "ok", request }),
      uuidv4: () => "key",
      runOutcomeWrite: async (_key: string, step: (typeof followUps)[number]) => followUps.push(step),
      runFollowUp: async (_key: string, step: (typeof followUps)[number]) => followUps.push(step),
      sendPhaseWrite: async () => {
        phaseCalls++;
        if (phaseCalls === 1) {
          state.fieldWrites[cellKey("demo", "phase")] = { request, status: "unknown" };
          return { status: "unknown", request };
        }
        return { status: "ok", request };
      },
    },
    ["runMove", "retryFieldWrite"],
  );
  const intent = moveIntent({ id: "demo", name: "Demo", phase: "On Deck" }, "closed");
  await callHandler(h, "runMove", intent, { outcome: "won", closedOn: "2026-09-30" });
  assert.equal(followUps.length, 0);
  await callHandler(h, "retryFieldWrite", cellKey("demo", "phase"));
  assert.equal(followUps.length, 1);
  assert.equal(required(followUps[0]).verb, "update-deal");
  assert.equal(required(followUps[0]).args.fields.closed_on, "2026-09-30");
});

test("Closing outcome recovery after Dot 21 replays update-deal through the dock sender", async () => {
  const writes: RequestArgs[] = [];
  const state = {
    client: {
      updateDeal: async (args: RequestArgs) => {
        writes.push(args);
        if (writes.length === 1) throw new Error("lost response");
        return { ok: true };
      },
    },
  };
  const h = handlers(
    PIPELINE,
    "const FOLLOW_UP_SENDERS",
    "async function runMove(",
    {
      state,
      operations: new Map(),
      dock: { record: noop },
      commandState: {},
      performCommand,
      pendingCommand,
      uuidv4: () => "00000000-0000-4000-8000-000000000001",
    },
    ["runFollowUp"],
  );
  const step = { verb: "update-deal", summary: "Outcome", args: { deal: "demo", base_version: 7, outcome: "won" } };
  await callHandler(h, "runFollowUp", "outcome", step);
  await callHandler(h, "runFollowUp", "outcome", step);
  assert.equal(writes.length, 2);
  assert.equal(required(writes[0]).idempotency_key, required(writes[1]).idempotency_key);
});

test("PR111 #5: outcome read failure remains retryable from the receipt dock", async () => {
  const writes: RequestArgs[] = [],
    receipts: { retry?: boolean }[] = [],
    operations = new Map();
  let reads = 0;
  let dockOptions: DockOptions | undefined;
  const globals = {
    state: {
      client: {
        getDeal: async () => {
          if (++reads === 1) throw new Error("read failed");
          return { deal: { version: 7 } };
        },
        updateDeal: async (args: RequestArgs) => {
          writes.push(args);
          return { ok: true };
        },
      },
      boardSync: { requestRefresh: noop },
    },
    dock: { record: (_key: string, value: { retry?: boolean }) => receipts.push(value) },
    operations,
    commandState: {},
    performCommand,
    uuidv4: () => "00000000-0000-4000-8000-000000000001",
    $: () => ({}),
    createCommandDock: (options: DockOptions) => {
      dockOptions = options;
      return { mount: noop, record: globals.dock.record };
    },
  };
  const h = handlers(PIPELINE, "const FOLLOW_UP_SENDERS", "async function runMove(", globals, [
    "runOutcomeWrite",
    "runFollowUp",
  ]);
  const step = {
    verb: "update-deal",
    summary: "Outcome",
    args: { deal: "demo", outcome: "won", closed_on: "2026-09-30" },
  };
  await callHandler(h, "runOutcomeWrite", "close", step, { deal: "demo", name: "Demo" });
  assert.equal(required(receipts.at(-1)).retry, true);
  assert.ok(operations.has("close"));
  assert.equal(writes.length, 0);
  const mount = handlers(
    PIPELINE,
    "function mountDock()",
    "async function boot(",
    { ...globals, runOutcomeWrite: field(h, "runOutcomeWrite"), runFollowUp: field(h, "runFollowUp") },
    ["mountDock"],
  );
  callHandler(mount, "mountDock");
  await required(dockOptions).onDispatch("close");
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).base_version, 7);
  assert.equal(required(writes[0]).outcome, "won");
});

test("Dot 23 follow-through: a cleared canonical action stays cleared", async () => {
  const client = createLiveClient({
    fetchImpl: async () =>
      rpc({
        deal_id: "demo",
        next_step: null,
        next_action: null,
        thread: [{ kind: "next_step", text: "Historical action" }],
        events: [],
      }),
  });
  const page = await client.getDeal("demo");
  assert.equal(page.deal.next_step, "");
  assert.equal(page.thread[0]?.text, "Historical action");
});

test("deal creation honors Dell ownership and retries a lost note without recreating the deal or lead", async () => {
  const calls: ReturnType<typeof rpcParams>[] = [];
  let failNote = true;
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (_path, init) => {
      const req = rpcParams(init.body);
      calls.push(req);
      if (req.name === "new-deal") return rpc({ deal_id: "demo-created" });
      if (req.name === "get-deal-room") return rpc({ base_version: 3 });
      if (req.name === "add-deal-note" && failNote) {
        failNote = false;
        throw new Error("receipt lost");
      }
      return rpc({ ok: true });
    },
  });
  const args = {
    client: "C-demo",
    name: "Demo Review",
    owner: "dell",
    notes: "Demo opening note",
    idempotency_key: "demo-create-key",
  };
  await assert.rejects(client.createDeal(args));
  await client.createDeal(args);
  assert.equal(calls.filter((c) => c.name === "new-deal").length, 1);
  const lead = calls.filter((c) => c.name === "set-lead");
  assert.equal(lead.length, 1);
  assert.equal(required(lead[0]).arguments.new_lead, "dell");
  const notes = calls.filter((c) => c.name === "add-deal-note");
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0], notes[1]);
  assert.equal(required(notes[0]).arguments.text, "Demo opening note");
});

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

function callHandler(context: object, name: string, ...args: unknown[]): unknown {
  const handler = field(context, name);
  if (typeof handler !== "function") throw new Error(`Missing handler ${name}`);
  return Reflect.apply(handler, context, args);
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
