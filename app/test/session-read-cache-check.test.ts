import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { ensureBrowserAssets } from "./browser-assets.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type FetchEventStub = { request: Request; respondWith(value: Promise<Response>): void };

test("S2 verified session reads always reach the network and never replay a cached principal", async () => {
  const handlers = new Map<string, (event: FetchEventStub) => void>(),
    puts: unknown[][] = [];
  let offline = false;
  const cached = Response.json({ actor: { slug: "synthetic-prior-partner" }, csrf_token: "synthetic-prior-session" });
  const context = vm.createContext({
    URL,
    Response,
    AbortSignal,
    self: {
      location: { origin: "https://example.test" },
      addEventListener: (name: string, handler: (event: FetchEventStub) => void) => handlers.set(name, handler),
    },
    caches: { open: async () => ({ put: async (...args: unknown[]) => puts.push(args) }), match: async () => cached },
    fetch: async () => {
      if (offline) throw new Error("network unavailable");
      return Response.json(
        { actor: { slug: "synthetic-current-partner" }, csrf_token: "synthetic-current-session" },
        { headers: { "cache-control": "no-store" } },
      );
    },
  });
  await ensureBrowserAssets();
  vm.runInContext(await readFile(new URL("../public-shell/sw.js", import.meta.url), "utf8"), context);
  const read = async () => {
    let answer: Promise<Response> | undefined;
    required(handlers.get("fetch"))({
      request: new Request("https://example.test/auth/session"),
      respondWith: (value) => {
        answer = value;
      },
    });
    return required(answer);
  };
  const current = await read();
  const session: unknown = await current.json();
  if (
    typeof session !== "object" ||
    session === null ||
    !("actor" in session) ||
    typeof session.actor !== "object" ||
    session.actor === null ||
    !("slug" in session.actor)
  ) {
    throw new Error("Expected the current session actor");
  }
  assert.equal(session.actor.slug, "synthetic-current-partner");
  assert.equal(puts.length, 0);
  offline = true;
  const unavailable = await read();
  assert.equal(unavailable.status, 503);
  const refusal: unknown = await unavailable.json();
  if (typeof refusal !== "object" || refusal === null || !("error" in refusal))
    throw new Error("Expected an offline error");
  assert.equal(refusal.error, "offline");
  assert.equal(puts.length, 0);
});
