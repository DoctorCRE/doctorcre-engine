import assert from "node:assert/strict";
import test from "node:test";

const { createLiveClient } = await import("../src/ui/js/" + "live-client.ts");
const proposalId = "00000000-0000-4000-8000-000000000001";
const stepId = "00000000-0000-4000-8000-000000000002";

test("the call decision transport keeps the reviewed version in the original request and its retry", async () => {
  for (const seen_current_step of [{ next_step_id: stepId, change_id: 42 }, null]) {
    const writes: Record<string, unknown>[] = [];
    const client = createLiveClient({
      fetchImpl: async (path: string, init: RequestInit) => {
        if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
        assert.equal(path, `/api/engine/proposals/${proposalId}/decision`);
        assert.equal(typeof init.body, "string");
        writes.push(JSON.parse(String(init.body)));
        if (writes.length === 1) return Response.json({ error: "unavailable" }, { status: 503 });
        return Response.json({ proposal_id: proposalId, status: "accepted" });
      },
    });
    await assert.rejects(client.decideCallProposal({ proposal_id: proposalId, decision: "accept", seen_current_step }));
    await client.decideCallProposal({ proposal_id: proposalId });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0]?.seen_current_step, seen_current_step);
    assert.deepEqual(writes[1], writes[0]);
  }
});
