import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { homeReminder } from "./fixtures/home-reminder.ts";

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { parseEngineDashboardCard } = await import("../src/ui/home/inbox.tsx");
const { decisionQueue, queueMoves, urgentMailCount } = await import("../src/ui/home/move-queue.ts");
const { tuesday } = await import("../src/ui/home/vendor-focus.tsx");
test.after(() => hook.deregister());

test("Tuesday starts at eight Central and excludes noon in both seasons", () => {
  for (const [instant, active] of [
    ["2026-12-15T13:59Z", false],
    ["2026-12-15T14:00Z", true],
    ["2026-12-15T18:00Z", false],
    ["2026-06-16T13:00Z", true],
    ["2026-06-16T16:59Z", true],
    ["2026-06-16T17:00Z", false],
    ["2026-06-17T14:00Z", false],
  ] as const)
    assert.equal(tuesday.automatic(new Date(instant)), active, instant);
});

test("urgent proposals move once to the inbound email decision and disappear with that decision", () => {
  const id = homeReminder.source_id;
  const card = {
    ...parseEngineDashboardCard(
      {
        ...homeReminder,
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
        source_type: "email_proposal",
        tile: "inbox",
        kind_label: "Suggestion",
        primary_action: "Review suggestions",
        item_id: "suggestion:" + id,
        card_id: "suggestion:" + id,
        suggestions: [
          { id, version: 1 },
          { id: homeReminder.deal_id, version: 1 },
        ],
      },
      {},
    ),
    urgent_mail_ids: [id],
    dashboard_tile: "inbox" as const,
  };
  const tiles = { reminders: [], inbox: [card], waiting: [] };
  const { tiles: left, decisions } = decisionQueue(tiles, {
    withdrawn: [],
    handled: [],
    decisions: [
      {
        kind: "inbound",
        key: "inbound",
        digest: "version",
        deal_id: homeReminder.deal_id,
        source: { kind: "email", activity_id: id },
        covered: [{ kind: "proposal", id, version: 1 }],
        comparisons: [],
        questions: [],
        effects: [],
        reason: "Reply",
        basis_hash: null,
        evidence: [],
      },
    ],
  });
  const moves = queueMoves(left, [], [], [], "2026-12-15", "Dell", [], [], decisions);
  assert.equal(urgentMailCount(tiles.inbox, moves), 1);
  assert.equal(
    urgentMailCount(
      tiles.inbox,
      moves.filter((m) => m.kind !== "decision"),
    ),
    0,
  );
  assert.equal(urgentMailCount(tiles.inbox, queueMoves(tiles, [], [], [], "2026-12-15", "Dell")), 1);
});
