import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { businessDay } from "../src/ui/js/business-date.ts";
import { homeReminder, homeReminderDashboard } from "../test/fixtures/home-reminder.ts";
import { appAssetSnapshot } from "./fixture-app-assets.ts";
import { type Descriptor, startWorkerFixture } from "./fixture-http.ts";
import { v2StatesFixtureRoutes } from "./v2-states-fixture.ts";

const repository = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const selected = process.env.DOCTORCRE_FIXTURE_ROOT && (await realpath(process.env.DOCTORCRE_FIXTURE_ROOT));
const assets = new Map<string, Descriptor>(
  await appAssetSnapshot(selected && selected !== repository ? selected : undefined),
);
assets.set("/api/engine/home/today", {
  contentType: "application/json",
  body: JSON.stringify({
    ok: true,
    schema_version: "home-today.v1",
    today: businessDay(),
    viewer: "joe",
    meetings: { state: "empty", items: [] },
    reminders: { state: "empty", late: [], upcoming: [] },
  }),
});
assets.set("/api/engine/home/inbox", {
  contentType: "application/json",
  body: JSON.stringify({
    ...homeReminderDashboard,
    reminders: { count: 1, items: [{ ...homeReminder, due_on: null }] },
  }),
});
assets.set("/api/engine/weekly-reviews", { contentType: "application/json", body: JSON.stringify({ items: [] }) });
const chats = ["Sample lease chat", "Sample timing chat"].map((title, index) => ({
  id: `11111111-1111-4111-8111-11111111111${index}`,
  title,
  created_at: "2026-11-15T18:00:00Z",
}));
const partner = {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/home/vendor-focus")
      return Response.json({ active: false, day: businessDay(), now: new Date().toISOString(), disposition: null });
    if (path === "/api/engine/deals")
      return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
    if (path === "/api/engine/doc/deal-decisions") return Response.json({ decisions: [], withdrawn: [], handled: [] });
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations: chats, next_before: null });
    if (path === "/api/engine/territory-radar/snapshot") return new Response(null, { status: 204 });
    if (path === "/api/engine/territory-radar")
      return Response.json({
        schema_version: "territory-radar-feed.v1",
        items: [],
        next_before: null,
        sources: { enabled: 0, ok_last_run: 0, failed_last_run: 0, last_run_finished_at: null },
      });
    const conversation = chats.find((chat) => path === `/api/engine/doc/conversations/${chat.id}`);
    if (conversation)
      return Response.json({
        conversation,
        turns: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            idempotency_key: "33333333-3333-4333-8333-333333333333",
            position: 1,
            created_at: conversation.created_at,
            question: conversation.title,
            state: "answered",
            context: null,
            draft_review: null,
            waiting_reason: null,
            answer: { kind: "answer", text: "Here is the synthetic answer.", sources: [], proposal: null },
            confirmation: null,
          },
        ],
      });
    return new Response(null);
  },
};
for (const [path, asset] of await v2StatesFixtureRoutes()) assets.set(path, asset);
const server = await startWorkerFixture({
  routes: assets,
  demo: true,
  port: Number(process.env.PORT || 8787),
  env: {
    APP_ENV: "fixture",
    GIT_SHA: "0".repeat(40),
    PARTNER_APP: partner,
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
  },
});
console.log(`DoctorCRE fixture server: ${server.origin}`);
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close().then(() => process.exit(0)));
