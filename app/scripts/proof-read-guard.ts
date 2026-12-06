import assert from "node:assert/strict";
import type { Route } from "playwright";
import { warnScriptError } from "./script-errors.ts";

type ProofRoutes = { route(pattern: string, handler: (route: Route) => Promise<void>): Promise<unknown> };
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export async function guardProofReads(page: ProofRoutes, origin: string, mcpReads: readonly string[] = []) {
  let failure: Error | undefined;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (["GET", "HEAD"].includes(request.method())) return route.fallback();

    let body: unknown;
    try {
      body = request.postDataJSON();
    } catch (error) {
      warnScriptError("Proof request body could not be read", error);
    }
    if (url.pathname === "/mcp" && request.method() === "POST" && object(body) && body.method === "tools/call") {
      const name = object(body.params) ? body.params.name : undefined;
      if (typeof name === "string" && mcpReads.includes(name)) return route.fallback();
      failure ||= Object.assign(Error(`Unapproved MCP call: ${String(name)}`), { exitCode: 78 });
    } else {
      failure = Object.assign(new assert.AssertionError({ message: "no writes: non-MCP request" }), { exitCode: 1 });
    }
    return route.abort();
  });
  return {
    assertSafe() {
      if (failure) throw failure;
    },
  };
}
