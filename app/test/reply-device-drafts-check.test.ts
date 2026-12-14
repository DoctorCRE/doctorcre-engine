import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { uiBundle } from "../scripts/ui-bundle.mjs";

const bundle = await uiBundle(
  (path) => readFile(new URL("../" + path, import.meta.url), "utf8"),
  "src/ui/reply-device-drafts.ts",
);

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type DraftsModule = Pick<typeof import("../src/ui/reply-device-drafts.ts"), "createReplyDeviceDrafts">;
function isDraftsModule(value: unknown): value is DraftsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createReplyDeviceDrafts" in value &&
    typeof value.createReplyDeviceDrafts === "function"
  );
}
const draftsModule: unknown = await import(`data:text/javascript;base64,${bundle.toString("base64")}`);
if (!isDraftsModule(draftsModule)) throw new Error("Missing createReplyDeviceDrafts");
const { createReplyDeviceDrafts } = draftsModule;

const row = {
  id: "proposal-1",
  version: 3,
  reply_draft: { subject: "Original", body: "Original body", to: ["a@example.test"], cc: ["b@example.test"] },
};
const edited = { baseVersion: 3, subject: "  half", body: "", to: ["a@example.test"], cc: ["b@example.test"] };
function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}
test("partial text survives reopening only for its partner and proposal", () => {
  const storage = memory();
  assert.equal(createReplyDeviceDrafts(storage, "joe").save(row.id, edited), true);
  assert.deepEqual(createReplyDeviceDrafts(storage, "joe").restore(row), { ...edited, conflict: false });
  assert.equal(createReplyDeviceDrafts(storage, "dell").restore(row), null);
  assert.equal(createReplyDeviceDrafts(storage, "").restore(row), null);
  assert.equal(createReplyDeviceDrafts(storage, "joe").restore({ ...row, id: "other" }), null);
});
test("version and recipient changes preserve text and require explicit review", () => {
  const drafts = createReplyDeviceDrafts(memory(), "joe");
  drafts.save(row.id, edited);
  for (const changed of [
    { ...row, version: 4 },
    { ...row, reply_draft: { ...row.reply_draft, to: ["other@example.test"] } },
  ]) {
    assert.deepEqual(drafts.restore(changed), { ...edited, conflict: true });
  }
  drafts.remove(row.id);
  assert.equal(drafts.restore(row), null);
});
test("corrupt or unavailable storage never claims device persistence", () => {
  const broken = {
    getItem() {
      throw Error("denied");
    },
    setItem() {
      throw Error("quota");
    },
    removeItem() {
      throw Error("denied");
    },
  };
  assert.equal(createReplyDeviceDrafts(broken, "joe").restore(row), null);
  assert.equal(createReplyDeviceDrafts(broken, "joe").save(row.id, edited), false);
  const storage = memory();
  storage.setItem("doctorcre:reply-device:v1:joe:proposal-1", "{bad");
  assert.equal(createReplyDeviceDrafts(storage, "joe").restore(row), null);
});
test("late save confirmation cannot erase newer typing from another tab", () => {
  const storage = memory(),
    drafts = createReplyDeviceDrafts(storage, "joe");
  drafts.save(row.id, edited);
  createReplyDeviceDrafts(storage, "joe").save(row.id, { ...edited, body: "Newer typing" });
  drafts.remove(row.id, edited);
  assert.equal(required(drafts.restore(row)).body, "Newer typing");
  drafts.remove(row.id, { ...edited, body: "Newer typing" });
  assert.equal(drafts.restore(row), null);
});

for (const change of [
  { to: ["new@example.test"] },
  { cc: ["new@example.test"] },
  { to: ["a@example.test", "b@example.test"] },
  { cc: [] },
  { baseVersion: 4 },
  { subject: "new subject" },
  { body: "new body" },
])
  test(`late receipt preserves changed ${Object.keys(change)[0]} ${JSON.stringify(change)}`, () => {
    const drafts = createReplyDeviceDrafts(memory(), "joe");
    drafts.save(row.id, edited);
    const newer = { ...edited, ...change };
    drafts.save(row.id, newer);
    drafts.remove(row.id, edited);
    assert.deepEqual(drafts.restore(row), {
      ...newer,
      conflict:
        newer.baseVersion !== row.version ||
        JSON.stringify(newer.to) !== JSON.stringify(row.reply_draft.to) ||
        JSON.stringify(newer.cc) !== JSON.stringify(row.reply_draft.cc),
    });
    drafts.remove(row.id, newer);
    drafts.remove(row.id, newer);
    assert.equal(drafts.restore(row), null);
  });
test("recipient order is part of the snapshot identity", () => {
  const fields: ("to" | "cc")[] = ["to", "cc"];
  for (const field of fields) {
    const drafts = createReplyDeviceDrafts(memory(), "joe");
    const snapshot = { ...edited, [field]: ["a@example.test", "b@example.test"] };
    const newer = { ...snapshot, [field]: [...snapshot[field]].reverse() };
    drafts.save(row.id, newer);
    drafts.remove(row.id, snapshot);
    assert.deepEqual(required(drafts.restore(row))[field], newer[field]);
  }
});
test("missing storage and explicit discard are repeat safe", () => {
  const drafts = createReplyDeviceDrafts(null, "joe");
  assert.equal(drafts.save(row.id, edited), false);
  drafts.remove(row.id, edited);
  drafts.remove(row.id);
  assert.equal(drafts.restore(row), null);
  const stored = createReplyDeviceDrafts(memory(), "joe");
  stored.save(row.id, edited);
  stored.remove(row.id);
  stored.remove(row.id);
  assert.equal(stored.restore(row), null);
});
