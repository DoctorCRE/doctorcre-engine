import assert from "node:assert/strict";
import test from "node:test";
import { deviceTextDraft, docQuestionDraft } from "../src/ui/device-text.ts";

function fakeLocalStorage() {
  const items = new Map<string, string>();
  const fake = {
    items,
    rejectWrites: false,
    getItem: (key: string) => items.get(key) ?? null,
    setItem(key: string, value: string) {
      if (fake.rejectWrites) throw new DOMException("full", "QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  return fake;
}

test("a second kind of draft is kept apart from the Doc question for the same partner and id", () => {
  const { items } = fakeLocalStorage();
  docQuestionDraft("joe", "chat-1").write("a question");
  deviceTextDraft("joe", "reply-edit", "chat-1").write("a reply");
  assert.equal(docQuestionDraft("joe", "chat-1").read(), "a question");
  assert.equal(deviceTextDraft("joe", "reply-edit", "chat-1").read(), "a reply");
  assert.ok(items.has(`doctorcre:doc-question:v1:${JSON.stringify(["joe", "chat-1"])}`));
});

test("a rejected write keeps the old text unless the draft asks to evict it", () => {
  const storage = fakeLocalStorage();
  const draft = deviceTextDraft("joe", "reply-edit", "x");
  draft.write("old");
  storage.rejectWrites = true;
  draft.write("new");
  assert.equal(draft.read(), "old");
  draft.write("new", { evictOnFailure: true });
  assert.equal(draft.read(), "");
});

test("draft storage failures preserve the editor and report only unexpected failures", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const warn = t.mock.method(console, "warn", () => {});
  const storage = fakeLocalStorage();
  const draft = deviceTextDraft("fixture-actor", "reply-edit", "fixture-draft");
  draft.write("previous fixture");
  storage.rejectWrites = true;
  assert.equal(draft.read(), "previous fixture");
  storage.removeItem = () => {
    throw new TypeError("fixture draft text");
  };
  draft.write("replacement fixture", { evictOnFailure: true });
  assert.equal(draft.read(), "previous fixture");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("fixture storage setting", "SecurityError");
    },
  });
  assert.equal(deviceTextDraft("fixture-actor", "reply-edit", "fixture-draft").read(), "");
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: args }) => args),
    [["Could not remove a device draft after a failed write.", { name: "TypeError" }]],
  );
});
