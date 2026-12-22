import assert from "node:assert/strict";
import test from "node:test";
import { createBoardSnapshotGate, readBoardSnapshot, saveBoardSnapshot } from "../src/ui/deals-snapshot.ts";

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

const board = {
  actor: "joe",
  deals: [{ id: "example-deal", name: "Example Dental Relocation" }],
  next_deal_saves: true,
};
const viewer = { actor: "joe", release: "example-release" };
const now = () => 1_800_000_000_000;
const twelveHours = 12 * 60 * 60 * 1000;
const savedBoard = { ...board, ...viewer, saved_at: now() };
const saved = JSON.stringify(savedBoard);

test("a saved board paints for its partner and release through exactly twelve hours", () => {
  const store = memoryStore();
  saveBoardSnapshot(store, viewer, board, now);
  assert.deepEqual(readBoardSnapshot(store, viewer, now), savedBoard);
  assert.deepEqual(
    readBoardSnapshot(store, viewer, () => now() + twelveHours),
    savedBoard,
  );
  for (const otherViewer of [
    { ...viewer, actor: "dell" },
    { ...viewer, release: "other-release" },
  ]) {
    const other = memoryStore(store.text);
    assert.equal(readBoardSnapshot(other, otherViewer, now), null);
    assert.equal(other.text, "");
  }
});

test("a board with an expired, future, or invalid save time is erased", () => {
  for (const [reason, text] of [
    ["expired", JSON.stringify({ ...board, ...viewer, saved_at: now() - twelveHours - 1 })],
    ["future", JSON.stringify({ ...board, ...viewer, saved_at: now() + 1 })],
    ["missing", JSON.stringify({ ...board, ...viewer })],
    ["non-numeric", JSON.stringify({ ...board, ...viewer, saved_at: String(now()) })],
    ["non-finite", saved.replace(String(now()), "1e309")],
  ] as const) {
    const store = memoryStore(text);
    assert.equal(readBoardSnapshot(store, viewer, now), null, reason);
    assert.equal(store.text, "", reason);
  }
});

test("a board that cannot be read back is erased instead of painted", () => {
  for (const text of [
    "not json",
    JSON.stringify({ ...viewer, saved_at: now(), deals: "none" }),
    JSON.stringify(["joe"]),
    "null",
  ]) {
    const store = memoryStore(text);
    assert.equal(readBoardSnapshot(store, viewer, now), null, text);
    assert.equal(store.text, "", text);
  }
  const empty = memoryStore();
  assert.equal(readBoardSnapshot(empty, viewer, now), null);
  assert.deepEqual(empty.writes, []);
});

test("only a whole board for the viewer is saved, with eviction on a failed write", () => {
  for (const unreadable of [{ actor: "joe" }, { ...board, actor: "dell" }]) {
    const store = memoryStore(saved);
    saveBoardSnapshot(store, viewer, unreadable, now);
    assert.equal(store.text, "");
  }
  const store = memoryStore();
  saveBoardSnapshot(store, viewer, board, now);
  assert.deepEqual(store.writes.at(-1), { text: saved, evictOnFailure: true });
});

type Gate = ReturnType<typeof createBoardSnapshotGate>;

// Each case opens a board read, lets the named events happen around it, then lands it.
function landRead(
  events: (gate: Gate, store: ReturnType<typeof memoryStore>, open: () => void) => void,
  preloaded = false,
) {
  const gate = createBoardSnapshotGate(now);
  const store = memoryStore();
  const opened: ReturnType<Gate["beginRead"]>[] = [];
  events(gate, store, () => opened.push(gate.beginRead({ preloaded, store })));
  const [keep] = opened;
  assert.ok(keep, "the read opened");
  keep(store, viewer, board);
  return store.text;
}

test("a board read that lands before a write is saved, and the write retires it", () => {
  const gate = createBoardSnapshotGate(now);
  const store = memoryStore();
  gate.beginRead({ store })(store, viewer, board);
  assert.equal(store.text, saved);
  gate.writeStarted(store);
  assert.equal(store.text, "");
});

test("a board read that overlaps any part of a write is not saved", () => {
  const cases: [string, (gate: Gate, store: ReturnType<typeof memoryStore>, open: () => void) => void][] = [
    [
      "opens before the write and lands during it",
      (gate, store, open) => {
        open();
        gate.writeStarted(store);
      },
    ],
    [
      "opens before the write and lands after it",
      (gate, store, open) => {
        open();
        gate.writeStarted(store);
        gate.writeFinished();
      },
    ],
    [
      "opens during the write and lands after it",
      (gate, store, open) => {
        gate.writeStarted(store);
        open();
        gate.writeFinished();
      },
    ],
    [
      "opens and lands during the write",
      (gate, store, open) => {
        gate.writeStarted(store);
        open();
      },
    ],
  ];
  for (const [name, events] of cases) assert.equal(landRead(events), "", name);
});

test("a board read that opens after a write finished is saved", () => {
  assert.equal(
    landRead((gate, store, open) => {
      gate.writeStarted(store);
      gate.writeFinished();
      open();
    }),
    saved,
  );
});

test("a board read that overlaps a live notice is not saved, and the notice retires the saved board", () => {
  assert.equal(
    landRead((gate, store, open) => {
      open();
      gate.invalidate(store);
    }),
    "",
  );
  const gate = createBoardSnapshotGate(now);
  const store = memoryStore(saved);
  gate.invalidate(store);
  assert.equal(store.text, "");
});

test("opening a board read retires the saved board until it lands", () => {
  const gate = createBoardSnapshotGate();
  const store = memoryStore(saved);
  gate.beginRead({ store });
  assert.equal(store.text, "");
});

test("the page's first read predates every notice and write, so either one before it lands keeps it unsaved", () => {
  assert.equal(
    landRead((_gate, _store, open) => open(), true),
    saved,
  );
  assert.equal(
    landRead((gate, store, open) => {
      gate.invalidate(store);
      open();
    }, true),
    "",
  );
  assert.equal(
    landRead((gate, store, open) => {
      gate.writeStarted(store);
      gate.writeFinished();
      open();
    }, true),
    "",
  );
  assert.equal(
    landRead((gate, store, open) => {
      open();
      gate.writeStarted(store);
    }, true),
    "",
  );
});

test("an older read landing after a newer one neither overwrites nor erases the newer board", () => {
  const gate = createBoardSnapshotGate(now);
  const store = memoryStore();
  const older = gate.beginRead({ store });
  const newer = gate.beginRead({ store });
  newer(store, viewer, board);
  older(store, viewer, { actor: "joe", deals: [] });
  assert.equal(store.text, saved);
});
