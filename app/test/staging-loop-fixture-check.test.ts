import assert from "node:assert/strict";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type FixtureRequest = {
  post(
    url: string,
    options: { data: { params: { name: string; arguments: Record<string, unknown> } } },
  ): Promise<{
    status(): number;
    json(): Promise<unknown>;
  }>;
};
type Loop = { loop_id: string; title: unknown; status: string; version: number };

type LoopFixtureModule = {
  createLoopFixture: (
    request: FixtureRequest,
    kind: "team_loop" | "idea" | "open_loop",
  ) => Promise<{ title: string; cleanup(): Promise<void> }>;
};
function isLoopFixtureModule(value: unknown): value is LoopFixtureModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLoopFixture" in value &&
    typeof value.createLoopFixture === "function"
  );
}
const loopFixtureModule: unknown = await import("../tests/staging/loop-fixture.ts");
if (!isLoopFixtureModule(loopFixtureModule))
  throw new Error("Missing expected exports from ../tests/staging/loop-fixture.ts");
const { createLoopFixture } = loopFixtureModule;

const kinds: Parameters<typeof createLoopFixture>[1][] = ["team_loop", "idea", "open_loop"];
for (const kind of kinds) {
  test(`staging ${kind} fixture closes its loop using the read-loop envelope`, async () => {
    const calls: string[] = [];
    let loop: Loop | undefined;
    const request: FixtureRequest = {
      async post(_url, { data }) {
        const { name, arguments: args } = data.params;
        calls.push(name);
        let value: { ok: true; loop_id?: string } | { loop: Loop; amended: false; amendments: unknown[] };
        if (name === "add-loop") {
          assert.equal(args.kind, kind);
          loop = { loop_id: "synthetic-loop", title: args.title, status: "open", version: 7 };
          value = { ok: true, loop_id: loop.loop_id };
        } else if (name === "read-loop") {
          assert.equal(args.loop_id, required(loop).loop_id);
          // carr-system baaa639a14f4628cddc1ded34c9bd73296db50ce,
          // mcp-server/src/tools.js read-loop and withAmendmentHistory.
          value = { loop: { ...required(loop) }, amended: false, amendments: [] };
        } else if (name === "close-loop") {
          assert.equal(args.loop_id, required(loop).loop_id);
          assert.equal(args.base_version, 7);
          assert.equal(args.resolution, "done");
          assert.equal(typeof args.idempotency_key, "string");
          loop = { ...required(loop), status: "done", version: 8 };
          value = { ok: true };
        } else {
          assert.fail(`Unexpected fixture verb ${name}`);
        }
        return {
          status: () => 200,
          json: async () => ({ result: { content: [{ type: "text", text: JSON.stringify(value) }] } }),
        };
      },
    };

    const fixture = await createLoopFixture(request, kind);
    assert.match(fixture.title, /^Synthetic staging QA /);
    await fixture.cleanup();
    assert.equal(required(loop).status, "done");
    assert.deepEqual(calls, ["add-loop", "read-loop", "close-loop", "read-loop"]);
  });
}
