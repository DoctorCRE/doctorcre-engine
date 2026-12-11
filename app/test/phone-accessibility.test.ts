import assert from "node:assert/strict";
import test from "node:test";
import type { CDPSession } from "playwright";
import { resolveAccessibleTargets } from "../scripts/phone-accessibility.ts";

declare const sendCdp: CDPSession["send"];
type SnapshotReplies = {
  "Accessibility.getFullAXTree": Awaited<ReturnType<typeof sendCdp<"Accessibility.getFullAXTree">>>;
  "DOM.getDocument": Awaited<ReturnType<typeof sendCdp<"DOM.getDocument">>>;
  "DOM.resolveNode": Awaited<ReturnType<typeof sendCdp<"DOM.resolveNode">>>;
};

function fakeSnapshotSession(snapshots: (string | Error | null)[][]) {
  let axSnapshots = 0;
  let domSnapshots = 0;
  const resolvedNodeIds: number[] = [];
  const replies: { [Method in keyof SnapshotReplies]: (backendNodeId?: number) => SnapshotReplies[Method] } = {
    "Accessibility.getFullAXTree": () => {
      const snapshot = snapshots[axSnapshots++];
      assert.ok(snapshot, "Unexpected AX snapshot");
      return {
        nodes: snapshot.map((_, index) => {
          const backendDOMNodeId = axSnapshots * 10 + index;
          return {
            nodeId: String(backendDOMNodeId),
            ignored: false,
            role: { type: "role", value: "button" },
            backendDOMNodeId,
          };
        }),
      };
    },
    "DOM.getDocument": () => {
      domSnapshots++;
      return {
        root: { nodeId: 1, backendNodeId: 1, nodeType: 9, nodeName: "#document", localName: "", nodeValue: "" },
      };
    },
    "DOM.resolveNode": (backendNodeId) => {
      assert.ok(backendNodeId);
      resolvedNodeIds.push(backendNodeId);
      const result = snapshots[domSnapshots - 1]?.[backendNodeId - domSnapshots * 10];
      assert.notEqual(result, undefined, "Resolution must use the current AX and DOM snapshots");
      if (result instanceof Error) throw result;
      return { object: typeof result === "string" ? { type: "object", objectId: result } : { type: "object" } };
    },
  };
  return {
    async send<Method extends keyof SnapshotReplies>(
      method: Method,
      params?: Parameters<CDPSession["send"]>[1],
    ): Promise<SnapshotReplies[Method]> {
      return replies[method](params && "backendNodeId" in params ? params.backendNodeId : undefined);
    },
    resolvedNodeIds,
    get snapshotCounts() {
      return [axSnapshots, domSnapshots];
    },
  };
}

const staleNode = () => Error("cdpSession.send: Protocol error (DOM.resolveNode): No node with given id found");

test("A stale node restarts collection and returns only the fresh snapshot's targets", async () => {
  const cdp = fakeSnapshotSession([
    ["discarded", staleNode()],
    ["fresh-first", "fresh-second"],
  ]);
  assert.deepEqual(await resolveAccessibleTargets(cdp, "frame", 1), ["fresh-first", "fresh-second"]);
  assert.deepEqual(cdp.resolvedNodeIds, [10, 11, 20, 21]);
  assert.deepEqual(cdp.snapshotCounts, [2, 2]);
});

test("A different resolveNode error propagates on the first attempt", async () => {
  const error = Error("cdpSession.send: Protocol error (DOM.resolveNode): Target closed");
  const cdp = fakeSnapshotSession([[error]]);
  await assert.rejects(resolveAccessibleTargets(cdp, "frame", 1), (actual) => actual === error);
  assert.deepEqual(cdp.snapshotCounts, [1, 1]);
});

test("Repeated stale nodes propagate the final error after three attempts", async () => {
  const finalError = staleNode();
  const cdp = fakeSnapshotSession([[staleNode()], [staleNode()], [finalError]]);
  await assert.rejects(resolveAccessibleTargets(cdp, "frame", 1), (actual) => actual === finalError);
  assert.deepEqual(cdp.snapshotCounts, [3, 3]);
});

test("A resolved accessible target must have a DOM object ID", async () => {
  const cdp = fakeSnapshotSession([[null]]);
  await assert.rejects(resolveAccessibleTargets(cdp, "frame", 1), { message: "Accessible target has no DOM object" });
  assert.deepEqual(cdp.snapshotCounts, [1, 1]);
});
