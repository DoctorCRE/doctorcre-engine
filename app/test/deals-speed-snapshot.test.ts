import assert from "node:assert/strict";
import test from "node:test";
import { readBoardSnapshot, saveBoardSnapshot } from "../src/ui/deals-snapshot.ts";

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
