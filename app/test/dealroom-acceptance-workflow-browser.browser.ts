import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { Locator } from "playwright";
import { returnToTab, settles } from "./browser-harness.ts";

const {
  handleDoctorcreRequest,
}: {
  handleDoctorcreRequest(
    request: Request,
    env: Record<string, unknown>,
    context?: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response>;
} = await import(import.meta.resolve("../src/worker.ts"));

import type { Page, Route } from "playwright";
import { record, required } from "./test-values.ts";

function seenChangeId(value: unknown): unknown {
  return record(value) ? value.change_id : undefined;
}
function noReview(): ReviewItem["reviewed"] {
  return null;
}
function requestBody(buffer: Buffer | null): BodyInit | null {
  return buffer === null ? null : new Uint8Array(buffer);
}

type ReviewItem = {
  party_id?: string | undefined;
  deal_id?: string | undefined;
  reviewed?: { review_id: string; by: string; at: string } | null | undefined;
  seen_change_id?: number | undefined;
  next_step?: unknown;
  next_date?: unknown;
  follow_ups?: { what?: string; display_title?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

type NextAction = {
  id: string;
  title?: string | undefined;
  description?: string | undefined;
  due_on?: string | undefined;
  change_id?: number;
  [key: string]: unknown;
};

type Write = {
  seen_change_id?: unknown;
  phase?: { to?: string; on?: string; reason?: unknown };
  fields?: { closed_value?: unknown };
  name?: unknown;
  client_id?: unknown;
  kind?: unknown;
  reason?: unknown;
  renews_lease_id?: unknown;
  path?: unknown;
  body?: unknown;
  id?: unknown;
  base_version?: unknown;
  [key: string]: unknown;
};

// v2 controls are 28px on a fine pointer (tokens.css sets --touch to 28px there) and 44px on touch.
const controlFloor = (width: number) => (width > 760 ? 28 : 44);

import {
  dealPages,
  evidence,
  useDealroomAcceptanceArtifact as loadDealroomAcceptanceArtifact,
  origin,
  outDir,
  startDealFixture,
} from "./dealroom-acceptance-fixture.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

loadDealroomAcceptanceArtifact();

async function showArchive(page: Page, name: string) {
  await page.getByRole("button", { name: "Display options" }).click();
  await page.getByRole("button", { name, exact: true }).click();
}

for (const width of [1440, 390])
  test(`National account cards open the deal and show the engine's attention at ${width}px`, async (t) => {
    const { origin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Paris" });
    let undoModuleReads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/js/ui-automatic-phase-undo.generated.js") undoModuleReads++;
    });
    await page.clock.setFixedTime(new Date("2026-11-19T01:00:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `national-rows-${width}`, viewer: "joe", reset: true },
    });
    const account = crypto.randomUUID();
    const receipt = {
      source: "copied",
      automatic: true,
      event_id: crypto.randomUUID(),
      phase: "legal",
      prior_phase: "research",
      evidence_date: "2026-10-19",
    };
    const deal = {
      id: crypto.randomUUID(),
      name: "Example Clinic Expansion",
      phase: "legal",
      owner: "joe",
      seen: 1,
      phase_change: receipt,
      account_client_id: account,
      market: "Market unspecified in source",
      next_date: "2026-11-17",
      next_step: "Review the floor plan",
      attention: { reason: "A next step is late.", since: "2026-11-18" },
      open_actions: [
        { id: crypto.randomUUID(), owner: "joe", description: "Review the floor plan", due_on: "2026-11-17" },
      ],
    };
    const closing = {
      ...deal,
      id: crypto.randomUUID(),
      name: "Example Dental Office",
      phase: "closing",
      phase_change: null,
      attention: null,
      needs_attention: true,
      market: "Example City",
      next_date: "2026-11-23",
      next_step: "Sign the lease",
      open_actions: [{ id: crypto.randomUUID(), owner: "joe", description: "Sign the lease", due_on: "2026-11-23" }],
    };
    const writes: unknown[] = [];
    const undos = [];
    let savesOn = false;
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          key === "deals-from-engine" || (savesOn && key === "deals-saves-from-engine") ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals")
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [deal, closing],
              accounts: [
                { account_client_id: account, account_name: "Example National Account", account_owner: "joe" },
              ],
            });
          if (path === `/api/engine/deals/${deal.id}`)
            return Response.json({ ...deal, deal_id: deal.id, email_follow_ups: [] });
          if (path === `/api/engine/deals/${deal.id}/phase/undo`) {
            const { idempotency_key, ...change } = await request.json();
            assert.match(idempotency_key, /^[a-f\d-]{36}$/i);
            assert.deepEqual(change, { event_id: receipt.event_id, base_version: deal.seen });
            undos.push(change);
            Object.assign(deal, { phase: receipt.prior_phase, phase_change: null, seen: deal.seen + 1 });
            return Response.json({ deal_id: deal.id, phase: deal.phase, phase_changed_at: "2026-11-19T15:01:00Z" });
          }
          writes.push(path);
          return Response.json({ deal_id: deal.id, change_id: ++deal.seen });
        },
      },
    };
    await page.route("**/mcp", async (route: Route) => {
      const request = route.request();
      if (
        !["deal-room-board", "get-deal-room", "patch-deal-field", "undo-automatic-phase-move"].includes(
          request.postDataJSON()?.params?.name,
        )
      )
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });

    const accountUrl = `${origin}/deals?view=national&mode=live`;
    const openAccount = () => page.getByRole("button", { name: /Example National Account/ }).click();
    const card = (name: string) => page.locator("#accountKanban .account-deal-card").filter({ hasText: name });
    await page.goto(accountUrl);
    assert.ok(await page.getByRole("link", { name: "Local Deals", exact: true }).isVisible());
    await openAccount();
    const first = card(deal.name);
    await first.waitFor();
    assert.equal(await first.locator("xpath=parent::*").getAttribute("data-column"), "legal");
    assert.match(await renderedText(first), /No market recorded/);
    assert.match(await renderedText(card(closing.name)), /Example City/);
    assert.equal(await page.locator("#accountGrid").isHidden(), true);
    assert.equal(await page.locator("#stats").isHidden(), true);
    assert.match(await renderedText(page.getByRole("button", { name: "Open deals", exact: true })), /Open deals\s+2/);
    await first.getByText("Needs attention", { exact: true }).click();
    await page.getByRole("heading", { name: deal.name, exact: true }).waitFor({ timeout: 5000 });
    const market = page.locator("#workspaceFacts").getByText("Market", { exact: true }).locator("..").locator("dd");
    assert.equal(await renderedText(market), "No market recorded");
    assert.deepEqual(writes, []);

    await page.getByRole("button", { name: "Back to deals", exact: true }).click();
    await first.waitFor({ timeout: 5000 });
    const accountLocation = new URL(page.url());
    assert.equal(accountLocation.searchParams.get("view"), "national");
    assert.equal(accountLocation.searchParams.get("account"), account);
    savesOn = true;
    await page.reload();
    await first.waitFor();
    await page.locator("#boardSection").screenshot({ path: join(evidence, `national-account-${width}.png`) });
    const filter = page.getByLabel("Deal filter", { exact: true });
    assert.equal(
      await card(closing.name).getByText("Needs attention", { exact: true }).count(),
      0,
      "a stored flag is not attention",
    );
    await filter.selectOption({ label: "Needs attention" });
    await card(closing.name).waitFor({ state: "detached" });
    assert.equal(await first.count(), 1);
    await filter.selectOption({ label: "Active" });
    await card(closing.name).waitFor();
    assert.deepEqual(writes, []);
    assert.equal(undoModuleReads, 0);
    await first.getByRole("button", { name: deal.name, exact: true }).click();
    const panel = page.locator("#recordPanel");
    await panel.locator(".deal-path").waitFor({ state: "attached" });
    // Automatic moves stay off the deal page, so it offers no Undo and never loads the Undo module.
    assert.equal(await panel.getByRole("button", { name: "Undo", exact: true }).count(), 0);
    assert.equal(undos.length, 0);
    assert.equal(undoModuleReads, 0);
    await page.getByRole("button", { name: "Back to deals", exact: true }).click();
    await first.waitFor();
    await page.getByRole("button", { name: /All national accounts/ }).click();
    assert.equal(new URL(page.url()).searchParams.has("account"), false);
    await page.reload();
    await page.getByRole("button", { name: /Example National Account/ }).waitFor();
  });

const nationalLayouts: [number, number, string][] = [
  [1280, 800, "closed"],
  [1280, 800, "open"],
  [1440, 900, "closed"],
  [1440, 900, "open"],
  [390, 844, "closed"],
];
for (const [width, height, today] of nationalLayouts) {
  test(`a national account on the engine fits one screen at ${width}px with Today ${today}`, async (t) => {
    const phone = width < 600;
    const page = await dealPages(t).newPage({
      viewport: { width, height },
      timezoneId: "America/Chicago",
      reducedMotion: "reduce",
      ...(phone ? { isMobile: true, hasTouch: true } : {}),
    });
    await page.addInitScript((today) => localStorage.setItem("doctorcre:today:/deals?view=national", today), today);
    await page.clock.setFixedTime(new Date("2026-11-19T18:00:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `engine-national-fit-${width}-${today}`, viewer: "joe", reset: true },
    });
    const account = crypto.randomUUID();
    const deal = <T extends object>(name: string, fields: T = Object()) => ({
      id: crypto.randomUUID(),
      name,
      phase: "research",
      seen: 1,
      owner: "joe",
      account_client_id: account,
      workspace_kind: "national_account",
      market: "Example City",
      next_step: "Call the landlord",
      next_date: "2026-11-24",
      ...fields,
    });
    const step = crypto.randomUUID();
    const flagged = deal("Example Flagged Late Deal", {
      attention: { reason: "A next step is late.", since: "2026-11-18" },
      next_date: "2026-11-17",
      open_actions: [
        {
          id: step,
          owner: "joe",
          due_on: "2026-11-17",
          item_id: `next_action:${step}`,
          description: "Call the landlord",
        },
      ],
    });
    const deals = [flagged, deal("Example Quiet Deal"), deal("Example Closing Deal", { phase: "closing" })];
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async () =>
          Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals,
            accounts: [{ account_client_id: account, account_name: "Example National Account", account_owner: "dell" }],
          }),
      },
    };
    await page.route("**/mcp", async (route: Route) => {
      const request = route.request();
      if (request.postDataJSON()?.params?.name !== "deal-room-board") return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });
    await page.goto(`${origin}/deals?view=national&mode=live&account=${account}`);
    const board = page.locator("#accountKanban");
    const card = board.locator(".account-deal-card").filter({ hasText: flagged.name });
    await card.waitFor();
    await page.mouse.move(0, height - 1);
    await page.screenshot({ path: join(evidence, `national-account-engine-${width}-today-${today}.png`) });
    assert.equal(await board.locator(".account-stage").count(), 7);
    assert.equal(await card.getByText("Needs attention", { exact: true }).isVisible(), true);
    assert.equal(await page.getByLabel("Deal filter").inputValue(), "active");
    assert.equal(await page.locator("footer #nationalUpdated").textContent(), "Updated 12:00 PM");
    assert.equal(await page.locator("#appTopbar #nationalUpdated, #appToolsSlot #nationalUpdated").count(), 0);
    assert.equal(await page.locator("#appToday").isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const closedTab = page.locator("#appTabsSlot").getByRole("button", { name: "Closed deals", exact: true });
    await closedTab.scrollIntoViewIfNeeded();
    const closedBox = await closedTab.boundingBox();
    assert.ok(required(closedBox).x >= 0 && required(closedBox).x + required(closedBox).width <= width);
    if (!phone) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), false);
      assert.ok(required(await board.boundingBox()).height > 280);
    }
  });
}

for (const width of [1440, 390])
  test(`National Accounts saves inline changes and requires a closing outcome at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 } });
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: "engine-national-fields", viewer: "joe", reset: true },
    });
    const id = "00000000-0000-4000-8000-000000000071";
    const account = "00000000-0000-4000-8000-000000000072";
    await page.clock.setFixedTime(new Date("2026-11-19T18:00:00Z"));
    const name = "Example Market Deal";
    const row = {
      id,
      name,
      phase: "research",
      seen: 23,
      owner: "joe",
      account_client_id: account,
      workspace_kind: "national_account",
      market: " market unspecified ",
    };
    const writes: Write[] = [];
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          if (new URL(request.url).pathname === `/api/engine/deals/${id}`)
            return Response.json({ ...row, deal_id: id, email_follow_ups: [] });
          if (request.method === "GET")
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: ["dead", "closed"].includes(row.phase) ? [] : [row],
              accounts: [
                { account_client_id: account, account_name: "Example National Account", account_owner: "joe" },
              ],
            });
          assert.equal(new URL(request.url).pathname, `/api/engine/deals/${id}/changes`);
          const body = await request.json();
          writes.push(body);
          if (writes.length === 1) {
            row.seen++;
            row.phase = "negotiation";
            return Response.json({ error: "version_conflict" }, { status: 409 });
          }
          row.phase = body.phase.to;
          return Response.json({ deal_id: id, change_id: ++row.seen });
        },
      },
      CARR: { fetch: async () => new Response(null, { status: 502 }) },
    };
    await page.route("**/mcp", async (route: Route) => {
      const request = route.request(),
        body = request.postDataJSON();
      if (!["deal-room-board", "get-deal-room", "patch-deal-field", "update-deal"].includes(body?.params?.name))
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: JSON.stringify(body),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });
    await page.goto(`${origin}/deals?view=national&mode=live`);
    await page.getByRole("button", { name: /Example National Account/ }).click();
    await page.locator("#search").fill(name);
    const phase = page.getByLabel(`Phase for ${name}`);
    await phase.focus();
    await phase.selectOption("Legal");
    await page
      .getByText("This deal changed. Reload the deal before saving.", { exact: true })
      .waitFor({ timeout: 5000 });
    await phase
      .locator("option:checked")
      .filter({ hasText: "Negotiating" })
      .waitFor({ state: "attached", timeout: 5000 });
    await phase.selectOption("Legal");
    await page.getByText(`${name} updated`, { exact: true }).waitFor();
    assert.deepEqual(
      writes.map(({ seen_change_id, phase }) => [seen_change_id, phase]),
      [
        [23, { from: "research", to: "legal" }],
        [24, { from: "negotiation", to: "legal" }],
      ],
    );
    assert.equal(await phase.inputValue(), "Legal");
    const dialog = page.getByRole("dialog", { name: `Close ${name}` });
    const openClosing = async () => {
      await phase.selectOption("Closed");
      await dialog.waitFor({ timeout: 5000 });
      assert.equal(await dialog.getByLabel("Won", { exact: true }).isChecked(), false);
      assert.equal(await dialog.getByLabel("Lost", { exact: true }).isChecked(), false);
      assert.equal(await dialog.getByLabel("Paused", { exact: true }).isVisible(), false);
      assert.equal(writes.length, 2);
    };
    await openClosing();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await page.getByRole("button", { name: "Back to deals", exact: true }).click();
    await page.locator("#accountKanban").getByRole("button", { name, exact: true }).waitFor();
    await page.locator("#search").fill(name);
    await phase.waitFor({ timeout: 5000 });
    const card = page.getByRole("row").filter({ hasText: name });
    await card.getByText("No market recorded", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await phase.inputValue(), "Legal");
    await openClosing();
    const outcome = width === 1440 ? "Won" : "Lost";
    await dialog.getByLabel(outcome, { exact: true }).check();
    if (outcome === "Lost") await dialog.locator("#completionLostReason").fill("Example plans changed");
    await dialog.screenshot({ path: join(evidence, `national-close-${width}.png`) });
    await dialog.getByRole("button", { name: "Save outcome" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 5000 });
    assert.equal(writes.length, 3);
    assert.equal(required(writes[2]).seen_change_id, 25);
    assert.deepEqual(required(writes[2]).phase, {
      from: "legal",
      to: outcome === "Won" ? "closed" : "dead",
      on: "2026-11-19",
      ...(outcome === "Lost" && { reason: "Example plans changed" }),
    });
  });

for (const width of [1440, 390])
  test(`Add deal and Won or Lost save through the new database switch at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 }, timezoneId: "America/Chicago" });
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `engine-deals-${width}`, viewer: "joe", reset: true },
    });
    const clientId = "00000000-0000-4000-8000-000000000040";
    const deals = new Map();
    const writes: Write[] = [];
    let savesOn = false;
    const personId = "00000000-0000-4000-8000-000000000041";
    const leaseId = "00000000-0000-4000-8000-000000000042";
    const otherLeaseId = "00000000-0000-4000-8000-000000000043";
    const leaseReads: unknown[] = [];
    let leasesAvailable = true;
    const refusals: [string, unknown, string][] = [
      [
        "Client role",
        { error: "database_refused_the_statement", rule: "deal_party_client_is_a_client" },
        "Choose an existing client.",
      ],
      [
        "Market",
        { error: "database_refused_the_statement", rule: "deal_market_id_fkey" },
        "Choose an existing market.",
      ],
      [
        "Renewal",
        { error: "database_refused_the_statement", rule: "deal_renews_lease_id_fkey" },
        "Choose an existing lease to renew.",
      ],
      ["Duplicate", { error: "deal_name_exists" }, "A deal with this name already exists."],
      ...["invalid_field_value", "unknown_owner", "version_conflict"].map((error): [string, unknown, string] => [
        error,
        { error },
        "Check the deal details and try again.",
      ]),
    ];
    const earlyDate = "2026-01-01";
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          key === "deals-from-engine" || (key === "deals-saves-from-engine" && savesOn) ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          const id = url.pathname.split("/")[4];
          if (url.pathname === "/api/engine/parties/search") {
            assert.equal(url.searchParams.get("role"), "client");
            assert.equal(url.searchParams.has("kind"), false);
            const query = url.searchParams.get("query");
            if (query === "Example Unavailable") return Response.json({}, { status: 503 });
            const parties = ["person", "company"]
              .map((kind) => ({
                id: kind === "person" ? personId : clientId,
                display_name: "Example Practice",
                kind,
                city: kind === "person" ? null : "Austin",
                deal_count: kind === "person" ? 1 : 3,
                is_national_account: kind === "company",
              }))
              .filter((party) => party.display_name.startsWith(required(query)));
            return Response.json({ parties });
          }
          if (url.pathname.endsWith("/leases")) {
            leaseReads.push(id);
            if (!leasesAvailable) return Response.json({}, { status: 503 });
            return Response.json(
              id === clientId
                ? [
                    {
                      lease_id: leaseId,
                      address: "10 Example Road",
                      expiration_on: "2031-06-01",
                      renewed_by: { deal_id: personId, name: "Example Earlier Renewal" },
                    },
                    { lease_id: otherLeaseId, address: "20 Example Road", expiration_on: null, renewed_by: null },
                  ]
                : [],
            );
          }
          if (url.pathname === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
          if (request.method === "GET") {
            if (id) return Response.json({ ...deals.get(id), deal_id: id });
            const rows = [...deals.values()];
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: rows.filter((row) => !row.outcome),
              closed_deals: rows.filter((row) => row.outcome === "won"),
              lost_deals: rows.filter((row) => row.outcome === "lost"),
              accounts: [
                {
                  account_client_id: clientId,
                  account_name: "Example National Account",
                  account_owner: "joe",
                  base_version: 0,
                  open_deals: 0,
                  overdue_deals: 0,
                  parked_deals: 0,
                },
              ],
            });
          }
          const body = await request.json();
          writes.push(body);
          if (new URL(request.url).pathname === "/api/engine/activities") {
            const deal = deals.get(body.about[0].deal_id);
            deal.thread = [{ kind: "note", text: body.summary, created_at: body.happened_at }];
            return Response.json({ activity_id: crypto.randomUUID() }, { status: 201 });
          }
          if (!id) {
            const refusal = refusals.find(([name]) => body.name === `Example ${name}`);
            if (refusal) return Response.json(refusal[1], { status: 422 });
            const dealId = crypto.randomUUID();
            deals.set(dealId, {
              id: dealId,
              name: body.name,
              client_name: "Example Practice",
              owner: body.owner,
              phase: body.phase,
              seen: 1,
              kind: body.kind,
              type: body.kind || body.reason,
              reason: body.reason,
            });
            return Response.json({ deal_id: dealId, change_id: 1 }, { status: 201 });
          }
          if (body.phase.on === earlyDate)
            return Response.json({ error: "invalid_field_value", fields: ["phase"] }, { status: 400 });
          deals.set(id, {
            ...deals.get(id),
            seen: 2,
            phase: body.phase.to,
            closed_on: body.phase.on,
            outcome: body.phase.to === "closed" ? "won" : "lost",
            lost_reason: body.phase.reason,
            closed_value: body.fields?.closed_value?.toFixed(2),
          });
          return Response.json({ deal_id: id, change_id: 2 });
        },
      },
      CARR: { fetch: async () => new Response(null, { status: 502 }) },
    };
    await page.route(/\/(mcp|api\/engine\/.*)(\?.*)?$/, async (route: Route) => {
      const request = route.request();
      const body = request.postDataJSON();
      if (
        body &&
        !["deal-room-board", "get-deal-room", "new-deal", "update-deal", "add-deal-note"].includes(body.params?.name)
      )
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          ...(request.postData() === null ? {} : { body: request.postData() }),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });

    savesOn = true;
    await page.goto(`${origin}/deals?mode=live`);
    await page.waitForFunction(() => document.getElementById("boardLive")?.textContent === "0 open");
    await page.getByRole("button", { name: "Add deal", exact: true }).click();
    await page.getByLabel("Deal name").fill("Example Unmatched Deal");
    const dialog = page.getByRole("dialog", { name: "Add deal" });
    const clientInput = dialog.getByRole("textbox", { name: "Client", exact: true });
    const create = dialog.getByRole("button", { name: "Create deal" });
    const kind = dialog.getByLabel("Deal kind");
    const reason = dialog.getByLabel("Deal reason");
    const lease = dialog.getByLabel("Lease to renew");
    const company = dialog.getByRole("button", { name: "Example Practice · Company · Austin · 3 deals" });
    const person = dialog.getByRole("button", {
      name: "Example Practice · Person · No city recorded · 1 deal",
      exact: true,
    });
    assert.equal(await kind.inputValue(), "");
    assert.equal(await reason.inputValue(), "");
    await clientInput.fill("Example Unknown");
    await dialog.getByText("No matching clients.").waitFor();
    await create.click();
    await dialog.getByText("Choose a client from the matches.").waitFor();
    await clientInput.fill("Example Unavailable");
    await dialog.getByText("Search is unavailable. Try again.").waitFor();
    await clientInput.fill("Example Pra");
    await reason.selectOption("renewal");
    await person.waitFor();
    await dialog.screenshot({ path: join(evidence, `engine-client-matches-${width}.png`) });
    await person.click();
    await dialog.getByText("No leases found for this client.").waitFor();
    await clientInput.fill("Example");
    leasesAvailable = false;
    await company.click();
    await dialog.getByText("Could not load leases.").waitFor();
    leasesAvailable = true;
    await dialog.getByRole("button", { name: "Retry" }).click();
    await lease
      .locator("option")
      .filter({ hasText: "10 Example Road · Expires Sun, Jun 1, 2031 · already renewed by Example Earlier Renewal" })
      .waitFor({ state: "attached" });
    assert.equal(
      await lease.locator(`option[value="${otherLeaseId}"]`).textContent(),
      "20 Example Road · Expiration not recorded",
    );
    assert.deepEqual(leaseReads, [personId, clientId, clientId]);
    assert.equal(await lease.evaluate((control) => control.matches(":invalid")), true);
    await create.click();
    assert.equal(writes.length, 0);
    await lease.selectOption(leaseId);
    await clientInput.fill("Example Pra");
    await company.click();
    await lease.locator(`option[value="${leaseId}"]`).waitFor({ state: "attached" });
    assert.equal(await lease.inputValue(), "");
    await reason.selectOption("relocation");
    assert.equal(await lease.count(), 0);
    await reason.selectOption("renewal");
    await lease.selectOption(leaseId);
    if (width === 390) {
      await dialog.getByText("Already renewed by Example Earlier Renewal", { exact: true }).waitFor();
      await lease.selectOption(otherLeaseId);
      assert.equal(await dialog.getByText("Already renewed by Example Earlier Renewal", { exact: true }).count(), 0);
      await lease.selectOption(leaseId);
    }
    await kind.selectOption("lease");
    await dialog.getByLabel("Deal name").fill("Example Renewal Deal");
    const [formBox, createBox] = await Promise.all([dialog.boundingBox(), create.boundingBox()]);
    assert.ok(
      required(createBox).y + required(createBox).height <= required(formBox).y + required(formBox).height,
      `Create deal stays within the dialog (${required(createBox).y + required(createBox).height} / ${required(formBox).y + required(formBox).height})`,
    );
    await dialog.screenshot({ path: join(evidence, `engine-renewal-${width}.png`) });
    await create.click();
    await page.getByRole("button", { name: "Example Renewal Deal", exact: true }).click();
    await page.getByRole("heading", { name: "Example Renewal Deal", exact: true }).waitFor();
    assert.partialDeepStrictEqual(writes.shift(), {
      client_id: clientId,
      kind: "lease",
      reason: "renewal",
      renews_lease_id: leaseId,
    });
    await page.getByRole("button", { name: "Back to deals" }).click();
    await page.getByRole("button", { name: "Add deal", exact: true }).click();

    for (const [name, , hint] of refusals) {
      await dialog.getByLabel("Deal name").fill(`Example ${name}`);
      await clientInput.fill("Example");
      await company.click();
      await reason.selectOption(name === "Renewal" ? "renewal" : "start_up");
      if (name === "Renewal") await lease.selectOption(leaseId);
      await create.click();
      await dialog.getByText(hint, { exact: true }).waitFor();
      assert.equal(await dialog.getByLabel("Deal name").isEnabled(), true);
    }
    writes.splice(0);

    for (const outcome of ["Won", "Lost"]) {
      const name = `Example ${outcome} Deal`;
      await page.getByLabel("Deal name").fill(name);
      await clientInput.fill("Example");
      await company.click();
      await reason.selectOption(outcome === "Won" ? "" : "start_up");
      if (outcome === "Won") await page.getByLabel("Notes", { exact: true }).fill("Example opening note");
      await page.getByRole("button", { name: "Create deal" }).click();
      await page.getByRole("button", { name, exact: true }).click();
      if (outcome === "Won") {
        await page.getByRole("button", { name: "All activity" }).click();
        const activity = page.getByRole("dialog", { name: "Activity" });
        await activity
          .getByRole("region", { name: "Deal notes" })
          .getByText("Example opening note", { exact: true })
          .waitFor();
        await activity.getByRole("button", { name: "Close", exact: true }).click();
      }
      const path = page.getByRole("region", { name: "Deal path" });
      await path.waitFor();
      const later = path.getByText(/later phases$/);
      if (await later.isVisible()) await later.click();
      await path.getByRole("button", { name: "Closed", exact: true }).click();
      const closeAsk = path.getByRole("form", { name: "Close this deal" });
      assert.equal(await closeAsk.getByLabel("Paused", { exact: true }).count(), 0);
      await closeAsk.getByText(outcome, { exact: true }).click();
      if (outcome === "Lost") {
        await closeAsk.getByRole("button", { name: "Close deal" }).click();
        await closeAsk.getByText("Enter the reason the deal was lost.", { exact: true }).waitFor();
        await closeAsk.getByLabel("Reason the deal was lost").fill("The client chose another site");
      } else await closeAsk.getByLabel("Closed value (optional)").fill("1000");
      const date = closeAsk.getByLabel("Closed on", { exact: true });
      const today = await date.inputValue();
      assert.equal(await date.getAttribute("max"), today);
      await date.fill(earlyDate);
      await closeAsk.getByRole("button", { name: "Close deal" }).click();
      await closeAsk
        .getByRole("status")
        .getByText("Choose a closing date between the day the deal reached its current phase and today.", {
          exact: true,
        })
        .waitFor();
      if (width === 390) await page.locator(".toast").waitFor({ state: "detached" });
      await date.fill(today);
      await page.screenshot({ path: join(evidence, `engine-${outcome.toLowerCase()}-dialog-${width}.png`) });
      await closeAsk.getByRole("button", { name: "Close deal" }).click({ timeout: 5000 });
      await page.getByText(`Deal marked ${outcome.toLowerCase()}`, { exact: true }).first().waitFor();
      await page.getByRole("button", { name: "Back to deals" }).click();
      await showArchive(page, outcome === "Won" ? "Closed deals" : "Lost deals");
      const archived = page.getByRole("button", { name, exact: true });
      await archived.waitFor();
      assert.equal(await archived.count(), 1);
      assert.equal(
        await page.locator("#closedCount").textContent(),
        outcome === "Won" ? "1 closed deal" : "1 lost deal",
      );
      if (outcome === "Lost") await page.getByText("The client chose another site", { exact: true }).waitFor();
      await archived.click();
      await page.getByRole("heading", { name, exact: true }).waitFor();
      if (outcome === "Won") await page.getByText("$1,000.00", { exact: true }).waitFor();
      else await page.locator("#workspaceFacts").getByText("Lost", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to deals" }).click();
      if (outcome === "Won") await page.getByRole("button", { name: "Add deal", exact: true }).click();
    }
    assert.equal(writes.length, 7);
    assert.deepEqual(
      writes
        .filter((write) => write.phase?.to && write.phase.on !== earlyDate)
        .map((write) => [required(write.phase).to, write.fields?.closed_value, required(write.phase).reason]),
      [
        ["closed", 1000, undefined],
        ["dead", undefined, "The client chose another site"],
      ],
    );
    assert.ok(writes.filter((write) => write.name).every((write) => write.client_id === clientId));
    assert.deepEqual(
      writes.filter((write) => write.name).map((write) => [write.kind, write.reason, write.renews_lease_id]),
      [
        [undefined, undefined, undefined],
        [undefined, "start_up", undefined],
      ],
    );
    await page.getByRole("button", { name: "Add deal", exact: true }).click();
    await clientInput.fill("Example Pra");
    await dialog.getByRole("link", { name: "Open account", exact: true }).click();
    await page.locator("#workspaceTitle").getByText("Example National Account", { exact: true }).waitFor();
    assert.equal(writes.length, 7, "opening an account does not save a deal");
  });

test("switched-on Deals selects an existing market agent and decides critical dates", async (t) => {
  const page = await dealPages(t).newPage({ viewport: { width: 1280, height: 960 } });
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const [deal, account, person, date, prior, older] = Array.from({ length: 6 }, () => crypto.randomUUID());
  const row = {
    id: deal,
    name: "Example Market Deal",
    phase: "research",
    seen: 1,
    owner: "joe",
    account_client_id: account,
    market_agent: "Previous Agent",
  };
  const critical = { id: date, kind: "lease_end", due_on: "2027-01-02", status: "proposed" };
  const dates = [
    critical,
    {
      id: crypto.randomUUID(),
      kind: "phase_effective_date",
      due_on: "2027-01-01",
      status: "open",
    },
  ];
  let participants = [
    { party_id: prior, role: "market_agent" },
    { party_id: older, role: "market_agent" },
    { party_id: older, role: "market_agent" },
    { party_id: account, role: "listing_side" },
  ];
  const writes: [string, unknown][] = [];
  const partyKeys: unknown[] = [];
  let droppedRemovalReceipt = false;
  let savesOn = false;
  const env = {
    ENGINE_ROUTING: {
      get: async (key: string) =>
        key === "deals-from-engine" || (savesOn && key === "deals-saves-from-engine") ? "on" : null,
    },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const url = new URL(request.url);
        const path = url.pathname;
        if (path === "/api/engine/parties/search") {
          assert.deepEqual(Object.fromEntries(url.searchParams), { kind: "person", query: "Example" });
          return Response.json({
            ok: true,
            schema_version: "party-search.v1",
            parties: [{ id: person, display_name: "Example Market Agent", kind: "person" }],
          });
        }
        if (request.method === "GET")
          return Response.json(
            path.endsWith(required(deal))
              ? { ...row, deal_id: deal, critical_dates: dates, participants, email_follow_ups: [] }
              : {
                  schema_version: "local-deals-board.v2",
                  actor: "joe",
                  deals: [row],
                  accounts: [
                    { account_client_id: account, account_name: "Example National Account", account_owner: "joe" },
                  ],
                },
          );
        const { idempotency_key, ...body } = await request.json();
        assert.match(idempotency_key, /^[\da-f-]{36}$/i);
        writes.push([path, body]);
        if (path.includes("/parties")) partyKeys.push(idempotency_key);
        if (path.endsWith("/parties/remove")) {
          participants = participants.filter((p) => p.party_id !== body.party_id || p.role !== body.role);
          if (body.party_id === older && !droppedRemovalReceipt) {
            droppedRemovalReceipt = true;
            return new Response(null, { status: 503 });
          }
          return Response.json({ deal_id: deal, ...body });
        }
        if (path.endsWith("/parties")) {
          if (participants.some((p) => p.party_id === body.party_id && p.role === body.role))
            return Response.json({ error: "database_refused_the_statement" }, { status: 422 });
          participants.push(body);
          row.market_agent = "Example Market Agent";
          return Response.json({ deal_id: deal, ...body }, { status: 201 });
        }
        if (path.endsWith("/changes")) {
          row.phase = body.phase.to;
          return Response.json({ deal_id: deal, change_id: ++row.seen });
        }
        if (path.endsWith("/critical-dates")) {
          const id = crypto.randomUUID();
          dates.push({ ...body, id, status: "open" });
          return Response.json({ critical_date_id: id, status: "open" }, { status: 201 });
        }
        critical.status = body.resolution || "open";
        return Response.json({ critical_date_id: date, status: critical.status });
      },
    },
    CARR: { fetch: async () => new Response(null, { status: 502 }) },
  };
  await page.request.post(`${origin}/api/test/seed`, {
    data: { namespace: "engine-people-dates", viewer: "joe", reset: true },
  });
  await page.route("**/mcp", async (route: Route) => {
    const request = route.request();
    const body = request.postDataJSON();
    const verb = body?.params?.name;
    if (
      ![
        "deal-room-board",
        "get-deal-room",
        "search-parties-v1",
        "set-market-agent",
        "confirm-critical-date",
        "resolve-critical-date",
        "patch-deal-field",
        "add-critical-date",
        "remove-deal-participant",
      ].includes(verb)
    )
      return route.continue();
    const response = await handleDoctorcreRequest(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: JSON.stringify(body),
      }),
      env,
    );
    return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  });

  await page.goto(`${origin}/deals?deal=${deal}&mode=live`);
  await page.getByRole("button", { name: "Edit details" }).click();
  const dateRow = page.getByRole("region", { name: "Critical dates" });
  await dateRow.waitFor();
  assert.equal(await dateRow.getByRole("button", { name: "Add date" }).count(), 1);
  assert.equal(
    await page.locator(".critical-date").filter({ hasText: "Jan 1, 2027" }).locator(".date-open").textContent(),
    "Phase effective date",
  );
  await page.goto(`${origin}/deals?view=national&mode=live`);
  await page.getByRole("button", { name: /Example National Account/ }).click();
  savesOn = true;
  await page.locator("#search").fill(row.name);
  await page.getByRole("button", { name: "Previous Agent" }).click();
  assert.equal(await page.locator("#dialogTitle").textContent(), "Market agent — Example Market Deal");
  assert.equal(await page.getByText("Current agent: Previous Agent", { exact: true }).isVisible(), true);
  const chooseAgent = async () => {
    await page.getByLabel("Search people").fill("Example");
    await page.getByRole("button", { name: "Find people" }).click();
    const agents = page.getByLabel("Market agent", { exact: true });
    await agents.locator("option").filter({ hasText: "Example Market Agent" }).waitFor({ state: "attached" });
    assert.equal(await agents.locator("option").count(), 2);
    await agents.selectOption({ label: "Example Market Agent" });
  };
  const saveAgent = page.getByRole("button", { name: "Save market agent" });
  await saveAgent.click();
  assert.equal(writes.length, 0);
  await chooseAgent();
  await page.screenshot({ path: join(evidence, "engine-market-agent.png") });
  await saveAgent.click();
  const checkOutcome = page.getByRole("button", { name: "Check outcome", exact: true });
  await checkOutcome.waitFor({ timeout: 5000 });
  await checkOutcome.click();
  await page.getByRole("button", { name: "Example Market Agent", exact: true }).waitFor();
  assert.equal(new Set(partyKeys).size, 3);
  assert.equal(partyKeys[2], partyKeys[3]);
  assert.deepEqual(participants, [
    { party_id: account, role: "listing_side" },
    { party_id: person, role: "market_agent" },
  ]);

  await page.getByRole("button", { name: "Example Market Agent", exact: true }).click();
  await chooseAgent();
  await saveAgent.click();
  await saveAgent.waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(partyKeys.length, 4);

  await page.goto(`${origin}/deals?deal=${deal}&mode=live`);
  await page.getByRole("button", { name: "Edit details" }).click();
  const card = page.locator(".critical-date").filter({ hasText: "Lease expiration" });
  await card.locator(":scope > p").getByText("Jan 2, 2027", { exact: true }).waitFor();
  await card.getByRole("button", { name: "Confirm", exact: true }).click();
  await card.locator("[data-countdown]").waitFor();
  await card.getByRole("button", { name: "Lease expiration" }).click();
  const opened = page.getByRole("dialog", { name: "Lease expiration" });
  await opened.getByText("Jan 2, 2027 · Confirmed", { exact: true }).waitFor();
  await page.screenshot({ path: join(evidence, "engine-critical-date.png") });
  // A confirmed date passes on its own, so Drop is its only resolution.
  assert.equal(await opened.getByRole("button", { name: /Mark (done|passed)/ }).count(), 0);
  await opened.getByRole("button", { name: "Drop" }).click();
  await opened.getByLabel("Reason").fill("Recorded in error");
  await opened.getByRole("button", { name: "Drop" }).click();
  await card.waitFor({ state: "detached" });

  const add = dateRow.getByRole("button", { name: "Add date" });
  assert.equal(await add.count(), 1);
  await add.click();
  const kind = page.getByLabel("Kind", { exact: true });
  await kind.selectOption({ label: "Phase effective date" });
  await page.getByLabel("Date", { exact: true }).fill("2027-01-04");
  const dateSource = page.getByRole("textbox", { name: "Where did this date come from?" });
  const saveDate = page.getByRole("button", { name: "Save critical date", exact: true });
  await dateSource.fill("   ");
  await saveDate.click();
  await page.getByText("Enter where the date came from.", { exact: true }).waitFor();
  assert.equal(writes.filter(([path]) => path.endsWith("/critical-dates")).length, 0);
  await dateSource.fill("Example letter");
  await page.getByLabel("Note (optional)", { exact: true }).fill("Signed by both sides");
  await saveDate.click();
  await page.getByText("Critical date added", { exact: true }).waitFor();
  const added = page.locator(".critical-date").filter({ hasText: "Jan 4, 2027" });
  await added.getByRole("button", { name: "Phase effective date" }).click();
  await added.getByRole("dialog").getByText("Signed by both sides", { exact: false }).waitFor();
  await page.screenshot({ path: join(evidence, "engine-added-phase-date.png") });
  await page.keyboard.press("Escape");

  const dateKinds = [
    ["option_notice", "Option notice", "2027-01-05", "Jan 5, 2027"],
    ["other", "Key date", "2027-01-06", "Jan 6, 2027"],
  ] as const;
  for (const [value, label, day, caption] of dateKinds) {
    if (!(await kind.isVisible())) await add.click();
    await kind.selectOption(value);
    assert.equal(await kind.locator("option:checked").textContent(), label);
    await page.getByLabel("Date", { exact: true }).fill(day);
    await dateSource.fill("Example contract");
    await page.getByLabel("Note (optional)", { exact: true }).fill("Example clause");
    await saveDate.click();
    const card = page.locator(".critical-date").filter({ hasText: caption });
    assert.equal(await card.locator(".date-open").textContent(), label);
    await card.locator(".date-open").click();
    await card.getByRole("dialog").getByText("Example clause", { exact: false }).waitFor();
    await page.keyboard.press("Escape");
  }

  const path = page.getByRole("region", { name: "Deal path" });
  if (!(await path.isVisible())) await page.getByRole("button", { name: "Edit details" }).click();
  await path.getByRole("button", { name: "Site Selection", exact: true }).click();
  await path.getByRole("button", { name: "Move to Site Selection" }).click();
  await path.locator('[aria-current="step"][data-phase="site_selection"]').waitFor();
  assert.deepEqual(writes, [
    [`/api/engine/deals/${deal}/parties`, { party_id: person, role: "market_agent" }],
    [`/api/engine/deals/${deal}/parties/remove`, { party_id: prior, role: "market_agent" }],
    [`/api/engine/deals/${deal}/parties/remove`, { party_id: older, role: "market_agent" }],
    [`/api/engine/deals/${deal}/parties/remove`, { party_id: older, role: "market_agent" }],
    [`/api/engine/critical-dates/${date}/confirm`, {}],
    [`/api/engine/critical-dates/${date}/resolve`, { resolution: "dropped", reason: "Recorded in error" }],
    [
      `/api/engine/deals/${deal}/critical-dates`,
      { kind: "phase_effective_date", due_on: "2027-01-04", source: "Example letter", note: "Signed by both sides" },
    ],
    [
      `/api/engine/deals/${deal}/critical-dates`,
      { kind: "option_notice", due_on: "2027-01-05", source: "Example contract", note: "Example clause" },
    ],
    [
      `/api/engine/deals/${deal}/critical-dates`,
      { kind: "other", due_on: "2027-01-06", source: "Example contract", note: "Example clause" },
    ],
    [`/api/engine/deals/${deal}/changes`, { seen_change_id: 1, phase: { from: "research", to: "site_selection" } }],
  ]);
});

async function routeClientWebsiteWorker(page: Page, env: Record<string, unknown>) {
  const throughWorker = async (route: Route) => {
    const request = route.request();
    const response = await handleDoctorcreRequest(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: requestBody(request.postDataBuffer()),
      }),
      env,
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  };
  await page.route("**/api/engine/deals/**/client-website**", throughWorker);
  await page.route("**/api/engine/deals/**/client-portal/sharing/state", throughWorker);
  await page.route("**/mcp", (route: Route) =>
    ["deal-room-board", "get-deal-room", "register-client-portal"].includes(
      route.request().postDataJSON()?.params?.name,
    )
      ? throughWorker(route)
      : route.continue(),
  );
}

/** @param {ReturnType<typeof dealPages>} fixture */
async function clientWebsitePage(
  fixture: ReturnType<typeof dealPages>,
  {
    readsOn = true,
    savesOn = true,
    closed = false,
    linked = true,
    width = 1280,
    nextActions = [],
  }: {
    readsOn?: boolean;
    savesOn?: boolean;
    closed?: boolean;
    linked?: boolean;
    width?: number;
    nextActions?: NextAction[];
  } = {},
) {
  const page = await fixture.newPage({ viewport: { width, height: 960 } });
  const deal = crypto.randomUUID();
  const website = "https://share.doctorcre.com/example-website";
  const grant = crypto.randomUUID();
  const row = {
    id: deal,
    deal_id: deal,
    name: "Example Website Deal",
    phase: closed ? "closed" : "research",
    ...(closed ? { outcome: "won" } : {}),
    seen: 1,
    owner: "dell",
    client_id: crypto.randomUUID(),
    client_portal_url: linked ? website : null,
  };
  const board = {
    schema_version: "local-deals-board.v2",
    actor: "joe",
    deals: closed
      ? []
      : [
          row,
          {
            id: crypto.randomUUID(),
            name: "Example Deal Without Website",
            phase: "research",
            owner: "joe",
          },
        ],
  };
  const enginePaths: string[] = [];
  const env = {
    CLIENT_WEBSITE_ORIGIN: new URL(website).origin,
    ENGINE_ROUTING: {
      get: async (key: string) =>
        ({ "deals-from-engine": readsOn, "deals-saves-from-engine": savesOn })[key] ? "on" : null,
    },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        enginePaths.push(path);
        if (path === "/api/engine/deals") return Response.json(board);
        if (path === `/api/engine/deals/${deal}`)
          return Response.json({
            ...row,
            next_actions: nextActions,
            items: nextActions.filter((step) => step.title),
            email_follow_ups: [],
          });
        if (path === `/api/engine/deals/${deal}/client-portal/sharing/state`)
          return Response.json({
            portal_url: `https://client.example.test/deals/${deal}`,
            contacts: [{ party_id: row.client_id, name: "Example Contact", enrolled: true }],
            releases: [],
            shareable: [],
          });
        assert.equal(path, `/api/engine/deals/${deal}/client-website/open`);
        return Response.json({ url: `${website}/?grant=${grant}` });
      },
    },
    CARR: {
      fetch: async (request: Request) => {
        const { id, params } = await request.json();
        const data = params.name === "get-deal-room" ? row : board;
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(data) }] },
        });
      },
    },
  };
  await page.request.post(`${fixture.origin}/api/test/seed`, {
    data: { namespace: "engine-client-website", viewer: "joe", reset: true },
  });
  await routeClientWebsiteWorker(page, env);
  return { page, deal, row, website, grant, enginePaths };
}

const websitePreview = (view: Page | import("playwright").Locator, website: string) =>
  view.getByRole("button", {
    name: `Open website ${website.slice("https://".length)} (opens in a new tab)`,
    exact: true,
  });

const popupCases = [
  [true, "Allow pop-ups for DoctorCRE and try again."],
  [false, "Could not open the client website. Refresh the deal and try again."],
] as const;
for (const [blocked, toast] of popupCases) {
  test(`client website reports a ${blocked ? "blocked popup" : "refused grant"} and leaves no extra tab`, async (t) => {
    const { page, deal, website } = await clientWebsitePage(dealPages(t));
    const requests: unknown[] = [];
    if (blocked)
      await page.addInitScript(() => {
        window.open = () => null;
      });
    await page.route("**/client-website/open", (route: Route) => {
      requests.push(route.request().method());
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.goto(`${origin}/deals?deal=${deal}&tab=client-portal&mode=live`);
    await websitePreview(page.getByRole("tabpanel", { name: "Client portal" }), website).click();
    await page.getByText(toast, { exact: true }).waitFor();
    assert.deepEqual(requests, blocked ? [] : ["POST"]);
    assert.equal(page.context().pages().length, 1);
  });
}

for (const width of [1440, 390]) {
  test(`the deal page opens the client website at ${width}px`, async (t) => {
    const { page, deal, website, grant, enginePaths } = await clientWebsitePage(dealPages(t), { width });
    await page.context().route(
      (url: URL) => url.href === website || url.href === `${website}/?grant=${grant}`,
      (route: Route) => route.fulfill({ body: "<h1>Example client website</h1>", contentType: "text/html" }),
    );
    await page.goto(`${origin}/deals?mode=live`);
    const card = page.locator(".kanban-card").getByRole("button", { name: "Example Website Deal", exact: true });
    await card.waitFor();
    assert.equal(await page.locator("#kanban").getByText("Client portal", { exact: false }).count(), 0);
    assert.ok(enginePaths.includes("/api/engine/deals"));
    const grants = () => enginePaths.filter((path) => path.endsWith("/client-website/open"));
    assert.deepEqual(grants(), []);
    await card.click();
    await page.getByRole("tab", { name: "Client portal", exact: true }).click();
    const open = websitePreview(page.getByRole("tabpanel", { name: "Client portal" }), website);
    await open.focus();
    const popupOpened = page.waitForEvent("popup");
    await page.keyboard.press("Enter");
    const popup = await popupOpened;
    await popup.getByRole("heading", { name: "Example client website" }).waitFor();
    assert.equal(popup.url(), `${website}/?grant=${grant}`);
    assert.equal(await popup.evaluate(() => window.opener), null);
    assert.deepEqual(grants(), [`/api/engine/deals/${deal}/client-website/open`]);
    assert.equal(new URL(page.url()).searchParams.get("deal"), deal);
  });
}

for (const width of [1440, 390])
  test(`Timeline shows read-only history from the old system at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 960 }, timezoneId: "America/Los_Angeles" });
    await page.clock.setFixedTime(new Date("2026-11-18T15:00:00Z"));
    const deal = crypto.randomUUID();
    const row = { id: deal, deal_id: deal, name: "Example Timeline Deal", phase: "legal", seen: 1, owner: "joe" };
    const thread = [
      {
        id: "copied-note",
        kind: "note",
        text: "Tour plans confirmed",
        actor: "dell",
        created_at: "2026-11-17T20:00:00Z",
      },
    ];
    const copiedStepText = "Confirm the sample drawings";
    const stepNote = (id: string, text: string, created_at: string) => ({
      id,
      kind: "note",
      actor: "joe",
      text: `Recorded next step\n\n${text}`,
      created_at,
    });
    thread.push(
      stepNote("first-step-note", copiedStepText, "2025-01-03T10:00:00.000002Z"),
      stepNote("second-step-note", copiedStepText, "2025-01-03T10:00:00.000004Z"),
    );
    const beforeDocument = "2026-11-16T13:00:00Z";
    const stepChanges = [
      ["Send the floor plan", "done", "Done"],
      ["Ask for the rent quote", "cancelled", "Cancelled"],
      ["Book an evening tour", "expired", "Expired"],
    ];
    const dates = [
      ["due-diligence", "due_diligence", "open", "Due diligence · Confirmed"],
      ["lease-end", "lease_end", "cleared", "Lease expiration · Done"],
      ["option", "option_notice", "dropped", "Option notice · Dropped"],
      ["phase-effective", "phase_effective_date", "passed", "Phase effective date · Passed"],
    ] as const;
    const dealChanges: [string, unknown, string][] = [
      ["operating_state", "Parked · Client paused · Back in spring", "Parked · Client paused · Back in spring"],
      ["operating_state", { state: "parked", reason: "other" }, "Parked · Other"],
      [
        "operating_state",
        { state: "parked", reason: "prospect_never_active", note: "Example note" },
        "Parked · Prospect never active · Example note",
      ],
      ["operating_state", { state: "parked", note: "Example revised note" }, "Parked · Example revised note"],
      ["operating_state", { state: "active" }, "Active again"],
      ["attention", false, "Needs attention cleared"],
      ["won_value", 125000, "Closed value · $125,000"],
      ["won_value", 125050.5, "Closed value · $125,050.50"],
    ];
    const events = [
      {
        id: "copied-event",
        activity_id: "copied-note",
        verb: "add-deal-note",
        field: "note",
        new_value: { note: required(thread[0]).text },
        actor: "dell",
        recorded_at: "2026-11-17T20:00:01Z",
      },
      {
        id: "move",
        verb: "move-phase",
        field: "phase",
        new_value: "legal",
        actor: "agent",
        recorded_at: "2026-11-18T01:00:00Z",
      },
      {
        id: "attention",
        verb: "update-deal",
        field: "attention",
        new_value: true,
        actor: "joe",
        recorded_at: "2026-11-17T14:00:00Z",
      },
      ...dealChanges.map(([field, new_value], i) => ({
        id: `change-${i}`,
        verb: "update-deal",
        field,
        new_value,
        actor: "joe",
        recorded_at: beforeDocument,
      })),
    ];
    const imported_deal_history: Record<string, unknown>[] = [
      {
        actor: "dell",
        verb: "set-next-action",
        field: "next_date",
        old_value: { next_date: "2025-01-06" },
        new_value: { next_date: null },
      },
      {
        actor: "agent",
        verb: "record-finding",
        field: "address",
        new_value: { found: false, expires_on: "2025-02-03" },
      },
      {
        actor: "joe",
        verb: "prepare-document",
        field: "document",
        new_value: { template: "Example lease <draft>", filled: 0, owed: 2 },
      },
      { actor: "joe", verb: "new-deal", field: null, new_value: { deal_type: "lease", reason: "Renewal" } },
    ].map((entry, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      imported: true,
      old_value: null,
      occurred_at: "2025-01-03T10:00:00Z",
      recorded_at: `2025-01-0${i === 0 ? 5 : 6}T00:00:00Z`,
      ...entry,
    }));
    imported_deal_history.unshift({
      id: "copied-step-event",
      imported: true,
      actor: "joe",
      verb: "set-next-step",
      field: "next_step",
      new_value: { next_step: copiedStepText, next_date: "2025-01-08" },
      occurred_at: "2025-01-03T10:00:00.000001Z",
      recorded_at: "2025-01-03T10:00:00.000003Z",
    });
    const detail = {
      ...row,
      thread,
      events,
      imported_deal_history,
      email_follow_ups: [],
      correspondence: [],
      phase_started_on: { legal: "2026-11-17" },
      activities: [{ id: crypto.randomUUID(), kind: "call", summary: " ", occurred_at: beforeDocument }],
      documents: [{ id: "file", name: "Example plan.pdf", actor: "mail_capture", prepared_at: "2026-11-16T14:00:00Z" }],
      next_actions: [
        {
          id: "step",
          owner: "dell",
          actor: "joe",
          description: "Check the floor plan",
          status: "open",
          updated_at: "2026-11-17T18:00:00Z",
        },
        {
          id: "checklist",
          owner: "dell",
          actor: "dell",
          title: "Review the checklist",
          status: "open",
          updated_at: beforeDocument,
        },
        ...stepChanges.map(([description, status]) => ({
          id: status,
          owner: "dell",
          actor: "joe",
          description,
          status,
          due_on: "2026-11-19",
          updated_at: beforeDocument,
        })),
      ],
      critical_dates: dates.map(([id, kind, status]) => ({
        id,
        kind,
        status,
        due_on: "2026-11-19",
        actor: "dell",
        updated_at: status === "open" ? "2026-11-17T19:00:00Z" : beforeDocument,
      })),
    };
    let readsOn = false,
      savesOn = false;
    const carr: unknown[] = [],
      engine: unknown[] = [];
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          ({ "deals-from-engine": readsOn, "deals-saves-from-engine": savesOn })[key] ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          engine.push(path);
          if (path === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [row] });
          if (path === `/api/engine/deals/${deal}`) return Response.json(detail);
          assert.equal(path, "/api/engine/activities");
          const { kind, about, summary, happened_at } = await request.json();
          assert.deepEqual(
            { kind, about, summary },
            { kind: "note", about: [{ deal_id: deal }], summary: "Tour plans confirmed" },
          );
          const id = crypto.randomUUID();
          thread.push({ id, kind, text: summary, actor: "joe", created_at: happened_at });
          return Response.json({ activity_id: id }, { status: 201 });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          const {
            id,
            params: { name },
          } = await request.json();
          carr.push(name);
          const data =
            name === "deal-room-board"
              ? { schema_version: "local-deals-board.v2", actor: "joe", deals: [row] }
              : { ...row, thread, imported_deal_history, phase_started_on: detail.phase_started_on };
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          });
        },
      },
    };
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `engine-timeline-${width}`, viewer: "joe", reset: true },
    });
    await page.route("**/mcp", async (route: Route) => {
      const request = route.request();
      if (!["deal-room-board", "get-deal-room", "add-deal-note"].includes(request.postDataJSON()?.params?.name))
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });

    const timeline = page.getByRole("dialog", { name: "Activity" });
    const oldHistory = timeline.getByRole("region", { name: "History from the old system" });
    await page.goto(`${origin}/deals?deal=${deal}&mode=live`);
    await page.getByRole("button", { name: "All activity" }).click();
    await timeline.getByRole("heading", { name: "Activity", exact: true }).waitFor();
    const chips = timeline.getByRole("group", { name: "Activity filter" });
    const rows = timeline.locator(".activity-row:not([hidden])");
    await chips.getByRole("button", { name: "Calls and meetings", exact: true }).click();
    assert.equal(await rows.count(), 0);
    await chips.getByRole("button", { name: "Changes", exact: true }).click();
    assert.equal(await timeline.getByLabel("Filter by kind").count(), 0);
    assert.equal(await timeline.getByText("Phase timeline", { exact: true }).count(), 0);
    assert.equal(await oldHistory.count(), 0);
    assert.equal(await timeline.getByText("Dated events", { exact: true }).count(), 0);
    const line = async (row: import("playwright").Locator) => (await renderedText(row)).replace(/\s+/g, " ");
    const titles = () => timeline.locator(".activity-title").allTextContents();
    assert.equal(await rows.count(), 18);
    assert.equal(
      await timeline
        .locator(".activity-row :is(a, input, select, textarea, [contenteditable], button:not(.activity-open))")
        .count(),
      0,
    );
    assert.equal(await timeline.locator(".activity-row > button.activity-open").count(), 22);
    const move = rows.first().getByRole("button");
    assert.match(await line(move), /^Moved to Legal Written by the assistant · yesterday$/);
    await move.click();
    const changeTime = timeline.locator(".activity-pane time");
    assert.equal(await changeTime.getAttribute("datetime"), "2026-11-18T01:00:00Z");
    assert.equal(await changeTime.textContent(), "Nov 17, 7:00 PM");
    await timeline.locator("[data-activity-close]").click();
    await chips.getByRole("button", { name: "Notes", exact: true }).click();
    assert.match(await line(rows.first()), /^Tour plans confirmed Dell · yesterday$/);
    await chips.getByRole("button", { name: "Files", exact: true }).click();
    assert.match(await line(rows.first()), /^Example plan\.pdf Mail filing · on Monday$/);
    await chips.getByRole("button", { name: "Changes", exact: true }).click();
    const titleText = await titles();
    assert.match(
      required(titleText.find((text) => required(text).startsWith("Opened the deal"))),
      /Deal kind: Lease.*Deal reason: Renewal/,
    );
    assert.match(
      required(titleText.find((text) => required(text).startsWith("Prepared a document"))),
      /Example lease <draft>.*Fields filled: 0.*Fields still needed: 2/,
    );
    assert.match(
      required(titleText.find((text) => required(text).startsWith("Checked the address"))),
      /Result: Nothing found.*Feb 3, 2025/,
    );
    assert.match(
      required(titleText.find((text) => required(text).startsWith("Changed the next step date"))),
      /Next step date cleared \(was Jan 6, 2025\)/,
    );
    assert.equal(titleText.filter((text) => required(text).includes(copiedStepText)).length, 3);
    assert.equal(titleText.filter((text) => required(text).startsWith("Recorded next step")).length, 2);
    for (const description of ["Needs attention", ...dealChanges.map(([, , label]) => label)]) {
      assert.equal(titleText.filter((text) => text === description).length, 1, description);
    }
    for (const [description, , state] of stepChanges) {
      assert.equal(
        titleText.includes(`${description} · ${state} · Due Nov 19, 2026`),
        true,
        `Finished next step should say ${state}`,
      );
    }
    for (const [, , , caption] of dates)
      assert.equal(
        titleText.some((text) => required(text).includes(caption)),
        false,
        caption,
      );
    assert.equal(
      titleText.some(
        (text) => required(text).includes("Check the floor plan") || required(text).includes("Review the checklist"),
      ),
      false,
    );
    const blob = (await rows.allInnerTexts()).join("\n");
    assert.doesNotMatch(
      blob,
      /2026-11-|2025-01-|next_date|set-next-action|record-finding|expires_on|\[object Object\]|move-phase|add deal note|Active work ·|Attention flag/,
    );
    await rows
      .filter({ hasText: "Parked · Other" })
      .screenshot({ path: join(evidence, `timeline-parking-${width}.png`) });
    const beforeNote = await titles();

    savesOn = true;
    await page.reload();
    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    await page.getByText("Add step", { exact: true }).click();
    await page.getByText("Add a note", { exact: true }).click();
    await page
      .getByRole("tabpanel", { name: "Overview" })
      .getByLabel("Note", { exact: true })
      .fill("Tour plans confirmed");
    await page.getByRole("button", { name: "Save note", exact: true }).click();
    await page.locator("#detailUpdateStatus").getByText("Update added", { exact: true }).waitFor();
    await page.getByRole("dialog", { name: "Log update" }).getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "All activity" }).click();
    await chips.getByRole("button", { name: "Notes", exact: true }).click();
    await timeline.getByText("Tour plans confirmed", { exact: true }).first().waitFor();
    const notes = rows.filter({ hasText: "Tour plans confirmed" });
    assert.equal(await notes.count(), 2);
    assert.match(await line(notes.nth(0)), /Joe · today$/);
    assert.match(await line(notes.nth(1)), /Dell · yesterday$/);
    assert.doesNotMatch(carr.join(" "), /add-deal-note/);
    assert.equal(await rows.count(), 4);
    assert.equal(await chips.getByRole("button", { name: "All", exact: true }).count(), 0);
    assert.deepEqual((await titles()).slice(1), beforeNote);
    assert.equal(engine.filter((path) => path === "/api/engine/activities").length, 1);
    await timeline.locator(".activity-list").screenshot({ path: join(evidence, `imported-deal-history-${width}.png`) });
  });

const bootProspect = {
  party_id: "d4c3a5d1-7a29-443c-b146-1370d9d85e05",
  name: "Example Dropped Prospect",
  owner: null,
  change_id: 1,
  state: "dropped",
  notes: [],
  how_found: null,
  needs_attention: false,
  follow_ups: [],
  latest_note: null,
  dropped: { at: "2026-11-10T01:00:00Z", by: "dell", reason: "Plans changed" },
};
for (const [name, query, message] of [
  ["shows the live review", "view=review&mode=live", "0 of 0 reviewed this week"],
  [
    "shows a dropped prospect",
    `view=dropped-prospect&mode=live&prospect=${bootProspect.party_id}`,
    "Dropped Mon, Nov 9: Plans changed",
  ],
  ["explains non-live access", "view=review", "Sign in to the live DoctorCRE app to use Monday review."],
  ["offers Reload on script failure", "view=review&mode=live", "This page couldn’t load."],
] as const) {
  test(`Monday review ${name} without loading the Deals board script`, async (t) => {
    const page = await dealPages(t).newPage();
    await page.clock.setFixedTime(new Date("2026-11-16T04:00:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `review-boot-${name.replaceAll(" ", "-")}`, viewer: "joe", reset: true },
    });
    const env = {
      ASSETS: {
        fetch: async () =>
          new Response(await readFile(join(outDir, "site", "monday-review.html")), {
            headers: { "content-type": "text/html" },
          }),
      },
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-qa-joe" });
          if (path === "/api/engine/weekly-reviews") return Response.json({ items: [] });
          return Response.json(bootProspect);
        },
      },
    };
    await page.route(
      (url) =>
        ["/deals", "/api/engine/weekly-reviews", `/api/engine/prospects/${bootProspect.party_id}`].includes(
          url.pathname,
        ),
      async (route) => {
        await route.fulfill(await reviewWorkerResponse(route, env));
      },
    );
    const boardScripts: unknown[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/js/ui-pipeline.generated.js") boardScripts.push(request.url());
    });
    const scriptFailure = name === "offers Reload on script failure";
    if (scriptFailure) await page.route("**/js/ui-monday-review-page.generated.js{,?v=*}", (route) => route.abort());

    const response = await page.goto(`${origin}/deals?${query}`);
    assert.equal(required(response).status(), 200);
    const main = page.locator("#mondayReview");
    if (scriptFailure) {
      assert.equal(await page.locator(".app-first-loading").textContent(), `${message} Reload`);
      assert.equal(await page.getByRole("button", { name: "Reload" }).isVisible(), true);
    } else if (name === "explains non-live access") {
      assert.equal(
        await main.getByText(message, { exact: true }).isVisible(),
        true,
        "the non-live page explains how to access Monday review",
      );
      assert.equal(await main.getByRole("link", { name: "Back to deals" }).getAttribute("href"), "/deals");
    } else await main.getByText(message, { exact: true }).waitFor();
    assert.deepEqual(boardScripts, []);
  });
}

async function reviewWorkerResponse(route: Route, env: Record<string, unknown>) {
  const request = route.request();
  const response = await handleDoctorcreRequest(
    new Request(request.url(), {
      method: request.method(),
      headers: await request.allHeaders(),
      body: requestBody(request.postDataBuffer()),
    }),
    env,
  );
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: Buffer.from(await response.arrayBuffer()),
  };
}

for (const width of [1440, 390]) {
  test(`Monday review orders by stage and saves Central prospect and step dates at ${width}px`, async (t) => {
    const { origin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 } });
    await page.clock.setFixedTime(new Date("2026-11-16T04:00:00Z"));
    const ids: string[] = Array.from({ length: 4 }, () => crypto.randomUUID());
    const [deal, prospect, dropped, parked] = [required(ids[0]), required(ids[1]), required(ids[2]), required(ids[3])];
    const row = {
      id: deal,
      deal_id: deal,
      name: "Zephyr Deal",
      phase: "research",
      owner: "dell",
      seen: 1,
      seen_change_id: 1,
      next_step: "Check the lease",
      next_date: "2026-11-10",
    };
    const next_actions: NextAction[] = [
      {
        id: crypto.randomUUID(),
        owner: "dell",
        status: "open",
        description: row.next_step,
        due_on: row.next_date,
        change_id: 3,
      },
      {
        id: crypto.randomUUID(),
        owner: "joe",
        status: "open",
        title: "Checklist item",
        description: "Checklist item",
        change_id: 4,
      },
      {
        id: crypto.randomUUID(),
        owner: "joe",
        status: "open",
        description: "Send a draft",
        due_on: row.next_date,
        change_id: 5,
      },
    ];
    const stepChanges = `/api/engine/next-steps/${required(next_actions[2]).id}/changes`;
    const prospectNote = { by: "dell", at: "2026-11-09T15:00:00Z", summary: "Example prospect note" };
    const prospectRow = {
      party_id: prospect,
      name: "Birch Prospect",
      owner: null,
      how_found: "referral",
      change_id: 2,
      latest_note: prospectNote,
      reviewed: noReview(),
      seen_change_id: 0,
      state: "open",
      needs_attention: true,
      follow_ups: [
        {
          next_step_id: prospect,
          owner: "joe",
          change_id: 1,
          what: "Relationship touch — Birch. 45-day lead cadence.",
          display_title: "Check in with Birch Person (lead)",
          due_on: "2026-11-16",
        },
      ],
    };
    const droppedRow = {
      ...prospectRow,
      party_id: dropped,
      name: "Cedar Prospect",
      state: "dropped",
      dropped: { at: "2026-11-10T01:00:00Z", by: "dell", reason: "Plans changed" },
      needs_attention: false,
      follow_ups: [],
    };
    const parkedRow = {
      deal_id: parked,
      name: "Alder Deal",
      phase: "pending",
      reviewed: null,
      seen: 2,
      state: "open",
      seen_change_id: 0,
      operating_state: "parked",
      needs_attention: true,
    };
    const reviewId = crypto.randomUUID();
    let review: ReviewItem[] = [
      {
        ...row,
        attention: { reason: "A next step is late.", since: "2026-11-11" },
        reviewed: { review_id: reviewId, by: "joe", at: "2026-11-09T15:00:00Z" },
        state: "open",
      },
      prospectRow,
      droppedRow,
      parkedRow,
    ];
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `monday-review-${width}`, viewer: "joe", reset: true },
    });
    let enabled = false,
      savesOn = false,
      boardReads = 0,
      refuseMark = false,
      raceStep = false;
    const writes: [string, Record<string, unknown>][] = [],
      dealNotes: Record<string, unknown>[] = [];
    const weeks: unknown[] = [];
    const env = {
      ASSETS: {
        fetch: async () =>
          new Response(await readFile(join(outDir, "site", "monday-review.html")), {
            headers: { "content-type": "text/html" },
          }),
      },
      ENGINE_ROUTING: {
        get: async (key: string) =>
          (key === "deals-from-engine" && enabled) || (key === "deals-saves-from-engine" && savesOn) ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (request.method === "POST") {
            const body = await request.json();
            assert.ok(body.idempotency_key);
            assert.ok(request.headers.get("x-carr-csrf"));
            writes.push([url.pathname, body]);
            if (url.pathname === "/api/engine/activities") {
              if (body.about[0].deal_id)
                dealNotes.unshift({
                  id: crypto.randomUUID(),
                  kind: "note",
                  text: body.summary,
                  actor: "joe",
                  recorded_at: "2026-11-09T15:00:00Z",
                });
              if (body.about[0].party_id)
                prospectRow.latest_note = { by: "joe", at: "2026-11-09T15:00:00Z", summary: body.summary };
              return Response.json({ activity_id: crypto.randomUUID(), change_id: 7 }, { status: 201 });
            }
            if (url.pathname === stepChanges) {
              const current = required(next_actions[2]);
              assert.equal(body.strict_version, true);
              if (body.seen_change_id !== current.change_id)
                return Response.json({ error: "version_conflict" }, { status: 409 });
              Object.assign(current, {
                description: body.what,
                due_on: body.due_on,
                change_id: required(current.change_id) + 1,
              });
              Object.assign(required(review[0]), { next_step: body.what, next_date: body.due_on });
              return Response.json({ next_step_id: current.id, change_id: current.change_id });
            }
            if (url.pathname === "/api/engine/next-steps") {
              if (body.party_id)
                Object.assign(required(prospectRow.follow_ups[0]), { what: body.what, display_title: body.what });
              else if (body.deal_id === deal) {
                if (raceStep) {
                  raceStep = false;
                  Object.assign(required(next_actions[2]), { description: "Send the revised plan", change_id: 9 });
                  return Response.json({ error: "version_conflict" }, { status: 409 });
                }
                Object.assign(required(next_actions[2]), { description: body.what, due_on: body.due_on, change_id: 8 });
                Object.assign(required(review[0]), { next_step: body.what, next_date: body.due_on });
              }
              return Response.json({ next_step_id: crypto.randomUUID(), change_id: 8 }, { status: 201 });
            }
            if (refuseMark) return Response.json({ error: "actor_not_provisioned" }, { status: 422 });
            const undo = url.pathname.endsWith("/remove");
            const item = review.find((item) =>
              undo
                ? url.pathname.endsWith(`/${item.reviewed?.review_id}/remove`)
                : body.party_id
                  ? item.party_id === body.party_id
                  : item.deal_id === body.deal_id,
            );
            assert.ok(item);
            if (item.seen_change_id !== body.seen_change_id)
              return Response.json(
                { error: "version_conflict", current_version: item.seen_change_id },
                { status: 409 },
              );
            item.seen_change_id = required(item.seen_change_id) + 1;
            const review_id = item.reviewed?.review_id ?? crypto.randomUUID();
            item.reviewed = undo ? null : { review_id, by: "joe", at: "2026-11-09T15:00:00Z" };
            return Response.json({ review_id }, { status: undo ? 200 : 201 });
          }
          if (url.pathname === "/api/engine/weekly-reviews") {
            weeks.push(url.searchParams.get("week_of"));
            return Response.json({ items: review });
          }
          if (url.pathname === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
          if (url.pathname.endsWith(dropped))
            return Response.json({ ...droppedRow, notes: [{ ...prospectNote, activity_id: crypto.randomUUID() }] });
          if (url.pathname.endsWith(prospect)) return Response.json({ ...prospectRow, notes: [] });
          if (url.pathname.endsWith(parked)) return Response.json(parkedRow);
          if (url.pathname.endsWith(deal))
            return Response.json({
              ...row,
              next_step: required(review[0]).next_step,
              next_date: required(review[0]).next_date,
              next_actions,
              email_follow_ups: [],
              thread: [
                ...dealNotes,
                {
                  id: "example-note",
                  kind: "note",
                  text: "Example new note",
                  actor: "joe",
                  recorded_at: "2026-11-09T15:00:00Z",
                },
              ],
            });
          if (url.pathname === "/api/engine/deals") boardReads++;
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [row] });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          if (request.method === "GET") return new Response("Signed in");
          const { id } = await request.json();
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify({ deals: [row] }) }] },
          });
        },
      },
    };
    const routeReview = (target: Page) =>
      target.route(
        (url) =>
          url.pathname === "/mcp" ||
          url.pathname === stepChanges ||
          url.pathname.startsWith("/api/engine/weekly-reviews") ||
          url.pathname.startsWith("/api/engine/prospects") ||
          (url.pathname === "/deals" &&
            ["review", "dropped-prospect"].some((view) => view === url.searchParams.get("view"))),
        async (route) => {
          const request = route.request();
          if (
            new URL(request.url()).pathname === "/mcp" &&
            !["deal-room-board", "get-deal-room", "add-deal-note", "set-next-step"].includes(
              request.postDataJSON()?.params?.name,
            )
          )
            return route.continue();
          await route.fulfill(await reviewWorkerResponse(route, env));
        },
      );
    await routeReview(page);
    const reviewPath = `${origin}/api/engine/weekly-reviews?week_of=2026-11-09`;
    assert.equal((await handleDoctorcreRequest(new Request(reviewPath), env)).status, 404);
    await page.goto(`${origin}/deals?view=review&mode=live`);
    assert.equal(new URL(page.url()).searchParams.get("view"), null);
    await page.getByRole("button", { name: row.name, exact: true }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Monday review" }).count(), 0);
    assert.deepEqual(weeks, []);

    enabled = true;
    const closedRead = await handleDoctorcreRequest(new Request(reviewPath), env);
    assert.equal(closedRead.status, 404);
    assert.deepEqual(await closedRead.json(), { error: "not_found" });
    const closedSave = new Request(reviewPath, {
      method: "POST",
      headers: { "x-carr-csrf": "synthetic" },
      body: JSON.stringify({
        deal_id: deal,
        week_of: "2026-11-09",
        seen_change_id: 1,
        idempotency_key: crypto.randomUUID(),
      }),
    });
    assert.equal((await handleDoctorcreRequest(closedSave, env)).status, 404);
    await page.goto(`${origin}/deals?view=review&mode=live`);
    assert.equal(new URL(page.url()).searchParams.get("view"), null);
    await page.getByRole("button", { name: row.name, exact: true }).waitFor();
    assert.equal(await page.getByRole("main", { name: "Monday review" }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Monday review" }).count(), 0);
    assert.deepEqual(weeks, []);

    savesOn = true;
    await page.goto(`${origin}/deals?owner=joe&mode=live`);
    await page.getByRole("link", { name: "Monday review" }).click();
    assert.equal(await page.title(), "Monday review · DoctorCRE");
    await page.getByText("1 of 4 reviewed this week").waitFor();
    assert.equal(await page.getByRole("button", { name: "As a list", pressed: true }).count(), 1);
    const items = page.getByRole("main", { name: "Monday review" }).getByRole("listitem");
    assert.deepEqual(await items.getByRole("link").allTextContents(), [
      row.name,
      "Alder Deal",
      "Birch Prospect",
      "Cedar Prospect",
    ]);
    const filter = page.getByRole("group", { name: "Filter by stage" });
    await filter.getByRole("button", { name: "Prospects", exact: true }).click();
    assert.deepEqual(await items.getByRole("link").allTextContents(), ["Birch Prospect", "Cedar Prospect"]);
    await filter.getByRole("button", { name: "All stages" }).click();
    await page.getByRole("button", { name: "One at a time" }).click();
    assert.deepEqual(weeks, ["2026-11-09"]);
    await page.getByText(/Reviewed by Joe · Nov 9/).waitFor();
    await page.getByText("Example new note").waitFor();
    const forward = page.getByRole("button", { name: "Next", exact: true });
    await forward.click();
    await page.getByRole("link", { name: parkedRow.name }).waitFor();
    await forward.click();
    await page.getByRole("link", { name: "Birch Prospect" }).waitFor();
    await page.getByText(/Prospect · Unclaimed · Needs attention/).waitFor();
    await page.getByText("Check in with Birch Person (lead) · Due Mon, Nov 16, 2026", { exact: true }).waitFor();
    assert.equal(await page.getByText(/Relationship touch/).count(), 0);
    await page.getByText(prospectNote.summary).waitFor();
    await page.getByRole("button", { name: "As a list" }).click();
    assert.deepEqual(await items.getByRole("link").allTextContents(), [
      row.name,
      "Alder Deal",
      "Birch Prospect",
      "Cedar Prospect",
    ]);
    assert.match(
      required(await page.getByRole("link", { name: "Birch Prospect" }).getAttribute("href")),
      new RegExp(`prospect=${prospect}`),
    );
    const prospectItem = items.filter({ hasText: prospectRow.name });
    const note = prospectItem.getByText(prospectNote.summary);
    const latestNotes = prospectItem.getByText("Latest notes", { exact: true });
    assert.equal(await latestNotes.count(), 1);
    assert.equal(await note.isVisible(), false);
    await latestNotes.click();
    await note.waitFor();
    await latestNotes.click();
    await note.waitFor({ state: "hidden" });
    await items
      .filter({ hasText: parkedRow.name })
      .getByText(/Unassigned · Parked/)
      .waitFor();
    assert.equal(
      await items
        .filter({ hasText: parkedRow.name })
        .getByText(/Needs attention/)
        .count(),
      0,
      "a stored flag on a deal is not attention",
    );
    assert.equal(
      await items
        .filter({ hasText: row.name })
        .getByText(/Needs attention/)
        .count(),
      1,
      "the engine's attention shows",
    );
    await page.getByRole("checkbox", { name: "Not reviewed" }).check();
    assert.deepEqual(await items.getByRole("link").allTextContents(), [
      "Alder Deal",
      "Birch Prospect",
      "Cedar Prospect",
    ]);
    const droppedItem = items.filter({ hasText: droppedRow.name });
    await droppedItem.getByRole("button", { name: "Reviewed", exact: true }).waitFor();
    assert.equal(await droppedItem.getByLabel("Add note").count(), 0);
    const reviewPlace = () =>
      page.evaluate(
        () =>
          scrollY +
          ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(document.getElementById("appMainSlot")).scrollTop,
      );
    await page.setViewportSize({ width, height: 420 });
    await droppedItem
      .getByRole("link")
      .evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await droppedItem.getByRole("link").click();
    const archive = page.getByRole("main", { name: droppedRow.name });
    await archive.getByText("Dropped Mon, Nov 9: Plans changed", { exact: true }).waitFor();
    await archive.getByRole("heading", { name: "Notes", level: 2 }).waitFor();
    await archive.getByText(prospectNote.summary).waitFor();
    assert.equal(await archive.getByRole("button").count(), 0);
    assert.equal(await archive.locator("form").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(evidence, `monday-review-dropped-${width}.png`), fullPage: true });
    await archive.getByRole("link", { name: "Back to Monday review" }).click();
    await page.getByRole("button", { name: "As a list", pressed: true }).waitFor();
    assert.equal(await page.getByRole("checkbox", { name: "Not reviewed" }).isChecked(), true);
    await page.getByRole("link", { name: droppedRow.name }).and(page.locator(":focus")).waitFor();
    const restoredPlace = await reviewPlace();
    const savedPlace = await page.evaluate(() => history.state?.reviewScroll);
    assert.ok(savedPlace > 0, "the review saves its scroll position when the record opens");
    assert.ok(Math.abs(restoredPlace - savedPlace) <= 2, "Monday review restores the saved scroll position");
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "One at a time" }).click();
    await page.getByRole("link", { name: droppedRow.name }).waitFor();
    await page.getByRole("button", { name: "As a list" }).click();
    await page.getByRole("checkbox", { name: "Not reviewed" }).uncheck();
    await page.getByRole("link", { name: "Birch Prospect" }).click();
    const dialog = page.getByRole("dialog", { name: "Birch Prospect" });
    await dialog.getByText(/Joe · Check in with Birch Person \(lead\)/).waitFor();
    await dialog.getByRole("button", { name: "Back to Monday review" }).click();
    await page.getByRole("button", { name: "As a list", pressed: true }).waitFor();
    await page.getByRole("link", { name: prospectRow.name }).and(page.locator(":focus")).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(evidence, `monday-review-${width}.png`), fullPage: true });
    await page.getByRole("link", { name: row.name }).click();
    await page.locator("#panelTitle").getByText(row.name).waitFor();
    await page.getByRole("button", { name: "Back to Monday review" }).click();
    await page.getByRole("button", { name: "As a list", pressed: true }).waitFor();
    assert.deepEqual(await items.getByRole("link").allTextContents(), [
      row.name,
      "Alder Deal",
      "Birch Prospect",
      "Cedar Prospect",
    ]);
    await page.getByRole("link", { name: parkedRow.name }).click();
    await page.locator("#panelTitle").getByText(parkedRow.name).waitFor();

    const originalReview = review;
    review = review.map((item) => ({ ...item, reviewed: required(review[0]).reviewed }));
    await page.getByRole("button", { name: "Back to Monday review" }).click();
    await page.getByText("4 of 4 reviewed this week").waitFor();
    await page.getByRole("checkbox", { name: "Not reviewed" }).check();
    assert.equal(await page.getByText("Everything is reviewed this week.", { exact: true }).isVisible(), true);
    assert.equal(await items.count(), 0);

    review = originalReview;
    const readsBeforeReview = boardReads;
    await page.goto(`${origin}/deals?view=review&mode=live&layout=single`);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByText("0 of 4 reviewed this week").waitFor();
    await page.reload();
    await page.getByText("0 of 4 reviewed this week").waitFor();
    await page.getByRole("button", { name: "Reviewed", exact: true }).click();
    await page.getByRole("link", { name: parkedRow.name }).waitFor();
    await forward.click();
    await page.getByRole("link", { name: prospectRow.name }).waitFor();
    await page.getByText("1 of 4 reviewed this week").waitFor();
    prospectRow.seen_change_id++;
    prospectRow.reviewed = { review_id: crypto.randomUUID(), by: "dell", at: "2026-11-09T16:00:00Z" };
    await page.getByRole("button", { name: "Reviewed", exact: true }).click();
    await page.getByText("Changed by the other partner. Review reloaded.").waitFor();
    await page.getByText(/Reviewed by Dell/).waitFor();
    assert.equal(writes.filter(([path]) => path.startsWith("/api/engine/weekly-reviews")).length, 3);

    const other = await newPage({ viewport: { width, height: 900 } });
    const reviewTime = new Date("2026-11-16T04:00:00Z");
    await other.clock.install({ time: new Date(reviewTime.getTime() - 1000) });
    await other.clock.pauseAt(reviewTime);
    await other.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `monday-review-other-${width}`, viewer: "dell", reset: true },
    });
    await routeReview(other);
    await other.goto(`${origin}/deals?view=review&mode=live&layout=list&item=prospect-${prospect}`);
    const otherProspect = other.getByRole("listitem").filter({ hasText: prospectRow.name });
    await otherProspect.getByText("Latest notes", { exact: true }).click();
    await otherProspect.getByText(prospectNote.summary).waitFor();
    await otherProspect.getByText("Add note", { exact: true }).filter({ visible: true }).click();
    const prospectDraft = otherProspect.getByLabel("Add note");
    await prospectDraft.fill("Draft about the prospect");
    const reviewNote = page.getByLabel("Add note");
    await reviewNote.fill("- Example review note");
    await reviewNote.press("End");
    await reviewNote.press("Shift+Enter");
    assert.equal(
      await reviewNote.inputValue(),
      "- Example review note\n- ",
      "Monday Review Prospect note continues dash bullets",
    );
    await reviewNote.fill("Example review note");
    await reviewNote.press("Enter");
    await page.getByText("Example review note", { exact: true }).waitFor();
    await other.clock.runFor(5000);
    await otherProspect.getByText("Example review note", { exact: true }).waitFor({ timeout: 2000 });
    assert.equal(await prospectDraft.inputValue(), "Draft about the prospect");
    assert.equal(await prospectDraft.and(other.locator(":focus")).count(), 1);
    assert.equal(await other.getByRole("button", { name: "As a list", pressed: true }).count(), 1);
    await page.getByText("Follow-up", { exact: true }).click();
    await page.getByLabel("Your follow-up").fill("Confirm the address");
    const prospectDate = page.getByRole("textbox", { name: "Follow-up date", exact: true });
    const prospectTomorrow = page
      .getByRole("group", { name: "Quick dates" })
      .getByRole("button", { name: "Tomorrow", exact: true });
    assert.equal(await prospectDate.getAttribute("type"), "text", "Prospect follow-up mounts the shared typed date");
    await prospectTomorrow.click();
    assert.equal(await prospectDate.inputValue(), "2026-11-16");
    await page.getByRole("button", { name: "Set your follow-up" }).click();
    await page.getByText(/Confirm the address · Due/).waitFor();
    assert.equal(
      writes.find(([path, body]) => path === "/api/engine/next-steps" && body.party_id === prospect)?.[1].due_on,
      "2026-11-16",
    );

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await page.getByLabel("Add note").getAttribute("placeholder"), "Write a note and press Enter");
    await other.getByRole("button", { name: "One at a time" }).click();
    await other.getByRole("button", { name: "Back", exact: true }).click();
    await other.getByRole("button", { name: "Back", exact: true }).click();
    await other.getByText("Example new note").waitFor();
    const draft = other.getByLabel("Add note");
    await draft.fill("Unsent note from Dell");

    await page.getByRole("button", { name: "As a list" }).click();
    const writer = items.filter({ has: page.getByRole("link", { name: row.name, exact: true }) });
    await writer.getByText("Add note", { exact: true }).filter({ visible: true }).click();
    const noteEditor = writer.getByLabel("Add note");
    await noteEditor.fill("- Example deal note");
    await noteEditor.press("End");
    await noteEditor.press("Shift+Enter");
    assert.equal(await noteEditor.inputValue(), "- Example deal note\n- ", "Monday Review continues dash bullets");
    await noteEditor.press("End");
    await noteEditor.press("Shift+Enter");
    assert.equal(await noteEditor.inputValue(), "- Example deal note\n");
    await noteEditor.fill("Example deal note");
    await noteEditor.press("Enter");
    await writer.getByText("Note added.", { exact: true }).waitFor();
    await other.clock.runFor(5000);
    await other.getByText("Example deal note", { exact: true }).waitFor({ timeout: 2000 });
    assert.equal(await draft.inputValue(), "Unsent note from Dell");
    assert.equal(await draft.and(other.locator(":focus")).count(), 1);
    assert.equal(new URL(other.url()).searchParams.get("item"), `deal-${deal}`);
    assert.equal(await page.getByRole("button", { name: "As a list", pressed: true }).count(), 1);
    await page.getByRole("button", { name: "One at a time" }).click();
    await page.getByText("Example deal note", { exact: true }).waitFor();
    await page.getByText("Change next step", { exact: true }).click();
    const step = page.getByLabel("Next step", { exact: true });
    const nextDate = page.getByLabel("Due date", { exact: true });
    const stepBody = () => writes.filter(([path]) => path === "/api/engine/next-steps").at(-1)?.[1];
    const saveStep = () => page.getByRole("button", { name: "Save next step" }).click();
    await step.waitFor();
    assert.equal(await step.inputValue(), "Send a draft");
    assert.equal(await nextDate.inputValue(), "");
    assert.equal(await nextDate.getAttribute("type"), "text", "Monday Review mounts the shared typed date");
    await page.getByText("Current next date is overdue.").waitFor();
    if (width === 1440) {
      const editStep = page.getByText("Change next step", { exact: true });
      await step.fill("Check the sample plan");
      await nextDate.fill("Nov 19, 2026");
      await page.getByLabel("Add note").fill("Draft note about the sample plan");
      await page.route("**/draft-history-away", (route) =>
        route.fulfill({ contentType: "text/html", body: "<title>Away</title>" }),
      );
      await page.goto(`${origin}/draft-history-away`);
      await page.goBack();
      await editStep.click();
      assert.equal(await step.inputValue(), "Check the sample plan");
      assert.equal(await nextDate.inputValue(), "2026-11-19");
      assert.equal(await page.getByLabel("Add note").inputValue(), "Draft note about the sample plan");
      await page.reload();
      await editStep.click();
      assert.equal(await step.inputValue(), "Check the sample plan");
      await page.reload();
      await page.getByText("Example deal note", { exact: true }).waitFor();
      const heldStep = Promise.withResolvers<void>();
      const holdStep = async (route: Route) => {
        if (route.request().postDataJSON()?.params?.name === "get-deal-room") await heldStep.promise;
        await route.fallback();
      };
      await page.route("**/mcp", holdStep);
      const loadingStep = page.getByText("Loading your next step…");
      try {
        await editStep.click();
        await loadingStep.waitFor();
        await editStep.click();
        await loadingStep.waitFor({ state: "detached" });
      } finally {
        heldStep.resolve();
        await page.unroute("**/mcp", holdStep);
      }
      await editStep.click();
      assert.equal(
        await step.inputValue(),
        "Send a draft",
        "closing Change next step while it loads discards the draft",
      );
      assert.equal(await nextDate.inputValue(), "");
    }
    await step.fill("Send the plan");
    await saveStep();
    await page.getByText("Next step saved.").waitFor();
    assert.equal(Object.hasOwn(required(stepBody()), "due_on"), false);
    assert.deepEqual(required(stepBody()).seen_current_step, {
      next_step_id: required(next_actions[2]).id,
      change_id: 5,
    });
    assert.equal(writes.filter(([path]) => path === "/api/engine/activities").length, 2);
    assert.equal(writes.filter(([path]) => path === "/api/engine/next-steps").length, 2);
    await step.waitFor();
    assert.equal(await step.inputValue(), "Send the plan");
    await step.fill("Send the revised date");
    await nextDate.fill("Nov 18, 2026");
    const datedSave = page.waitForResponse((response) => {
      if (new URL(response.url()).pathname !== "/mcp") return false;
      const request = response.request().postDataJSON()?.params;
      return request?.name === "set-next-step" && request.arguments?.text === "Send the revised date";
    });
    await saveStep();
    await datedSave;
    assert.equal(required(stepBody()).due_on, "2026-11-18");
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: join(evidence, `monday-review-saves-${width}.png`), fullPage: true });
    if (width === 1440) {
      await page.getByRole("button", { name: "Save next step" }).and(page.locator(":enabled")).waitFor();
      await page.reload();
      await page.getByText("Change next step", { exact: true }).click();
      assert.equal(await nextDate.inputValue(), "2026-11-18", "reopening shows the saved date");
      raceStep = true;
      await step.fill("Send the old plan");
      await saveStep();
      await page.getByText("The next step changed. Review it before saving again.").waitFor();
      await step.waitFor();
      assert.equal(await step.inputValue(), "Send the revised plan");
      assert.equal(seenChangeId(required(stepBody()).seen_current_step), 8);

      const writesBeforeEdit = writes.length;
      required(next_actions[2]).change_id = 10;
      await step.fill("Send the older plan");
      await saveStep();
      await page.getByRole("button", { name: "Save next step" }).and(page.locator(":enabled")).waitFor();
      assert.equal(writes.length, writesBeforeEdit, "a step changed before submit never reaches the save route");
      assert.equal(await step.inputValue(), "Send the revised plan");
    }
    await forward.click();
    await page.getByRole("link", { name: parkedRow.name }).waitFor();
    await forward.click();
    await page.getByRole("link", { name: prospectRow.name }).waitFor();
    await forward.click();
    await page.getByRole("link", { name: droppedRow.name }).waitFor();
    await page.getByRole("button", { name: "Reviewed", exact: true }).click();
    await page.getByText("3 of 4 reviewed this week").waitFor();
    await page.getByRole("link", { name: droppedRow.name }).waitFor();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByText("2 of 4 reviewed this week").waitFor();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    refuseMark = true;
    await page.getByRole("button", { name: "Reviewed", exact: true }).click();
    await page.getByText("This account cannot change the review mark.").waitFor();
    await page.getByText("Change next step", { exact: true }).click();
    await step.fill("Call about the plan");
    await saveStep();
    await page.getByText("Next step saved.").waitFor();
    assert.equal(required(stepBody()).deal_id, parked);
    assert.equal(required(stepBody()).seen_current_step, null);
    assert.equal(boardReads, readsBeforeReview, "Review paging does not reload the Deals board");
    if (width === 1440) {
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("link", { name: row.name }).click();
      await page.getByRole("button", { name: "Add note", exact: true }).click();
      await page.getByRole("dialog", { name: "Log update" }).getByText("Edit step", { exact: true }).click();
      await page.getByText("Add a note", { exact: true }).click();
      await page
        .getByRole("tabpanel", { name: "Overview", exact: true })
        .getByLabel("Note", { exact: true })
        .fill("Example deal page update");
      const localStep = page.getByLabel("Your next step", { exact: true });
      assert.equal(await localStep.inputValue(), "Send the revised plan");
      await localStep.fill("Send the final plan");
      await page.getByRole("button", { name: "Save next step", exact: true }).click();
      await page.locator(".dcc-step", { hasText: "Send the final plan" }).waitFor();
      assert.equal(dealNotes[0]?.text, "Example deal page update");
      const stepChange = writes.find(([path]) => path === stepChanges)?.[1];
      assert.equal(required(stepChange).seen_change_id, 10);
      assert.equal(required(stepChange).repeat_cadence, null);
    }
    review = review.filter((item) => item.deal_id);
    await other.reload();
    await other.getByText("Example deal note", { exact: true }).waitFor();
    await other.getByText("Change next step", { exact: true }).click();
    const otherStep = other.getByLabel("Next step", { exact: true });
    const otherDue = other.getByLabel("Due date", { exact: true });
    await otherStep.fill("Draft next step after a partner edit");
    await otherDue.fill("Nov 20, 2026");
    const mark = { review_id: crypto.randomUUID(), by: "dell", at: "2026-11-09T16:00:00Z" };
    Object.assign(required(review[0]), { reviewed: mark, next_step: "Check the sample lease" });
    await other.clock.runFor(5000);
    await other.getByText("Check the sample lease", { exact: false }).waitFor({ timeout: 2000 });
    await other.getByText("1 of 2 reviewed this week").waitFor();
    await draft.fill("Unsent note after a partner edit");
    Object.assign(required(review[0]), { reviewed: null, state: "closed", next_step: "Check the revised lease" });
    await returnToTab(other);
    await other.getByText("Check the revised lease", { exact: false }).waitFor({ timeout: 2000 });
    await other.getByText("0 of 2 reviewed this week").waitFor();
    assert.equal(await other.getByText("Current next date is overdue.").count(), 0);
    assert.equal(await draft.inputValue(), "Unsent note after a partner edit");
    assert.equal(await draft.and(other.locator(":focus")).count(), 1);
    assert.equal(await otherStep.inputValue(), "Draft next step after a partner edit");
    assert.equal(await otherDue.inputValue(), "Nov 20, 2026");

    await other.getByRole("button", { name: "Next", exact: true }).click();
    await other.getByRole("link", { name: parkedRow.name }).waitFor();
    await other.setViewportSize({ width, height: 340 });
    await draft.fill("Draft note for the other deal");
    await draft.evaluate((node) => node.scrollIntoView({ block: "end", behavior: "instant" }));
    const otherPlace = () =>
      other.evaluate(
        () =>
          scrollY +
          ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(document.getElementById("appMainSlot")).scrollTop,
      );
    const parkedPlace = await otherPlace();
    assert.ok(parkedPlace > 0);
    Object.assign(parkedRow, { reviewed: mark, next_step: "Review the parking plan" });
    await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await other.getByText("Review the parking plan", { exact: true }).waitFor();
    await other.getByText("1 of 2 reviewed this week").waitFor();
    assert.equal(await other.getByRole("link", { name: parkedRow.name }).count(), 1);
    assert.equal(await draft.inputValue(), "Draft note for the other deal");
    const returnedPlace = await otherPlace();
    assert.ok(
      Math.abs(returnedPlace - parkedPlace) <= 2,
      `cached Back restores the review scroll position from ${parkedPlace} to ${returnedPlace}`,
    );

    await other.getByRole("button", { name: "Back", exact: true }).click();
    await other.getByRole("link", { name: row.name, exact: true }).waitFor();
    assert.equal(await draft.inputValue(), "Unsent note after a partner edit");
    await draft.press("Enter");
    await other.getByText("Note added.", { exact: true }).waitFor();
    assert.equal(await draft.inputValue(), "");
    await other.reload();
    await other.getByRole("link", { name: row.name, exact: true }).waitFor();
    assert.equal(await draft.inputValue(), "");

    required(review[0]).state = "closed";
    required(next_actions[2]).due_on = "2026-11-10";
    await page.goto(`${origin}/deals?view=review&mode=live&layout=single&item=deal-${deal}`);
    await page.getByText(/Research · Dell · Closed/).waitFor();
    await page.getByText("Change next step", { exact: true }).click();
    await step.waitFor();
    assert.equal(await page.getByText("Current next date is overdue.").count(), 0);
  });
}

for (const width of [1440, 390])
  test(`the deal separates its emails and meetings at ${width}px`, async (t) => {
    const { origin: fixtureOrigin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 } });
    await page.clock.install({ time: new Date("2026-11-19T18:00:00Z") });
    const deal = { deal_id: crypto.randomUUID(), name: "Example Floor Plan", phase: "research", owner: "joe", seen: 1 };
    const subject = "Floor plan <draft>";
    const title =
      "Review the floor plan and confirm whether the revised layout has room for the extra exam room and the new reception desk";
    const email_threads = [{ subject, latest_message_at: "2026-11-19T17:30:00+00:00" }];
    const thread = [{ kind: "note", text: "Bring the sample plan", actor: "joe", created_at: "2026-11-18T12:00:00Z" }];
    const correspondence = [
      {
        activity_id: "new-email",
        kind: "email",
        subject,
        sender_name: "Example Architect",
        sender: "design@example.test",
        happened_at: "2026-11-19T17:30:00+00:00",
      },
      { activity_id: "meeting", kind: "meeting", title, happened_at: "2026-11-19T16:00:00+00:00" },
      {
        activity_id: "old-email",
        kind: "email",
        subject,
        sender_name: null,
        sender: "plans@example.test",
        happened_at: "2026-11-18T15:00:00+00:00",
      },
    ];
    const callSummary = "Discussed the next showing";
    const activities = [
      ...correspondence.map((entry) => ({
        id: entry.activity_id,
        kind: entry.kind,
        summary: entry.kind === "email" ? entry.subject : entry.title,
        occurred_at: entry.happened_at,
      })),
      { id: "call", kind: "call", summary: callSummary, occurred_at: "2026-11-18T12:00:00Z", actor: "joe" },
    ];
    const readsOn = false;
    let entries = correspondence;
    let waiting: unknown[] = [];
    const env = {
      ENGINE_ROUTING: { get: async (key: string) => (key === "deals-from-engine" && readsOn ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          assert.equal(new URL(request.url).pathname, `/api/engine/deals/${deal.deal_id}`);
          return Response.json({
            ...deal,
            thread,
            email_threads,
            email_follow_ups: waiting,
            correspondence: entries,
            activities,
          });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          const { id } = await request.json();
          const detail = {
            ...deal,
            thread,
            email_threads,
            activities: [
              {
                id: "meeting",
                kind: "meeting",
                source: "calendar",
                summary: title,
                occurred_at: "2026-11-19T16:00:00Z",
              },
            ],
          };
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(detail) }] },
          });
        },
      },
    };
    const seeded = await page.request.post(`${fixtureOrigin}/api/test/seed`, {
      data: { namespace: "deal-correspondence", viewer: "joe" },
    });
    assert.equal(seeded.status(), 200);
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (request.postDataJSON()?.params?.name !== "get-deal-room") return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });

    const tab = page.getByRole("button", { name: "All activity" });
    const panel = page.getByRole("dialog", { name: "Activity" });
    await page.goto(`${fixtureOrigin}/deals?deal=${deal.deal_id}&mode=live`);
    await tab.click();
    const rows = panel.locator(".activity-row:not([hidden])");
    const filter = (name: string) => panel.getByRole("button", { name, exact: true }).click();
    await rows.first().getByText("Example Architect", { exact: false }).waitFor({ timeout: 5_000 });
    assert.equal(await rows.count(), 2);
    assert.match(await renderedText(rows.nth(0)), /Floor plan <draft>[\s\S]*Example Architect today$/);
    assert.match(await renderedText(rows.nth(1)), /Floor plan <draft>[\s\S]*plans@example\.test yesterday$/);
    await rows.first().getByRole("button").click();
    const emailTime = panel.getByRole("region", { name: subject, exact: true }).locator(":scope > .activity-meta time");
    assert.equal(await emailTime.getAttribute("datetime"), required(correspondence[0]).happened_at);
    assert.equal(await emailTime.textContent(), "Nov 19, 11:30 AM");
    await panel.locator("[data-activity-close]").click();
    await filter("Calls and meetings");
    assert.match(await renderedText(rows.nth(0)), /^Review the floor plan[\s\S]*today$/);
    await filter("Notes");
    assert.equal(await rows.getByText("Bring the sample plan", { exact: true }).count(), 1);
    assert.equal(await rows.getByText(callSummary, { exact: true }).count(), 1);
    await filter("Emails");
    assert.equal(await page.getByText("File email to this deal", { exact: true }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await panel.screenshot({ path: join(evidence, `deal-correspondence-${width}.png`) });

    await panel.getByRole("button", { name: "Close", exact: true }).click();
    const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
    await overview.getByRole("region", { name: "Touchpoints" }).locator(".dcc-touch-text").first().waitFor();
    for (const text of [subject, title]) {
      assert.equal(
        await overview.locator(".dcc-step").getByText(text, { exact: true }).count(),
        0,
        `The plan shows ${text}`,
      );
    }
    await tab.click();
    thread.length = 0;
    activities.length = 0;
    entries = [];
    await page.getByRole("button", { name: "Refresh deal", exact: true }).click();
    await panel.getByText("No emails.", { exact: true }).waitFor();
    assert.equal(await rows.count(), 0);
    waiting = [{ proposal_id: crypto.randomUUID(), kind: "file_to_deal", email: { subject: "" } }];
    await page.getByRole("button", { name: "Refresh deal", exact: true }).click();
    await panel
      .getByText("No emails or meetings filed yet. 1 email is waiting to be filed on Overview.", { exact: true })
      .waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await panel.screenshot({ path: join(evidence, `deal-correspondence-waiting-${width}.png`) });
  });

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`a partner can finish deal steps at ${width}px in ${theme}`, async (t) => {
      const { origin: fixtureOrigin, newPage } = await startDealFixture(t);
      const page = await newPage({ viewport: { width, height: 900 } });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.clock.setFixedTime(new Date("2026-11-20T16:00:00Z"));
      const deal = crypto.randomUUID();
      const row = { id: deal, deal_id: deal, name: "Example Deal", owner: "joe", phase: "research", seen: 23 };
      const own = {
        id: crypto.randomUUID(),
        description: "Send the sample plan. Confirm access with the property manager before sending it to the tenant.",
        owner: "joe",
        due_on: "2026-11-24",
        status: "open",
        change_id: 10,
        display_title: "Send the sample plan.",
        display_instruction:
          "Send the sample plan. Confirm access with the property manager before sending it to the tenant.",
        set_by: "Example Partner",
        set_at: "2026-10-29T13:51:00Z",
      };
      const other = {
        ...own,
        id: crypto.randomUUID(),
        owner: "dell",
        due_on: null,
        change_id: 11,
        set_by: null,
        set_at: "2026-10-30T14:30:00Z",
      };
      const writes: Record<string, unknown>[] = [];
      let ownReceipt: unknown;
      const env = {
        ENGINE_ROUTING: {
          get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
        },
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (path === "/api/engine/deals")
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [row] });
            if (path === `/api/engine/deals/${deal}`)
              return Response.json({ ...row, email_follow_ups: [], next_actions: [own, other] });
            const step = [own, other].find((step) => path === `/api/engine/next-steps/${step.id}/end`);
            assert.ok(step, `Unexpected engine path ${path}`);
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("origin"), fixtureOrigin);
            assert.ok(request.headers.get("x-carr-csrf"));
            const body = await request.json();
            assert.equal(body.resolution, "done");
            assert.match(body.idempotency_key, /^[\da-f-]{36}$/i);
            writes.push({ id: step.id, ...body });
            if (step === own && ownReceipt) return Response.json(ownReceipt);
            if (body.base_version !== step.change_id)
              return Response.json({ error: "version_conflict", current_version: step.change_id }, { status: 409 });
            const change_id = step.change_id + 1;
            Object.assign(step, { status: "done", actor: "joe", updated_at: "2026-11-20T17:00:00Z", change_id: null });
            const receipt = { next_step_id: step.id, status: "done", change_id };
            if (step === own) {
              ownReceipt = receipt;
              return Response.json({ ...receipt, change_id: body.base_version });
            }
            return Response.json(receipt);
          },
        },
      };
      const seeded = await page.request.post(`${fixtureOrigin}/api/test/seed`, {
        data: { namespace: "deal-step-done", viewer: "joe" },
      });
      assert.equal(seeded.status(), 200);
      await page.route(/\/(mcp|api\/engine\/next-steps\/[^/]+\/end)$/, async (route) => {
        const request = route.request();
        if (
          new URL(request.url()).pathname === "/mcp" &&
          !["deal-room-board", "get-deal-room"].includes(request.postDataJSON()?.params?.name)
        )
          return route.continue();
        const response = await handleDoctorcreRequest(
          new Request(request.url(), {
            method: request.method(),
            headers: await request.allHeaders(),
            body: requestBody(request.postDataBuffer()),
          }),
          env,
        );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      });

      await page.goto(`${fixtureOrigin}/deals?deal=${deal}&mode=live`);
      // The Command Center leads with Joe's step and keeps Dell's next in line.
      const plan = page.getByRole("region", { name: "Deal plan" });
      const active = plan.locator(".dcc-step[data-state=active]");
      await active.getByText(own.display_title, { exact: true }).waitFor();
      assert.equal(await renderedText(active.locator(".dcc-due")), "Joe · due Nov 24");
      assert.equal(await renderedText(plan.locator(".dcc-step", { hasText: "Dell" }).locator(".dcc-due")), "Dell");
      const capture = (region: Locator | Page, stage: string) =>
        region.screenshot({ path: join(evidence, `deal-step-${stage}-${width}-${theme}.png`), animations: "disabled" });
      await capture(plan, "open");
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      const done = plan.getByRole("button", { name: "Mark done", exact: true });
      assert.equal(await done.count(), 1);
      assert.ok(
        await done.evaluate((el, floor) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return (
            width >= floor && height >= floor && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          );
        }, controlFloor(width)),
        "Mark done has an unobstructed full-size target",
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await done.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      assert.ok(
        await done.evaluate((el) => {
          const { outlineStyle, outlineWidth } = getComputedStyle(el);
          return el.matches(":focus-visible") && outlineStyle === "solid" && parseFloat(outlineWidth) > 0;
        }),
        "Tab reaches Mark done and shows a focus ring",
      );
      await capture(page, "focus");

      // A receipt that does not confirm the save asks again; the retry replays the same save.
      await page.keyboard.press("Enter");
      await page
        .getByText("Could not confirm this step is done. Choose Mark done again to check.", { exact: true })
        .waitFor();
      await done.click();
      // Both steps share their title, so Dell's owner line shows the next one leads.
      await active.locator(".dcc-due", { hasText: /^Dell$/ }).waitFor();
      assert.equal(own.status, "done");

      // A step changed elsewhere asks for the latest version before it ends.
      other.change_id = 15;
      await done.click();
      await page.getByText("This step changed. Review the latest version.", { exact: true }).waitFor();
      assert.equal(other.status, "open");
      await done.click();
      await active.waitFor({ state: "detached" });
      assert.equal(other.status, "done");

      await page.getByRole("button", { name: "All activity" }).click();
      const timeline = page.getByRole("dialog", { name: "Activity" });
      await timeline.getByRole("button", { name: "Changes", exact: true }).click();
      const doneRows = timeline.locator(".activity-row", { hasText: own.description });
      await doneRows.nth(1).waitFor();
      assert.equal(await doneRows.count(), 2);
      for (const index of [0, 1])
        assert.match((await renderedText(doneRows.nth(index))).replace(/\s+/g, " "), /Done.*Joe/);
      await capture(timeline, "timeline");
      assert.deepEqual(
        writes.map(({ id, base_version }) => [id, base_version]),
        [
          [own.id, 10],
          [own.id, 10],
          [other.id, 11],
          [other.id, 15],
        ],
      );
      assert.deepEqual(writes[1], writes[0]);
      assert.notEqual(required(writes[2]).idempotency_key, required(writes[3]).idempotency_key);
    });

for (const width of [1440, 390])
  test(`a changed checklist item stays open until reviewed again at ${width}px`, async (t) => {
    const { origin: fixtureOrigin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 } });
    const deal = crypto.randomUUID();
    const step = {
      id: crypto.randomUUID(),
      title: "Review the floor plan",
      due_on: "2026-11-24",
      status: "open",
      change_id: 0,
    };
    const short = { ...step, id: crypto.randomUUID(), title: "Call the office" };
    const url = `https://example.test/plans/${"long-path-".repeat(25)}`;
    const instruction = `Confirm signage against the plan (${url}) before replying.`;
    const row = { id: deal, deal_id: deal, name: "Example Deal", owner: "joe", phase: "research", seen: 23 };
    const writes: Record<string, unknown>[] = [];
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname } = new URL(request.url);
          const { change_id, ...item } = step;
          if (pathname === "/api/engine/deals")
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [{ ...row, items: [item] }],
            });
          if (pathname === `/api/engine/deals/${deal}`)
            return Response.json({
              ...row,
              email_follow_ups: [],
              items: [item, short],
              next_actions: [
                {
                  ...step,
                  description: `Confirm signage against [the plan](${url}) before replying.`,
                  display_title: step.title,
                  display_instruction: instruction,
                  change_id: step.status === "open" ? change_id : null,
                },
                { ...short, description: short.title, display_title: short.title, display_instruction: null },
              ],
            });
          if (pathname !== `/api/engine/next-steps/${step.id}/end`) return new Response(null, { status: 404 });
          const command = await request.json();
          writes.push(command);
          if (command.base_version !== undefined && command.base_version !== change_id)
            return Response.json({ error: "version_conflict", current_version: change_id }, { status: 409 });
          step.status = "done";
          return Response.json({ next_step_id: step.id, status: "done", change_id: change_id + 1 });
        },
      },
    };
    const seeded = await page.request.post(`${fixtureOrigin}/api/test/seed`, {
      data: { namespace: "checklist-version", viewer: "joe" },
    });
    assert.equal(seeded.status(), 200);
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (!["deal-room-board", "get-deal-room", "complete-deal-item"].includes(request.postDataJSON()?.params?.name))
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });

    await page.goto(`${fixtureOrigin}/deals?deal=${deal}&mode=live`);
    await page.getByRole("button", { name: "Edit details" }).click();
    const stillNeeded = page.locator("#recordPanel .deal-items").getByRole("listitem").filter({ hasText: step.title });
    const title = stillNeeded.getByRole("button", { name: step.title, exact: true });
    await title.waitFor();
    const shortRow = page.locator("#recordPanel .deal-items").getByRole("listitem").filter({ hasText: short.title });
    assert.equal(await shortRow.getByText(short.title, { exact: true }).count(), 1);
    await shortRow.getByRole("button", { name: short.title }).click();
    const shortSheet = page.getByRole("dialog", { name: short.title });
    await shortSheet.waitFor();
    assert.equal(await shortSheet.getByText(short.title, { exact: true }).count(), 1);
    await page.keyboard.press("Escape");
    const body = stillNeeded.getByText(instruction, { exact: true });
    assert.equal(await body.isVisible(), true);
    const heading = await title.boundingBox();
    assert.ok(required(await body.boundingBox()).y >= required(heading).y + required(heading).height);
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    await title.click();
    const sheet = page.getByRole("dialog", { name: step.title });
    const done = sheet.getByRole("button", { name: "Mark done", exact: true });
    await done.waitFor();
    assert.equal(await sheet.getByText(instruction, { exact: true }).isVisible(), true);
    Object.assign(step, { due_on: "2026-11-26", change_id: 17 });
    await done.click();
    const reload = sheet.getByRole("button", { name: "Reload item" });
    await reload.waitFor({ timeout: 5000 });
    assert.match(required(await sheet.getByRole("status").textContent()), /item changed/i);
    assert.equal(await done.count(), 0);
    assert.equal(await sheet.locator("time").textContent(), "Nov 24");
    assert.deepEqual(
      writes.map(({ base_version }) => base_version),
      [0],
    );
    assert.equal(step.status, "open");
    assert.equal(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    await sheet.screenshot({ path: join(evidence, `checklist-conflict-${width}.png`) });

    await reload.click();
    await done.waitFor();
    assert.equal(await sheet.locator("time").textContent(), "Nov 26");
    assert.equal(writes.length, 1);
    await done.click();
    await sheet.getByText("Item marked done", { exact: true }).waitFor();
    assert.equal(step.status, "done");
    assert.deepEqual(
      writes.map(({ base_version }) => base_version),
      [0, 17],
    );
    assert.notEqual(required(writes[0]).idempotency_key, required(writes[1]).idempotency_key);
  });

for (const width of [1440, 390]) {
  test(`a National deal shows its facts once and its next confirmed date at ${width}px`, async (t) => {
    const { origin: fixtureOrigin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 }, timezoneId: "America/Los_Angeles" });
    const moreIds: string[] = Array.from({ length: 5 }, () => crypto.randomUUID());
    const [deal, account, lease, confirmed, proposed] = [
      required(moreIds[0]),
      required(moreIds[1]),
      required(moreIds[2]),
      required(moreIds[3]),
      required(moreIds[4]),
    ];
    const nextDate = { id: confirmed, kind: "lease_expiration", due_on: "2026-11-19" };
    const row = {
      id: deal,
      deal_id: deal,
      name: "Example Expansion",
      client_name: "Example Practice",
      phase: "closed",
      owner: "dell",
      workspace_kind: "national_account",
      account_client_id: account,
      type: "purchase",
      kind: "purchase",
      reason: "renewal",
      renews_lease_id: lease,
      market: "Example City",
      market_agent: "Example Agent",
      outcome: "won",
      closed_value: "125000",
      next_date: "2026-11-18",
    };
    const board = { schema_version: "local-deals-board.v2", actor: "joe", deals: [], closed_deals: [], lost_deals: [] };
    const readsOn = false;
    const env = {
      ENGINE_ROUTING: { get: async (key: string) => (readsOn && key === "deals-from-engine" ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request: Request) =>
          Response.json(
            new URL(request.url).pathname.endsWith(deal)
              ? {
                  ...row,
                  email_follow_ups: [],
                  next_critical_date: nextDate,
                  critical_dates: [
                    { id: proposed, kind: "option_notice", due_on: "2026-11-17", status: "proposed" },
                    { ...nextDate, status: "open" },
                  ],
                }
              : board,
          ),
      },
      CARR: {
        fetch: async (request: Request) => {
          const { id, params } = await request.json();
          const data = params.name === "deal-room-board" ? board : row;
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          });
        },
      },
    };
    const seeded = await page.request.post(`${fixtureOrigin}/api/test/seed`, {
      data: { namespace: "national-deal-facts", viewer: "joe" },
    });
    assert.equal(seeded.status(), 200);
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (!["deal-room-board", "get-deal-room"].includes(request.postDataJSON()?.params?.name)) return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });

    const detail = page.locator("#recordPanel");
    const header = detail.locator("#workspaceFacts");
    const snapshot = detail.getByRole("dialog", { name: "Deal details" });
    const dates = detail.getByRole("region", { name: "Critical dates" });
    const open = async () => {
      await page.goto(`${fixtureOrigin}/deals?deal=${deal}&mode=live`);
      await detail.getByRole("button", { name: "Edit details" }).click();
      await snapshot.waitFor();
    };
    await open();
    const leaseDate = dates
      .locator(".critical-date")
      .filter({ hasText: "Lease expiration" })
      .locator(':scope > p > time[datetime="2026-11-19"]');
    await leaseDate.waitFor({ timeout: 5000 });
    // The next critical date left the header for the dates row under the tabs (design CHANGE 14).
    assert.equal(await header.locator("time").count(), 0);
    assert.equal(await header.getByText("Next critical date", { exact: true }).count(), 0);
    assert.equal(await header.getByText("Example Practice", { exact: true }).count(), 1);
    for (const [label, value] of [
      ["Market", "Example City"],
      ["Deal kind", "Purchase"],
      ["Deal reason", "Renewal"],
    ] as const) {
      const fact = header.getByText(label, { exact: true });
      assert.equal(await fact.count(), 1);
      assert.equal(await fact.locator("..").getByText(value, { exact: true }).count(), 1);
      assert.equal(await snapshot.getByText(value, { exact: true }).count(), 0);
    }
    for (const [label, value] of [
      ["Market agent", "Example Agent"],
      ["Closed value", "$125,000.00"],
    ] as const) {
      const fact = snapshot.getByText(label, { exact: true });
      assert.equal(await fact.count(), 1);
      assert.equal(await fact.locator("..").getByText(value, { exact: true }).count(), 1);
      assert.equal(await header.getByText(value, { exact: true }).count(), 0);
    }
    assert.equal(await snapshot.getByText("Lease not recorded").count(), 0);
    assert.ok(!required(await detail.textContent()).includes(lease));
    assert.equal(await detail.locator(`a[href*="${lease}"]`).count(), 0);
    assert.ok(await header.evaluate((element) => element.scrollWidth <= element.clientWidth));
    await page.screenshot({ path: join(evidence, `deal-facts-${width}.png`) });
  });
}

test("the switched Deals editor submits once on Enter and adds a line on Shift+Enter at 390px", async (t) => {
  const nextActions = [{ id: crypto.randomUUID(), owner: "joe", status: "open", description: "Check the floor plan" }];
  const { page, deal } = await clientWebsitePage(dealPages(t), { width: 390, nextActions });
  await page.goto(`${origin}/deals?deal=${deal}&focus=next-step&mode=live`);
  const form = page.locator("#detailUpdateForm");
  await form.evaluate((node) => {
    node.dataset.submissionCount = "0";
    node.addEventListener("submit", (event) => {
      node.dataset.submissionCount = String(Number(node.dataset.submissionCount) + 1);
      event.preventDefault();
      event.stopPropagation();
    });
  });
  const field = page.getByLabel("Your next step", { exact: true });
  await field.fill("Send the floor plan");
  await field.press("Shift+Enter");
  assert.equal(await field.inputValue(), "Send the floor plan\n");
  assert.equal(await form.getAttribute("data-submission-count"), "0");
  await field.press("Enter");
  assert.equal(await form.getAttribute("data-submission-count"), "1");
  assert.equal(await field.inputValue(), "Send the floor plan\n");
});

for (const width of [1440, 390]) {
  test(`the switched Deals editor wraps the saved instruction at ${width}px`, async (t) => {
    const instruction = "Confirm the revised floor plan with the site manager. ".repeat(8).trim();
    const nextActions = [{ id: crypto.randomUUID(), owner: "joe", status: "open", description: instruction }];
    const { page, deal, enginePaths } = await clientWebsitePage(dealPages(t), { width, nextActions });
    await page.goto(`${origin}/deals?deal=${deal}&focus=next-step&mode=live`);
    const field = page.getByLabel("Your next step", { exact: true });
    await page.waitForFunction(
      (expected) => document.querySelector<HTMLInputElement>("#dealUpdateStep")?.value === expected,
      instruction,
    );
    assert.ok(
      await field.evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight),
    );
    assert.ok(enginePaths.includes(`/api/engine/deals/${deal}`));
  });

  test(`a Home link focuses the exact deal step at ${width}px`, async (t) => {
    const nextActions: NextAction[] = ["dell", "joe"].map((owner) => ({
      id: crypto.randomUUID(),
      owner,
      status: "open",
      due_on: "2026-11-10",
      description: "Check the lease",
      set_by: "Example Partner",
      set_at: "2026-11-03T16:00:00Z",
      set_from: "meeting",
    }));
    nextActions.push({ id: crypto.randomUUID(), owner: "joe", status: "open", title: "Confirm the site visit" });
    const fixture = await startDealFixture(t);
    const { page, deal } = await clientWebsitePage(fixture, { width, nextActions });
    for (const step of nextActions) {
      await page.goto(`${fixture.origin}/deals?deal=${deal}&focus=next-step&step=${step.id}&mode=live`);
      const focused = page.locator(`.dcc-step[data-detail-focus="next-step-${step.id}"]:focus`);
      await focused.waitFor();
      assert.equal(
        await focused.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight;
        }),
        true,
      );
      assert.match(required(await focused.textContent()), new RegExp(required(step.title ?? step.description)));
      await page.screenshot({ path: join(evidence, `home-step-${step.owner}-${width}.png`) });
    }
    await page.goto(`${fixture.origin}/deals?deal=${deal}&focus=next-step&mode=live`);
    await page
      .locator("#detailNextStepEditor[open]")
      .getByRole("textbox", { name: /next step/i })
      .waitFor();
  });

  test(`Client portal opens the other partner's website at ${width}px`, async (t) => {
    const fixture = await startDealFixture(t);
    const { page, deal, website, grant, enginePaths } = await clientWebsitePage(fixture, { width });
    await page
      .context()
      .route(`${website}/?grant=${grant}`, (route) =>
        route.fulfill({ body: "<h1>Example client website</h1>", contentType: "text/html" }),
      );
    await page.goto(`${fixture.origin}/deals?deal=${deal}&tab=client-portal&mode=live`);
    const view = page.getByRole("tabpanel", { name: "Client portal" });
    const open = websitePreview(view, website);
    await open.waitFor();
    await settles(async () => {
      assert.deepEqual((await view.getByRole("button").allTextContents()).slice(0, 4), [
        "Manage",
        "Shared items",
        "Copy client link",
        "View as Example Contact (opens in a new tab)",
      ]);
    });
    await page.route("http://127.0.0.1:4682/api/state", (route) => route.fulfill({ json: { state: "idle" } }));
    await page.getByRole("button", { name: /account and settings/i }).click();
    await page.getByRole("button", { name: "Check call recorder status" }).click();
    await page.getByRole("button", { name: "Call mode", exact: true }).click();
    const recorder = page.getByRole("dialog", { name: /Call mode/i });
    await recorder.getByRole("button", { name: "Start another call" }).waitFor();
    await recorder.getByRole("button", { name: "Close Call Mode" }).click();
    await page.screenshot({ path: join(evidence, `client-portal-${width}.png`) });
    const popupPromise = page.waitForEvent("popup");
    await open.click();
    const popup = await popupPromise;
    await popup.getByRole("heading", { name: "Example client website" }).waitFor();
    assert.deepEqual(
      enginePaths.filter((path) => path.endsWith("/open")),
      [`/api/engine/deals/${deal}/client-website/open`],
    );
  });

  test(`Old tab links open the tab that took over at ${width}px`, async (t) => {
    const fixture = await startDealFixture(t);
    const { page, deal } = await clientWebsitePage(fixture, { width });
    for (const [old, name] of [
      ["client-view", "Client portal"],
      ["tours", "Client portal"],
      ["timeline", "Activity"],
      ["correspondence", "Activity"],
      ["market-terms", "Overview"],
    ] as const) {
      await page.goto(`${fixture.origin}/deals?deal=${deal}&tab=${old}&mode=live`);
      if (name === "Activity") await page.getByRole("dialog", { name }).waitFor();
      else await page.getByRole("tab", { name, exact: true, selected: true }).waitFor();
    }
  });
}

for (const [width, savesOn] of [
  [1440, true],
  [390, true],
  [390, false],
] as const) {
  test(`closed deal has no website setup with Deals saves ${savesOn ? "on" : "off"} at ${width}px`, async (t) => {
    const fixture = await startDealFixture(t);
    const { page, deal } = await clientWebsitePage(fixture, { closed: true, savesOn, linked: false, width });
    await page.goto(`${fixture.origin}/deals?deal=${deal}&mode=live`);
    const overview = page.getByRole("tabpanel", { name: "Overview" });
    await overview.locator('[data-detail-read="path"]').waitFor({ state: "attached" });
    assert.equal(await overview.getByText("Set up client website", { exact: true }).count(), 0);
  });
}

for (const width of [1440, 390]) {
  test(`the National review entry opens Monday review at ${width}px`, async (t) => {
    const { origin: fixtureOrigin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 } });
    const account = {
      account_client_id: crypto.randomUUID(),
      account_name: "Example National Account",
      account_owner: "dell",
    };
    const board = { schema_version: "local-deals-board.v2", actor: "joe", accounts: [account], deals: [] };
    await page.request.post(`${fixtureOrigin}/api/test/seed`, {
      data: { namespace: `national-review-entry-${width}`, viewer: "joe", reset: true },
    });
    const env = {
      ASSETS: {
        fetch: async () =>
          new Response(await readFile(join(outDir, "site", "monday-review.html")), {
            headers: { "content-type": "text/html" },
          }),
      },
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-qa-joe" });
          return Response.json(path === "/api/engine/weekly-reviews" ? { items: [] } : board);
        },
      },
    };
    const throughWorker = async (route: Route) => {
      const request = route.request();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    };
    await page.route("**/mcp", (route) =>
      route.request().postDataJSON()?.params?.name === "deal-room-board" ? throughWorker(route) : route.continue(),
    );
    await page.route(
      (url) =>
        url.pathname === "/api/engine/weekly-reviews" ||
        (url.pathname === "/deals" && url.searchParams.get("view") === "review"),
      throughWorker,
    );

    await page.goto(`${fixtureOrigin}/deals?view=national&mode=live`);
    await page.getByRole("button", { name: /Example National Account/ }).click();
    const active = page.locator("#mondayReviewLink:not([hidden])");
    await active.waitFor({ state: "attached", timeout: 5000 });
    if (!(await active.isVisible())) await page.getByRole("button", { name: "Workspace sidebar" }).click();
    await active.waitFor();
    assert.equal(await page.getByRole("button", { name: "Review deals" }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Monday review" }).count(), 1);
    await page.screenshot({ path: join(evidence, `national-review-entry-${width}.png`) });
    await page.getByRole("link", { name: "Monday review" }).click();
    await page.getByRole("main", { name: "Monday review" }).waitFor();
  });
}

for (const width of [1440, 390])
  test(`Closed deals offers only available automatic Undo at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 } });
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `closed-undo-${width}`, viewer: "joe", reset: true },
    });
    const row = (name: string, source: string, undoable: boolean) => ({
      id: crypto.randomUUID(),
      name,
      owner: "joe",
      phase: "closed",
      seen: 7,
      phase_change: {
        source,
        undoable,
        automatic: true,
        event_id: crypto.randomUUID(),
        phase: "closed",
        prior_phase: "legal",
        evidence_date: "2026-11-17",
      },
    });
    const blocked = row("Example Recorded Invoice", "copied", false);
    const copied = row("Example Copied Close", "copied", true);
    const invoice = row("Example Invoice Close", "invoice", true);
    const rows = [blocked, copied, invoice],
      writes: Record<string, unknown>[] = [];
    const board = () => ({
      schema_version: "local-deals-board.v2",
      actor: "joe",
      deals: [],
      closed_deals: rows,
      lost_deals: [],
    });
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") return Response.json(board());
          writes.push({ path, body: await request.json() });
          if (path.includes(invoice.phase_change.event_id) && writes.length === 1)
            return Response.json(
              { error: "version_conflict", hint: "This invoice close cannot be undone." },
              { status: 409 },
            );
          const index = rows.findIndex((item) => path.includes(item.id) || path.includes(item.phase_change.event_id));
          if (index >= 0) rows.splice(index, 1);
          return Response.json({
            status: "undone",
            invoice_id: invoice.phase_change.event_id,
            deal_id: copied.id,
            phase: "legal",
            phase_changed_at: "2026-11-19T18:00:00Z",
          });
        },
      },
    };
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (
        !["deal-room-board", "undo-automatic-phase-move", "undo-invoice-close"].includes(
          request.postDataJSON()?.params?.name,
        )
      )
        return route.continue();
      const response = await handleDoctorcreRequest(
        new Request(request.url(), {
          method: request.method(),
          headers: await request.allHeaders(),
          body: requestBody(request.postDataBuffer()),
        }),
        env,
      );
      return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });
    await page.goto(`${origin}/deals?mode=live`);
    await showArchive(page, "Closed deals");
    const card = (deal: { id: string }) => page.locator(`article[data-id="${deal.id}"]`);
    await card(blocked).getByText("Closed automatically", { exact: true }).waitFor();
    assert.equal(await card(blocked).getByRole("button", { name: /Undo/ }).count(), 0);
    await card(copied).getByRole("button", { name: "Undo", exact: true }).waitFor();
    await card(invoice).getByRole("button", { name: "Undo invoice close" }).waitFor();
    await page.locator("#closedDealsView").screenshot({ path: join(evidence, `closed-undo-${width}.png`) });
    await card(invoice).getByRole("button", { name: "Undo invoice close" }).click();
    await card(invoice).getByText("This invoice close cannot be undone.", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(required(writes[0]).path, `/api/engine/invoice-emails/${invoice.phase_change.event_id}/undo`);
    await card(invoice).getByRole("button", { name: "Undo invoice close" }).click();
    await card(invoice).waitFor({ state: "detached" });
    await card(copied).getByRole("button", { name: "Undo", exact: true }).click();
    await card(copied).waitFor({ state: "detached" });
    assert.equal(required(writes[2]).path, `/api/engine/deals/${copied.id}/phase/undo`);
  });
