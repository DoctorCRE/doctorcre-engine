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

test("a saved board paints again only for the partner who saw it", () => {
  const store = memoryStore();
  saveBoardSnapshot(store, board);
  assert.deepEqual(readBoardSnapshot(store, "joe"), board);
  assert.equal(readBoardSnapshot(store, "dell"), null);
  assert.equal(store.text, "", "another partner's board is erased, not kept");
});

test("a board that cannot be read back is erased instead of painted", () => {
  for (const saved of ["not json", JSON.stringify({ actor: "joe", deals: "none" }), JSON.stringify(["joe"]), "null"]) {
    const store = memoryStore(saved);
    assert.equal(readBoardSnapshot(store, "joe"), null, saved);
    assert.equal(store.text, "", saved);
  }
  assert.equal(readBoardSnapshot(memoryStore(), "joe"), null);
});

test("only a whole board is saved, and a full store drops the old copy", () => {
  const store = memoryStore(JSON.stringify(board));
  saveBoardSnapshot(store, { actor: "joe" });
  assert.equal(store.text, "");
  saveBoardSnapshot(store, board);
  assert.deepEqual(store.writes.at(-1), { text: JSON.stringify(board), evictOnFailure: true });
});

type Gate = ReturnType<typeof createBoardSnapshotGate>;
const saved = JSON.stringify(board);

// Each case opens a board read, lets the named events happen around it, then lands it.
function landRead(
  events: (gate: Gate, store: ReturnType<typeof memoryStore>, open: () => void) => void,
  preloaded = false,
) {
  const gate = createBoardSnapshotGate();
  const store = memoryStore();
  const opened: ReturnType<Gate["beginRead"]>[] = [];
  events(gate, store, () => opened.push(gate.beginRead({ preloaded, store })));
  const [keep] = opened;
  assert.ok(keep, "the read opened");
  keep(store, board);
  return store.text;
}

test("a board read that lands before a write is saved, and the write retires it", () => {
  const gate = createBoardSnapshotGate();
  const store = memoryStore();
  gate.beginRead({ store })(store, board);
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
  const gate = createBoardSnapshotGate();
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
  const gate = createBoardSnapshotGate();
  const store = memoryStore();
  const older = gate.beginRead({ store });
  const newer = gate.beginRead({ store });
  newer(store, board);
  older(store, { actor: "joe", deals: [] });
  assert.equal(store.text, saved);
});
