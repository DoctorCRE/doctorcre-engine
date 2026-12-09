import assert from "node:assert/strict";
import { test } from "node:test";
import { docLinkMessage, readDocLinkStatus, waitingMessage } from "../src/ui/doc-link.ts";

const cases = [
  ["doc_not_set_up", "Doc isn't set up on your Mac yet."],
  ["doc_mac_off", "Doc answers when your Mac is on."],
  ["doc_signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ["doc_plan_limit", "Doc is paused until your model's plan resets."],
  ["doc_ready", "Doc is ready on your Mac."],
] as const;

test("Doc codes take precedence and unknown or absent codes use the text", async () => {
  for (const [code, expected] of cases) {
    assert.equal(waitingMessage("old text", code, null), code === "doc_ready" ? "old text" : expected);
    const link = await readDocLinkStatus(async () =>
      Response.json({ status: "mac_off", readiness_code: code, backend: null }),
    );
    assert.ok(link);
    assert.equal(docLinkMessage(link.status, link.backend), expected);
  }
  for (const code of [null, undefined, "future_code"]) {
    assert.equal(waitingMessage("new text", code, null), "new text");
    const link = await readDocLinkStatus(async () => Response.json({ status: "mac_off", readiness_code: code }));
    assert.deepEqual(link, { status: "mac_off", backend: null });
  }
});

test("Doc names the configured model when sign-in or a plan limit blocks it", () => {
  for (const [backend, model] of [
    ["claude", "Claude Code"],
    ["codex", "Codex"],
  ] as const) {
    assert.equal(waitingMessage("old", "doc_signed_out", backend), `Sign in to ${model} on your Mac.`);
    assert.equal(waitingMessage("old", "doc_plan_limit", backend), `Doc is paused until your ${model} plan resets.`);
    assert.equal(docLinkMessage("signed_out", backend), `Sign in to ${model} on your Mac.`);
  }
  assert.equal(waitingMessage("Sign in to Claude Code on your Mac.", null, null), docLinkMessage("signed_out", null));
});

test("a ready Mac still shows that a queued turn is waiting for a free slot", () => {
  assert.equal(
    waitingMessage("Doc is waiting for a free slot on your Mac.", "doc_ready", "codex"),
    "Doc is waiting for a free slot on your Mac.",
  );
});

test("Doc displays the plan reset in local time", () => {
  const reset = new Date(2026, 0, 1, 4, 40).toISOString();
  assert.equal(
    waitingMessage(null, "doc_plan_limit", "codex", reset),
    "Doc is paused until your Codex plan resets at 4:40 AM.",
  );
});

test("Doc link health parses version and folder independently of legacy status", async () => {
  const base = { status: "ready", backend: "claude" };
  const local_folder = {
    canonical_root: "/fixture/Example Synced Folder",
    status: "ready",
    link_id: "00000000-0000-4000-8000-000000000104",
  };
  const protocol = { installed: 5, expected: 6 };
  assert.deepEqual(await readDocLinkStatus(async () => Response.json({ ...base, protocol, local_folder })), {
    ...base,
    protocol,
    localFolder: local_folder,
  });
  assert.deepEqual(await readDocLinkStatus(async () => Response.json(base)), base);
  assert.deepEqual(await readDocLinkStatus(async () => Response.json({ ...base, protocol, local_folder: null })), {
    ...base,
    protocol,
  });
});

test("Doc link health drops raw diagnostic fields and rejects malformed metadata", async () => {
  const raw = "raw fixture CLI output";
  const data = {
    status: "unavailable",
    backend: "codex",
    reason: raw,
    credential: raw,
    protocol: { installed: raw, expected: 6 },
    local_folder: { canonical_root: raw, status: "ready" },
  };
  assert.deepEqual(await readDocLinkStatus(async () => Response.json(data)), {
    status: "unavailable",
    backend: "codex",
  });
});

test("Doc link health reports failed reads without disclosing their contents", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(await readDocLinkStatus(async () => new Response("fixture body", { status: 503 })), null);
  assert.equal(await readDocLinkStatus(async () => new Response("fixture body")), null);
  assert.equal(await readDocLinkStatus(async () => new Response(null, { status: 401 })), null);
  assert.equal(await readDocLinkStatus(async () => new Response(null, { status: 403 })), null);
  assert.equal(
    await readDocLinkStatus(async () => {
      throw new DOMException("fixture cancellation", "AbortError");
    }),
    null,
  );
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: args }) => args),
    [
      ["Could not read Doc link status.", { status: 503 }],
      ["Could not read Doc link status.", { name: "SyntaxError" }],
    ],
  );
});
