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
