import assert from "node:assert/strict";
import test from "node:test";
import {
  canBootHome,
  HOME_BOOT_ATTR,
  HOME_BOOT_MS,
  HOME_BOOT_PATH,
  type HomeBootRead,
  startHomeBoot,
} from "./home-boot.ts";

type Boundary = {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  preload(take: HomeBootRead): void;
  revoke(): void;
};
type PrivateSession = {
  createSessionBoundary(options: {
    fetchImpl: (path: string, init?: RequestInit) => Promise<Response>;
    invalidate(): void;
    pageSession: Response;
    epoch?: () => string;
  }): Boundary;
};
function isPrivateSession(value: unknown): value is PrivateSession {
  return typeof value === "object" && value !== null && "createSessionBoundary" in value;
}
const privateSession: unknown = await import(import.meta.resolve("../js/private-session.ts"));
if (!isPrivateSession(privateSession)) throw new Error("Missing createSessionBoundary");
const { createSessionBoundary } = privateSession;

const dashboard = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const today = "/api/engine/home/today";
const bootDoc = (enabled = true) => ({
  documentElement: { hasAttribute: (name: string) => enabled && name === HOME_BOOT_ATTR },
});

const ndjson = "application/x-ndjson";
const section = (path: string, body: unknown) => `${JSON.stringify({ path, body })}\n`;

function bootStream(cancel?: () => void) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(stream) {
        controller = stream;
      },
      cancel() {
        cancel?.();
      },
    }),
    { headers: { "content-type": `${ndjson}; charset=utf-8` } },
  );
  return { response, controller, encode: (text: string) => new TextEncoder().encode(text) };
}

function beforeNextTurn<T>(value: T): Promise<Awaited<T>> {
  return Promise.race([
    value,
    new Promise<never>((_, reject) => {
      setImmediate(() => reject(new Error("Boot read is still waiting")));
    }),
  ]);
}

test("boot streams the first section to the first waiter while slow and omitted sections wait", async () => {
  const { response, controller, encode } = bootStream();
  let accept: string | null = null;
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(), async (_path, init) => {
    accept = new Headers(init?.headers).get("accept");
    return response;
  });
  assert.ok(take);
  assert.equal(accept, `${ndjson}, application/json`);
  const fast = take(today);
  const duplicate = take(today);
  const slow = take(dashboard);
  const missing = take("/api/engine/doc/work");
  let slowDone = false;
  void Promise.resolve(slow).then(() => {
    slowDone = true;
  });
  controller.enqueue(encode(section(today, { ready: true })));
  assert.deepEqual(await (await beforeNextTurn(fast))?.json(), { ready: true });
  assert.equal(slowDone, false);
  controller.enqueue(encode(section(today, { ready: false }) + section(dashboard, null)));
  assert.equal((await beforeNextTurn(slow))?.status, 200);
  controller.close();
  assert.equal(await duplicate, null);
  assert.equal(await missing, null);
  assert.equal(await take(today), null);
});

test("boot skips malformed lines and decodes split UTF-8, including a final line without a newline", async () => {
  const { response, controller, encode } = bootStream();
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(), async () => response);
  assert.ok(take);
  const body = { text: "Café" };
  const line = encode(section(today, body).trimEnd());
  const split = line.indexOf(0xc3) + 1;
  controller.enqueue(encode(`invalid\nnull\n{"path":12,"body":42}\n{"path":"${today}"}\n`));
  controller.enqueue(line.slice(0, split));
  controller.enqueue(line.slice(split));
  controller.close();
  assert.equal(await take(dashboard), null);
  assert.deepEqual(await (await take(today))?.json(), body);
});

test("boot stream aborts callers independently and drops pending and stored answers at expiry", async () => {
  const { response, controller, encode } = bootStream();
  let now = 0;
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(), async () => response, { now: () => now });
  assert.ok(take);
  const caller = new AbortController();
  const aborted = take(today, caller.signal);
  const next = take(today);
  const expired = take("/api/engine/doc/work");
  caller.abort();
  await assert.rejects(async () => await aborted, { name: "AbortError" });
  controller.enqueue(encode(section(today, 42) + section(dashboard, { stale: true })));
  assert.equal(await (await beforeNextTurn(next))?.json(), 42);
  now = HOME_BOOT_MS;
  assert.equal(await take(dashboard), null);
  assert.equal(await beforeNextTurn(expired), null);
  controller.close();
});

test("boot falls back on a stream error or timeout and cancels a timed-out body", async (t) => {
  const expiry = new AbortController();
  const timeoutSignal = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 1 ? expiry.signal : timeoutSignal(ms)));
  await Promise.all(
    [false, true].map(async (timeout) => {
      let cancelled = false;
      const { response, controller, encode } = bootStream(() => {
        cancelled = true;
      });
      const take = startHomeBoot(
        { pathname: "/", search: "" },
        bootDoc(),
        async () => response,
        timeout ? { timeoutMs: 1 } : {},
      );
      assert.ok(take);
      const fast = take(today);
      const missing = take(dashboard);
      controller.enqueue(encode(section(today, false)));
      assert.equal(await (await beforeNextTurn(fast))?.json(), false);
      if (timeout) expiry.abort(new DOMException("Timed out", "TimeoutError"));
      else controller.error(new Error("Example stream failure"));
      assert.equal(await beforeNextTurn(missing), null);
      assert.equal(cancelled, timeout);
    }),
  );
});

test("the session boundary streams chunks and cancels upstream on revoke or epoch change", async () => {
  await Promise.all(
    [true, false].map(async (revoke) => {
      let cancelled = false;
      let upstream: AbortSignal | null | undefined;
      let epoch = "first";
      const { response, controller, encode } = bootStream(() => {
        cancelled = true;
      });
      const boundary = createSessionBoundary({
        fetchImpl: async (_path, init) => {
          upstream = init?.signal;
          return response;
        },
        invalidate() {},
        epoch: () => epoch,
        pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
      });
      const opened = await beforeNextTurn(boundary.fetch(HOME_BOOT_PATH));
      const reader = opened.body?.getReader();
      assert.ok(reader);
      const first = encode(section(today, { ready: true }));
      controller.enqueue(first);
      assert.deepEqual((await beforeNextTurn(reader.read())).value, first);
      const pending = reader.read();
      if (revoke) boundary.revoke();
      else {
        epoch = "second";
        controller.enqueue(encode(section(dashboard, { retired: true })));
      }
      await assert.rejects(beforeNextTurn(pending), { name: revoke ? "AbortError" : /^(Error|AbortError)$/ });
      assert.equal(upstream?.aborted, true);
      assert.equal(cancelled, true);
    }),
  );
});

test("the session boundary releases completed, cancelled, or failed streams and keeps the caller abort attached while reading", async () => {
  await Promise.all(
    ["close", "cancel", "error", "abort"].map(async (end) => {
      let cancelled = false;
      let upstream: AbortSignal | null | undefined;
      const caller = new AbortController();
      const { response, controller } = bootStream(() => {
        cancelled = true;
      });
      const boundary = createSessionBoundary({
        fetchImpl: async (_path, init) => {
          upstream = init?.signal;
          return response;
        },
        invalidate() {},
        pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
      });
      const opened = await beforeNextTurn(boundary.fetch(HOME_BOOT_PATH, { signal: caller.signal }));
      const reader = opened.body?.getReader();
      assert.ok(reader);
      const pending = end === "error" ? reader.closed : reader.read();
      if (end === "close") controller.close();
      if (end === "error") controller.error(new Error("Example stream failure"));
      if (end === "cancel") await reader.cancel();
      if (end === "abort") caller.abort();
      if (end === "abort") await assert.rejects(beforeNextTurn(pending), { name: "AbortError" });
      else if (end === "error") await assert.rejects(beforeNextTurn(pending), { message: "Example stream failure" });
      else assert.deepEqual(await beforeNextTurn(pending), { done: true, value: undefined });
      caller.abort();
      boundary.revoke();
      assert.equal(upstream?.aborted, end === "abort");
      assert.equal(cancelled, end === "abort" || end === "cancel");
    }),
  );
});

test("canBootHome requires data-home-boot on initial Home and skips cover, mode, charts and other routes", () => {
  assert.equal(canBootHome({ pathname: "/", search: "" }, bootDoc(true)), true);
  assert.equal(canBootHome({ pathname: "/", search: "?card=example" }, bootDoc(true)), true);
  assert.equal(canBootHome({ pathname: "/", search: "" }, bootDoc(false)), false);
  assert.equal(canBootHome({ pathname: "/", search: "" }, null), false);
  assert.equal(canBootHome({ pathname: "/", search: "?cover=other" }, bootDoc(true)), false);
  assert.equal(canBootHome({ pathname: "/", search: "?mode=live" }, bootDoc(true)), false);
  assert.equal(canBootHome({ pathname: "/", search: "?mode=fixture" }, bootDoc(true)), false);
  assert.equal(canBootHome({ pathname: "/", search: "?view=charts" }, bootDoc(true)), false);
  assert.equal(canBootHome({ pathname: "/deals", search: "" }, bootDoc(true)), false);
  assert.equal(canBootHome({ pathname: "/inbox", search: "" }, bootDoc(true)), false);
});

test("startHomeBoot shares one in-flight fetch across concurrent reads and hands each key out once", async () => {
  let bootCalls = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const take = startHomeBoot(
    { pathname: "/", search: "" },
    bootDoc(true),
    async (path) => {
      assert.equal(path, HOME_BOOT_PATH);
      bootCalls++;
      await held;
      return Response.json({ [dashboard]: { ok: true }, [today]: { today: "2026-12-18" } });
    },
    { now: () => 100 },
  );
  assert.ok(take);
  assert.equal(bootCalls, 1);
  // Requesting the boot route itself must never wait on itself.
  assert.equal(await take(HOME_BOOT_PATH), null);

  const firstDashboard = take(dashboard);
  const firstToday = take(today);
  const secondDashboard = take(dashboard);
  const missing = take("/api/engine/doc/work");
  release();

  const [dashA, todayRes, dashB, missingRes] = await Promise.all([
    firstDashboard,
    firstToday,
    secondDashboard,
    missing,
  ]);
  assert.deepEqual(await dashA?.json(), { ok: true });
  assert.deepEqual(await todayRes?.json(), { today: "2026-12-18" });
  assert.equal(dashB, null);
  assert.equal(missingRes, null);
  assert.equal(await take(today), null);
  assert.equal(bootCalls, 1);
});

test("unclaimed answers expire after 30s, and failed, malformed or timed-out boot fetches return null", async () => {
  let now = 1_000;
  const expiring = startHomeBoot(
    { pathname: "/", search: "" },
    bootDoc(true),
    async () => Response.json({ [today]: { ok: true } }),
    {
      now: () => now,
    },
  );
  assert.ok(expiring);
  now = 1_000 + HOME_BOOT_MS;
  assert.equal(await expiring(today), null);

  const failures: Array<(path: string, init?: RequestInit) => Promise<Response>> = [
    async () => Response.json({ error: "database_unavailable" }, { status: 503 }),
    async () => new Response("{", { headers: { "content-type": "application/json" } }),
    async () => Response.json([1]),
    async () => Response.json(null),
    async () => {
      throw new Error("Example network failure");
    },
    async (_path, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("Timed out")), {
          once: true,
        });
      }),
  ];
  await Promise.all(
    failures.map(async (fail) => {
      const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(true), fail, { timeoutMs: 10 });
      assert.ok(take);
      assert.equal(await take(today), null);
    }),
  );
  assert.equal(
    startHomeBoot({ pathname: "/", search: "" }, bootDoc(false), async () => assert.fail("should not fetch")),
    null,
  );
  assert.equal(
    startHomeBoot({ pathname: "/", search: "?cover=other" }, bootDoc(true), async () =>
      assert.fail("should not fetch"),
    ),
    null,
  );
});

test("aborting one waiting caller does not cancel the shared boot fetch for other callers", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(true), async () => {
    await held;
    return Response.json({ [dashboard]: { ok: true }, [today]: { ok: true } });
  });
  assert.ok(take);
  const aborted = new AbortController();
  const waitDash = take(dashboard, aborted.signal);
  const waitToday = take(today);
  aborted.abort(new DOMException("Cancelled", "AbortError"));
  await assert.rejects(async () => await waitDash, { name: "AbortError" });
  release();
  assert.deepEqual(await (await waitToday)?.json(), { ok: true });
  // The aborted caller did not consume dashboard.
  assert.deepEqual(await (await take(dashboard))?.json(), { ok: true });
});

test("the session boundary shares one async boot fetch, falls back on refresh or missing key, and respects revoke", async () => {
  const network: string[] = [];
  let releaseBoot!: () => void;
  const bootHeld = new Promise<void>((resolve) => {
    releaseBoot = resolve;
  });
  const boundary = createSessionBoundary({
    fetchImpl: async (path, init) => {
      network.push(`${init?.method ?? "GET"} ${path}`);
      if (path === HOME_BOOT_PATH) {
        await bootHeld;
        return Response.json({ [dashboard]: { booted: true }, [today]: { booted: true } });
      }
      return Response.json({ fresh: path });
    },
    invalidate() {},
    pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
  });
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(true), (path, init) => boundary.fetch(path, init));
  assert.ok(take);
  boundary.preload(take);

  const dashRead = boundary.fetch(dashboard);
  const missingRead = boundary.fetch("/api/engine/doc/work");
  releaseBoot();

  assert.deepEqual(await (await dashRead).json(), { booted: true });
  assert.deepEqual(await (await missingRead).json(), { fresh: "/api/engine/doc/work" });
  assert.deepEqual(network, [`GET ${HOME_BOOT_PATH}`, "GET /api/engine/doc/work"]);

  // A second GET for the same path goes straight to the individual route.
  assert.deepEqual(await (await boundary.fetch(dashboard)).json(), { fresh: dashboard });
  await boundary.fetch(today, { method: "POST" });
  assert.deepEqual(network, [`GET ${HOME_BOOT_PATH}`, "GET /api/engine/doc/work", `GET ${dashboard}`, `POST ${today}`]);

  boundary.revoke();
  await assert.rejects(boundary.fetch(today));
});

test("a boot read that fails before Home asks raises no unhandled rejection, and Home then reads directly", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", record);
  const network: string[] = [];
  const boundary = createSessionBoundary({
    fetchImpl: async (path) => {
      network.push(path);
      if (path === HOME_BOOT_PATH) throw new TypeError("Example network failure");
      return Response.json({ fresh: path });
    },
    invalidate() {},
    pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
  });
  const take = startHomeBoot({ pathname: "/", search: "" }, bootDoc(true), boundary.fetch);
  assert.ok(take);
  boundary.preload(take);
  await new Promise(setImmediate);
  process.off("unhandledRejection", record);
  assert.deepEqual(unhandled, []);
  assert.deepEqual(await (await boundary.fetch(dashboard)).json(), { fresh: dashboard });
  assert.deepEqual(network, [HOME_BOOT_PATH, dashboard]);
});

test("the session boundary clones and drains streamed NDJSON responses cleanly without unhandled rejections on error", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", record);
  try {
    let cloned = 0;
    const { response, controller, encode } = bootStream();
    const originalClone = response.clone.bind(response);
    response.clone = () => {
      cloned++;
      return originalClone();
    };
    const boundary = createSessionBoundary({
      fetchImpl: async () => response,
      invalidate() {},
      pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
    });
    const opened = await beforeNextTurn(boundary.fetch(HOME_BOOT_PATH));
    assert.equal(cloned, 1);
    const reader = opened.body?.getReader();
    assert.ok(reader);
    const first = encode(section(today, { ready: true }));
    controller.enqueue(first);
    assert.deepEqual((await beforeNextTurn(reader.read())).value, first);
    const next = reader.read();
    controller.error(new Error("Example mid-stream failure"));
    await assert.rejects(beforeNextTurn(next), { message: "Example mid-stream failure" });
    await new Promise(setImmediate);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", record);
  }
});
