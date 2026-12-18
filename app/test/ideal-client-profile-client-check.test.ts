import assert from "node:assert/strict";
import test from "node:test";

type LeadsClientModule = {
  createLeadBoardClient: (options: {
    docContext: false;
    fetchImpl: (path: string, init: { body: string }) => Promise<Response>;
  }) => { getIdealClientProfile(filters: { city: string; state: string; vertical: string }): Promise<unknown> };
};
function isLeadsClientModule(value: unknown): value is LeadsClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLeadBoardClient" in value &&
    typeof value.createLeadBoardClient === "function"
  );
}
const leadsClientModule: unknown = await import(import.meta.resolve("../src/ui/js/leads-client.ts"));
if (!isLeadsClientModule(leadsClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/leads-client.ts");
const { createLeadBoardClient } = leadsClientModule;

test("historical fit uses the authenticated Leads transport with exact optional filters", async () => {
  let request: { id: unknown; params: { name: unknown; arguments: unknown } } | undefined;
  const payload = { schema_version: "ideal-client-profile.v1", coverage: "recorded_closed_won_only", profiles: [] };
  const client = createLeadBoardClient({
    docContext: false,
    fetchImpl: async (_, init) => {
      const rpc: unknown = JSON.parse(init.body);
      if (
        typeof rpc !== "object" ||
        rpc === null ||
        !("id" in rpc) ||
        !("params" in rpc) ||
        typeof rpc.params !== "object" ||
        rpc.params === null ||
        !("name" in rpc.params) ||
        !("arguments" in rpc.params)
      ) {
        throw new Error("Expected Leads RPC");
      }
      request = { id: rpc.id, params: { name: rpc.params.name, arguments: rpc.params.arguments } };
      return Response.json({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      });
    },
  });
  assert.deepEqual(await client.getIdealClientProfile({ city: "Demo City", state: "TX", vertical: "Dental" }), payload);
  assert.equal(required(request).params.name, "ideal-client-profile");
  assert.deepEqual(required(request).params.arguments, { city: "Demo City", state: "TX", vertical: "Dental" });
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
