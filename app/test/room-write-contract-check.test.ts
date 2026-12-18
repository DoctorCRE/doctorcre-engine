import assert from "node:assert/strict";
import test from "node:test";

type RoomEnv = { PARTNER_SIGN_IN: string; CARR: { fetch(): never } };
type WorkerModule = {
  fetch(request: Request, env: RoomEnv): Promise<Response>;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return typeof value === "object" && value !== null && "fetch" in value && typeof value.fetch === "function";
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.ts"));
if (
  typeof workerModule !== "object" ||
  workerModule === null ||
  !("default" in workerModule) ||
  !isWorkerModule(workerModule.default)
) {
  throw new Error("Missing expected exports from ../src/worker.ts");
}
const worker = workerModule.default;

test("the app no longer forwards room writes to CARR", async () => {
  const env = { PARTNER_SIGN_IN: "carr", CARR: { fetch: () => assert.fail("Room write reached CARR") } };
  const response = await worker.fetch(
    new Request("https://app.example.test/api/room/turn", {
      method: "POST",
      body: JSON.stringify({ body: "Synthetic turn" }),
    }),
    env,
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
});
