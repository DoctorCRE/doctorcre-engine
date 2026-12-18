import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type ResumeDocument = {
  visibilityState: DocumentVisibilityState;
  addEventListener(name: string, listener: () => void): void;
};
type ReadOnResumeModule = {
  mountReadOnResume(options: { document: ResumeDocument; refresh(): Promise<void> }): { dispose(): void };
};
function isReadOnResumeModule(value: unknown): value is ReadOnResumeModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountReadOnResume" in value &&
    typeof value.mountReadOnResume === "function"
  );
}
const readOnResume: unknown = await import(import.meta.resolve("../src/ui/js/read-on-resume.ts"));
if (!isReadOnResumeModule(readOnResume))
  throw new Error("Missing expected exports from ../src/ui/js/read-on-resume.ts");
const { mountReadOnResume } = readOnResume;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function events(initial: DocumentVisibilityState = "visible") {
  const listeners = new Map<string, () => void>();
  const doc: ResumeDocument = {
    visibilityState: initial,
    addEventListener(name, fn) {
      listeners.set(`doc:${name}`, fn);
    },
  };
  return {
    doc,
    visibility(state: DocumentVisibilityState) {
      doc.visibilityState = state;
      required(listeners.get("doc:visibilitychange"))();
    },
  };
}

test("a hidden Notifications page reads the feed once when it becomes visible", async () => {
  const browser = events();
  let reads = 0;
  mountReadOnResume({
    document: browser.doc,
    refresh: async () => {
      reads++;
    },
  });
  browser.visibility("hidden");
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1, "a repeated visible event cannot issue a second read");
});

test("failed reads report only an error name and can be retried on resume", async (t) => {
  const browser = events();
  const warn = t.mock.method(console, "warn", () => {});
  let reads = 0;
  mountReadOnResume({
    document: browser.doc,
    refresh: async () => {
      reads++;
      if (reads === 1) throw new TypeError("synthetic feed failure");
      if (reads === 2) throw new DOMException("synthetic cancellation", "AbortError");
    },
  });
  browser.visibility("hidden");
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  browser.visibility("hidden");
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  browser.visibility("hidden");
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 3);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Refresh on return failed", { name: "TypeError" }]],
  );
});

test("a second return while a read is in flight queues one fresh read", async () => {
  const browser = events();
  let complete: (() => void) | undefined;
  let reads = 0;
  mountReadOnResume({
    document: browser.doc,
    refresh: async () => {
      reads++;
      if (reads === 1)
        await new Promise<void>((resolve) => {
          complete = resolve;
        });
    },
  });
  browser.visibility("hidden");
  browser.visibility("visible");
  await new Promise((resolve) => setImmediate(resolve));
  browser.visibility("hidden");
  browser.visibility("visible");
  assert.equal(reads, 1);
  required(complete)();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
});

test("Settings binds resume to its existing preference read", async () => {
  const source = await readFile(new URL("../src/ui/js/notifications.ts", import.meta.url), "utf8");
  assert.match(source, /mountAutoRefresh\(\{[\s\S]*?refresh:\s*takePreference/);
  assert.doesNotMatch(source, /setInterval\(/);
});
