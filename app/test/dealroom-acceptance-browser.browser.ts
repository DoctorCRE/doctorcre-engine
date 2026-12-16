import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { required } from "./test-values.ts";

function refusalRows(rows: [string, number, string, string][]): [string, number, string, string][] {
  return rows;
}

function noAttention(): null | boolean | { reason: string; since: string } {
  return null;
}
function requestBody(buffer: Buffer | null): BodyInit | null {
  return buffer === null ? null : new Uint8Array(buffer);
}

const {
  handleDoctorcreRequest,
}: {
  handleDoctorcreRequest(
    request: Request,
    env: Record<string, unknown>,
    context?: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response>;
} = await import(import.meta.resolve("../src/worker.js"));

import type { Locator, Page, Route } from "playwright";
import {
  dealPages,
  evidence,
  useDealroomAcceptanceArtifact as loadDealroomAcceptanceArtifact,
  origin,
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

const showView = (page: Page, view: string) => page.locator(`#dealView [data-view="${view}"]`).click();
const displayOptions = (page: Page) => page.getByRole("button", { name: "Display options" }).click();
async function showParked(page: Page) {
  await displayOptions(page);
  await page.getByRole("checkbox", { name: /^Parked/ }).click();
  await page.keyboard.press("Escape");
}
async function showArchive(page: Page, name: string) {
  await displayOptions(page);
  await page.getByRole("button", { name, exact: true }).click();
}
// The List view groups parked deals under a collapsed heading that names its count.
const parkedGroup = (page: Page) => page.locator(".deal-list").getByRole("button", { name: /^Parked \d+$/ });

for (const width of [1440, 390]) {
  test(`parking, renewal and ended deal captions at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 }, timezoneId: "America/Los_Angeles" });
    await page.clock.setFixedTime(new Date("2026-11-20T18:00:00Z"));
    const deal = <T extends object>(name: string, fields: T) => ({
      id: crypto.randomUUID(),
      name,
      owner: "joe",
      phase: "research",
      seen: 1,
      ...fields,
    });
    const parked = { operating_state: "parked", parking_reason: "client_paused" };
    const legacyStep = "Confirm the revised floor plan with the site manager. ".repeat(8).trim();
    const automatic = deal("Example Automatic Parking", {
      ...parked,
      parked_automatically: true,
      parked_by: null,
      next_step: legacyStep,
      open_actions: [{ id: crypto.randomUUID(), owner: "joe", status: "open", description: legacyStep }],
    });
    const partner = deal("Example Partner Parking", {
      ...parked,
      parking_note: "Waiting for the tenant",
      parked_automatically: false,
      parked_by: "dell",
    });
    const renewal = {
      kind: null,
      reason: "renewal",
      renewal_lease_unrecorded: true,
      client_name: "Example Practice",
      closed_on: "2026-11-02",
    };
    const nextActions = [
      {
        id: crypto.randomUUID(),
        owner: "joe",
        description: "Send the sample plan",
        status: "open",
        due_on: "2026-10-21",
      },
      {
        id: crypto.randomUUID(),
        owner: "dell",
        description: "Check the sample lease",
        status: "open",
        due_on: "2026-10-20",
      },
      {
        id: crypto.randomUUID(),
        owner: "joe",
        description: "Find the sample map",
        status: "done",
        due_on: "2026-10-19",
      },
    ];
    const items = [
      { id: crypto.randomUUID(), title: "Review fixture checklist", status: "open", due_on: "2026-10-19", bullets: [] },
    ];
    const won = deal("Example Closed Renewal", {
      ...renewal,
      client_name: "Example Closed Renewal",
      type: "renewal",
      phase: "closed",
      outcome: "won",
      next_actions: [...nextActions, { ...items[0], owner: "joe", change_id: 1 }],
      items,
    });
    const undated = deal("Example Undated Deal", {
      phase: "invoiced",
      kind: "build_to_suit",
      type: "build_to_suit",
      client_name: "Example Clinic",
      owner: "dell",
      outcome: null,
      closed_on: null,
      invoiced_on: null,
      next_actions: nextActions,
    });
    const reasonOnly = deal("Example Former Office", {
      phase: "closed",
      outcome: "won",
      closed_on: "2026-10-15",
      kind: null,
      type: "relocation",
      reason: "relocation",
      client_name: "Example Studio",
    });
    const lost = deal("Example Lost Renewal", {
      ...renewal,
      kind: "sale_leaseback",
      type: "sale_leaseback",
      ...parked,
      phase: "pending",
      outcome: "lost",
      lost_reason: "Plans changed",
      next_actions: nextActions,
    });
    const lostNoReason = deal("Example Lost Without Deal Reason", { phase: "dead", outcome: "lost" });
    const lostUnknown = deal("Example Lost Renewal With Unknown Type", {
      ...renewal,
      type: "renewal",
      ...parked,
      phase: "closed",
      outcome: "lost",
      closed_on: null,
      lost_reason: "not recorded before this system",
    });
    const withLease = deal("Example Renewal With Lease", {
      kind: "lease",
      reason: "renewal",
      type: "lease",
      phase: "dead",
      outcome: "lost",
    });
    const rows = [automatic, partner, won, undated, reasonOnly, lost, lostNoReason, lostUnknown, withLease];
    const board = () => ({
      schema_version: "local-deals-board.v2",
      actor: "joe",
      deals: [automatic, partner],
      closed_deals: [won, undated, reasonOnly],
      lost_deals: [lost, lostNoReason, lostUnknown, withLease],
    });
    const switches = new Set<string>();
    let revivals = 0;
    const env = {
      ENGINE_ROUTING: { get: async (key: string) => (switches.has(key) ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") return Response.json(board());
          if (path === `/api/engine/deals/${automatic.id}/changes`) {
            const { idempotency_key, ...change } = await request.json();
            assert.match(idempotency_key, /^[\da-f-]{36}$/);
            assert.deepEqual(change, { seen_change_id: 1, fields: { parking_reason: null, parking_note: null } });
            Object.assign(automatic, {
              operating_state: "active",
              parking_reason: null,
              parked_automatically: false,
              seen: 2,
            });
            revivals++;
            return Response.json({ deal_id: automatic.id, change_id: automatic.seen });
          }
          const row = rows.find((item) => path === `/api/engine/deals/${item.id}`);
          return row
            ? Response.json({ ...row, deal_id: required(row).id, email_follow_ups: [] })
            : new Response(null, { status: 404 });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          const { id, params } = await request.json();
          const data =
            params.name === "deal-room-board" ? board() : rows.find((item) => item.id === params.arguments.deal);
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          });
        },
      },
    };
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `deal-captions-${width}`, viewer: "joe", reset: true },
    });
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (!["deal-room-board", "get-deal-room", "patch-deal-field"].includes(request.postDataJSON()?.params?.name))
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

    const card = (row: { id?: string }) => page.locator(`article[data-id="${row.id}"]`);
    const detail = page.locator("#recordPanel");
    const caption = (scope: Page | Locator, text: string) => scope.getByText(text, { exact: true });
    const capture = (locator: Locator, name: string) =>
      locator.screenshot({ path: join(evidence, `deal-captions-${width}-${name}.png`) });
    const openDetail = async (row: { id?: string; operating_state?: string; name: string }) => {
      const title =
        row.operating_state === "parked"
          ? caption(card(row), row.name)
          : card(row).getByRole("button", { name: row.name, exact: true });
      await title.click();
      await page.locator("#panelTitle").getByText(row.name, { exact: true }).waitFor();
    };
    const back = () => page.getByRole("button", { name: "Back to deals", exact: true }).click();
    const parkedPhase = caption(detail.locator("#workspaceFacts"), "Research · Parked");
    const boardUrl = `${origin}/deals?mode=live`;
    await page.goto(boardUrl);
    await showParked(page);
    await card(automatic).waitFor();
    // A phone shows only the grouped board; the List view is a computer's.
    if (width > 760) {
      await showView(page, "list");
      assert.equal(await parkedGroup(page).getAttribute("aria-expanded"), "false");
      await parkedGroup(page).click();
      const step = caption(card(automatic), legacyStep);
      await step.waitFor();
      assert.equal(await step.getAttribute("title"), legacyStep);
      assert.ok(
        await step.evaluate(
          (el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth,
        ),
      );
      await showView(page, "board");
    }
    await page.goto(boardUrl);
    await showParked(page);
    await caption(card(automatic), "Client paused").waitFor();
    await caption(card(partner), "Client paused").waitFor();
    await capture(page.locator('[data-column="parked"]'), "parked");
    await openDetail(automatic);
    await caption(detail, "Parked automatically").waitFor({ timeout: 5000 });
    assert.equal(await parkedPhase.isVisible(), true);
    await capture(detail.locator('[data-detail-read="parked"]'), "automatic-detail");
    await back();
    await openDetail(partner);
    await caption(detail, "Parked by Dell").waitFor({ timeout: 5000 });
    await back();
    const detailFacts = detail.locator(".deal-snapshot-facts");
    const tabRowFacts = detail.locator("#workspaceFacts");
    const fact = (scope: Page | Locator, label: string) => caption(scope, label).locator("..");
    const search = page.locator("#closedSearch");
    assert.equal(await page.title(), "Deals · DoctorCRE");
    assert.equal(await search.getAttribute("placeholder"), "Deal, client, kind, or close date");
    const expectSearch = async (query: string, row: { name: string }) => {
      await search.fill(query);
      assert.deepEqual(await page.locator("#closedDealsList h3").allTextContents(), [row.name], query);
    };
    const archives = [
      ["Closed deals", won],
      ["Lost deals", lost],
    ] as const;
    for (const [label, row] of archives) {
      await showArchive(page, label);
      await caption(card(row), "Renewal").waitFor({ timeout: 5000 });
      await caption(card(row), "Lease not recorded").waitFor({ timeout: 5000 });
      const expectedType = row === lost ? "Sale-leaseback" : "Not recorded";
      await caption(fact(card(row), "Deal kind"), expectedType).waitFor({ timeout: 5000 });
      if (row === lost) {
        await caption(fact(card(lostNoReason), "Deal reason"), "Not recorded").waitFor({ timeout: 5000 });
        assert.equal(
          await fact(card(lostNoReason), "Reason for loss").locator("dd").textContent({ timeout: 5000 }),
          "Not recorded before this system",
        );
        await caption(fact(card(lostUnknown), "Deal kind"), "Not recorded").waitFor({ timeout: 5000 });
        await caption(card(lostUnknown), "Lease not recorded").waitFor();
        assert.equal(
          await renderedText(fact(card(lostUnknown), "Reason for loss").locator("dd")),
          "Not recorded before this system",
        );
        await caption(card(row), "Reason for loss").waitFor();
        await caption(card(row), "Plans changed").waitFor();
        await caption(card(withLease), "Renewal").waitFor();
        assert.equal(await caption(card(withLease), "Lease not recorded").count(), 0);
        await expectSearch("plans changed", lost);
        await expectSearch("sale-leaseback", lost);
        await search.fill("sale_leaseback");
        await page.getByText("No lost deals match this search.").waitFor();
        await search.clear();
        await openDetail(lostUnknown);
        await caption(fact(tabRowFacts, "Deal kind"), "Not recorded").waitFor();
        await detail.getByRole("button", { name: "Edit details" }).click();
        await caption(fact(detailFacts, "Reason for loss"), "Not recorded before this system").waitFor({
          timeout: 5000,
        });
        await caption(fact(detailFacts, "Close date"), "Close date not recorded").waitFor();
        assert.equal(await fact(detail.locator("#workspaceFacts"), "Phase").locator("dd").textContent(), "Lost");
        await page
          .getByRole("dialog", { name: "Deal details" })
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await back();
        await caption(fact(card(withLease), "Deal kind"), "Lease").waitFor();
        await openDetail(withLease);
        await caption(fact(tabRowFacts, "Deal kind"), "Lease").waitFor();
        await back();
      } else {
        await caption(fact(card(undated), "Deal reason"), "Not recorded").waitFor({ timeout: 5000 });
        await caption(card(undated), "Close date not recorded").waitFor({ timeout: 5000 });
        await caption(card(won), "Mon, Nov 2, 2026").waitFor();
        await expectSearch("Mon, Nov 2, 2026", won);
        for (const query of ["undated", "example clinic", "build-to-suit", "close date not recorded", "dell"]) {
          await expectSearch(query, undated);
        }
        await search.clear();
        await openDetail(undated);
        await caption(fact(tabRowFacts, "Deal kind"), "Build-to-suit").waitFor();
        // An invoiced deal stays ended even when its dates and outcome are missing: Closing is done.
        const undatedSteps = detail.getByRole("region", { name: "Deal plan" });
        await undatedSteps.getByRole("tab", { name: /^Closing/ }).waitFor();
        assert.match(await renderedText(undatedSteps.getByRole("tab", { name: /^Closing/ })), /Done/);
        assert.match(await renderedText(undatedSteps), /due Oct 21/);
        assert.doesNotMatch(await renderedText(undatedSteps), /days? late/);
        await back();
        await caption(fact(card(reasonOnly), "Deal kind"), "Not recorded").waitFor();
        await caption(fact(card(reasonOnly), "Deal reason"), "Relocation").waitFor({ timeout: 5000 });
        await expectSearch("relocation", reasonOnly);
        await openDetail(reasonOnly);
        await caption(fact(tabRowFacts, "Deal kind"), "Not recorded").waitFor();
        await caption(fact(tabRowFacts, "Deal reason"), "Relocation").waitFor();
        await back();
        await search.clear();
        await capture(page.locator("#closedDealsList"), "closed-list");
      }
      await capture(card(row), row.outcome);
      await openDetail(row);
      // A deal named for its client says the name once, in its title, not again as a Client fact.
      if (row === won) {
        await caption(fact(tabRowFacts, "Deal reason"), "Renewal · Lease not recorded").waitFor({ timeout: 5000 });
        assert.equal(await detail.locator("#workspaceFacts").getByText("Client", { exact: true }).count(), 0);
      }
      await caption(fact(tabRowFacts, "Deal reason"), "Renewal · Lease not recorded").waitFor({ timeout: 5000 });
      await caption(fact(tabRowFacts, "Deal kind"), expectedType).waitFor();
      // The Command Center keeps the deal's facts and items in Edit details.
      const details = page.getByRole("dialog", { name: "Deal details" });
      const edit = detail.getByRole("button", { name: "Edit details" });
      if (await edit.isVisible()) await edit.click();
      if (row === lost) {
        await caption(fact(detailFacts, "Reason for loss"), "Plans changed").waitFor({ timeout: 5000 });
        await caption(fact(detailFacts, "Close date"), "Mon, Nov 2, 2026").waitFor();
      }
      const phase = fact(detail.locator("#workspaceFacts"), "Phase").locator("dd");
      assert.equal(await phase.textContent(), row === lost ? "Lost" : "Closed");
      const steps = detail.getByRole("region", { name: "Deal plan" });
      const step = (title: string) => steps.locator(".dcc-step", { hasText: title }).locator(".dcc-due");
      await step("Send the sample plan").waitFor({ timeout: 5000 });
      assert.equal(await renderedText(step("Send the sample plan")), "Joe · due Oct 21");
      assert.equal(await renderedText(step("Check the sample lease")), "Dell · due Oct 20");
      assert.doesNotMatch(await renderedText(steps), /days? late|Find the sample map/);
      assert.equal(await detail.getByText("Current next date is overdue.").isVisible(), false);
      if (row === won) {
        await capture(steps, "ended-steps");
        await detail.getByRole("button", { name: required(items[0]).title, exact: true }).click();
        const item = page.getByRole("dialog", { name: required(items[0]).title });
        await item.getByText("Due Oct 19", { exact: true }).waitFor({ timeout: 5000 });
        await item.getByRole("button", { name: "Close item" }).click();
      }
      await capture(detailFacts, `${row.outcome}-detail`);
      if (await details.isVisible()) await details.getByRole("button", { name: "Close", exact: true }).click();
      await back();
    }

    switches.add("deals-saves-from-engine");
    const refreshedBoard = page.waitForResponse(
      (response) =>
        revivals === 1 &&
        response.url().endsWith("/mcp") &&
        response.request().postDataJSON()?.params?.name === "deal-room-board",
    );
    if (width > 760) {
      await page.goto(`${boardUrl}&view=list`);
      // The Parked group stays open from the earlier visit.
      assert.equal(await parkedGroup(page).getAttribute("aria-expanded"), "true");
      await caption(card(automatic), "Parked automatically").waitFor({ timeout: 5000 });
      await card(automatic).getByRole("button", { name: "Revive", exact: true }).click();
    } else {
      // A phone's parked cards stay compact, so Revive lives on the deal page.
      await page.goto(boardUrl);
      await showParked(page);
      await openDetail(automatic);
      await caption(detail, "Parked automatically").waitFor({ timeout: 5000 });
      await detail.getByRole("button", { name: "Revive", exact: true }).click();
    }
    await page.getByText("Deal revived", { exact: true }).waitFor();
    await refreshedBoard;
    if (width > 760) await showView(page, "board");
    else if (await detail.isVisible()) await back();
    await page.locator(".kanban-column").getByRole("button", { name: automatic.name, exact: true }).waitFor();
    assert.equal(revivals, 1);
    assert.equal(await caption(card(automatic), "Parked automatically").count(), 0);
  });
}

for (const width of [1440, 390]) {
  test(`switched Local Deals keeps phase counts, shows the engine's attention and retries history at ${width}px`, async (t) => {
    const { origin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Paris" });
    page.setDefaultTimeout(5000);
    await page.clock.setFixedTime(new Date("2026-11-19T01:00:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `phase-attention-${width}`, viewer: "joe", reset: true },
    });

    const makeDeal = <T extends object>(name: string, fields: T) => ({
      id: crypto.randomUUID(),
      name,
      owner: "joe",
      phase: "research",
      seen: 1,
      attention: noAttention(),
      ...fields,
    });
    const step = { id: crypto.randomUUID(), owner: "joe", description: "Send the floor plan", due_on: "2026-11-17" };
    const late = makeDeal("Example Late Deal", {
      next_step: step.description,
      next_date: step.due_on,
      open_actions: [step],
      attention: { reason: "A next step is late.", since: "2026-11-18" },
    });
    const flagged = makeDeal("Example Flagged Deal", { owner: "dell", attention: true });
    const parked = makeDeal("Example Parked Deal", { phase: "closing", operating_state: "parked" });
    const proposalId = crypto.randomUUID();
    let openMetric: { count: number; unit: string; revision: number } | { status: string } = {
      count: 3,
      unit: "deals",
      revision: 2,
    };
    let failHistoryRead = false;
    let savesOn = false;
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          key === "deals-from-engine" || (savesOn && key === "deals-saves-from-engine") ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") {
            if (failHistoryRead) return new Response(null, { status: 503 });
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [late, flagged, parked],
              open_deals: openMetric,
              closed_deals: [],
              lost_deals: [],
            });
          }
          assert.equal(path, `/api/engine/deals/${late.id}`);
          return Response.json({
            ...late,
            deal_id: late.id,
            next_actions: [step],
            email_follow_ups: [
              { proposal_id: proposalId, kind: "next_step", what: "Check the plan", due_on: step.due_on },
            ],
          });
        },
      },
    };
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (!["deal-room-board", "get-deal-room", "patch-deal-field"].includes(request.postDataJSON()?.params?.name))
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

    const url = `${origin}/deals?mode=live`;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const card = (deal: { id?: string }) => page.locator(`article[data-id="${deal.id}"]`);
    const date = "Due Tue, Nov 17, 2026 · 1 day late";
    const panel = page.locator("#recordPanel");
    await page.goto(`${url}&filter=flagged`);
    await button(late.name).waitFor({ timeout: 3000 });
    assert.equal(await button(flagged.name).count(), 0, "a stored flag is not attention");
    assert.equal(await card(late).locator(".deal-board-badge").count(), 0);
    assert.equal(await renderedText(page.locator("#boardLive")), "1 open");

    await page.goto(`${url}&owner=dell`);
    await button(flagged.name).waitFor();
    assert.equal(await renderedText(page.locator("#boardLive")), "1 open");

    await page.goto(url);
    await card(late).waitFor();
    assert.equal(await card(flagged).locator(".deal-board-badge").count(), 0);
    assert.equal(await page.getByRole("region", { name: "Prospects", exact: true }).isVisible(), true);
    const phases = ["Research", "Site Selection", "Negotiating", "Legal", "Due Diligence", "Closing"];
    for (const name of phases) {
      const region = page.getByRole("region", { name: `${name}, ${name === "Research" ? 2 : 0} cards`, exact: true });
      // A phone's grouped board leaves out empty phases; a computer keeps every lane.
      assert.equal(await region.isVisible(), width > 760 || name === "Research", name);
    }
    await button("Collapse Research").click();
    assert.equal(await page.getByRole("region", { name: "Research, 2 cards", exact: true }).isVisible(), true);
    await button("Expand Research").click();
    await showParked(page);
    await card(parked).waitFor();
    assert.equal(await renderedText(page.locator("#boardLive")), "3 open");
    await page.locator("#kanban").screenshot({ path: join(evidence, `phase-attention-${width}-board.png`) });
    // A board card shows only the name, owner and one pill; the List row carries the step's date.
    if (width > 760) {
      await showView(page, "list");
      await card(late).getByText("Due Nov 17", { exact: true }).waitFor();
    }
    await button(late.name).click();
    const openStep = panel.locator(".dcc-step[data-state=active]", { hasText: "due Nov 17" });
    await openStep.waitFor();
    await panel.locator(".dcc-suggested").click();
    await panel.getByRole("list", { name: "Suggested steps" }).getByText(date, { exact: false }).waitFor();
    await panel
      .getByRole("dialog", { name: "Suggested steps" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    const attention = panel.locator(".dcc").getByText(/Needs attention/);
    assert.equal(await attention.count(), 0);

    savesOn = true;
    await page.reload();
    await openStep.waitFor({ timeout: 3000 });
    assert.equal(await attention.count(), 0);
    assert.equal(
      await panel.getByRole("button", { name: /needs attention/i }).count(),
      0,
      "no partner sets or clears it",
    );
    await page.screenshot({ path: join(evidence, `phase-attention-${width}-detail.png`) });

    for (const view of ["closed", "lost"]) {
      openMetric = { status: "unavailable" };
      await page.goto(url);
      await card(late).waitFor();
      await page
        .locator("#boardLive")
        .filter({ hasText: /^Open count unavailable$/ })
        .waitFor({ state: "attached" });

      failHistoryRead = true;
      await page.goto(`${url}&view=${view}`);
      await page.getByText(`Could not load ${view} deals.`, { exact: true }).waitFor({ timeout: 3000 });
      assert.equal(await page.getByText(`No ${view} deals.`, { exact: true }).count(), 0);
      if (view === "closed")
        await page
          .locator("#closedDealsView")
          .screenshot({ path: join(evidence, `phase-attention-${width}-retry.png`) });
      failHistoryRead = false;
      await page.locator("#closedDealsView").getByRole("button", { name: "Retry", exact: true }).click();
      await page.getByText(`No ${view} deals.`, { exact: true }).waitFor();
    }
  });
}

for (const [actor, readsOn, savesOn] of [
  ["joe", true, true],
  ["dell", true, true],
]) {
  test(`deal files and email follow-ups for ${actor} with Deals reads ${readsOn ? "on" : "off"} and saves ${savesOn ? "on" : "off"}`, async (t) => {
    const { newPage } = dealPages(t);
    const page = await newPage({ viewport: { width: actor === "joe" ? 1440 : 390, height: 1000 } });
    await page.clock.setFixedTime(new Date("2026-11-18T15:00:00Z"));
    const [deal, plan, earlierPlan, letter, first, second] = Array.from({ length: 6 }, () => crypto.randomUUID());
    const namespace = `deal-file-read-${actor}-${readsOn}-${savesOn}`;
    const row = { id: deal, deal_id: deal, name: "Example File Deal", phase: "research", seen: 1, owner: "joe" };
    const documents: {
      id?: string | undefined;
      name: string;
      kind: string;
      version: number;
      prepared_at?: string | undefined;
    }[] = [
      { id: plan, name: "Example Plan.pdf", kind: "lease", version: 2, prepared_at: "2026-11-03T14:00:00+00:00" },
      { id: letter, name: "Example Letter.pdf", kind: "loi", version: 1, prepared_at: "2026-11-02T14:00:00+00:00" },
      {
        id: earlierPlan,
        name: "Example Plan.pdf",
        kind: "lease",
        version: 1,
        prepared_at: "2026-11-01T14:00:00+00:00",
      },
    ];
    const refusals =
      actor === "joe" && savesOn
        ? refusalRows([
            [
              "next_step",
              409,
              "open_step_exists",
              "You already have an open step on this deal. Finish or change it first, or dismiss this suggestion.",
            ],
            [
              "file_to_deal",
              400,
              "database_refused_the_statement",
              "This email can’t be filed on this deal. Dismiss this suggestion.",
            ],
            ["next_step", 422, "invalid_field_value", "Check the suggestion and any changes you made, or dismiss it."],
            ["phase_move", 409, "version_conflict", "This deal has moved since the suggestion. Dismiss it."],
            [
              "phase_move",
              409,
              "already_decided",
              "This suggestion is already gone. Reload the deal to see what remains.",
            ],
          ]).map(([kind, status, error, hint], index) => ({
            kind,
            status,
            error,
            hint,
            id: crypto.randomUUID(),
            title: `Review example decision ${index + 1}`,
          }))
        : [];
    const planTitle = "Review the floor plan with Casey";
    const letterTitle = "Choose the deal for Morgan Example's email";
    const filedEmail = {
      activity_id: crypto.randomUUID(),
      kind: "email",
      subject: actor === "joe" ? "(no subject)" : "",
      sender_name: "Example Sender",
      happened_at: "2026-11-01T14:00:00+00:00",
      summary: "Email from Example Sender <sender@example.test>: (no subject)",
    };
    let email_follow_ups = [
      {
        proposal_id: first,
        kind: "next_step",
        title: planTitle,
        what: "Send the plan (no subject)",
        owner: "dell",
        due_on: "2026-11-02",
        email: filedEmail,
        evidence:
          'Email from the surveyor: the new plan is ready.\nMorgan <team@example.test> and "Example Sender" <sender@example.test> will review it with Casey casey@example.test on Friday and send their comments.',
      },
      { proposal_id: crypto.randomUUID(), kind: "file_to_deal", email: filedEmail },
      {
        proposal_id: second,
        kind: "file_to_deal",
        title: letterTitle,
        email: {
          subject:
            'Re: Letter attached for "Morgan Example" <morgan@example.test> and Casey <casey@example.test> with Alex alex@example.test and Plan Desk "plans@west"@example.test copied',
          sender: "Morgan Example <sender@example.test>",
          happened_at: "2026-11-02T15:00:00Z",
          summary: "The letter is attached.",
        },
      },
      {
        proposal_id: crypto.randomUUID(),
        kind: "next_step",
        what: "Email sample@example.test for the plan",
        email: { subject: "Updated plan for sample@example.test" },
      },
      { proposal_id: crypto.randomUUID(), kind: "file_to_deal", email: { subject: "sender@example.test" } },
      ...refusals.map(({ kind, id, title }) => ({
        proposal_id: id,
        kind,
        title,
        what: "Review the example",
        to_phase: "legal",
        email: { sender: "sender@example.test" },
      })),
    ];
    const completed = {
      id: "executed_lease",
      label: "Executed lease",
      status: "complete",
      due_on: null,
      evidence_ref: "Example Plan.pdf",
      source: { document: "lease-guide" },
    };
    const overdue = {
      id: `critical-date:${first}`,
      label: "lease end",
      status: "overdue",
      due_on: "2026-11-14",
      evidence_ref: "Example option notice",
      source: { record_verb: "add-critical-date" },
    };
    const checklist = {
      schema_version: "deal-checklist.v1",
      template_state: "current",
      phases: [{ id: "legal", label: "Legal / lease", items: [completed, overdue] }],
      due_items: [overdue],
    };
    const carr: string[] = [],
      opened: string[] = [],
      decisions: unknown[] = [];
    const bytes = Buffer.from("%PDF-1.7 synthetic revised plan");
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    const writes: Record<string, unknown>[] = [],
      uploads: unknown[] = [],
      uploadRequests: string[] = [];
    const revised = { id: crypto.randomUUID(), name: "Revised plan.pdf", kind: "lease", version: 3 };
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          ({ "deals-from-engine": readsOn, "deals-saves-from-engine": savesOn })[key] ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") {
            return Response.json({ schema_version: "local-deals-board.v2", actor, deals: [row] });
          }
          if (path === `/api/engine/deals/${deal}`)
            return Response.json({ ...row, checklist, documents, email_follow_ups, correspondence: [filedEmail] });
          if (path === `/api/engine/files/${hash}`) {
            assert.equal(request.method, "PUT");
            assert.ok(request.headers.get("x-carr-csrf"));
            assert.deepEqual(Buffer.from(await request.arrayBuffer()), bytes);
            uploads.push(hash);
            return Response.json({ sha256: hash }, { status: uploads.length === 1 ? 201 : 200 });
          }
          if (path === `/api/engine/deals/${deal}/documents`) {
            assert.equal(request.method, "POST");
            assert.ok(request.headers.get("x-carr-csrf"));
            assert.equal(uploads.length, writes.length + 1);
            const body = await request.json();
            assert.match(body.idempotency_key, /^[\da-f-]{36}$/);
            writes.push(body);
            if (writes.length === 1) {
              documents.unshift(revised);
              if (actor === "dell") return Response.json({ document_id: revised.id, deal_id: deal }, { status: 201 });
              return Response.json({ error: "engine_unavailable" }, { status: 503 });
            }
            if (body.kind !== revised.kind)
              return Response.json({ error: "already_filed", document_id: revised.id }, { status: 409 });
            return Response.json({ document_id: revised.id, deal_id: deal, replayed: true });
          }
          if (request.method === "POST") {
            const id = path.split("/").at(-2);
            assert.equal(path, `/api/engine/proposals/${id}/decision`);
            assert.ok(request.headers.get("x-carr-csrf"));
            const { idempotency_key, decision, edits } = await request.json();
            assert.match(idempotency_key, /^[\da-f-]{36}$/);
            decisions.push([id, decision, edits]);
            const refusal = refusals.find((row) => row.id === id && decision === "accept");
            if (refusal && refusal.error !== "already_decided")
              return Response.json({ error: refusal.error }, { status: refusal.status });
            email_follow_ups = email_follow_ups.filter((row) => row.proposal_id !== id);
            if (refusal) return Response.json({ error: refusal.error }, { status: refusal.status });
            return Response.json({ proposal_id: id, status: decision === "accept" ? "accepted" : "dismissed" });
          }
          const id = required(path.split("/").at(-1));
          const file = documents.find((file) => file.id === id);
          assert.ok(file, path);
          opened.push(id);
          return new Response(`bytes of ${file.name} v${file.version}`, {
            headers: {
              "content-type": "application/pdf",
              "content-disposition": `attachment; filename="${file.name}"`,
            },
          });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          const {
            id,
            params: { name, arguments: args },
          }: { id: unknown; params: { name: string; arguments: { limit?: number } } } = await request.json();
          if (name !== "list-deal-documents" || args.limit === 50) carr.push(name);
          const data = {
            "deal-room-board": { schema_version: "local-deals-board.v2", actor, deals: [row] },
            "get-deal-room": row,
            "list-email-proposals": {
              schema_version: "email-proposals.v1",
              send: false,
              proposals: [],
              more: false,
              next_cursor: null,
            },
            "list-deal-documents": {
              ok: true,
              schema_version: "deal-documents.v1",
              documents: [],
              has_more: false,
              next_cursor: null,
            },
          }[name];
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          });
        },
      },
    };
    await page.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer: actor, reset: true } });
    const routeThroughWorker = async (route: Route) => {
      const request = route.request();
      if (new URL(request.url()).pathname.startsWith("/api/engine/files/")) uploadRequests.push(request.url());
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
    async function routeEngine(target: Page) {
      await target.route("**/api/engine/documents/*", routeThroughWorker);
      await target.route("**/api/engine/files/*", routeThroughWorker);
      await target.route("**/api/engine/deals/*/documents", routeThroughWorker);
      await target.route("**/mcp", (route) =>
        [
          "deal-room-board",
          "get-deal-room",
          "list-deal-documents",
          "list-email-proposals",
          "decide-engine-deal-email",
        ].includes(route.request().postDataJSON()?.params?.name)
          ? routeThroughWorker(route)
          : route.continue(),
      );
    }
    await routeEngine(page);

    const fromBoard = actor === "dell" && savesOn;
    await page.goto(`${origin}/deals?mode=live${fromBoard ? "" : `&deal=${deal}`}`);
    if (fromBoard) await page.locator(".kanban-column").getByRole("button", { name: row.name, exact: true }).click();
    const followups = readsOn
      ? page.getByRole("dialog", { name: "Suggested steps" })
      : page.getByRole("region", { name: "Email follow-ups" });
    const closeDialog = (name: string) =>
      page.getByRole("dialog", { name }).getByRole("button", { name: "Close", exact: true }).click();
    if (!readsOn) await followups.getByText("No email follow-ups.", { exact: true }).waitFor({ timeout: 5000 });
    if (readsOn) {
      await page.locator(".dcc-suggested").click();
      const suggested = followups.getByRole("list", { name: "Suggested steps" });
      const planCard = suggested.getByRole("listitem").filter({ hasText: "Send the plan" });
      await planCard.getByText(/^From Example's email, Sun, Nov 1/).waitFor({ timeout: 5000 });
      assert.deepEqual((await suggested.getByRole("heading", { level: 3 }).allTextContents()).slice(0, 4), [
        planTitle,
        letterTitle,
        "Updated plan for",
        "Email follow-up",
      ]);
      const letterCard = suggested.getByRole("listitem").filter({ hasText: "The letter is attached." });
      assert.equal(await planCard.count(), 1);
      assert.doesNotMatch(await renderedText(planCard), /File email to this deal/);
      assert.match(await renderedText(letterCard), /File email to this deal/);
      assert.doesNotMatch(await renderedText(letterCard), /Re: Letter attached/);
      assert.match(await renderedText(letterCard), /From Morgan's email, Mon, Nov 2/);
      assert.deepEqual(
        {
          opening: await renderedText(planCard.getByRole("heading")),
          excerpt: await renderedText(planCard.locator(".deal-suggestion-email")),
          subject: await renderedText(letterCard.getByRole("heading")),
          summary: await letterCard.getByText("The letter is attached.", { exact: true }).count(),
        },
        {
          opening: planTitle,
          excerpt:
            "Email from the surveyor: the new plan is ready. Morgan and Example Sender will review it with Casey on Friday and send their comments.",
          subject: letterTitle,
          summary: 1,
        },
      );
      assert.doesNotMatch(await renderedText(followups), /@example\.test/);
      assert.match(await renderedText(followups), /Send the plan \(No subject\).*Dell.*16 days late/);
      assert.doesNotMatch(await renderedText(planCard), /\(no subject\)/);
      assert.doesNotMatch(await renderedText(followups), /2026-11-01T|file_to_deal/);
      await closeDialog("Suggested steps");
      await page.getByRole("button", { name: "Edit details" }).click();
      const path = page.getByRole("region", { name: "Deal path" });
      const later = path.getByText("5 later phases", { exact: true });
      if (await later.isVisible()) await later.click();
      const lease = path.locator('[data-todo="executed_lease"]');
      assert.equal(await lease.getAttribute("data-state"), "done");
      await lease.getByText("Executed lease", { exact: true }).click();
      await lease.getByText("Example Plan.pdf", { exact: true }).waitFor();
      assert.equal(
        await path.getByText("lease end", { exact: true }).count(),
        0,
        "a critical date shows in its own row",
      );
      await path.screenshot({ path: join(evidence, `engine-checklist-${actor}.png`) });
      await closeDialog("Deal details");
      if (savesOn) {
        await page.locator(".dcc-suggested").click();
        await followups.evaluate((element) => element.scrollIntoView({ block: "end" }));
        await followups.screenshot({ path: join(evidence, `engine-followups-${actor}.png`) });
        await planCard.getByRole("button", { name: "Edit", exact: true }).click();
        await planCard.getByLabel("Next step", { exact: true }).fill("Send the revised plan");
        const dueDate = planCard.getByLabel("Due date", { exact: true });
        await dueDate.fill(actor === "joe" ? "2026-11-21" : "");
        await planCard.getByRole("button", { name: "Add step", exact: true }).click();
        await planCard.waitFor({ state: "detached" });
        await letterCard.getByRole("button", { name: "Dismiss", exact: true }).click();
        await letterCard.waitFor({ state: "detached" });
        assert.deepEqual(decisions.slice(0, 2), [
          [first, "accept", { what: "Send the revised plan", due_on: actor === "joe" ? "2026-11-21" : null }],
          [second, "dismiss", undefined],
        ]);
        for (const refusal of refusals) {
          const card = suggested.getByRole("listitem").filter({ hasText: refusal.title });
          const acceptLabels: Record<string, string> = {
            next_step: "Add step",
            file_to_deal: "File to this deal",
            phase_move: "Move phase",
          };
          const accept = Object.entries(acceptLabels).find(([kind]) => kind === refusal.kind)?.[1];
          await card.getByRole("button", { name: required(accept), exact: true }).click();
          const receipt = page.locator("#receiptDock .receipt").filter({ hasText: required(refusal.hint) });
          await receipt.waitFor();
          assert.equal(await receipt.getByRole("button", { name: "Try again" }).count(), 0);
          const reload = receipt.getByRole("button", { name: "Reload deal" });
          if (refusal.error === "already_decided") {
            // The receipt dock sits outside the modal Suggested steps dialog.
            await closeDialog("Suggested steps");
            await reload.click();
            await page.locator(".dcc-suggested").click();
          } else {
            assert.equal(await reload.count(), 0);
            if (refusal.kind === "next_step") {
              await card.getByRole("button", { name: "Edit", exact: true }).click();
              await card.getByLabel("Next step", { exact: true }).fill("");
            }
            await card.getByRole("button", { name: "Dismiss", exact: true }).click();
          }
          await card.waitFor({ state: "detached" });
          if (refusal.error !== "already_decided")
            assert.deepEqual(decisions.at(-1), [refusal.id, "dismiss", undefined]);
        }
        for (const title of ["Updated plan for", "Email follow-up"]) {
          const card = suggested
            .getByRole("listitem")
            .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
          await card.getByRole("button", { name: "Dismiss", exact: true }).click();
          await card.waitFor({ state: "detached" });
        }
        await suggested.waitFor({ state: "detached" });
        await closeDialog("Suggested steps");
      } else assert.equal(await suggested.getByRole("button").count(), 0);
    }
    await page
      .getByRole("tab", { name: "Documents", exact: true })
      .or(page.getByRole("button", { name: "Add a document" }))
      .filter({ visible: true })
      .click();
    const tab = page.getByRole("tabpanel", { name: "Documents", exact: true });
    if (readsOn) {
      await tab.getByRole("link").first().waitFor();
      assert.equal(await tab.getByRole("link").count(), documents.length);
      for (const [index, file] of documents.entries()) {
        const item = tab.getByRole("listitem").nth(index);
        const link = item.getByRole("link", { name: `${file.name}, Version ${file.version}`, exact: true });
        assert.match(await renderedText(item), new RegExp(`Version ${file.version} · Nov [1-3]`));
        const downloading = page.waitForEvent("download");
        await link.click();
        const download = await downloading;
        assert.equal(download.suggestedFilename(), file.name);
        assert.equal(await text(await download.createReadStream()), `bytes of ${file.name} v${file.version}`);
      }
      assert.deepEqual(opened, [plan, letter, earlierPlan]);
      assert.doesNotMatch(await renderedText(tab), /2026-11-01T/);
      assert.deepEqual(carr, []);
      const upload = tab.getByRole("button", { name: "Upload to this deal", exact: true });
      if (savesOn) {
        await upload.waitFor({ timeout: 5000 });
        const type = tab.getByLabel("Document type");
        const replaces = tab.getByLabel("Replaces");
        const file = tab.getByLabel("File", { exact: true });
        await type.selectOption({ label: "Lease" });
        await file.setInputFiles({
          name: "Large plan.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.alloc(25 * 1024 * 1024 + 1),
        });
        await upload.click();
        await tab.getByText("Choose a file no larger than 25 MB.", { exact: true }).waitFor({ timeout: 5000 });
        assert.deepEqual(uploadRequests, []);

        await file.setInputFiles({
          name: "Phone photo.jpg",
          mimeType: "image/jpeg",
          buffer: Buffer.from("synthetic photo"),
        });
        await upload.click();
        await tab
          .getByText("Choose a PDF, Word, Excel or PowerPoint file.", { exact: true })
          .waitFor({ timeout: 5000 });
        assert.deepEqual(uploadRequests, []);
        assert.equal(await file.getAttribute("accept"), ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx");
        await tab.getByText("PDF, Word, Excel or PowerPoint · Up to 25 MB", { exact: true }).waitFor();

        await file.setInputFiles({ name: revised.name, mimeType: "application/pdf", buffer: bytes });
        await tab
          .getByText("Choose a PDF, Word, Excel or PowerPoint file.", { exact: true })
          .waitFor({ state: "hidden" });
        const back = page.getByRole("button", { name: "Back to deals", exact: true });
        const canceled = page.waitForEvent("dialog", { timeout: 5000 }).then(async (dialog) => {
          const message = dialog.message();
          await dialog.dismiss();
          assert.equal(message, "Leave this deal and discard the selected file?");
        });
        await Promise.all([canceled, back.click()]);
        assert.equal(
          await file.evaluate(
            (input) =>
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(input instanceof HTMLInputElement ? input.files : null)[0]?.name,
          ),
          revised.name,
        );
        assert.deepEqual(await replaces.locator("option").allTextContents(), [
          "None",
          "Example Plan.pdf · Version 2",
          "Example Plan.pdf · Version 1",
        ]);
        await replaces.selectOption(required(plan));
        await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
        await page.screenshot({ path: join(evidence, `engine-upload-${actor}.png`) });
        await upload.click();
        if (actor === "joe") {
          await tab.getByText("Could not confirm the upload. Try again.").waitFor();
          await upload.click();
        }
        await tab.getByRole("link", { name: "Revised plan.pdf, Version 3" }).waitFor();
        const firstWrite = required(writes[0]);
        const replay = writes[1];
        assert.deepEqual(firstWrite, {
          idempotency_key: firstWrite.idempotency_key,
          sha256: hash,
          name: revised.name,
          kind: "lease",
          supersedes_id: plan,
        });
        if (actor === "joe") assert.deepEqual(replay, firstWrite);
        const other = await newPage({ viewport: page.viewportSize() });
        const otherActor = actor === "joe" ? "dell" : "joe";
        await other.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer: otherActor } });
        await routeEngine(other);
        await other.goto(`${origin}/deals?deal=${deal}&mode=live`);
        await other
          .getByRole("tab", { name: "Documents", exact: true })
          .or(other.getByRole("button", { name: "Add a document" }))
          .filter({ visible: true })
          .click();
        await other.getByRole("link", { name: "Revised plan.pdf, Version 3" }).waitFor();
        await page.reload();
        await page
          .getByRole("tab", { name: "Documents", exact: true })
          .or(page.getByRole("button", { name: "Add a document" }))
          .filter({ visible: true })
          .click();
        await tab.getByRole("link", { name: "Revised plan.pdf, Version 3" }).waitFor();
        assert.equal(await tab.getByRole("link", { name: "Example Plan.pdf, Version 2" }).count(), 1);
        await tab
          .getByLabel("File", { exact: true })
          .setInputFiles({ name: revised.name, mimeType: "application/pdf", buffer: bytes });
        await type.selectOption({ label: "LOI" });
        await upload.click();
        await tab.getByText("This file is already on this deal as Revised plan.pdf.").waitFor();
        assert.equal(required(writes.at(-1)).supersedes_id, undefined);
        await tab.screenshot({ path: join(evidence, `engine-documents-${actor}.png`) });
        const confirmed = page.waitForEvent("dialog", { timeout: 5000 }).then((dialog) => dialog.accept());
        await Promise.all([confirmed, fromBoard ? page.evaluate(() => history.back()) : back.click()]);
        await tab.waitFor({ state: "hidden" });
        assert.equal(new URL(page.url()).searchParams.get("deal"), null);
      } else {
        assert.equal(await upload.count(), 0);
        await tab.screenshot({ path: join(evidence, `engine-documents-${actor}.png`) });
      }
    } else {
      await tab.getByText("No documents filed for this deal.").waitFor();
      assert.ok(carr.includes("list-deal-documents"));
      assert.ok(carr.includes("list-email-proposals"));
      assert.deepEqual(opened, []);
    }
  });
}
for (const width of [1280, 390])
  for (const theme of ["light", "dark"])
    test(`signed-in deal room preserves board rows and unobstructed titles at ${width}px in ${theme}`, async (t) => {
      const page = await dealPages(t).newPage({
        viewport: { width, height: 960 },
        timezoneId: "America/Chicago",
        reducedMotion: "reduce",
      });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const seeded = await page.request.post(`${origin}/api/test/seed`, {
        data: { namespace: `dealroom-${width}-${theme}`, viewer: "joe", reset: true },
      });
      assert.equal(seeded.status(), 200);
      const response = await page.request.post(`${origin}/mcp`, {
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "deal-room-board", arguments: {} } },
      });
      const envelope = await response.json();
      const board: {
        schema_version: string;
        actor: string;
        deals: { id: string; owner: string; name: string }[];
        closed_deals: unknown[];
        lost_deals: unknown[];
      } = JSON.parse(envelope.result.content[0].text);
      assert.equal(board.schema_version, "local-deals-board.v2");
      assert.equal(board.actor, "joe");
      assert.equal(board.deals.length, 16);
      assert.deepEqual(board.closed_deals, []);
      assert.deepEqual(board.lost_deals, []);
      await page.goto(`${origin}/deals?mode=live`);
      await page.locator(".kanban-card").first().waitFor();
      const ids = await page
        .locator(".kanban-column .kanban-card")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.id).sort());
      assert.deepEqual(ids, board.deals.map((deal) => deal.id).sort());
      assert.equal(await page.locator(".kanban-column").count(), 7);
      // The Closed lane stays off the board until Display turns it on, and it names its count there.
      assert.equal(await page.locator('[data-column="closed"]').count(), 0);
      await page.getByRole("button", { name: "Display options" }).click();
      const closedLane = page.getByRole("checkbox", { name: "Closed · 0", exact: true });
      assert.equal(await closedLane.getAttribute("aria-checked"), "false");
      await page.keyboard.press("Escape");
      assert.doesNotMatch(await renderedText(page.locator("body")), /Nothing needs you/i);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: join(evidence, `${width}-${theme}-board.png`), animations: "disabled" });
      await page.getByRole("button", { name: "Dell", exact: true }).click();
      const dellIds = await page
        .locator(".kanban-column .kanban-card")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.id).sort());
      assert.deepEqual(
        dellIds,
        board.deals
          .filter((deal) => deal.owner === "dell")
          .map((deal) => deal.id)
          .sort(),
      );
      await page.locator(".card-open").first().click();
      await page.locator("#detailUpdateForm").waitFor();
      assert.equal(await page.getByLabel("Update", { exact: true }).inputValue(), "");
      assert.equal(await page.locator("#dealUpdate").getAttribute("placeholder"), null);
      assert.equal(await page.locator('[aria-label="Deal phases and timeline"]').count(), 1);
      assert.equal(await page.locator(".timeline-chart").count(), 0);
      assert.equal(await page.locator("#detailOwner").inputValue(), "dell");
      assert.equal(await page.locator(".deal-updates").count(), 0, "the signed-in empty note feed renders no section");
      assert.equal(await page.locator("#recordPanel").evaluate((node) => node.scrollWidth <= node.clientWidth), true);
      await page.screenshot({ path: join(evidence, `${width}-${theme}-snapshot.png`), animations: "disabled" });
      const header = await page.locator("#recordPanel > header").evaluate((node) => ({
        stackHeight:
          node.getBoundingClientRect().bottom -
          ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(node.parentElement).getBoundingClientRect().top,
        titleFontSize: parseFloat(
          getComputedStyle(
            ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(document.getElementById("panelTitle")),
          ).fontSize,
        ),
        paddingTop: parseFloat(getComputedStyle(node).paddingTop),
      }));
      assert.ok(header.stackHeight < 360, "persistent header leaves room for workspace content");
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      await page.evaluate(async () => {
        const { state } = await import(String("/js/pipeline.js"));
        const read = state.client.getDeal;
        state.client.getDeal = async (id: string) => {
          const detail = await read(id);
          return {
            ...detail,
            deal: {
              ...detail.deal,
              vendors: Array.from({ length: 6 }, (_, i) => ({
                party_id: `demo-vendor-${i}`,
                role: i < 3 ? "lender" : "landlord_rep",
                company: {
                  id: `demo-company-${i}`,
                  name: `Demo regional healthcare property and finance company ${i}`,
                },
                contact: { id: `demo-contact-${i}`, name: `Demo assigned representative number ${i}` },
              })),
            },
            thread: Array.from({ length: 30 }, (_, i) => ({
              id: `demo-${i}`,
              kind: "note",
              actor: "joe",
              text: `Demo update ${i}. ${"Synthetic context. ".repeat(20)}`,
              recorded_at: new Date(Date.UTC(2026, 9, 20, 12, 0, i)).toISOString(),
            })),
          };
        };
      });
      await page.getByRole("button", { name: "Refresh deal", exact: true }).click();
      await page.locator(".updates-history > summary").waitFor();
      assert.equal(await page.locator("#recordPanel .deal-vendor-company").count(), 6);
      const action = await page.getByRole("button", { name: "Add update", exact: true }).boundingBox();
      const panel = await page.locator("#recordPanel").boundingBox();
      assert.ok(
        required(action).y + required(action).height <= required(panel).y + required(panel).height,
        JSON.stringify({ action, panel }),
      );
      await page.screenshot({ path: join(evidence, `${width}-${theme}-six-vendors.png`), animations: "disabled" });
      await page.locator(".deal-updates").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, `${width}-${theme}-summary.png`), animations: "disabled" });
      await page.locator(".updates-history > summary").click();
      await page.evaluate(() => {
        ((value) => {
          if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
          return value;
        })(document.getElementById("appMainSlot")).scrollTo(0, 220);
        scrollTo(0, 220);
      });
      await page.screenshot({ path: join(evidence, `${width}-${theme}-scrolled.png`), animations: "disabled" });
      const titleHitTest = await page.locator("#panelTitle").evaluate((title) => {
        const range = document.createRange();
        range.selectNodeContents(title);
        const text = range.getBoundingClientRect();
        const shown = title.getBoundingClientRect().right;
        const hits = [...range.getClientRects()].flatMap(({ left, right, top, bottom }) =>
          [left + 1, (left + Math.min(right, shown)) / 2, Math.min(right, shown) - 1].map((x) => {
            const hit = document.elementFromPoint(x, (top + bottom) / 2);
            return { x, visible: hit === title || title.contains(hit) };
          }),
        );
        return {
          scrollTop:
            scrollY +
            ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(document.getElementById("appMainSlot")).scrollTop,
          text: text.toJSON(),
          hits,
        };
      });
      await writeFile(
        join(evidence, `${width}-${theme}-hit-test.json`),
        JSON.stringify({ ...titleHitTest, header }, null, 2),
      );
      // A computer's Overview never scrolls; its panes do. A phone's page scrolls under the pinned header.
      if (width < 761) assert.ok(titleHitTest.scrollTop > 100, "exercise the sticky header after scrolling");
      else assert.equal(titleHitTest.scrollTop, 0, "the computer Overview holds still");
      assert.ok(
        titleHitTest.hits.length > 0 && titleHitTest.hits.every((hit) => hit.visible),
        JSON.stringify(titleHitTest),
      );
      assert.deepEqual(errors, []);
    });

for (const width of [390, 1280])
  test(`signed-in Add deal persists through reload, HTTP replay and a second partner at ${width}px`, async (t) => {
    const { newPage } = dealPages(t);
    const page = await newPage({
      viewport: { width, height: 960 },
      timezoneId: "America/Chicago",
      reducedMotion: "reduce",
    });
    const partner = await newPage({
      viewport: { width, height: 960 },
      timezoneId: "America/Chicago",
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    for (const current of [page, partner]) current.on("pageerror", (error) => errors.push(error.message));
    const namespace = `create-deal-${width}`;
    await page.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer: "joe", reset: true } });
    const writes: { params: { name: string; arguments: { idempotency_key?: string } } }[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname !== "/mcp" || request.method() !== "POST") return;
      const body = request.postDataJSON();
      if (["new-deal", "set-lead", "add-deal-note"].includes(body.params?.name)) writes.push(body);
    });
    await page.goto(`${origin}/deals?mode=live`);
    await page.locator(".kanban-card").first().waitFor();
    assert.equal(await page.evaluate(async () => (await import(String("/js/pipeline.js"))).state.client.mode), "live");
    await page.getByRole("button", { name: "Add deal", exact: true }).click();
    await page.getByLabel("Deal name", { exact: true }).fill("Demo HTTP Partner Review");
    await page.getByLabel("Client", { exact: true }).fill("C-demo");
    await page.getByLabel("Owner", { exact: true }).selectOption("dell");
    await page.getByLabel("Type", { exact: true }).selectOption("renewal");
    await page.getByLabel("Stage", { exact: true }).selectOption("Research");
    await page.getByLabel("Notes", { exact: true }).fill("Demo HTTP initial review note");
    await page.getByRole("button", { name: "Create deal", exact: true }).click();
    const card = page.locator(".kanban-card").filter({ hasText: "Demo HTTP Partner Review" });
    await card.waitFor();
    assert.equal(await card.count(), 1);
    const id = await card.getAttribute("data-id");
    assert.deepEqual(
      writes.map((body) => body.params.name),
      ["new-deal", "set-lead", "add-deal-note"],
    );
    assert.ok(writes.every((body) => body.params.arguments.idempotency_key));
    const rpc = async (current: Page, name: string, args: Record<string, unknown> = {}) => {
      const response = await current.request.post(`${origin}/mcp`, {
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      });
      assert.equal(response.status(), 200);
      const { result } = await response.json();
      assert.notEqual(result.isError, true);
      const parsed: Record<string, unknown> & {
        deals: { name: string }[];
        thread: Record<string, unknown>[];
      } = JSON.parse(result.content[0].text);
      return parsed;
    };
    const saved = await rpc(page, "get-deal-room", { deal: id });
    assert.equal(saved.owner, "dell");
    assert.equal(saved.thread.length, 1);
    const note = required(saved.thread[0]);
    assert.equal(note.actor, "joe");
    assert.equal(note.text, "Demo HTTP initial review note");
    assert.ok(Number.isFinite(Date.parse(String(note.recorded_at))));
    await page.reload();
    await card.waitFor();
    for (const body of writes) {
      const replay = await rpc(page, body.params.name, body.params.arguments);
      if (body.params.name === "new-deal") assert.equal(replay.deal_id, id);
      else assert.equal(replay.ok, true);
    }
    const board: { deals: { name: string }[] } = await rpc(page, "deal-room-board");
    assert.equal(board.deals.length, 17);
    assert.equal(board.deals.filter((deal) => deal.name === "Demo HTTP Partner Review").length, 1);
    assert.deepEqual((await rpc(page, "get-deal-room", { deal: id })).thread, [note]);
    await partner.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer: "dell" } });
    assert.equal((await rpc(partner, "deal-room-board")).actor, "dell");
    await partner.goto(`${origin}/deals?mode=live&owner=dell&deal=${encodeURIComponent(required(id))}`);
    await partner.locator("#detailUpdateForm").waitFor();
    assert.equal(await partner.locator("#detailOwner").inputValue(), "dell");
    const renderedNote = partner.locator(".deal-note").filter({ hasText: String(note.text) });
    assert.equal(await renderedNote.count(), 1);
    assert.equal(await renderedNote.locator("b").textContent(), "Joe");
    assert.equal(await renderedNote.locator("time").getAttribute("datetime"), String(note.recorded_at));
    assert.ok(required(await renderedNote.locator("time").textContent()).trim());
    assert.doesNotMatch(required(await renderedNote.locator("time").textContent()), /Date not recorded/);
    assert.deepEqual((await rpc(partner, "get-deal-room", { deal: id })).thread, [note]);
    assert.deepEqual(errors, []);
  });

for (const { code, hint, message } of [
  {
    code: "subject_not_found",
    hint: "No record matched the supplied reference or name. Check it and try again.",
    message: "There’s no client named “Sample Cafe”. Check the spelling or pick an existing client.",
  },
  {
    code: "not_a_client",
    hint: "Choose an existing client by reference or exact name.",
    message: "“Sample Cafe” is not an existing client. Check the spelling or pick an existing client.",
  },
])
  test(`Add deal stays editable after ${code}`, async (t) => {
    const page = await dealPages(t).newPage();
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `add-deal-${code}`, viewer: "joe", reset: true },
    });
    const requests: { idempotency_key: string }[] = [];
    await page.route("**/mcp", (route) => {
      const { id, params } = route.request().postDataJSON();
      if (params.name !== "new-deal") return route.continue();
      requests.push(params.arguments);
      if (params.arguments.client !== "Sample Cafe") return route.continue();
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: code, correlation_id: "00000000-0000-4000-8000-000000000001", hint }),
              },
            ],
          },
        },
      });
    });

    await page.goto(`${origin}/deals?mode=live`);
    await page.locator(".kanban-card").first().waitFor();
    await page.getByRole("button", { name: "Add deal", exact: true }).click();
    const client = page.getByLabel("Client", { exact: true });
    await page.getByLabel("Deal name", { exact: true }).fill("Sample Cafe");
    await client.fill("Sample Cafe");
    await page.getByLabel("Owner", { exact: true }).selectOption("dell");
    await page.getByLabel("Type", { exact: true }).selectOption("other");
    await page.getByLabel("Notes", { exact: true }).fill("Discuss the first location.");
    const submit = page.getByRole("button", { name: "Create deal", exact: true });
    await submit.click();
    const feedback = page.locator("#addDealError").filter({ hasText: /\S/ });
    await feedback.waitFor();
    assert.equal(await feedback.textContent(), message);
    assert.equal(await client.isEnabled(), true);
    assert.equal(await client.inputValue(), "Sample Cafe");
    await client.fill("C-demo");
    await submit.click();
    const card = page.locator('[data-column="pending"]').getByRole("button", { name: "Sample Cafe", exact: true });
    await card.click();
    const updates = page.getByRole("region", { name: "Deal updates", exact: true });
    await updates.locator(".updates-history > summary").click();
    await updates.getByText("Discuss the first location.", { exact: true }).waitFor();
    assert.equal(await page.locator("#detailOwner").inputValue(), "dell");
    assert.equal(requests.length, 2);
    assert.notEqual(required(requests[0]).idempotency_key, required(requests[1]).idempotency_key);
  });

for (const width of [1440, 390]) {
  test(`Board keeps late steps in the list and detail labels both next steps at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 }, timezoneId: "America/Los_Angeles" });
    await page.clock.setFixedTime(new Date("2026-11-19T06:30:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `owner-next-step-${width}`, viewer: "joe", reset: true },
    });
    const ownerStep = {
      id: crypto.randomUUID(),
      change_id: 33,
      owner: "dell",
      description: "Send the floor plan",
      due_on: "2026-11-18",
    };
    const otherStep = {
      id: crypto.randomUUID(),
      change_id: 77,
      owner: "joe",
      description: "Call the architect",
      due_on: "2026-11-15",
    };
    const item = {
      id: crypto.randomUUID(),
      title: "Check the plans",
      status: "open",
      due_on: "2026-11-18",
      bullets: [],
    };
    const deal = {
      id: "00000000-0000-4000-8000-000000000080",
      name: "Example Two-Partner Deal",
      owner: "dell",
      phase: "research",
      seen: 1,
      open_actions: [otherStep, ownerStep],
      attention: { reason: "A next step is late.", since: "2026-11-19" },
      items: [item, { id: crypto.randomUUID(), title: "Review the layout", status: "open", due_on: null, bullets: [] }],
      next_step: otherStep.description,
      next_date: otherStep.due_on,
      phase_change: {
        source: "copied",
        automatic: true,
        event_id: crypto.randomUUID(),
        prior_phase: "pending",
        evidence_date: "2026-11-16",
      },
      last_step: { summary: "Reviewed the example offer", occurred_at: "2026-11-17T18:00:00Z" },
    };
    const checklistOnly = {
      ...deal,
      id: "00000000-0000-4000-8000-000000000081",
      name: "Example Checklist Deal",
      attention: noAttention(),
      next_step: "Check the plans",
      open_actions: [],
      phase_change: null,
      items: [
        {
          id: "example-checklist-item",
          title: "Check the plans",
          status: "open",
          due_on: otherStep.due_on,
          bullets: [],
        },
      ],
    };
    const singleStep = {
      ...deal,
      id: "00000000-0000-4000-8000-000000000082",
      name: "Example One-Step Deal",
      open_actions: [otherStep],
      attention: noAttention(),
    };
    const flagged = { ...checklistOnly, id: crypto.randomUUID(), name: "Example Flagged Deal", attention: true };
    const parkedDeal = {
      ...checklistOnly,
      id: crypto.randomUUID(),
      name: "Example A Parked Deal",
      operating_state: "parked",
      parking_reason: "client_paused",
      parked_automatically: true,
    };
    const account = crypto.randomUUID();
    const national = {
      ...deal,
      id: crypto.randomUUID(),
      name: "Example Location Deal",
      items: [item],
      account_client_id: account,
      workspace_kind: "national_account",
    };
    const board = {
      schema_version: "local-deals-board.v2",
      actor: "joe",
      deals: [parkedDeal, deal, checklistOnly, singleStep, flagged, national],
      accounts: [{ account_client_id: account, account_name: "Example Account", account_owner: "dell" }],
    };
    const stepChanges = `/api/engine/next-steps/${otherStep.id}/changes`;
    const writes: Record<string, unknown>[] = [],
      moves: unknown[] = [];
    const steps = new Map([deal, national].map((row) => [row.id, structuredClone(row.open_actions)]));
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) => (["deals-from-engine", "deals-saves-from-engine"].includes(key) ? "on" : null),
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === `/api/engine/deals/${deal.id}/changes`) {
            const body = await request.json();
            moves.push(body.phase);
            deal.phase = body.phase.to;
            return Response.json({ deal_id: deal.id, change_id: ++deal.seen });
          }
          if (path === stepChanges && request.method === "POST") {
            const body = await request.json();
            writes.push(body);
            const own = required(required(steps.get(deal.id))[0]);
            assert.equal(body.strict_version, true);
            if (body.seen_change_id !== own.change_id)
              return Response.json({ error: "version_conflict" }, { status: 409 });
            Object.assign(own, { description: body.what, due_on: body.due_on, change_id: own.change_id + 1 });
            return Response.json({ next_step_id: own.id, change_id: own.change_id });
          }
          if (request.method === "POST") {
            assert.equal(path, "/api/engine/next-steps");
            const body = await request.json();
            writes.push(body);
            const own = required(required(steps.get(body.deal_id))[0]);
            if (body.seen_current_step?.next_step_id !== own.id || body.seen_current_step?.change_id !== own.change_id)
              return Response.json({ error: "version_conflict" }, { status: 409 });
            Object.assign(own, { description: body.what, due_on: body.due_on, change_id: own.change_id + 1 });
            return Response.json({ next_step_id: crypto.randomUUID(), change_id: own.change_id }, { status: 201 });
          }
          if (path === "/api/engine/deals") return Response.json(board);
          const row = board.deals.find((row) => path === `/api/engine/deals/${row.id}`);
          return Response.json({
            ...required(row),
            deal_id: required(row).id,
            email_follow_ups: [],
            next_actions: [
              ...required(steps.get(required(row).id)).map((action) => ({ ...action, status: "open" })),
              { ...item, owner: "joe", description: item.title, change_id: 45 },
            ],
          });
        },
      },
    };
    await page.route(
      (url) => url.pathname === "/mcp" || url.pathname === stepChanges,
      async (route) => {
        const request = route.request();
        if (
          new URL(request.url()).pathname === "/mcp" &&
          !["deal-room-board", "get-deal-room", "set-next-step", "add-deal-note", "patch-deal-field"].includes(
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
      },
    );

    await page.goto(`${origin}/deals?mode=live`);
    // A phone shows only the grouped board; the List view is a computer's.
    for (const view of width > 760 ? ["Board", "List"] : ["Board"]) {
      if (width > 760) await showView(page, view.toLowerCase());
      const card = page.locator(`article[data-id="${deal.id}"]`);
      await card.waitFor({ timeout: 5000 });
      const visibleText = await renderedText(card);
      const empty = page.locator(`article[data-id="${checklistOnly.id}"]`);
      const onlyStep = page.locator(`article[data-id="${singleStep.id}"]`);
      if (view === "Board") {
        assert.equal(visibleText.replace(/\s+/g, " "), `${deal.name} D Owner: Dell`);
        assert.equal(await card.locator(".deal-board-badge").count(), 0);
        assert.equal((await renderedText(empty)).replace(/\s+/g, " "), `${checklistOnly.name} D Owner: Dell`);
        assert.equal((await renderedText(onlyStep)).replace(/\s+/g, " "), `${singleStep.name} D Owner: Dell`);
        const flaggedCard = page.locator(`article[data-id="${flagged.id}"]`);
        assert.equal(
          (await renderedText(flaggedCard)).replace(/\s+/g, " "),
          `${flagged.name} D Owner: Dell`,
          "a stored flag is not attention",
        );
      } else {
        assert.equal(await card.getByText("Needs attention", { exact: true }).isVisible(), true);
        assert.match(visibleText, /Send the floor plan.*Due Nov 18.*1 day late/s);
        assert.doesNotMatch(visibleText, /Call the architect|\d+ days late|overdue|Still needed|Last:/);
        assert.equal(await renderedText(card.locator(".auto-move time")), "Mon, Nov 16, 2026");
        assert.equal(await card.getByRole("button", { name: "Undo", exact: true }).count(), 0);
        assert.match(await renderedText(empty), /No next step/);
        assert.match(await renderedText(onlyStep), /Call the architect.*Due Nov 15/s);
      }
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await card.screenshot({ path: join(evidence, `owner-next-step-${width}-${view.toLowerCase()}.png`) });
      const parked = page.locator(`#kanban [data-id="${parkedDeal.id}"]`);
      assert.equal(await parked.isVisible(), false);
      if (view === "List") {
        await parkedGroup(page).click();
        const group = page.getByRole("region", { name: "Parked · 1" });
        assert.equal(await group.getByRole("button", { name: parkedDeal.name, exact: true }).isVisible(), true);
        assert.equal(await parked.getByRole("button", { name: "Revive", exact: true }).isVisible(), true);
        assert.equal(await parked.count(), 1);
        assert.equal(await page.locator("#kanban .deal-row").last().getAttribute("data-id"), parkedDeal.id);
        assert.equal(await group.getByRole("heading", { name: "Parked 1" }).isVisible(), true);
        await group.screenshot({ path: join(evidence, `parked-list-${width}.png`) });
        await parkedGroup(page).click();
        assert.equal(await parked.isVisible(), false);
      }
    }
    await page.getByRole("button", { name: deal.name, exact: true }).click();
    const plan = page.getByRole("region", { name: "Deal plan" });
    for (const [description, due] of [
      [ownerStep.description, "Dell · due Nov 18 Overdue"],
      [otherStep.description, "Joe · due Nov 15 Overdue"],
    ]) {
      const visibleStep = plan.locator(".dcc-step", { hasText: required(description) });
      await visibleStep.waitFor();
      assert.equal(await visibleStep.count(), 1);
      assert.equal((await renderedText(visibleStep.locator(".dcc-due"))).replace(/\s+/g, " "), due);
    }
    assert.equal(await page.locator("#workspacePhaseMove").count(), 0, "automatic moves stay off the deal page");
    await page.getByRole("button", { name: "Edit details" }).click();
    const snapshot = page.getByRole("dialog", { name: "Deal details" });
    const task = snapshot.getByRole("listitem").filter({ hasText: item.title });
    assert.match(await renderedText(task), /Check the plans.*Joe.*Wed, Nov 18, 2026/s);
    assert.match(
      await renderedText(snapshot.getByRole("listitem").filter({ hasText: "Review the layout" })),
      /Owner not recorded.*No due date/s,
    );
    assert.deepEqual(await page.locator("#detailOwner option").allTextContents(), ["Joe", "Dell"]);
    await snapshot.screenshot({ path: join(evidence, `owner-next-step-${width}-detail.png`) });
    await task.getByRole("button", { name: item.title, exact: true }).click();
    const itemDialog = page.getByRole("dialog", { name: item.title });
    await itemDialog.getByRole("button", { name: "Mark done" }).waitFor();
    await itemDialog.getByRole("button", { name: "Close item" }).click();
    await snapshot.getByRole("button", { name: "Close", exact: true }).click();

    const discard = page.getByRole("button", { name: "Discard draft", exact: true });
    assert.equal(await discard.count(), 0);
    assert.equal(await page.getByLabel("Update", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "Add note", exact: true }).click();
    const update = page.getByRole("dialog", { name: "Log update" });
    await update.getByText("Edit step", { exact: true }).click({ timeout: 3000 });
    const localStep = page.getByLabel("Your next step", { exact: true });
    assert.equal(await localStep.inputValue(), otherStep.description);
    await localStep.fill("Unsaved step");
    await discard.click();
    assert.equal(await localStep.inputValue(), otherStep.description);
    assert.equal(await discard.count(), 0);
    await localStep.fill("Confirm the plan");
    await page.getByLabel("Next date", { exact: true }).fill("2026-11-23");
    await page
      .locator("#detailUpdateForm")
      .screenshot({ path: join(evidence, `owner-next-step-${width}-local-editor.png`) });
    await page.getByRole("button", { name: "Save next step", exact: true }).click();
    await plan.locator(".dcc-step[data-state=active]", { hasText: "Confirm the plan" }).waitFor();
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).due_on, "2026-11-23");
    assert.equal(required(writes[0]).seen_change_id, 77);
    assert.equal(required(writes[0]).repeat_cadence, null);
    assert.deepEqual(required(required(steps.get(deal.id))[1]), ownerStep);

    await page.goto(`${origin}/deals?view=national&mode=live`);
    assert.equal(await page.title(), "Deals · DoctorCRE");
    await page.getByRole("button", { name: /Example Account/ }).click();
    await page.locator("#search").fill(national.name);
    const nationalRow = page.locator(`[data-deal-id="${national.id}"]`);
    assert.equal(await nationalRow.locator(".deal-items li").getAttribute("data-overdue"), "true");
    await nationalRow.locator("[data-next-step]").click();
    const nationalStep = page.locator("#stepText");
    await nationalStep.waitFor();
    assert.equal(await nationalStep.inputValue(), otherStep.description);
    await nationalStep.fill("Ask for the updated plan");
    const current = required(required(steps.get(national.id))[0]);
    Object.assign(current, { description: "Send the newest plan", change_id: 78 });
    const save = page.getByRole("button", { name: "Set next step", exact: true });
    await save.click();
    await page.getByText(/The next step changed/).waitFor();
    assert.equal(await nationalStep.inputValue(), "Ask for the updated plan");
    assert.deepEqual(required(writes[1]).seen_current_step, { next_step_id: otherStep.id, change_id: 77 });
    await page.getByRole("button", { name: "Review current values" }).click();
    await page
      .locator("#formDialog")
      .screenshot({ path: join(evidence, `owner-next-step-${width}-national-editor.png`) });
    await save.click();
    await page.getByText(/Next step confirmed/).waitFor();
    assert.deepEqual(required(writes[2]).seen_current_step, { next_step_id: otherStep.id, change_id: 78 });
    assert.equal(current.description, "Ask for the updated plan");
    assert.deepEqual(required(required(steps.get(national.id))[1]), ownerStep);

    await nationalRow.locator("[data-next-step]").click();
    await nationalStep.waitFor();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    Object.assign(current, { description: "Confirm the lender meeting", due_on: "2026-11-24", change_id: 90 });
    await nationalRow.locator("[data-next-step]").click();
    await nationalStep.waitFor();
    assert.equal(await nationalStep.inputValue(), "Confirm the lender meeting");
    assert.equal(await page.locator("#stepDate").inputValue(), "2026-11-24");
    await nationalStep.fill("Confirm the meeting time");
    await save.click();
    await page.locator("#formDialog").waitFor({ state: "hidden" });
    assert.deepEqual(required(writes[3]).seen_current_step, { next_step_id: otherStep.id, change_id: 90 });
    assert.equal(current.description, "Confirm the meeting time");

    await page.goto(`${origin}/deals?deal=${deal.id}&mode=live`);
    await page.getByRole("button", { name: "Edit details" }).click();
    const path = page.getByRole("region", { name: "Deal path" });
    await path.waitFor();
    const later = path.getByText("5 later phases", { exact: true });
    if (await later.isVisible()) await later.click();
    await path.getByRole("button", { name: "Legal", exact: true }).click({ timeout: 10000 });
    await path.getByRole("button", { name: "Move to Legal" }).click();
    await page.waitForFunction(() => !document.querySelector(".deal-path-ask"));
    assert.deepEqual(moves, [{ from: "research", to: "legal" }]);
    assert.equal(writes.length, 4, "a phase move saves no next step");
  });
}

test("Undoing an invoice close restores late steps to the deal page", async (t) => {
  const page = await dealPages(t).newPage({ timezoneId: "America/Chicago" });
  await page.request.post(`${origin}/api/test/seed`, {
    data: { namespace: "engine-invoice-undo", viewer: "joe", reset: true },
  });
  await page.clock.setFixedTime(new Date("2026-11-18T18:00:00Z"));
  const id = "00000000-0000-4000-8000-000000000061";
  const invoiceId = "00000000-0000-4000-8000-000000000062";
  const name = "Example Invoice Deal";
  let switchesOn = false;
  let seen = 23;
  let undone = false;
  const undoRequests: { idempotency_key: string }[] = [];
  const oldReads: string[] = [];
  const deal = () => ({
    id,
    deal_id: id,
    name,
    owner: "joe",
    phase: undone ? "legal" : "closed",
    ...(switchesOn && {
      seen,
      phase_change: undone
        ? null
        : {
            automatic: true,
            event_id: invoiceId,
            prior_phase: "legal",
            phase: "closed",
            evidence_date: "2026-11-17",
            reason: "Example nightly close",
          },
    }),
    ...(undone ? {} : { outcome: "won", closed_on: "2026-11-17" }),
    next_actions: [
      { id: "first", description: "Check floor plan", due_on: "2026-11-15", status: "open", owner: "joe" },
      {
        id: "second",
        description: seen === 23 ? "Call the architect" : "Call the architect again",
        due_on: "2026-11-16",
        status: "open",
        owner: "dell",
      },
    ],
  });
  const board = () => ({
    schema_version: "local-deals-board.v2",
    actor: "joe",
    deals: undone ? [deal()] : [],
    closed_deals: undone ? [] : [deal()],
    lost_deals: [],
  });
  const env = {
    ENGINE_ROUTING: { get: async () => (switchesOn ? "on" : null) },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === `/api/engine/deals/${id}`) return Response.json(deal());
        if (path === "/api/engine/deals") return Response.json(board());
        assert.equal(path, `/api/engine/invoice-emails/${invoiceId}/undo`);
        const body = await request.json();
        undoRequests.push(body);
        if (undoRequests.length === 1) {
          seen++;
          return Response.json({ error: "version_conflict" }, { status: 409 });
        }
        undone = true;
        return Response.json({ invoice_id: invoiceId, status: "undone" });
      },
    },
    CARR: {
      fetch: async (request: Request) => {
        const { id: requestId, params } = await request.json();
        if (switchesOn) oldReads.push(params.name);
        return Response.json({
          jsonrpc: "2.0",
          id: requestId,
          result: {
            content: [{ type: "text", text: JSON.stringify(params.name === "deal-room-board" ? board() : deal()) }],
          },
        });
      },
    },
  };
  await page.route("**/mcp", async (route) => {
    const request = route.request(),
      body = request.postDataJSON();
    if (!["deal-room-board", "get-deal-room", "undo-invoice-close"].includes(body?.params?.name))
      return route.continue();
    if (body.params.name === "undo-invoice-close") assert.equal(body.params.arguments.seen_change_id, seen);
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

  const steps = page.getByRole("list", { name: "Open steps" });
  const undo = page.getByRole("button", { name: "Undo invoice close" });
  const openClosedDeal = async () => {
    await page.goto(`${origin}/deals?mode=live`);
    await showArchive(page, "Closed deals");
    if (switchesOn) {
      await page
        .locator("#closedDealsList .auto-move")
        .getByText("Tue, Nov 17, 2026", { exact: true })
        .waitFor({ timeout: 3000 });
    }
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    const endedSteps = page.getByRole("region", { name: "Open before this deal ended" });
    await endedSteps
      .getByRole("listitem")
      .filter({ hasText: "Call the architect" })
      .getByText("Mon, Nov 16, 2026")
      .waitFor({ timeout: 5000 });
    assert.doesNotMatch(await renderedText(endedSteps), /days? late|Overdue/);
  };
  await openClosedDeal();
  assert.equal(await undo.count(), 0);
  await page.goto("about:blank");
  switchesOn = true;
  await openClosedDeal();
  await page
    .getByRole("region", { name: "Deal snapshot" })
    .getByText("Closed automatically: Invoice received", { exact: true })
    .waitFor();
  await undo.click();
  await page.getByText("This deal changed. Reload the deal before saving.", { exact: true }).waitFor();
  assert.equal(undoRequests.length, 1);
  await page.getByRole("button", { name: "Reload deal", exact: true }).click();
  await steps.getByText("Call the architect again").waitFor();
  await undo.click();
  await page.locator('.deal-path [aria-current="step"][data-phase="legal"]').waitFor();
  assert.equal(await page.locator("#detailPhase").count(), 0);
  await steps
    .getByRole("listitem")
    .filter({ hasText: "Call the architect again" })
    .getByText(/2 days late/)
    .waitFor();
  assert.equal(await page.getByRole("region", { name: "Open before this deal ended" }).count(), 0);
  assert.equal(await undo.count(), 0);
  await page.getByRole("button", { name: "Back to deals" }).click();
  await showView(page, "board");
  await page.getByRole("button", { name, exact: true }).waitFor();
  assert.notEqual(required(undoRequests[0]).idempotency_key, required(undoRequests[1]).idempotency_key);
  assert.deepEqual(oldReads, []);
});

for (const width of [1440, 390])
  test(`a fresh automatic call move shows its evidence in List and stays off the deal page at ${width}px`, async (t) => {
    const page = await dealPages(t).newPage({ viewport: { width, height: 900 }, timezoneId: "Asia/Tokyo" });
    await page.clock.setFixedTime(new Date("2026-11-19T18:00:00Z"));
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `call-move-${width}`, viewer: "joe", reset: true },
    });
    const receipt = {
      source: "call_capture",
      automatic: true,
      event_id: crypto.randomUUID(),
      phase: "legal",
      prior_phase: "research",
      reason: null,
      evidence_date: "2026-10-19",
      recorded_at: "2026-10-21T00:00:00Z",
      call: { activity_id: crypto.randomUUID(), happened_at: "2026-10-19T02:30:00Z" },
    };
    const deal = {
      id: crypto.randomUUID(),
      name: "Example Clinic Move",
      owner: "joe",
      phase: "legal",
      seen: 23,
      phase_change: receipt,
    };
    const partner = { ...deal, id: crypto.randomUUID(), name: "Example Partner Move", phase_change: null };
    const board = () => ({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal, partner] });
    const savesOn = false;
    const writes: unknown[] = [];
    const env = {
      ENGINE_ROUTING: {
        get: async (key: string) =>
          key === "deals-from-engine" || (savesOn && key === "deals-saves-from-engine") ? "on" : null,
      },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") return Response.json(board());
          if (request.method === "GET") {
            const row = [deal, partner].find((item) => path === `/api/engine/deals/${item.id}`);
            assert.ok(row);
            return Response.json({ ...row, deal_id: required(row).id, email_follow_ups: [], seen: row.seen + 1 });
          }
          assert.equal(path, `/api/engine/deals/${deal.id}/phase/undo`);
          writes.push(await request.json());
          Object.assign(deal, { phase: "research", phase_change: null, seen: 25 });
          return Response.json({ deal_id: deal.id, phase: deal.phase, phase_changed_at: "2026-11-18T18:00:00Z" });
        },
      },
    };
    await page.route("**/mcp", async (route) => {
      const request = route.request();
      if (
        !["deal-room-board", "get-deal-room", "undo-automatic-phase-move"].includes(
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

    const caption = (scope: Page | Locator) => scope.locator(".auto-move");
    const undo = (scope: Page | Locator) => scope.getByRole("button", { name: "Undo", exact: true });
    const hasCall = async (scope: Page | Locator) => {
      const mark = caption(scope);
      await mark.getByText("Moved automatically", { exact: true }).waitFor({ timeout: 5000 });
      assert.equal(await mark.count(), 1);
      if (await mark.locator("summary").count()) await mark.locator("summary").click();
      assert.equal(await renderedText(mark.locator('time[datetime="2026-10-19"]')), "Mon, Oct 19, 2026");
      assert.match(await renderedText(mark), /Oct 18, 9:30 PM/);
    };
    const card = page.locator(`.kanban-card[data-id="${deal.id}"]`);
    await page.goto(`${origin}/deals?mode=live`);
    await card.waitFor();
    assert.equal(await caption(card).count(), 0);
    assert.equal(await caption(page.locator(`.kanban-card[data-id="${partner.id}"]`)).count(), 0);
    await card.screenshot({ path: join(evidence, `call-move-board-${width}.png`) });
    // A phone shows only the grouped board, whose cards leave the move's evidence to the List view on a computer.
    if (width > 760) {
      await showView(page, "list");
      const row = page.locator(`.deal-row[data-id="${deal.id}"]`);
      await hasCall(row);
      assert.equal(await undo(row).count(), 0);
    }
    await page.getByRole("button", { name: deal.name, exact: true }).click();
    await page.locator(".deal-path").waitFor({ state: "attached" });
    assert.equal(
      await page.locator("#workspacePhaseMove, #recordPanel .auto-move").count(),
      0,
      "automatic moves stay off the deal page",
    );
    assert.deepEqual(writes, []);
  });

for (const width of [1440, 390]) {
  test(`National Accounts shows every closed deal in its account at ${width}px`, async (t) => {
    const { origin, newPage } = await startDealFixture(t);
    const page = await newPage({ viewport: { width, height: 900 } });
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `national-closed-${width}`, viewer: "joe", reset: true },
    });
    const accounts = ["Example North", "Example South", "Example New"].map((account_name) => ({
      account_client_id: crypto.randomUUID(),
      account_name,
      account_owner: "joe",
    }));
    const row = <T extends object>(
      name: string,
      account: { account_client_id: string } | null | undefined,
      phase: string,
      facts: T = Object(),
    ) => ({
      id: crypto.randomUUID(),
      name,
      client_name: name,
      phase,
      owner: "joe",
      account_client_id: account?.account_client_id,
      ...facts,
    });
    const open = row("Example Open Market", accounts[0], "research");
    const undated = row("Example Undated Location", accounts[0], "closed");
    const dated = row("Example Dated Location", accounts[0], "closed", {
      closed_on: "2026-11-02",
      kind: "lease",
      seen: 1,
      phase_change: {
        automatic: true,
        event_id: crypto.randomUUID(),
        prior_phase: "legal",
        phase: "closed",
        evidence_date: "2026-11-01",
      },
    });
    const other = row("Example Other Location", accounts[1], "closed");
    const local = row("Example Local Deal", null, "closed");
    const lost = row("Example Lost Location", accounts[0], "dead");
    const board = {
      schema_version: "local-deals-board.v2",
      actor: "joe",
      accounts,
      deals: [open],
      closed_deals: [dated, undated, local, other],
      lost_deals: [lost],
    };
    const readsOn = false;
    const env = {
      ENGINE_ROUTING: { get: async (key: string) => (readsOn && key === "deals-from-engine" ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/engine/deals") return Response.json(board);
          const deal = board.closed_deals.find((record) => path === `/api/engine/deals/${record.id}`);
          return deal
            ? Response.json({ ...deal, deal_id: deal.id, email_follow_ups: [] })
            : new Response(null, { status: 404 });
        },
      },
      CARR: {
        fetch: async (request: Request) => {
          const { id } = await request.json();
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(board) }] },
          });
        },
      },
    };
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

    const nationalUrl = `${origin}/deals?view=national&mode=live`;
    const openAccount = (account: { account_name: string }) =>
      page.getByRole("button", { name: new RegExp(account.account_name) }).click();
    const closed = page.getByRole("button", { name: "Closed deals", exact: true });
    await page.goto(nationalUrl);
    await openAccount(required(accounts[0]));
    await closed.click({ timeout: 5000 });
    const view = page.getByRole("region", { name: "Closed deals", exact: true });
    const titles = () => view.getByRole("heading", { level: 3 }).allTextContents();
    await view.getByText("2 closed deals", { exact: true }).waitFor();
    assert.deepEqual(await titles(), [dated.name, undated.name]);
    await view.locator(".auto-move time").getByText("Sun, Nov 1, 2026", { exact: true }).waitFor();
    assert.equal(await page.getByRole("table", { name: "Active and parked deals" }).count(), 0);
    assert.equal(await page.getByRole("group", { name: "Filter deals" }).count(), 0);
    const search = view.getByRole("searchbox", { name: "Search closed deals" });
    assert.equal(await search.getAttribute("placeholder"), "Deal, client, kind, or close date");
    await search.fill("Mon, Nov 2, 2026");
    assert.deepEqual(await titles(), [dated.name]);
    await search.clear();
    await view.getByText("Close date not recorded", { exact: true }).waitFor();
    await page.screenshot({ path: join(evidence, `national-closed-${width}.png`) });
    await view.getByRole("button", { name: undated.name, exact: true }).click();
    await page.locator("#panelTitle").getByText(undated.name, { exact: true }).waitFor();
    await page.locator("#workspaceFacts").getByText("Owner", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(
      await page.locator("#workspaceFacts").getByText("Client", { exact: true }).count(),
      0,
      "a client named like its deal shows once, in the title",
    );
    await page.locator(".workspace-header").screenshot({ path: join(evidence, `same-name-client-${width}.png`) });
    await page.getByRole("button", { name: "Back to deals", exact: true }).click();
    await view.getByText("2 closed deals", { exact: true }).waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Open deals", exact: true }).click();
    await page.locator("#accountKanban").getByRole("button", { name: open.name, exact: true }).waitFor();

    const accountCases: [{ account_client_id: string; account_name: string }, string[]][] = [
      [required(accounts[1]), [other.name]],
      [required(accounts[2]), []],
    ];
    for (const [account, names] of accountCases) {
      await page.getByRole("button", { name: /All national accounts/ }).click();
      await openAccount(account);
      await closed.click();
      await view.getByText(names.length ? "1 closed deal" : "0 closed deals", { exact: true }).waitFor();
      assert.deepEqual(await titles(), names);
    }

    await page.goto(`${origin}/deals?view=closed&mode=live`);
    const localView = page.getByRole("region", { name: "Closed deals", exact: true });
    await localView.getByText("1 closed deal", { exact: true }).waitFor();
    assert.deepEqual(await localView.getByRole("heading", { level: 3 }).allTextContents(), [local.name]);
  });
}
