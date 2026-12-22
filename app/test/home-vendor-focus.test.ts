import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createQaDispatcher } from "../scripts/qa-fixture-dispatch.ts";
import { ownedServer } from "./fixture-probe.ts";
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
const { tuesday, vendorFocusRead } = await import("../src/ui/home/vendor-focus.tsx");
test.after(() => hook.deregister());

const autoVendorFocus = "/api/engine/home/vendor-focus?entry=auto";

test("QA fixture returns inactive Vendor Focus for the automatic Home request", async () => {
  const dispatch = createQaDispatcher({ seed: {}, assets: new Map() });
  const origin = "http://fixture.test";
  const session = await dispatch(
    new Request(origin + "/api/test/seed", {
      method: "POST",
      body: JSON.stringify({ namespace: "vendor-focus" }),
    }),
  );
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  const response = await dispatch(new Request(origin + autoVendorFocus, { headers: { cookie } }));
  assert.equal(response.status, 200);
  assert.equal(vendorFocusRead.parse(await response.json()).active, false);
});

test("App fixture serves inactive Vendor Focus for the automatic Home request", { timeout: 60_000 }, async (t) => {
  const server = await ownedServer();
  t.after(server.stop);
  const response = await fetch(server.url + autoVendorFocus);
  assert.equal(response.status, 200);
  assert.equal(vendorFocusRead.parse(await response.json()).active, false);
});

test("Vendor Focus reads imported vendor, contact and peer IDs and refuses malformed ones", () => {
  // PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
  const imported = (n: number) => `00000000-0000-9000-0000-${String(n).padStart(12, "0")}`;
  const person = (n: number) => ({
    id: imported(n),
    name: "Example",
    contact_id: imported(n + 1),
    contact_name: "Example",
  });
  const endpoint = (vendor_id: string) => ({ vendor_id, contact_id: imported(2), version: "a".repeat(64) });
  const service = { slug: "lender", label: "Lender" };
  const read = (vendor_id: string, peer_id: string) => ({
    active: true,
    day: "2026-12-15",
    now: "2026-12-15T14:00:00Z",
    disposition: null,
    progress: { meetings: 0, intros: 0, follow_ups: 0 },
    meetings: {
      items: [
        {
          target: { kind: "vendor_meeting", ...endpoint(vendor_id) },
          source_links: [],
          people: [person(1)],
          why: { want_to_meet: true, opportunity: false, relationship_level: null, reason: "due", last_contact: null },
          slot: null,
          other: null,
        },
      ],
      next: null,
    },
    intros: {
      items: [
        {
          target: {
            kind: "vendor_intro",
            ...endpoint(vendor_id),
            peer: { kind: "vendor", id: peer_id, contact_id: imported(4) },
          },
          source_links: [],
          people: [person(1), person(3)],
          why: {
            kind: "vendor",
            services: [service, service],
            territory: { id: "t", name: "Example" },
            both_refer: false,
          },
        },
        {
          target: {
            kind: "vendor_intro",
            ...endpoint(vendor_id),
            peer: {
              kind: "client",
              id: peer_id,
              contact_id: imported(4),
              deal_id: crypto.randomUUID(),
              todo: "Example",
            },
          },
          source_links: [],
          people: [person(1), person(3)],
          why: { kind: "client", phase: "loi", need: "Example", service, market: { id: "m", name: "Example" } },
        },
      ],
      next: null,
    },
    quiet_excluded: [],
    directions: [],
    notifications: { meetings: [], intros: [] },
  });
  assert.ok(vendorFocusRead.safeParse(read(imported(1), imported(3))).success);
  assert.equal(vendorFocusRead.safeParse(read("not-a-uuid", imported(3))).success, false);
  assert.equal(vendorFocusRead.safeParse(read(imported(1), "not-a-uuid")).success, false);
});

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
