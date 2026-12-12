import assert from "node:assert/strict";
import test from "node:test";
import { createLiveClient } from "../js/live-client.js";

const rpc = payload => new Response(JSON.stringify({result:{content:[{text:JSON.stringify(payload)}]}}));

test("a lead conversion retries only the interrupted note with its original key", async () => {
  const calls = [];
  const client = createLiveClient({ selfActor: "joe", fetchImpl: async (_path,init) => {
    const request = JSON.parse(init.body).params;
    calls.push(request);
    if (request.name === "new-deal") return rpc({ deal_id:"demo",change_id:7 });
    assert.equal(request.name,"add-deal-note");
    if (calls.length === 2) throw new Error("Interrupted");
    return rpc({ok:true});
  }});
  const request = { name:"Example Additional Office",client:"Example Group",prospect_id:"00000000-0000-4000-8000-000000000002",
    client_id:"00000000-0000-4000-8000-000000000003",seen_prospect_change_id:9,notes:"Discuss timing",phase:"pending",
    idempotency_key:"00000000-0000-4000-8000-000000000001" };
  await assert.rejects(client.createDeal(request));
  assert.deepEqual(await client.createDeal(request),{status:"ok",deal_id:"demo"});
  assert.equal(calls[0].arguments.seen_prospect_change_id,9);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[1],calls[2]);
});
