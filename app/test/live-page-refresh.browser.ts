import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { invoiceTrackerFixture } from "../js/invoice-tracker-fixture.js";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import searchFixture from "./fixtures/search-synthetic.json" with { type: "json" };
import { detail, emptyQuietFollowUps, workspace } from "./leads-workspace-fixture.mjs";

const session = { actor: { slug: "joe" }, csrf_token: "synthetic-session" };
const oldName = "Example Original Practice";
const confirmedName = "Example Confirmed Practice";
const newName = "Example Updated Practice";
const stepDay = "2026-10-20";
const stepId = "demo-step";
const moveDay = "2026-10-21";
const wakeEvents = ["visibilitychange", "focus", "online"] as const;

const calendarPayload = (name: string, dueOn = stepDay, version = 0) => ({
  schema_version: "calendar-critical-dates.v1",
  critical_dates: [],
  next_steps: [
    {
      id: stepId,
      what: name,
      owner: "joe",
      record_kind: "deal",
      record_id: "demo-deal",
      record_label: "Example lease",
      due_on: dueOn,
      display_on: dueOn,
      days_late: 0,
      open_url: "/deals?deal=demo-deal",
      movable: true,
      change_id: version,
    },
  ],
});

type Surface = {
  path: string;
  topic: string;
  endpoint: string;
  tool?: string;
  refreshButton?: string;
  payload: (name: string) => object;
};

const surfaces: Record<string, Surface> = {
  Calendar: {
    path: "/calendar?view=day&d=2026-10-20",
    topic: "critical_date",
    endpoint: "/api/engine/calendar/critical-dates",
    payload: calendarPayload,
  },
  Search: {
    path: "/search?q=Example",
    topic: "deal",
    endpoint: "/mcp",
    tool: "find",
    refreshButton: "Search",
    payload: (name) => {
      const payload = searchFixture.captures[0]?.payload;
      const party = payload?.parties[0];
      assert.ok(party);
      return { ...payload, parties: [{ ...party, name }] };
    },
  },
  Leads: {
    path: "/leads",
    topic: "lead",
    endpoint: "/mcp",
    tool: "lead-board",
    refreshButton: "Refresh leads",
    payload: (name) => {
      const board = workspace();
      const lead = board.leads[0];
      assert.ok(lead);
      return { ...board, leads: [{ ...lead, doctor_name: name }] };
    },
  },
  Relationships: {
    path: "/relationships",
    topic: "introduction",
    endpoint: "/api/v1/business/relationships",
    refreshButton: "Refresh relationships",
    payload: (name) => {
      const network = relationshipNetworkFixture("2026-10-20T15:00:00Z");
      const node = network.nodes[0];
      assert.ok(node);
      return { ...network, nodes: [{ ...node, name }, ...network.nodes.slice(1)] };
    },
  },
  Invoices: {
    path: "/invoices",
    topic: "deal",
    endpoint: "/mcp",
    tool: "read-invoice-tracker",
    refreshButton: "Refresh invoices",
    payload: (name) => {
      const tracker = invoiceTrackerFixture("2026-10-20");
      const entry = tracker.entries[0];
      assert.ok(entry);
      return { ...tracker, entries: [{ ...entry, name }] };
    },
  },
};

async function liveTab(page: Page) {
  await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
  await page.addInitScript(() => {
    class FixtureSocket {
      readyState = 1;
      onmessage?: (event: MessageEvent<string>) => void;
      onclose?: () => void;

      constructor() {
        document.documentElement.dataset.fixtureSocket = "connected";
        window.addEventListener("fixture-live-frame", (event) => {
          if (this.readyState === 1 && event instanceof CustomEvent) {
            this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event.detail) }));
          }
        });
      }

      send(message: string) {
        if (message === "ping") this.onmessage?.(new MessageEvent("message", { data: "pong" }));
      }

      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }
    Object.defineProperty(window, "WebSocket", { value: FixtureSocket });
  });
}

async function frame(page: Page, detail: object) {
  await page.evaluate(
    (value) => window.dispatchEvent(new CustomEvent("fixture-live-frame", { detail: value })),
    detail,
  );
}

async function wake(page: Page, event: (typeof wakeEvents)[number]) {
  await page.evaluate((event) => {
    if (event === "visibilitychange") {
      Object.defineProperties(document, {
        visibilityState: { configurable: true, value: "hidden" },
        hidden: { configurable: true, value: true },
      });
      document.dispatchEvent(new Event(event));
      Reflect.deleteProperty(document, "visibilityState");
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event(event));
    } else {
      window.dispatchEvent(new Event(event));
    }
  }, event);
}

const hello = { type: "hello", epoch: "demo", seq: 0 };
const notice = (topic: string, seq: number) => ({ type: "notice", seq, topic, id: "demo-record", version: seq });
const mcp = (id: unknown, body: unknown) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: JSON.stringify(body) }] },
});

test("signed-in pages reread their own records on live notices", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch() {
          return Response.json(session);
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [label, surface] of Object.entries(surfaces)) {
    await t.test(label, async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      await liveTab(page);
      await page.addInitScript(
        ({ endpoint, tool }) => {
          const realFetch = window.fetch;
          window.fetch = (input, init) => {
            const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
            const data = document.documentElement.dataset;
            if (path.startsWith("/api/engine/calendar/")) {
              data.fixtureCalendarReads = String(Number(data.fixtureCalendarReads ?? "0") + 1);
            }
            if (
              path === endpoint &&
              (!tool || (typeof init?.body === "string" && JSON.parse(init.body).params?.name === tool))
            ) {
              data.fixtureReads = String(Number(data.fixtureReads ?? "0") + 1);
            }
            return realFetch(input, init);
          };
        },
        { endpoint: surface.endpoint, tool: surface.tool },
      );
      let name = oldName;
      let payloadOverride: object | undefined;
      let holdCalendarRead: (() => Promise<void>) | undefined;
      await page.route(/\/(mcp|api\/engine\/.*|api\/v1\/business\/relationships)(\?|$)/, async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const rpc = pathname === "/mcp" ? request.postDataJSON() : null;
        if (pathname === surface.endpoint && (!surface.tool || rpc?.params?.name === surface.tool)) {
          const payload = payloadOverride ?? surface.payload(name);
          if (holdCalendarRead) await holdCalendarRead();
          return route.fulfill({ json: rpc ? mcp(rpc.id, payload) : payload });
        }
        if (pathname === "/api/engine/calendar/meetings") {
          return route.fulfill({
            json: { schema_version: "calendar-meetings.v1", meetings: [], tours: { state: "ready", items: [] } },
          });
        }
        return route.fulfill({
          json: rpc ? mcp(rpc.id, rpc.params.name === "quiet-follow-ups" ? emptyQuietFollowUps() : {}) : {},
        });
      });
      const url = new URL(surface.path, server.origin);
      url.searchParams.set("mode", "live");
      await page.goto(url.href);
      await expect(page.getByText(oldName, { exact: true }).first()).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-fixture-socket", "connected");
      name = confirmedName;
      await frame(page, hello);
      await expect(page.getByText(confirmedName, { exact: true }).first()).toBeVisible({ timeout: 2_000 });
      const reads = () => page.locator("html").getAttribute("data-fixture-reads");
      assert.equal(await reads(), "2");
      await frame(page, notice("doc_turn", 1));
      assert.equal(await reads(), "2", "an unrelated notice leaves the page's records alone");
      name = newName;
      if (label === "Calendar") {
        const manualName = "Example Manually Refreshed Practice";
        const { promise, resolve } = Promise.withResolvers<void>();
        holdCalendarRead = () => promise;
        try {
          const requested = page.waitForRequest((request) => new URL(request.url()).pathname === surface.endpoint);
          await frame(page, notice(surface.topic, 2));
          await requested;
          const refresh = page.getByRole("button", { name: "Refresh Calendar" });
          await refresh.click();
          await refresh.click();
          assert.equal(await reads(), "3", "Refresh Calendar waits for the live read");
          name = manualName;
        } finally {
          holdCalendarRead = undefined;
          resolve();
        }
        await expect(page.getByText(manualName, { exact: true }).first()).toBeVisible();
        assert.equal(await reads(), "4", "two clicks request one follow-up read");

        await t.test("confirms a moved step when its notice overlaps the save readback", async () => {
          await page.route(`**/api/engine/next-steps/${stepId}/changes`, (route) => {
            assert.equal(route.request().postDataJSON().due_on, moveDay);
            payloadOverride = calendarPayload(manualName, moveDay, 1);
            return route.fulfill({ json: { next_step_id: stepId, change_id: 1 } });
          });
          await page.getByRole("button", { name: "Week", exact: true }).click();
          await page
            .locator("#calGrid")
            .getByRole("button", { name: new RegExp(manualName) })
            .click();
          await page.getByRole("button", { name: "Move step", exact: true }).click();
          const editor = page.getByRole("dialog", { name: "Move step" });
          await editor.getByLabel("Due date").fill(moveDay);

          const readback = Promise.withResolvers<void>();
          const trailing = Promise.withResolvers<void>();
          let saveReads = 0;
          holdCalendarRead = () => (++saveReads === 1 ? readback.promise : trailing.promise);
          try {
            const requested = page.waitForRequest((request) => new URL(request.url()).pathname === surface.endpoint);
            await editor.getByRole("button", { name: "Save date" }).click();
            await requested;
            await frame(page, notice("next_step", 3));
            readback.resolve();
            await expect(editor).toBeHidden();
            await expect(page.locator("#calStepStatus")).toHaveText("Moved next step to Wed, Oct 21, 2026.", {
              timeout: 2_000,
            });
          } finally {
            holdCalendarRead = undefined;
            readback.resolve();
            trailing.resolve();
          }
          await expect(
            page.locator(`#calGrid [data-day="${moveDay}"] .cal-chip`).filter({ hasText: manualName }),
          ).toHaveCount(1);
        });

        const calendarReads = () => page.locator("html").getAttribute("data-fixture-calendar-reads");
        await t.test("waits for a notice or wake-up instead of polling", async () => {
          const before = await calendarReads();
          await page.clock.runFor(61_000);
          assert.equal(await calendarReads(), before, "a quiet minute does not read dates or meetings");

          for (const event of wakeEvents) {
            const updated = `Example Calendar after ${event}`;
            payloadOverride = calendarPayload(updated, moveDay, 1);
            await wake(page, event);
            await expect(page.locator("#calGrid .cal-chip").filter({ hasText: updated })).toBeVisible();
          }
        });

        await t.test("List updates on a Central day notice and wakes only when the day changes", async () => {
          const listStepId = "10000000-0000-4000-8000-000000000001";
          const listDealId = "10000000-0000-4000-8000-000000000002";
          let asOf = stepDay;
          let title = "Example Calendar List step";
          await page.route("**/api/engine/calendar/list?**", (route) =>
            route.fulfill({
              json: {
                schema_version: "calendar-list.v1",
                as_of: asOf,
                items: [
                  {
                    id: listStepId,
                    source_kind: "next_step",
                    owner: "joe",
                    title,
                    instruction: null,
                    due_on: moveDay,
                    hold_until: null,
                    record_kind: "deal",
                    record_id: listDealId,
                    record_label: "Example lease",
                    group_key: asOf === stepDay ? "this_week" : asOf === moveDay ? "today" : "late",
                    group_label: asOf === stepDay ? "This week" : asOf === moveDay ? "Today" : "Late",
                    beside: `deal:${listDealId}`,
                    beside_source: `next_step:${listStepId}`,
                    open_url: `/deals?deal=${listDealId}&focus=next-step&step=${listStepId}`,
                  },
                ],
                next_cursor: null,
              },
            }),
          );
          await page.clock.setSystemTime(new Date("2026-10-21T04:50:00Z"));
          await page.goto(new URL("/calendar?view=list&mode=live", server.origin).href);
          const list = page.locator("#calList");
          await expect(list.getByRole("heading", { name: "This week", exact: true })).toBeVisible();
          await expect(page.locator("html")).toHaveAttribute("data-fixture-socket", "connected");
          title = "Example Calendar List from live";
          await frame(page, hello);
          await expect(list.getByText(title, { exact: true })).toBeVisible();
          const before = await calendarReads();
          for (const event of ["visibilitychange", "focus"] as const) {
            await wake(page, event);
            assert.equal(await calendarReads(), before, `same-day ${event} does not reread List`);
          }

          await page.clock.setSystemTime(new Date("2026-10-21T05:00:00Z"));
          asOf = moveDay;
          await wake(page, "focus");
          await expect(list.getByRole("heading", { name: "Today", exact: true })).toBeVisible();

          await page.clock.setSystemTime(new Date("2026-10-22T05:00:00Z"));
          asOf = "2026-10-22";
          await frame(page, { ...notice("day", 1), id: asOf, version: null });
          await expect(list.getByRole("heading", { name: "Late", exact: true })).toBeVisible();
          await expect(list.getByText(title, { exact: true })).toHaveCount(1);
          await expect(list.getByRole("heading", { name: "Today", exact: true })).toHaveCount(0);
        });
        return;
      }
      if (label === "Search") {
        const result = page.getByRole("link", { name: confirmedName, exact: true });
        await result.focus();
        await expect(result).toBeFocused();
      }
      await frame(page, notice(surface.topic, 2));
      await expect(page.getByText(newName, { exact: true }).first()).toBeVisible({ timeout: 2_000 });
      if (label === "Search") {
        await expect(page.getByRole("link", { name: newName, exact: true })).toBeFocused();
      }
      assert.equal(await reads(), "3");

      if (surface.refreshButton) {
        await page.clock.runFor(61_000);
        assert.equal(await reads(), "3", "a quiet minute does not read in the background");

        for (const event of wakeEvents) {
          name = `Example ${event} Practice`;
          await wake(page, event);
          await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
        }
        name = "Example Manually Refreshed Practice";
        await page.getByRole("button", { name: surface.refreshButton, exact: true }).click();
        await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
      }

      if (label === "Search") {
        await t.test("keeps focus when the same party moves from Organizations to Clients", async () => {
          const party = {
            id: "demo-party",
            name: "Example Group",
            kind: "company",
            city: null,
            lead_id: null,
            deals: [],
          };
          const results = (roles: string[]) => ({
            schema_version: "search.v1",
            parties: [{ ...party, roles }],
            deals: [],
          });

          payloadOverride = results([]);
          await frame(page, notice("party", 3));
          const organization = page
            .getByRole("region", { name: "Organizations", exact: true })
            .getByRole("link", { name: party.name, exact: true });
          await organization.focus();
          await expect(organization).toBeFocused();

          payloadOverride = results(["client"]);
          await frame(page, notice("client", 4));
          const client = page
            .getByRole("region", { name: "Clients", exact: true })
            .getByRole("link", { name: party.name, exact: true });
          await expect(client).toHaveAttribute("href", "/clients?record=demo-party");
          await expect(client).toBeFocused();

          payloadOverride = {
            ...results(["client"]),
            files: [
              { id: "demo-file", name: "Example floor plan.pdf", deal_id: "demo-deal", deal_name: "Example lease" },
            ],
          };
          const reread = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === surface.endpoint &&
              response.request().postDataJSON()?.params?.name === surface.tool,
          );
          await frame(page, notice("document", 5));
          assert.equal((await reread).ok(), true);
        });
      }
    });
  }

  await t.test("Leads opens a copied UUID while live refresh is requested", async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await liveTab(page);

    const alias = "44444444-4444-4444-8444-444444444444";
    const board = workspace();
    const lead = board.leads[0];
    assert.ok(lead);
    const aliasRead = Promise.withResolvers<void>();
    const liveRead = Promise.withResolvers<void>();
    let boardReads = 0;
    let refreshing = false;
    await page.route("**/auth/session", async (route) => {
      if (refreshing) await liveRead.promise;
      return route.continue();
    });
    await page.route("**/mcp", async (route) => {
      const { id, params } = route.request().postDataJSON();
      if (params.name === "lead-board") {
        if (params.arguments.lead_id === alias) {
          await aliasRead.promise;
          return route.fulfill({ json: mcp(id, { ...board, detail: { ...detail(lead), id: alias } }) });
        }
        if (params.arguments.lead_id) {
          return route.fulfill({ json: mcp(id, { ...board, detail: detail(lead) }) });
        }
        if (++boardReads > 1) await liveRead.promise;
        return route.fulfill({ json: mcp(id, board) });
      }
      return route.fulfill({ json: mcp(id, params.name === "quiet-follow-ups" ? emptyQuietFollowUps() : {}) });
    });
    try {
      const requested = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/mcp" && request.postDataJSON()?.params?.arguments?.lead_id === alias,
      );
      await page.goto(`${server.origin}/leads?mode=live&lead=${alias}`);
      await requested;
      refreshing = true;
      await frame(page, hello);
      aliasRead.resolve();
      await expect(
        page.locator("#leadDetail").getByText("Planning a dental relocation.", { exact: false }),
      ).toBeVisible({ timeout: 2_000 });
    } finally {
      aliasRead.resolve();
      liveRead.resolve();
    }
    await expect.poll(() => boardReads).toBe(2);
    await expect(page.locator("#leadBoard")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("#leadDetail")).toBeVisible();
  });
});
