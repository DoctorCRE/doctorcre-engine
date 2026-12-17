import assert from "node:assert/strict";
import test from "node:test";
import {
  createHomeSnapshotGate,
  type HomeSnapshot,
  type RankedDesk,
  readHomeSnapshot,
  saveHomeSnapshot,
} from "./home-snapshot.ts";
import type { DashboardSnapshot } from "./inbox.tsx";

function memoryStore(initial = "") {
  const writes: { text: string; evictOnFailure: boolean | undefined }[] = [];
  let text = initial;
  return {
    writes,
    get text() {
      return text;
    },
    read: () => text,
    write(next: string, options?: { evictOnFailure?: boolean }) {
      writes.push({ text: next, evictOnFailure: options?.evictOnFailure });
      text = next;
    },
  };
}

const joe = { actor: "joe", release: "release-a" };
const dashboard = {
  grouped: true,
  engine_marks: true,
  items: [],
  quiet_follow_ups: [],
  warm_replies: [],
  meeting_preps: [],
  incomplete: [],
} satisfies DashboardSnapshot;
const desk: RankedDesk = { supported: true, older: [], ranked: [], ready: [], unavailable: [] };
const saved = (snapshot: Partial<HomeSnapshot>) => JSON.stringify({ ...joe, ...snapshot });

test("a saved Home paints again only for the partner and release that drew it", () => {
  const store = memoryStore();
  saveHomeSnapshot(store, joe, { dashboard });
  saveHomeSnapshot(store, joe, { desk });
  assert.deepEqual(readHomeSnapshot(store, joe), { dashboard, desk });
  assert.deepEqual(store.writes.at(-1), { text: saved({ dashboard, desk }), evictOnFailure: true });
  for (const viewer of [
    { ...joe, actor: "dell" },
    { ...joe, release: "release-b" },
  ]) {
    const other = memoryStore(store.text);
    assert.equal(readHomeSnapshot(other, viewer), null);
    assert.equal(other.text, "", "a Home drawn for someone else is erased, not kept");
  }
});

test("a Home that cannot be read back is erased instead of painted", () => {
  for (const text of [
    "not json",
    "null",
    JSON.stringify(["joe"]),
    saved({}),
    JSON.stringify({ ...joe, dashboard: { ...dashboard, items: "none" } }),
    JSON.stringify({ ...joe, dashboard, desk: { ...desk, ranked: null } }),
  ]) {
    const store = memoryStore(text);
    assert.equal(readHomeSnapshot(store, joe), null, text);
    assert.equal(store.text, "", text);
  }
  assert.equal(readHomeSnapshot(memoryStore(), joe), null);
});

test("a read missing a source replaces only its own part of the saved Home", () => {
  const store = memoryStore(saved({ dashboard, desk }));
  saveHomeSnapshot(store, joe, { desk: { ...desk, unavailable: ["Doc work"] } });
  assert.deepEqual(readHomeSnapshot(store, joe), { dashboard, desk: undefined });
  saveHomeSnapshot(store, joe, { desk: { ...desk, supported: false } });
  assert.deepEqual(readHomeSnapshot(store, joe), { dashboard, desk: undefined });
  saveHomeSnapshot(store, joe, { dashboard: { ...dashboard, incomplete: ["Meeting prep"] } });
  assert.equal(store.text, "", "nothing whole is left to paint");
});

type Gate = ReturnType<typeof createHomeSnapshotGate>;
type Store = ReturnType<typeof memoryStore>;

// Each case opens a Home read, lets the named events happen around it, then reports whether it may be saved.
function landRead(events: (gate: Gate, store: Store, open: () => void) => void) {
  const gate = createHomeSnapshotGate();
  const store = memoryStore(saved({ dashboard }));
  const opened: (() => boolean)[] = [];
  events(gate, store, () => opened.push(gate.beginRead()));
  const [clean] = opened;
  assert.ok(clean, "the read opened");
  return { clean: clean(), store: store.text };
}

test("a save or live notice erases the saved Home and retires every read that overlapped it", () => {
  const cases: [string, (gate: Gate, store: Store, open: () => void) => void][] = [
    [
      "opens before a save that is still running",
      (gate, store, open) => {
        open();
        gate.writeStarted(store);
      },
    ],
    [
      "opens before a save that finished",
      (gate, store, open) => {
        open();
        gate.writeStarted(store);
        gate.writeFinished();
      },
    ],
    [
      "opens during a save that finished",
      (gate, store, open) => {
        gate.writeStarted(store);
        open();
        gate.writeFinished();
      },
    ],
    [
      "opens and lands during a save",
      (gate, store, open) => {
        gate.writeStarted(store);
        open();
      },
    ],
    [
      "opens before a live notice",
      (gate, store, open) => {
        open();
        gate.invalidate(store);
      },
    ],
  ];
  for (const [name, events] of cases) assert.deepEqual(landRead(events), { clean: false, store: "" }, name);
});

test("a Home read that opens after a save finished or a notice landed may be saved", () => {
  assert.equal(landRead((_gate, _store, open) => open()).clean, true);
  assert.equal(
    landRead((gate, store, open) => {
      gate.writeStarted(store);
      gate.writeFinished();
      gate.invalidate(store);
      open();
    }).clean,
    true,
  );
});
