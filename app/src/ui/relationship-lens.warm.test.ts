/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { warmPaths } from "./relationship-lens.ts";

const node = (name: string) => ({ id: name, name: `Example ${name}`, kind: "vendor" });
const edge = (from: string, to: string, via: string | null = null, kind = "knows") => ({
  id: `${from}:${to}`,
  from,
  to,
  via,
  kind,
  when: null,
});
const offer = (from: string, to: string) => ({
  ...edge(from, to, null, "can_introduce"),
  reason: `Example ${from} offered an introduction.`,
});

test("warm paths exclude held or Avoid targets, intermediaries and recorded introducers", () => {
  const graph = {
    nodes: [
      ...["centre", "middle", "clear", "viaTarget", "inheritedTarget"].map(node),
      { ...node("avoid"), restricted: true },
      { ...node("inherited"), contact_state: "do_not_contact" },
      { ...node("paused"), contact_state: "paused", contact_state_until: "2026-12-15" },
      { ...node("expired"), contact_state: "paused", contact_state_until: "2026-12-13" },
    ],
    observed_at: "2026-12-14T18:00:00Z",
    suggestions: [offer("middle", "avoid"), offer("inherited", "inheritedTarget")],
    edges: [
      edge("centre", "middle"),
      edge("middle", "clear"),
      edge("middle", "avoid"),
      edge("middle", "paused"),
      edge("middle", "expired"),
      edge("centre", "inherited"),
      edge("inherited", "inheritedTarget"),
      edge("middle", "viaTarget", "inherited", "introduced"),
    ],
  };
  assert.deepEqual(
    warmPaths(graph, "centre").map(({ target }) => target.id),
    ["clear", "expired"],
  );
  assert.deepEqual(warmPaths(graph, "avoid"), []);
});

test("the read-only lens follows ranked offers on the displayed route", () => {
  const graph = {
    nodes: ["centre", "middle", "first", "second", "unrelated"].map(node),
    can_request_introductions: false,
    edges: [edge("centre", "middle"), edge("middle", "first"), edge("middle", "second")],
    suggestions: [offer("unrelated", "first"), offer("middle", "second"), offer("middle", "first")],
  };
  assert.deepEqual(
    warmPaths(graph, "centre").map(({ target, offered }) => [target.id, offered]),
    [
      ["second", true],
      ["first", true],
    ],
  );
  assert.equal(warmPaths({ ...graph, suggestions: [offer("unrelated", "first")] }, "centre")[0]?.offered, false);
});
