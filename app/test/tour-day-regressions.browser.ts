import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import { JSDOM } from "jsdom";
import { detail, tourId } from "./fixtures/tour-day.synthetic.ts";
import { required } from "./test-values.ts";

type Note = {
  id: string;
  scope: string;
  tour_id: string;
  status: string;
  property_id: string;
  audio?: Blob;
  storage_error?: boolean;
};
type Binding = { scope: string; userRef: string; tourId: string };
type Api = { session(): Promise<unknown>; tour?(): Promise<unknown>; capabilities?: { voiceNotes: boolean } };
type HarnessOptions = {
  api?: Api;
  store?: ReturnType<typeof storage>;
  binding?: Binding;
  prepareOffline?: () => Promise<void>;
};
type Route = (typeof detail.routes)[0];
type Current = Omit<typeof detail, "routes"> & {
  routes: [
    Omit<Route, "id" | "stops"> & {
      id?: string;
      stops: (Omit<Route["stops"][0], "property_id"> & { property_id?: string })[];
    },
  ];
};

const {
  mountTourDay,
}: {
  mountTourDay(options: {
    document: Document;
    window: JSDOM["window"];
    api: Api;
    store: ReturnType<typeof storage>;
    prepareOffline: () => Promise<void>;
    mapFactory: () => object;
  }): { ready: Promise<void>; refresh(): Promise<void>; dispose(): void };
} = await import(import.meta.resolve("../src/ui/tours/day.ts"));
const { createDayClient }: { createDayClient(options: { fetchImpl: () => Promise<Response> }): Api } = await import(
  import.meta.resolve("../src/ui/tours/day-client.ts")
);
const {
  offlineTourSession,
}: {
  offlineTourSession(window: JSDOM["window"]): {
    save(binding: Binding): void;
    revoke(): Promise<void>;
    read(id: string): unknown;
  };
} = await import(import.meta.resolve("../src/ui/js/offline-tour-session.ts"));
const drafts: { noteState(note: Note): string; createNoteSync?: unknown; matchesNote?: unknown } = await import(
  import.meta.resolve("../src/ui/tours/day-store.ts")
);

const html = await readFile(new URL("../tours/day.html", import.meta.url), "utf8");
const tick = () => new Promise((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 8; i++) await tick();
}
function storage() {
  const notes = new Map<string, Note>(),
    tours = new Map<string, { tour: typeof detail; updated_at: string }>();
  return {
    notes,
    async put(note: Note) {
      notes.set(note.id, structuredClone(note));
    },
    async patch(scope: string, id: string, changes: Partial<Note>) {
      const n = notes.get(id);
      if (!n || n.scope !== scope) return null;
      const next = structuredClone({ ...n, ...changes });
      notes.set(id, next);
      return next;
    },
    async list(scope: string, id: string) {
      return structuredClone([...notes.values()].filter((n) => n.scope === scope && n.tour_id === id));
    },
    async putTour(scope: string, tour: typeof detail) {
      tours.set(scope, structuredClone({ tour, updated_at: new Date().toISOString() }));
    },
    async getTour(scope: string) {
      return structuredClone(tours.get(scope));
    },
  };
}
// Implements only the Web Locks exclusive/ifAvailable semantics used by capture.
function locks() {
  const held = new Set<string>();
  return {
    async request(name: string, _options: unknown, fn: (lock: { name: string } | null) => unknown) {
      if (held.has(name)) return fn(null);
      held.add(name);
      try {
        return await fn({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}
function media(window: JSDOM["window"]) {
  const instances: Recorder[] = [];
  window.Blob = Blob;
  Object.assign(window.navigator, { locks: locks() });
  Object.assign(window.navigator, {
    mediaDevices: {
      async getUserMedia() {
        return { getTracks: () => [{ stop() {} }] };
      },
    },
  });
  class Recorder {
    mimeType: string;
    state: string;
    declare ondataavailable: (event: { data: Blob }) => void;
    declare onstop: () => void;
    static isTypeSupported() {
      return true;
    }
    constructor() {
      instances.push(this);
      this.mimeType = "audio/webm";
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
    }
    chunk() {
      this.ondataavailable({ data: new Blob(["synthetic original audio"], { type: "audio/webm" }) });
    }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      queueMicrotask(() => this.onstop());
    }
  }
  Object.assign(window, { MediaRecorder: Recorder });
  window.URL.createObjectURL = () => "blob:synthetic";
  window.URL.revokeObjectURL = () => {};
  return instances;
}
async function harness(t: TestContext, options: HarnessOptions = {}) {
  const dom = new JSDOM(html, { url: `https://synthetic.test/tours/day.html?tour=${tourId}`, pretendToBeVisual: true });
  const { window } = dom,
    doc = window.document;
  const dialog = required(doc.querySelector("dialog"));
  dialog.showModal = function () {
    this.open = true;
  };
  dialog.close = function () {
    this.open = false;
  };
  const recordings = media(window),
    store = options.store || storage(),
    current: Current = structuredClone(detail);
  let scope = "account-A";
  if (options.binding) offlineTourSession(window).save(options.binding);
  const api = options.api || {
    capabilities: { voiceNotes: false },
    session: async () => ({ scope, user_ref: scope }),
    tour: async () => structuredClone(current),
  };
  const view = mountTourDay({
    document: doc,
    window,
    api,
    store,
    prepareOffline: options.prepareOffline || (async () => {}),
    mapFactory: () => ({ dispatch() {}, update() {}, navigationLinks: () => [], destroy() {} }),
  });
  t.after(() => {
    view.dispose();
    window.close();
  });
  await view.ready;
  await settle();
  return {
    window,
    doc,
    store,
    view,
    current,
    recordings,
    setScope(s: string) {
      scope = s;
    },
    async start() {
      await required(doc.querySelector<HTMLElement & { onclick: () => Promise<void> }>("#day-record")).onclick();
    },
    async finish() {
      await required(doc.querySelector<HTMLElement & { onclick: () => Promise<void> }>("#day-record")).onclick();
      await settle();
    },
  };
}

test("R1: delayed failed finalization never reveals previous account recovery audio", async (t) => {
  const store = storage(),
    patch = store.patch;
  let rejectFinal: ((reason: Error) => void) | undefined;
  store.patch = async (scope, id, change) => {
    if (change.audio) throw new Error("quota");
    if (scope === "account-A" && change.status && change.status !== "empty")
      return new Promise((_, reject) => {
        rejectFinal = reject;
      });
    return patch(scope, id, change);
  };
  const h = await harness(t, { store });
  await h.start();
  required(h.recordings[0]).chunk();
  await settle();
  assert.ok(rejectFinal);
  h.setScope("account-B");
  await h.view.refresh();
  await h.view.refresh();
  assert.equal(h.doc.querySelectorAll<HTMLElement>(".note-card").length, 0);
  rejectFinal(new Error("quota"));
  await settle();
  assert.equal(h.doc.querySelectorAll<HTMLElement>(".note-card").length, 0);
  assert.doesNotMatch(required(h.doc.querySelector("#day-status")).textContent, /Audio not saved/);
});

test("R5: failed durable audio is recorded as failed, while volatile audio remains recoverable", async (t) => {
  const store = storage(),
    patch = store.patch;
  store.patch = async (scope, id, change) => {
    if (change.audio) throw new Error("quota");
    return patch(scope, id, change);
  };
  const h = await harness(t, { store });
  await h.start();
  required(h.recordings[0]).chunk();
  await settle();
  const [note] = await store.list("account-A", tourId);
  assert.equal(required(note).storage_error, true);
  assert.equal(required(note).status, "failed");
  assert.equal(required(note).audio, undefined);
  assert.doesNotMatch(drafts.noteState(required(note)), /Saved on phone/);
  required(h.doc.querySelector<HTMLElement>(".note-card")).click();
  assert.ok(h.doc.querySelector("audio"));
  assert.ok(h.doc.querySelector("[download]"));
  await h.view.refresh();
  assert.match(required(h.doc.querySelector(".note-card")).textContent, /Audio not saved/);
  h.view.dispose();
  const reloaded = await harness(t, { store });
  assert.match(required(reloaded.doc.querySelector(".note-card")).textContent, /Audio not saved/);
  required(reloaded.doc.querySelector<HTMLElement>(".note-card")).click();
  assert.equal(reloaded.doc.querySelector("audio"), null);
});

test("R7: finish remains enabled after accepted active stops disappear", async (t) => {
  const h = await harness(t);
  await h.start();
  required(h.recordings[0]).chunk();
  h.current.routes[0].stops = [];
  await h.view.refresh();
  assert.equal(required(h.doc.querySelector<HTMLButtonElement>("#day-record")).disabled, false);
  assert.match(
    required(required(h.doc.querySelector<HTMLButtonElement>("#day-record")).getAttribute("aria-label")),
    /waterfront/,
  );
  await h.finish();
  const [note] = await h.store.list("account-A", tourId);
  assert.equal(required(note).property_id, detail.routes[0].stops[0].property_id);
  assert.equal(required(note).status, "local");
});

test("R8: missing or ambiguous immutable capture identities fail closed", async (t) => {
  const h = await harness(t);
  for (const mutate of [
    (d: Current) => {
      delete d.routes[0].id;
    },
    (d: Current) => {
      delete required(d.routes[0].stops[0]).property_id;
    },
    (d: Current) => {
      required(d.routes[0].stops[0]).property_id = "bad";
    },
    (d: Current) => {
      d.routes.push(structuredClone(d.routes[0]));
    },
  ]) {
    Object.assign(h.current, structuredClone(detail));
    mutate(h.current);
    await h.view.refresh();
    assert.equal(required(h.doc.querySelector<HTMLButtonElement>("#day-record")).disabled, true);
    await required(h.doc.querySelector<HTMLElement & { onclick: () => Promise<void> }>("#day-record")).onclick();
    assert.equal(h.recordings.length, 0);
  }
});

test("R9: popup close and changed/unchanged polling preserve property and note focus", async (t) => {
  const h = await harness(t);
  required(h.doc.querySelector<HTMLElement>(".day-stop")).focus();
  required(h.doc.querySelector<HTMLElement>(".day-stop")).click();
  required(h.doc.querySelector<HTMLElement>("#day-dialog-close")).click();
  assert.equal(required(h.doc.activeElement).getAttribute("data-stop-id"), detail.routes[0].stops[0].id);
  required(h.doc.querySelector<HTMLElement>(".property-open")).focus();
  await h.view.refresh();
  assert.equal(required(h.doc.activeElement).className, "property-open");
  required(h.current.routes[0].stops[0]).access_notes = "Synthetic updated access";
  await h.view.refresh();
  assert.equal(required(h.doc.activeElement).className, "property-open");
  await h.start();
  required(h.recordings[0]).chunk();
  await h.finish();
  required(h.doc.querySelector<HTMLElement>(".note-card")).focus();
  await h.view.refresh();
  assert.equal(required(h.doc.activeElement).className, "note-card");
  required(h.doc.querySelector<HTMLElement>(".note-card")).click();
  required(h.doc.querySelector<HTMLElement>("summary")).focus();
  required(h.current.routes[0].stops[0]).access_notes = "Synthetic second update";
  await h.view.refresh();
  assert.equal(required(h.doc.activeElement).tagName, "SUMMARY");
  required(h.doc.querySelector<HTMLElement>("#day-dialog-close")).click();
  assert.equal(required(h.doc.activeElement).className, "note-card");
});

test("R11: failed itinerary cache remains visible through reads and recording", async (t) => {
  const store = storage();
  store.putTour = async () => {
    throw new Error("quota");
  };
  const h = await harness(t, { store });
  assert.match(required(h.doc.querySelector("#day-status")).textContent, /Offline itinerary unavailable/);
  await h.start();
  required(h.recordings[0]).chunk();
  await h.finish();
  await h.view.refresh();
  assert.match(required(h.doc.querySelector("#day-status")).textContent, /Offline itinerary unavailable/);
});

test("R11: shell install failure is visible until both cache paths recover", async (t) => {
  let failed = true;
  const h = await harness(t, {
    prepareOffline: async () => {
      if (failed) throw new Error("shell install failed");
    },
  });
  assert.match(required(h.doc.querySelector("#day-status")).textContent, /Offline app unavailable/);
  await h.view.refresh();
  assert.match(required(h.doc.querySelector("#day-status")).textContent, /Offline app unavailable/);
  failed = false;
  await h.view.refresh();
  await settle();
  assert.equal(required(h.doc.querySelector("#day-status")).textContent, "Voice notes stay on this phone");
});

test("R12: local capture has no dormant producer sync implementation or caller", async () => {
  assert.equal(drafts.createNoteSync, undefined);
  assert.equal(drafts.matchesNote, undefined);
  const source = await readFile(new URL("../src/ui/tours/day.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /createNoteSync|\.sync\(/);
});

test("R6: without a readable tour the page resolves its freshness and shows one authored panel", async (t) => {
  for (const [url, api, updated, copy] of [
    [
      "https://synthetic.test/tours/day.html",
      {
        session: async () => {
          throw new Error("not called");
        },
        tour: async () => {
          throw new Error("not called");
        },
      },
      "No tour chosen",
      /Choose a tour/,
    ],
    [
      `https://synthetic.test/tours/day.html?tour=${tourId}`,
      {
        session: async () => ({ scope: "account-A", user_ref: "account-A" }),
        tour: async () => {
          throw new Error("unavailable");
        },
      },
      "Not loaded",
      /could not be read/,
    ],
  ] as const) {
    const dom = new JSDOM(html, { url, pretendToBeVisual: true });
    const doc = dom.window.document;
    const dialog = required(doc.querySelector("dialog"));
    dialog.showModal = function () {
      this.open = true;
    };
    dialog.close = function () {
      this.open = false;
    };
    const view = mountTourDay({
      document: doc,
      window: dom.window,
      api: { capabilities: { voiceNotes: false }, ...api },
      store: storage(),
      prepareOffline: async () => {},
      mapFactory: () => ({ dispatch() {}, update() {}, navigationLinks: () => [], destroy() {} }),
    });
    t.after(() => {
      view.dispose();
      dom.window.close();
    });
    await view.ready;
    await settle();
    assert.equal(required(doc.querySelector("#day-status")).textContent, "Tour unavailable");
    assert.equal(required(doc.querySelector("#day-updated")).textContent, updated);
    assert.equal(required(doc.querySelector<HTMLElement>("#tour-day")).dataset.state, "unavailable");
    assert.match(required(doc.querySelector("#day-empty-copy")).textContent, copy);
    assert.equal(required(doc.querySelector<HTMLButtonElement>("#day-record")).disabled, true);
  }
});

test("a failed offline Tour cache read reports only its error name and keeps the unavailable state", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const store = storage();
  store.getTour = async () => {
    throw new TypeError("Synthetic cached Tour details");
  };
  const h = await harness(t, {
    store,
    api: {
      capabilities: { voiceNotes: false },
      session: async () => ({ scope: "account-A", user_ref: "account-A" }),
      tour: async () => {
        throw new Error("Synthetic outage");
      },
    },
  });
  assert.equal(required(h.doc.querySelector<HTMLElement>("#tour-day")).dataset.state, "unavailable");
  assert.equal(required(h.doc.querySelector<HTMLButtonElement>("#day-record")).disabled, true);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Could not read the saved Tour", { name: "TypeError" }]],
  );
});

test("draft Tour day uses a readable name and links directly to route recovery", async (t) => {
  const h = await harness(t);
  h.current.name = `Synthetic ${tourId} draft tour`;
  h.current.routes[0].accepted = false;
  await h.view.refresh();
  assert.equal(required(h.doc.querySelector("#day-title")).textContent, "Synthetic draft tour");
  const recovery = h.doc.querySelector("#day-map a");
  assert.equal(recovery?.textContent, "Review route in Itinerary");
  assert.equal(required(recovery).getAttribute("href"), `/tours/route-editor.html?tour=${tourId}`);
  assert.equal(required(h.doc.querySelector<HTMLButtonElement>("#day-record")).disabled, true);
  h.current.routes[0].accepted = true;
  await h.view.refresh();
  assert.equal(h.doc.querySelector("#day-map a"), null);
  assert.equal(h.doc.querySelectorAll<HTMLElement>(".day-stop").length, 2);
});

test("saved same-tab tour restores after a transport failure while the browser reports online", async (t) => {
  const store = storage();
  await store.putTour("account-A", detail);
  const h = await harness(t, {
    store,
    binding: { scope: "account-A", userRef: "account-A", tourId },
    api: {
      session: async () => {
        throw new TypeError("Failed to fetch");
      },
    },
  });
  assert.equal(h.window.navigator.onLine, true);
  assert.equal(h.doc.querySelectorAll<HTMLElement>(".day-stop").length, 2);
  assert.match(required(h.doc.querySelector("#day-status")).textContent, /Offline/);
  assert.match(required(h.doc.querySelector("#day-updated")).textContent, /Saved/);
});

test("offline readiness waits for both durable itinerary and installed shell", async (t) => {
  const { promise: shell, resolve: finishShell } = required(Promise.withResolvers<void>());
  const h = await harness(t, { prepareOffline: () => shell });
  assert.equal(h.doc.querySelector("#day-offline")?.textContent, "Preparing offline");
  finishShell();
  await settle();
  assert.equal(required(h.doc.querySelector("#day-offline")).textContent, "Available offline");
  h.store.putTour = async () => {
    throw new Error("quota");
  };
  await h.view.refresh();
  assert.equal(required(h.doc.querySelector("#day-offline")).textContent, "Offline itinerary unavailable");
});

test("saved same-tab itinerary survives a temporary session service failure", async (t) => {
  const store = storage();
  await store.putTour("account-A", detail);
  const h = await harness(t, {
    store,
    binding: { scope: "account-A", userRef: "account-A", tourId },
    api: createDayClient({ fetchImpl: async () => new Response("Unavailable", { status: 503 }) }),
  });
  assert.equal(h.doc.querySelectorAll<HTMLElement>(".day-stop").length, 2);
});

test("saved tour waits at most three seconds for session transport and never restores after refusal or revocation", async (t) => {
  const store = storage();
  await store.putTour("account-A", detail);
  for (const failure of ["timeout", 401, 403, "invalid"] as const) {
    const api =
      failure === "timeout"
        ? { session: () => new Promise(() => {}) }
        : createDayClient({
            fetchImpl: async () => Response.json({}, { status: failure === "invalid" ? 200 : failure }),
          });
    const h = await harness(t, { store, binding: { scope: "account-A", userRef: "account-A", tourId }, api });
    assert.equal(h.doc.querySelectorAll<HTMLElement>(".day-stop").length, failure === "timeout" ? 2 : 0);
    if (failure === "timeout") {
      await offlineTourSession(h.window).revoke();
      assert.equal(h.doc.querySelectorAll<HTMLElement>(".day-stop").length, 0);
    }
    assert.equal(offlineTourSession(h.window).read(tourId), null);
  }
});
