import assert from "node:assert/strict";
import test from "node:test";

type CurrentReadModule = {
  createCurrentRead: (options?: {
    clock: { setTimeout: (callback: () => void) => number; clearTimeout: () => void };
  }) => {
    run: <T>(
      read: (scope: {
        signal: AbortSignal;
        read: <Result>(value: Promise<Result>) => Promise<Result>;
      }) => T | Promise<T>,
      options: {
        signal?: AbortSignal;
        success: (value: T) => void;
        failure?: (error: Error & { code: string }) => void;
      },
    ) => Promise<void>;
    invalidate: () => void;
    dispose: () => void;
  };
};
const currentReadModule: unknown = await import(import.meta.resolve("../src/ui/js/current-read.ts"));
// The legacy current-read.mjs module has no types for these exports.
const { createCurrentRead } = currentReadModule as CurrentReadModule;

const deferred = () => Promise.withResolvers<string>();

test("a newer read cancels the old transport and suppresses its late success", async () => {
  const reads = createCurrentRead();
  const old = deferred();
  const applied: string[] = [];
  let signal: AbortSignal | undefined;
  const pending = reads.run(
    (scope) => {
      signal = scope.signal;
      return old.promise;
    },
    { success: (value) => applied.push(value) },
  );
  await reads.run(() => "current", { success: (value) => applied.push(value) });
  assert.equal(required(signal).aborted, true);
  old.resolve("obsolete");
  await pending;
  assert.deepEqual(applied, ["current"]);
  reads.dispose();
});

test("a late failure cannot erase a newer accepted answer", async () => {
  const reads = createCurrentRead();
  const old = deferred();
  let shown: string | undefined;
  const pending = reads.run(() => old.promise, {
    success: (value) => {
      shown = value;
    },
    failure: () => {
      shown = "error";
    },
  });
  await reads.run(() => "current", {
    success: (value) => {
      shown = value;
    },
  });
  old.reject(Error("obsolete failure"));
  await pending;
  assert.equal(shown, "current");
});

test("invalidation stops a multi-leg read before it can request obsolete context", async () => {
  const reads = createCurrentRead();
  const first = deferred();
  let contextReads = 0,
    applied = 0;
  const pending = reads.run(
    async (scope) => {
      await scope.read(first.promise);
      contextReads++;
      return scope.read(Promise.resolve("context"));
    },
    { success: () => applied++ },
  );
  reads.invalidate();
  first.resolve("obsolete result");
  await pending;
  await Promise.resolve();
  assert.equal(contextReads, 0);
  assert.equal(applied, 0);
});

test("a deadline rejects the current read, fences late answers, and permits recovery", async () => {
  let expire: (() => void) | undefined;
  const reads = createCurrentRead({
    clock: {
      setTimeout(fn) {
        expire = fn;
        return 1;
      },
      clearTimeout() {},
    },
  });
  const old = deferred();
  const shown: string[] = [];
  const pending = reads.run(() => old.promise, {
    success: (value) => shown.push(value),
    failure: (error) => shown.push(error.code),
  });
  required(expire)();
  await pending;
  await reads.run(() => "recovered", { success: (value) => shown.push(value) });
  old.resolve("late");
  await Promise.resolve();
  assert.deepEqual(shown, ["read_timeout", "recovered"]);
});

test("external cancellation and disposal settle a hanging read without any callbacks", async () => {
  for (const dispose of [false, true]) {
    const reads = createCurrentRead();
    const controller = new AbortController();
    let callbacks = 0;
    const pending = reads.run(() => new Promise(() => {}), {
      signal: controller.signal,
      success: () => callbacks++,
      failure: () => callbacks++,
    });
    if (dispose) reads.dispose();
    else controller.abort();
    await pending;
    if (dispose) await reads.run(() => "late new read", { success: () => callbacks++ });
    assert.equal(callbacks, 0);
  }
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
