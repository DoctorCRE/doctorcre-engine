import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, WebSocketRoute } from "playwright";
import type { DealCardAttention } from "../../shared/deals.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium, returnToTab } from "./browser-harness.ts";

const dealId = "00000000-0000-4000-8000-000000000021";
const stepId = "00000000-0000-4000-8000-000000000022";
const dateId = "00000000-0000-4000-8000-000000000023";
const suggestionId = "00000000-0000-4000-8000-000000000024";
const filingId = "00000000-0000-4000-8000-000000000026";
const email = {
  activity_id: "00000000-0000-4000-8000-000000000027",
  sender_name: "Example Broker",
  subject: "Revised floor plan",
  happened_at: "2026-11-30T15:00:00Z",
};
const emailBody = "The updated floor plan includes the new exam room.";
const filingTitle = "File the floor plan email";
const filingHolder = {
  proposal_id: filingId,
  user_id: "00000000-0000-4000-8000-000000000030",
  display_name: "Example Partner",
  routing_revision: "1",
};
const otherFilingId = "00000000-0000-4000-8000-000000000028";
const otherEmail = { ...email, activity_id: "00000000-0000-4000-8000-000000000029", subject: "Parking plan" };
const otherBody = "The parking plan shows two reserved spaces.";
const otherFilingTitle = "File the parking plan email";
const name = "Example Dental Relocation";
const client = "Example Dental";
const initialStep = "Review the floor plan";
const nextStep = "Send the revised floor plan";
const draft = "Keep this unsent edit";
const immediate = { timeout: 2500 };
const boardPosition = 140;

async function scrollBoard(scroller: Locator) {
  await expect
    .poll(() =>
      scroller.evaluate((node, position) => {
        node.scrollTop = position;
        return node.scrollTop;
      }, boardPosition),
    )
    .toBe(boardPosition);
}

async function openDeals(
  t: TestContext,
  query = "",
  {
    viewport = { width: 1440, height: 800 },
    suggestFromEmail = false,
    simulatedClock = false,
    holdInitialBoard = false,
  } = {},
) {
  const data: {
    phase: string;
    step: string;
    date: string;
    attention: string;
    cardAttention: DealCardAttention | null;
    pendingAsk: boolean;
  } = {
    phase: "research",
    step: initialStep,
    date: "",
    attention: "",
    cardAttention: null,
    pendingAsk: false,
  };
  const counts = { board: 0, detail: 0, prospects: 0, concurrentBoard: 0 };
  const emailReads: string[] = [];
  const otherEmailReady = Promise.withResolvers<void>();
  let boardPending = 0;
  let heldBoard: PromiseWithResolvers<void> | undefined;
  const deal = () => ({
    id: dealId,
    deal_id: dealId,
    name,
    client_id: "00000000-0000-4000-8000-000000000025",
    client_name: client,
    phase: data.phase,
    owner: "joe",
    seen: 1,
    operating_state: "active",
    attention: data.attention ? { reason: data.attention } : null,
    card_attention: data.cardAttention,
  });
  const step = () => ({
    id: data.step === initialStep ? "00000000-0000-4000-8000-000000000020" : stepId,
    owner: "dell",
    description: data.step,
    status: "open",
    change_id: 1,
  });
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname.endsWith("/prospects")) {
            counts.prospects++;
            return Response.json({ count: 0, prospects: [] });
          }
          if (pathname === "/api/engine/deals") {
            const snapshot = { ...deal(), open_actions: [step()] };
            counts.board++;
            counts.concurrentBoard = Math.max(counts.concurrentBoard, ++boardPending);
            await heldBoard?.promise;
            boardPending--;
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [
                snapshot,
                ...Array.from({ length: 18 }, (_, index) => ({
                  ...snapshot,
                  id: `sample-${index}`,
                  name: `Example Practice ${index + 1}`,
                  phase: "research",
                })),
              ],
              closed_deals: [],
              lost_deals: [],
            });
          }
          if ([`/api/engine/proposals/${suggestionId}`, `/api/engine/proposals/${filingId}`].includes(pathname)) {
            emailReads.push(pathname);
            return Response.json({
              thread: [{ ...email, body: emailBody }],
              ...(data.pendingAsk &&
                pathname.endsWith(filingId) && {
                  proposal_id: filingId,
                  ball_user_id: filingHolder.user_id,
                  routing_revision: filingHolder.routing_revision,
                  partner_ask_id: "00000000-0000-4000-8000-000000000031",
                }),
            });
          }
          if (pathname === `/api/engine/proposals/${otherFilingId}`) {
            emailReads.push(pathname);
            await otherEmailReady.promise;
            return Response.json({ thread: [{ ...otherEmail, body: otherBody }] });
          }
          if (pathname === `/api/engine/deals/${dealId}`) {
            counts.detail++;
            return Response.json({
              ...deal(),
              next_actions: [step()],
              critical_dates: data.date ? [{ id: dateId, kind: "lease_end", due_on: data.date, status: "open" }] : [],
              email_follow_ups: suggestFromEmail
                ? [
                    { proposal_id: suggestionId, kind: "next_step", title: nextStep, what: nextStep, email },
                    {
                      proposal_id: filingId,
                      kind: "file_to_deal",
                      title: filingTitle,
                      email,
                      ball_user_id: filingHolder.user_id,
                    },
                    { proposal_id: otherFilingId, kind: "file_to_deal", title: otherFilingTitle, email: otherEmail },
                  ]
                : [],
              workflow_suggestions: [{ proposal_id: suggestionId, what: nextStep, due_on: "2027-03-31" }],
              ...(data.pendingAsk && { proposal_ball_holders: [filingHolder] }),
            });
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(async () => {
    heldBoard?.resolve();
    otherEmailReady.resolve();
    await server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  if (simulatedClock) await page.clock.install();
  let connected = Promise.withResolvers<WebSocketRoute>();
  const sockets: WebSocketRoute[] = [];
  const closed = new Set<WebSocketRoute>();
  const heartbeat = Promise.withResolvers<void>();
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    sockets.push(socket);
    socket.onClose(async (code = 1000, reason = "") => {
      if (closed.has(socket)) return;
      closed.add(socket);
      await socket.close({ code, reason });
    });
    socket.onMessage((message) => {
      if (message === "ping") {
        socket.send("pong");
        heartbeat.resolve();
      }
    });
    connected.resolve(socket);
  });
  let seq = 0;
  const releaseInitialBoard = holdInitialBoard
    ? (() => {
        heldBoard = Promise.withResolvers<void>();
        return () => {
          heldBoard?.resolve();
          heldBoard = undefined;
        };
      })()
    : undefined;
  await page.goto(`${server.origin}/deals?mode=live${query}`);
  let activeSocket = await connected.promise;
  activeSocket.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
  return {
    page,
    data,
    counts,
    emailReads,
    releaseOtherEmail: otherEmailReady.resolve,
    releaseInitialBoard,
    sockets,
    closed,
    heartbeat: heartbeat.promise,
    holdBoard() {
      heldBoard = Promise.withResolvers<void>();
      return () => {
        heldBoard?.resolve();
        heldBoard = undefined;
      };
    },
    async revisit(nextQuery = query, { holdBoard = false } = {}) {
      await page.goto("about:blank");
      connected = Promise.withResolvers<WebSocketRoute>();
      const release = holdBoard ? this.holdBoard() : null;
      await page.goto(`${server.origin}/deals?mode=live${nextQuery}`);
      activeSocket = await connected.promise;
      activeSocket.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq }));
      return release;
    },
    notice(topic: "deal" | "next_step" | "critical_date", id: string, scope?: string | null) {
      activeSocket.send(JSON.stringify({ type: "notice", topic, id, seq: ++seq, version: seq + 1, deal_id: scope }));
    },
  };
}

// The Command Center's next step, and the Overview dialogs that hold suggestions and dates.
const activeStep = (page: Page) => page.locator(".dcc-step[data-state=active]");
async function openSuggestions(page: Page) {
  await page.locator(".dcc-suggested").click();
}
async function openDetails(page: Page) {
  await page.getByRole("button", { name: "Edit details" }).click();
}

test("live Deals rereads its board and open deal on return without an idle clock", async (t) => {
  const { page, data, counts, heartbeat, notice } = await openDeals(t, "", { simulatedClock: true });
  await expect(page.locator(`.kanban-card[data-id="${dealId}"] .card-open`)).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(counts.board, 1);
  await page.locator(`.kanban-card[data-id="${dealId}"] .card-open`).click();
  const steps = activeStep(page);
  await expect(steps).toContainText(initialStep);

  const before = { ...counts };
  // A fast-forwarded minute holds two heartbeats; the first pong must land before the second beat.
  await page.clock.runFor(30_000);
  await heartbeat;
  await page.clock.runFor(31_000);
  assert.deepEqual(counts, before, "a quiet minute reads neither the board nor the open deal");

  data.step = nextStep;
  notice("next_step", stepId);
  await expect(steps).toContainText(nextStep, immediate);
  await expect.poll(() => counts.board).toBe(before.board + 1);

  for (const event of ["visibilitychange", "focus", "online"]) {
    const board = counts.board;
    data.step = `Example step after ${event}`;
    if (event === "visibilitychange") await returnToTab(page);
    else await page.evaluate((event) => window.dispatchEvent(new Event(event)), event);
    await expect(steps).toContainText(data.step, immediate);
    await expect.poll(() => counts.board).toBe(board + 1);
  }

  data.step = "Example step after manual refresh";
  await openDetails(page);
  await page.getByRole("button", { name: "Refresh deal" }).click();
  await expect(steps).toContainText(data.step, immediate);
});

test("Deals board moves a card and refreshes attention from live notices while a dialog is open", async (t) => {
  const { page, data, notice } = await openDeals(t);
  const research = page.locator('.kanban-column[data-column="research"]');
  await expect(research.getByRole("button", { name, exact: true })).toBeVisible();
  await page.locator("#addDealOpen").click();
  const input = page.getByLabel("Deal name", { exact: true });
  await input.fill(draft);
  await scrollBoard(research);
  data.phase = "legal";
  notice("deal", dealId);
  const moved = page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`);
  await expect(moved).toBeVisible(immediate);
  assert.equal(await research.evaluate((column) => column.scrollTop), boardPosition);
  data.attention = "A next step is late.";
  notice("next_step", stepId);
  data.cardAttention = { label: "Date today", reason: "Critical date due 2026-11-30." };
  notice("critical_date", dateId);
  await expect(moved.getByText("Date today", { exact: true })).toBeVisible(immediate);
  data.cardAttention = null;
  notice("critical_date", dateId);
  await expect(moved.locator(".deal-board-badge")).toHaveCount(0, immediate);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
});

test("a matching saved step leaves the open suggestion draft and keyboard selection intact", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  await openSuggestions(page);
  const suggestion = page.getByRole("listitem", { name: nextStep });
  await suggestion.getByRole("button", { name: "Edit" }).click();
  const date = suggestion.getByLabel("Due date", { exact: true });
  await date.fill("2027-04-01");
  const wording = suggestion.getByLabel("Next step");
  await wording.fill(draft);
  await wording.evaluate((input: HTMLInputElement) => input.setSelectionRange(2, 8, "backward"));

  data.step = nextStep;
  notice("next_step", stepId);
  const saved = activeStep(page);
  await expect(saved).toContainText(nextStep, immediate);
  await expect(wording).toHaveValue(draft, immediate);
  await expect(date).toHaveValue("2027-04-01");
  await expect(wording).toBeFocused();
  assert.deepEqual(
    await wording.evaluate((input: HTMLInputElement) => [
      input.selectionStart,
      input.selectionEnd,
      input.selectionDirection,
    ]),
    [2, 8, "backward"],
  );

  await suggestion.getByRole("button", { name: "Add step" }).click();
  await expect(page.getByText("This suggestion changed while you were editing.", { exact: true })).toBeVisible();
  await wording.focus();
  await page.keyboard.press("Escape");
  await expect(suggestion).toHaveCount(0, immediate);
  await expect(saved).toContainText(nextStep);
});

test("canceling a deferred suggestion edit loads the remaining filing suggestion's email", async (t) => {
  const { page, data, notice, emailReads, releaseOtherEmail } = await openDeals(t, `&deal=${dealId}`, {
    suggestFromEmail: true,
  });
  await openSuggestions(page);
  const suggestion = page.getByRole("listitem", { name: nextStep });
  const filing = page.getByRole("listitem", { name: filingTitle });
  const other = page.getByRole("listitem", { name: otherFilingTitle });
  await expect(suggestion.getByText(emailBody)).toBeVisible();
  await expect(filing.getByText(emailBody)).toHaveCount(0);
  await suggestion.getByRole("button", { name: "Edit" }).click();
  await suggestion.getByLabel("Next step").fill(draft);

  data.step = nextStep;
  notice("next_step", stepId);
  await expect(activeStep(page)).toContainText(nextStep, immediate);
  releaseOtherEmail();
  await expect(other.getByText(otherBody)).toBeVisible(immediate);
  await suggestion.getByRole("button", { name: "Cancel" }).click();

  await expect(suggestion).toHaveCount(0, immediate);
  await expect(filing.getByText(emailBody)).toBeVisible(immediate);
  await expect(other.getByText(otherBody)).toBeVisible();
  assert.deepEqual(
    emailReads.sort(),
    [suggestionId, filingId, otherFilingId].map((id) => `/api/engine/proposals/${id}`),
  );
});

test("canceling a deferred edit shows the remaining suggestion's pending handoff", async (t) => {
  const { page, data, notice, releaseOtherEmail } = await openDeals(t, `&deal=${dealId}`, { suggestFromEmail: true });
  releaseOtherEmail();
  await openSuggestions(page);
  const suggestion = page.getByRole("listitem", { name: nextStep });
  await suggestion.getByRole("button", { name: "Edit" }).click();
  data.step = nextStep;
  data.pendingAsk = true;
  notice("next_step", stepId);
  await expect(activeStep(page)).toContainText(nextStep, immediate);
  await suggestion.getByRole("button", { name: "Cancel" }).click();
  const filing = page.getByRole("listitem", { name: filingTitle });
  await expect(filing.getByText("With Example Partner", { exact: true })).toBeVisible(immediate);
  await expect(filing.getByText("Pending partner ask", { exact: true })).toBeVisible(immediate);
});

test("a saved next step keeps keyboard focus on the unchanged client link", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  const link = page.getByRole("region", { name: "Contacts" }).getByRole("link", { name: client, exact: true });
  await link.focus();
  data.step = nextStep;
  notice("next_step", stepId);
  await expect(activeStep(page)).toContainText(nextStep, immediate);
  await expect(link).toBeFocused(immediate);
});

test("the first live critical date keeps keyboard focus on Add date", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  await openDetails(page);
  const addDate = page.getByRole("button", { name: "Add date" });
  await addDate.focus();
  data.date = "2027-03-31";
  notice("critical_date", dateId);
  await expect(page.getByRole("button", { name: "Lease expiration" })).toBeVisible(immediate);
  await expect(addDate).toBeFocused(immediate);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Add critical date" })).toBeVisible();
});

test("a Deals reconnect resumes the cursor and rereads the board and open deal on reset", async (t) => {
  const { page, data, sockets } = await openDeals(t, `&deal=${dealId}`);
  const facts = page.locator("#workspaceFacts");
  await expect(facts).toContainText("Research");

  const first = sockets[0];
  assert.ok(first);
  await page.clock.install();
  await first.close({ code: 4000 });
  data.phase = "closing";
  await page.clock.fastForward(1500);
  await expect.poll(() => sockets.length).toBe(2);
  const socket = sockets[1];
  assert.ok(socket);
  assert.equal(new URL(socket.url()).searchParams.get("after"), "synthetic:0");
  await expect(facts).toContainText("Research");
  socket.send(JSON.stringify({ type: "reset", epoch: "restored", seq: 3 }));
  await expect(facts).toContainText("Closing", immediate);
  await expect(page.locator(`.kanban-column[data-column="closing"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
});

test("another deal's child notice updates the board without reading open detail, while a mixed burst refreshes it", async (t) => {
  const { page, data, counts, notice } = await openDeals(t, `&deal=${dealId}`);
  const facts = page.locator("#workspaceFacts");
  await expect(facts).toContainText("Research");
  await page.waitForLoadState("networkidle");
  const { detail } = counts;
  const otherDeal = "00000000-0000-4000-8000-000000000031";
  data.phase = "legal";
  notice("next_step", stepId, otherDeal);
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
  await page.waitForLoadState("networkidle");
  assert.equal(counts.detail, detail);
  await expect(facts).toContainText("Research");

  data.step = nextStep;
  notice("next_step", stepId, dealId);
  notice("next_step", stepId, otherDeal);
  await expect(activeStep(page)).toContainText(nextStep, immediate);
  await page.waitForLoadState("networkidle");
  assert.equal(counts.detail, detail + 1);

  data.phase = "closing";
  notice("deal", otherDeal);
  await expect(facts).toContainText("Closing", immediate);

  data.date = "2027-03-31";
  notice("critical_date", dateId, null);
  await openDetails(page);
  await expect(page.getByRole("button", { name: "Lease expiration" })).toBeVisible(immediate);
});

test("Deals tears down live reads on a non-persisted page exit", async (t) => {
  const { page, data, counts, sockets, closed, heartbeat, notice } = await openDeals(t);
  const research = page.locator('.kanban-column[data-column="research"]');
  const facts = page.locator("#workspaceFacts");
  await expect(research.getByRole("button", { name, exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(counts.board, 1);
  await research.getByRole("button", { name, exact: true }).click();
  await expect(facts).toContainText("Research");
  await page.clock.install();
  data.phase = "legal";
  notice("deal", dealId);
  await expect(facts).toContainText("Legal", immediate);
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
  const { board, detail } = counts;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect.poll(() => closed.size).toBe(1);

  // Wake the shared channel in the old document to check that Deals itself unsubscribed.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
  await expect.poll(() => sockets.length).toBe(2);
  const socket = sockets[1];
  assert.ok(socket);
  data.phase = "closing";
  socket.send(JSON.stringify({ type: "reset", epoch: "restored", seq: 3 }));
  await page.evaluate(() => undefined);
  await page.clock.fastForward(30_000);
  await heartbeat;
  assert.equal(counts.board, board);
  assert.equal(counts.detail, detail);
});

test("Deals List refreshes each topic and coalesces notices during a board read", async (t) => {
  const { page, data, counts, holdBoard, notice } = await openDeals(t, "&view=list");
  const row = page.locator(`.deal-row[data-id="${dealId}"]`);
  await expect(row).toContainText(initialStep);
  const list = page.locator("#kanban");
  await scrollBoard(list);
  data.phase = "legal";
  notice("deal", dealId);
  await expect(page.locator('.deal-list-phase[data-column="legal"]').locator(row)).toBeVisible(immediate);
  assert.equal(await list.evaluate((main) => main.scrollTop), boardPosition);

  const started = counts.board;
  const release = holdBoard();
  data.step = nextStep;
  notice("next_step", stepId);
  try {
    await expect.poll(() => counts.board, immediate).toBe(started + 1);
    data.attention = "A critical date is near.";
    notice("critical_date", dateId);
    notice("critical_date", dateId);
    await page.evaluate(() => undefined);
  } finally {
    release();
  }
  await expect(row).toContainText(nextStep, immediate);
  await expect(row).toContainText("Needs attention", immediate);
  assert.equal(counts.board, started + 2);
  assert.equal(counts.concurrentBoard, 1);
});

test("an open deal refreshes phase, new steps and dates while keeping the selected tab and unsent input", async (t) => {
  const { page, data, counts, notice } = await openDeals(t);
  const research = page.locator('.kanban-column[data-column="research"]');
  await expect(research.getByRole("button", { name, exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(counts.board, 1);
  await research.getByRole("button", { name, exact: true }).click();
  const notes = page.locator("#overviewNoteForm textarea");
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  await notes.fill(draft);
  await page.getByRole("dialog", { name: "Log update" }).getByRole("button", { name: "Close", exact: true }).click();
  const activity = page.getByRole("button", { name: "All activity" });
  await activity.click();
  const started = counts.detail;
  data.phase = "legal";
  notice("deal", "another-deal", "another-deal");
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
  await expect(page.locator("#workspaceFacts")).toContainText("Research");
  notice("deal", dealId);
  await expect(page.locator("#workspaceFacts")).toContainText("Legal", immediate);
  const drawer = page.getByRole("dialog", { name: "Activity" });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(notes).toHaveValue(draft);
  data.step = nextStep;
  data.attention = "A next step is late.";
  notice("next_step", stepId);
  await expect(activeStep(page)).toContainText(nextStep, immediate);
  // The engine's attention shows on the board card, not as a banner on the deal page.
  await expect(page.locator(".dcc")).not.toContainText("A next step is late.");
  await openDetails(page);
  await page.getByRole("button", { name: "Add date" }).click();
  const dialog = page.getByRole("dialog", { name: "Add critical date" });
  const source = dialog.getByLabel("Where did this date come from?");
  await source.fill(draft);
  data.date = "2027-03-31";
  notice("critical_date", dateId);
  await expect(page.getByRole("button", { name: "Lease expiration" })).toBeVisible(immediate);
  await expect(dialog).toBeVisible();
  await expect(source).toHaveValue(draft);
  await expect(source).toBeFocused();
  assert.equal(counts.detail, started + 3);
});

test("a live phase move keeps the open deal's path scroll position on a phone", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`, { viewport: { width: 390, height: 844 } });
  await openDetails(page);
  const path = page.locator(".deal-path");
  const current = path.locator("[aria-current=step]");
  await expect(current).toContainText("Research");
  data.phase = "legal";
  notice("deal", dealId);
  await expect(current).toContainText("Legal", immediate);
  const position = await path.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
    return node.scrollLeft;
  });
  assert.ok(position > 0);
  data.phase = "due_diligence";
  notice("deal", dealId);
  await expect(current).toContainText("Due Diligence", immediate);
  assert.equal(await path.evaluate((node) => node.scrollLeft), position);
});

test("opening and refreshing Deals reads the board once and prospects once while keeping live and manual refresh", async (t) => {
  const deals = await openDeals(t);
  const card = deals.page.locator(`.kanban-card[data-id="${dealId}"] .card-open`);
  await expect(card).toBeVisible();
  await deals.page.waitForLoadState("networkidle");
  assert.equal(deals.counts.board, 1, "cold load reads the board once");
  assert.equal(deals.counts.prospects, 1, "cold load reads prospects once");
  await expect
    .poll(() =>
      deals.page.evaluate(
        () => Object.keys(localStorage).filter((key) => key.startsWith("doctorcre:deals-board:v1:")).length,
      ),
    )
    .toBe(1);

  const beforeWarm = { ...deals.counts };
  deals.data.phase = "legal";
  const releaseWarmBoard = await deals.revisit("", { holdBoard: true });
  try {
    await expect(card).toBeVisible();
    // Match production timing: the snapshot mounts Prospects and fetches before the slower board read returns.
    await expect.poll(() => deals.counts.prospects).toBe(beforeWarm.prospects + 1);
  } finally {
    releaseWarmBoard?.();
  }
  await expect(deals.page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toBeVisible();
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    deals.counts.board - beforeWarm.board,
    1,
    "warm refresh reads the board once even when hello arrives in flight",
  );
  assert.equal(deals.counts.prospects - beforeWarm.prospects, 1, "warm refresh reads prospects once");

  const beforeManual = { ...deals.counts };
  await deals.page.locator("#retryRead").click();
  await expect.poll(() => deals.counts.board).toBe(beforeManual.board + 1);
  await expect.poll(() => deals.counts.prospects).toBe(beforeManual.prospects + 1);
});

test("opening and refreshing a Deal page reads the deal once and the board once even when detail lands first", async (t) => {
  const deals = await openDeals(t, `&deal=${dealId}`, { holdInitialBoard: true });
  const facts = deals.page.locator("#workspaceFacts");
  await expect(facts).toContainText("Research");
  deals.releaseInitialBoard?.();
  await deals.page.waitForLoadState("networkidle");
  assert.equal(deals.counts.detail, 1, "cold deal load reads get-deal-room once when detail lands before board");
  assert.equal(deals.counts.board, 1, "cold deal load reads deal-room-board once");

  deals.data.phase = "legal";
  const beforeWarm = { ...deals.counts };
  const releaseWarmBoard = await deals.revisit(`&deal=${dealId}`, { holdBoard: true });
  try {
    await expect(facts).toContainText("Legal");
  } finally {
    releaseWarmBoard?.();
  }
  await expect(deals.page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toBeAttached();
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    deals.counts.detail - beforeWarm.detail,
    1,
    "warm deal refresh reads get-deal-room once despite stale board snapshot",
  );
  assert.equal(deals.counts.board - beforeWarm.board, 1, "warm deal refresh reads deal-room-board once");

  deals.data.phase = "closing";
  deals.notice("deal", dealId);
  await expect(facts).toContainText("Closing", immediate);
  assert.equal(deals.counts.detail - beforeWarm.detail, 2, "live deal notice still refreshes the open deal");
});

test("reloading Deals or National Accounts in change-feed mode does not queue a second board read from initial poll", async (t) => {
  const accountId = "00000000-0000-4000-8000-000000000099";
  let boardReads = 0;
  let changeReads = 0;
  let feedEvents: object[] = [];
  let cursor = "c0";
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "off" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/deals*", async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(' data-deals-from-engine=""', "");
    return route.fulfill({ response, body: html });
  });
  await page.route("**/pipeline/changes*", (route) => {
    changeReads++;
    const events = feedEvents;
    feedEvents = [];
    return route.fulfill({ json: { events, presence: [], capture_sessions: [], cursor } });
  });
  await page.route("**/mcp", async (route) => {
    const { name: verb } = route.request().postDataJSON().params;
    let payload: object = { ok: true };
    if (verb === "deal-room-board") {
      boardReads++;
      payload = {
        actor: "joe",
        deals: [
          {
            id: dealId,
            name,
            phase: "Research",
            owner: "joe",
            operating_state: "active",
            account_client_id: null,
          },
        ],
        accounts: [
          {
            account_client_id: accountId,
            account_name: "Example Brand",
            account_owner: "joe",
            base_version: 1,
            open_deals: 0,
            overdue_deals: 0,
            parked_deals: 0,
          },
        ],
      };
    }
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });

  await page.goto(`${server.origin}/deals?mode=live`);
  await expect(page.locator(`.kanban-card[data-id="${dealId}"] .card-open`)).toBeVisible();
  await expect.poll(() => changeReads).toBe(1);
  assert.equal(boardReads, 1);

  feedEvents = [
    {
      id: "ev-1",
      recorded_at: "2026-12-01T12:00:00Z",
      actor: "dell",
      verb: "patch-deal-field",
      subject_type: "deal",
      subject_id: dealId,
      field: "phase",
      old_value: "Research",
      new_value: "Legal",
    },
  ];
  cursor = "c1";
  await page.locator("#retryRead").click();
  await expect.poll(() => changeReads).toBe(2);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(boardReads, 2, "reloading Deals reads the board once even when the initial poll drains a deal event");

  boardReads = 0;
  changeReads = 0;
  cursor = "c2";
  await page.goto(`${server.origin}/deals?view=national&account=${accountId}&mode=live`);
  await expect(page.locator("#ownerButton")).toBeVisible();
  await expect.poll(() => changeReads).toBe(1);
  assert.equal(boardReads, 1);

  feedEvents = [
    {
      id: "ev-2",
      recorded_at: "2026-12-01T12:05:00Z",
      actor: "dell",
      verb: "patch-deal-field",
      subject_type: "deal",
      subject_id: dealId,
      field: "phase",
      old_value: "Legal",
      new_value: "Closing",
    },
  ];
  cursor = "c3";
  await page.locator("#ownerButton").click();
  await page.locator('#dialogBody select[name="owner"]').selectOption("dell");
  await page.locator("#dialogForm button[type=submit]").click();
  await expect(page.getByText("Example Brand owner updated")).toBeVisible();
  await expect.poll(() => changeReads).toBe(2);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Saving the owner reads the national_account board once to check base_version and loadHome reads all once.
  assert.equal(boardReads, 3, "reloading National Accounts reads the board once without a follow-up change-feed read");
});
