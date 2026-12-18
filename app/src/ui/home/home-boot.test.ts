import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { HOME_BOOT_MS, type HomeBootRead, takeHomeBoot } from "./home-boot.ts";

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
const privateSession: unknown = await import(import.meta.resolve("../../../js/private-session.js"));
if (!isPrivateSession(privateSession)) throw new Error("Missing createSessionBoundary");
const { createSessionBoundary } = privateSession;

const dashboard = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const today = "/api/engine/home/today";
const page = (reads: string) =>
  new JSDOM(
    `<!doctype html><html><head></head><body><main></main><script type="application/json" id="doctorcre-home-boot">${reads}</script></body></html>`,
  ).window.document;

test("the boot block leaves the page on first read and each answer is handed out once", async () => {
  const document = page(JSON.stringify({ [dashboard]: { ok: true }, [today]: { today: "2026-12-17" } }));
  const take = takeHomeBoot(document, () => 100);
  assert.equal(document.getElementById("doctorcre-home-boot"), null);
  assert.deepEqual(await take(dashboard)?.json(), { ok: true });
  assert.equal(take(dashboard), null);
  assert.equal(take("/api/engine/doc/work"), null);
  assert.deepEqual(await take(today)?.json(), { today: "2026-12-17" });
});

test("unclaimed answers expire after the page's first moments, and a missing or broken block gives none", () => {
  let now = 0;
  const take = takeHomeBoot(page(JSON.stringify({ [today]: {} })), () => now);
  now = HOME_BOOT_MS;
  assert.equal(take(today), null);
  for (const reads of ["{", "[1]", "null"]) assert.equal(takeHomeBoot(page(reads))(today), null, reads);
  assert.equal(takeHomeBoot(new JSDOM("").window.document)(today), null);
});

test("the session boundary answers a booted GET without the network, then reads normally", async () => {
  const network: string[] = [];
  const boundary = createSessionBoundary({
    fetchImpl: async (path, init) => {
      network.push(`${init?.method ?? "GET"} ${path}`);
      return Response.json({ fresh: true });
    },
    invalidate() {},
    pageSession: Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" }),
  });
  boundary.preload(takeHomeBoot(page(JSON.stringify({ [dashboard]: { booted: true }, [today]: {} }))));
  assert.deepEqual(await (await boundary.fetch(dashboard)).json(), { booted: true });
  assert.deepEqual(network, []);
  assert.deepEqual(await (await boundary.fetch(dashboard)).json(), { fresh: true });
  await boundary.fetch(today, { method: "POST" });
  assert.deepEqual(network, [`GET ${dashboard}`, `POST ${today}`]);
  boundary.revoke();
  await assert.rejects(boundary.fetch(today));
});
