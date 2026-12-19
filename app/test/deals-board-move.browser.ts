import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { DealChangeReceipt, NextDealBoard } from "../../shared/deals.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import worker from "../src/worker.ts";
import { chromium, settles } from "./browser-harness.ts";

type BoardCard = Pick<
  NextDealBoard["deals"][number],
  "id" | "name" | "owner" | "phase" | "operating_state" | "seen" | "open_actions"
>;

const dealId = "00000000-0000-4000-8000-00000000d170";
async function openBoard(
  t: TestContext,
  extraDeals: BoardCard[] = [],
  { keepVersionConstant = false }: { keepVersionConstant?: boolean } = {},
) {
  const writes: unknown[] = [];
  let actor = "joe";
  let phase = "negotiation";
  let holdWrite: { committed: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | null = null;
  let holdBoard: PromiseWithResolvers<void> | null = null;
  const dealVersion = () => (keepVersionConstant ? 7 : 7 + writes.length);
  const deal = (): BoardCard => ({
    id: dealId,
    name: "Example Aspen Dental Relocation",
    owner: "dell",
    phase,
    operating_state: "active",
    seen: dealVersion(),
    open_actions: [],
  });
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json({ actor: { slug: actor }, csrf_token: "synthetic-csrf" });
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/changes`) {
          const { idempotency_key: _key, ...body } = await request.json();
          writes.push(body);
          if (typeof body.phase?.to === "string") phase = body.phase.to;
          const reply = { deal_id: dealId, change_id: dealVersion() } satisfies DealChangeReceipt;
          if (holdWrite) {
            const pending = holdWrite;
            holdWrite = null;
            pending.committed.resolve();
            await pending.release.promise;
          }
          return Response.json(reply);
        }
        if (path.endsWith("/workflow-playbook")) return Response.json({ gates: [], deal: { advisories: [] } });
        if (path === "/api/engine/deals") {
          if (holdBoard) await holdBoard.promise;
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor,
            deals: [deal(), ...extraDeals],
            closed_deals: [],
            lost_deals: [],
            accounts: [],
            open_session: null,
          } satisfies Omit<NextDealBoard, "deals"> & { deals: BoardCard[] });
        }
        if (path.endsWith("/prospects")) return Response.json({ count: 0, prospects: [] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(async () => {
    holdWrite?.release.resolve();
    holdBoard?.resolve();
    await server.close();
  });
  const browser = await chromium.launch();
  const { page, close } = await browser.newRoutedPage({ viewport: { width: 1440, height: 900 } });
  t.after(close);
  t.after(() => browser.close());
  // The fixture's initial live hello would repaint the lanes during a drag or layout read.
  // The URL pattern takes precedence over the harness's context route.
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, () => {});
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  const boardUrl = `${server.origin}/deals?mode=live`;
  const card = page.locator(`.kanban-card[data-id="${dealId}"]`);
  const waitForBoard = async () => {
    await page.locator("#boardAsOf[datetime]").waitFor({ state: "attached" });
    // Prospects mount asynchronously after the first board read and repaint the lanes.
    await page.locator("#prospectRecords:not([hidden])").waitFor({ state: "attached" });
    await card.waitFor();
  };
  await page.goto(boardUrl);
  await waitForBoard();
  const question = page.getByRole("dialog", { name: "Move this deal to Legal?" });
  return {
    page,
    card,
    question,
    writes,
    setServerPhase(nextPhase: string) {
      phase = nextPhase;
    },
    holdNextWrite() {
      const committed = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      holdWrite = { committed, release };
      return { committed: committed.promise, release: () => release.resolve() };
    },
    holdBoardReads() {
      const gate = Promise.withResolvers<void>();
      holdBoard = gate;
      return () => {
        if (holdBoard === gate) holdBoard = null;
        gate.resolve();
      };
    },
    async refreshBoard() {
      await page.evaluate(async () => {
        const app = "/js/ui-pipeline.generated.js";
        const { state } = await import(app);
        await state.boardSync.refreshBoard({ reason: "test-refresh" });
      });
    },
    async reloadBoard() {
      await page.reload();
      await waitForBoard();
    },
    async signInAs(partner: "joe" | "dell") {
      await page.evaluate(async () => {
        const sessionPath = "/js/ui-private-session.generated.js";
        const { privateSession } = await import(sessionPath);
        privateSession().revoke("signed-out");
      });
      await page.waitForURL("**/public-shell/session-ended.html");
      actor = partner;
      await page.goto(boardUrl);
      await waitForBoard();
    },
  };
}

test("dragging a card asks one short question and moves only on Move to the phase", async (t) => {
  const { page, card, question, writes } = await openBoard(t);
  const legal = page.locator('.kanban-column[data-column="legal"]');
  await card.dragTo(legal);
  await question.waitFor();
  assert.equal(await question.getByText("Example Aspen Dental Relocation").isVisible(), true, "it names the deal");
  assert.deepEqual(
    await question
      .locator("input:visible, textarea:visible, select:visible")
      .evaluateAll((fields) => fields.map((field) => field.getAttribute("aria-label"))),
    ["What changed (optional)"],
    "the only question is an optional note",
  );
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(writes, [], "Cancel saves nothing");
  assert.equal(await page.locator('.kanban-column[data-column="negotiation"]').locator(card).count(), 1);

  await card.dragTo(legal);
  await question.getByLabel("What changed (optional)").fill("Example terms agreed");
  await question.getByRole("button", { name: "Move to Legal" }).click();
  await question.waitFor({ state: "hidden" });
  assert.deepEqual(writes, [
    { seen_change_id: 7, phase: { from: "negotiation", to: "legal", reason: "Example terms agreed" } },
  ]);
});

test("a forward board move can be confirmed while advisories are loading", async (t) => {
  const { page, card, question, writes } = await openBoard(t);
  const release = Promise.withResolvers<void>();
  await page.route(
    `**/api/engine/deals/${dealId}/workflow-playbook`,
    async (route) => {
      await release.promise;
      await route.fulfill({ json: { gates: [], deal: { advisories: [] } } });
    },
    { times: 1 },
  );
  try {
    await card.dragTo(page.locator('.kanban-column[data-column="legal"]'));
    await question.getByText("Checking playbook advisories…", { exact: true }).waitFor();
    await question.getByRole("button", { name: "Move to Legal" }).click();
    await question.waitFor({ state: "hidden" });
    assert.deepEqual(writes, [{ seen_change_id: 7, phase: { from: "negotiation", to: "legal" } }]);
  } finally {
    release.resolve();
  }
});

test("a forward board move shows missing evidence and can still be confirmed", async (t) => {
  const { page, card, question, writes } = await openBoard(t);
  await page.route(
    `**/api/engine/deals/${dealId}/workflow-playbook`,
    (route) =>
      route.fulfill({
        json: {
          gates: [{ key: "example_walk", kind: "lease", label: "Example site review" }],
          deal: {
            kind: "lease",
            advisories: [
              { gate_key: "example_walk", target_phase: "legal", missing: [{ label: "Site walk recorded" }] },
            ],
          },
        },
      }),
    { times: 1 },
  );
  await card.dragTo(page.locator('.kanban-column[data-column="legal"]'));
  await question.getByText(/Site walk recorded/).waitFor();
  assert.deepEqual(writes, []);
  await question.getByRole("button", { name: "Move to Legal" }).click();
  await question.waitFor({ state: "hidden" });
  assert.deepEqual(writes, [{ seen_change_id: 7, phase: { from: "negotiation", to: "legal" } }]);
});

test("the keyboard move asks the same question", async (t) => {
  const { page, card, question, writes } = await openBoard(t);
  await card.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await question.waitFor();
  await page.keyboard.press("Enter");
  await question.waitFor({ state: "hidden" });
  assert.deepEqual(writes, [{ seen_change_id: 7, phase: { from: "negotiation", to: "legal" } }]);
});

test("a folded Board phase stays folded for this partner and still accepts a confirmed drop", async (t) => {
  const { page, card, question, writes, reloadBoard, signInAs } = await openBoard(t);
  const legal = page.locator('.kanban-column[data-column="legal"]');
  const collapse = legal.getByRole("button", { name: "Collapse Legal" });
  const expand = legal.getByRole("button", { name: "Expand Legal" });

  await collapse.click();
  await page.locator('#dealView [data-view="list"]').click();
  const listLegal = page.locator('.deal-list-phase[data-column="legal"]').getByRole("button");
  assert.equal(await listLegal.getAttribute("aria-expanded"), "true", "the Board fold leaves List expanded");
  await page.locator('#dealView [data-view="board"]').click();

  await reloadBoard();
  await expand.waitFor();
  await signInAs("dell");
  await collapse.waitFor();
  await signInAs("joe");
  await expand.waitFor();

  await card.dragTo(legal);
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(writes, []);
  assert.equal(await page.locator('.kanban-column[data-column="negotiation"]').locator(card).count(), 1);

  await card.dragTo(legal);
  await question.getByRole("button", { name: "Move to Legal" }).click();
  await expand.getByText("1", { exact: true }).waitFor();
  assert.match(((await legal.textContent()) ?? "").trim(), /^Legal\s*1$/);
  assert.deepEqual(writes, [{ seen_change_id: 7, phase: { from: "negotiation", to: "legal" } }]);

  await expand.click();
  await legal.locator(card).waitFor();
  await reloadBoard();
  await collapse.waitFor();
  await legal.locator(card).waitFor();
});

test("dropping a card in the lower empty area of an empty or partially filled column moves the deal", async (t) => {
  const { page, card, question, writes } = await openBoard(t, [
    {
      id: "00000000-0000-4000-8000-00000000d171",
      name: "Example Riverbend Dental Lease",
      owner: "joe",
      phase: "due_diligence",
      operating_state: "active",
      seen: 3,
      open_actions: [],
    },
  ]);
  const board = page.locator("#kanban");
  const legal = page.locator('.kanban-column[data-column="legal"]');
  const dueDiligence = page.locator('.kanban-column[data-column="due_diligence"]');
  const lowerDrop = async (phase: "legal" | "due_diligence") => {
    const drop = await board.evaluate((element, phase) => {
      const header = element.querySelector(`.kanban-column[data-column="${phase}"] h3`)?.getBoundingClientRect();
      if (!header?.width) return null;
      const { x, y, height } = element.getBoundingClientRect();
      return { position: { x: header.x + header.width / 2 - x, y: header.bottom + 340 - y }, height };
    }, phase);
    assert.ok(drop, `the ${phase} heading has a layout box`);
    assert.ok(drop.position.y < drop.height - 60, "target point sits in the lower half of the board above Parked");
    return drop.position;
  };
  await card.dragTo(board, { targetPosition: await lowerDrop("legal") });
  await question.waitFor({ timeout: 5000 });
  await question.getByRole("button", { name: "Move to Legal" }).click();
  await question.waitFor({ state: "hidden" });
  await legal.locator(card).waitFor();
  assert.deepEqual(writes, [{ seen_change_id: 7, phase: { from: "negotiation", to: "legal" } }]);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator('.kanban-column[data-column="negotiation"]').locator(card).waitFor();
  assert.deepEqual(writes, [
    { seen_change_id: 7, phase: { from: "negotiation", to: "legal" } },
    { seen_change_id: 8, phase: { from: "legal", to: "negotiation" } },
  ]);
  await settles(async () => {
    const idle = await page.evaluate(async () => {
      const app = "/js/ui-pipeline.generated.js";
      const { state } = await import(app);
      const sync = state.boardSync.status();
      return !sync.board_read_in_flight && !sync.refresh_pending;
    });
    assert.ok(idle, "board reads after the move and Undo have finished");
  });

  await card.dragTo(board, { targetPosition: await lowerDrop("due_diligence") });
  const ddQuestion = page.getByRole("dialog", { name: "Move this deal to Due Diligence?" });
  await ddQuestion.waitFor({ timeout: 5000 });
  await ddQuestion.getByRole("button", { name: "Move to Due Diligence" }).click();
  await ddQuestion.waitFor({ state: "hidden" });
  await dueDiligence.locator(card).waitFor();
  assert.deepEqual(writes.at(-1), { seen_change_id: 9, phase: { from: "negotiation", to: "due_diligence" } });
});

test("drop highlight stays steady across children inside a column and clears on leave", async (t) => {
  const { page } = await openBoard(t);
  const transitions = await page.evaluate(() => {
    const legal = document.querySelector<HTMLElement>('.kanban-column[data-column="legal"]');
    const closing = document.querySelector<HTMLElement>('.kanban-column[data-column="closing"]');
    const heading = legal?.querySelector<HTMLElement>("h3");
    const action = heading?.querySelector<HTMLElement>("button");
    const board = document.getElementById("kanban");
    if (!legal || !closing || !heading || !action || !board) throw Error("missing board elements");
    const transfer = new DataTransfer();
    heading.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const onHeading = legal.dataset.drop ?? null;
    heading.dispatchEvent(
      new DragEvent("dragleave", { bubbles: true, cancelable: true, relatedTarget: action, dataTransfer: transfer }),
    );
    const afterChildMove = legal.dataset.drop ?? null;
    action.dispatchEvent(
      new DragEvent("dragleave", { bubbles: true, cancelable: true, relatedTarget: legal, dataTransfer: transfer }),
    );
    const afterBodyMove = legal.dataset.drop ?? null;
    closing.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const afterSwitch = { legal: legal.dataset.drop ?? null, closing: closing.dataset.drop ?? null };
    closing.dispatchEvent(
      new DragEvent("dragleave", { bubbles: true, cancelable: true, relatedTarget: board, dataTransfer: transfer }),
    );
    const afterExit = closing.dataset.drop ?? null;
    legal.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    board.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    const afterDragEnd = legal.dataset.drop ?? null;
    return { onHeading, afterChildMove, afterBodyMove, afterSwitch, afterExit, afterDragEnd };
  });
  assert.deepEqual(transitions, {
    onHeading: "true",
    afterChildMove: "true",
    afterBodyMove: "true",
    afterSwitch: { legal: null, closing: "true" },
    afterExit: null,
    afterDragEnd: null,
  });
});

test("a delayed older phase-save reply leaves a newer visible board phase in place without stale Undo", async (t) => {
  const { page, card, question, setServerPhase, holdNextWrite, holdBoardReads, refreshBoard } = await openBoard(t, [], {
    keepVersionConstant: true,
  });
  const legal = page.locator('.kanban-column[data-column="legal"]');
  const closing = page.locator('.kanban-column[data-column="closing"]');

  await card.dragTo(legal);
  await question.waitFor();
  const held = holdNextWrite();
  await question.getByRole("button", { name: "Move to Legal" }).click();
  await held.committed;

  setServerPhase("closing");
  await refreshBoard();
  await closing.locator(card).waitFor();

  const releaseBoard = holdBoardReads();
  t.after(releaseBoard);
  held.release();
  await question.waitFor({ state: "hidden" });

  assert.equal(await closing.locator(card).count(), 1, "Closing remains visible after the older Legal reply arrives");
  assert.equal(await legal.locator(card).count(), 0, "the older Legal reply does not rewind the card back to Legal");
  const toast = page.locator(".toast").first();
  await toast.waitFor();
  assert.match((await toast.textContent()) ?? "", /was recorded.*newer change/);
  assert.equal(
    await toast.getByRole("button", { name: "Undo", exact: true }).count(),
    0,
    "the superseded reply offers no stale Undo button",
  );
});

for (const duringFlightPhase of ["negotiation", "legal"] as const) {
  test(`a board refresh showing ${duringFlightPhase} during flight still confirms the Legal move and offers Undo`, async (t) => {
    const { page, card, question, writes, setServerPhase, holdNextWrite, refreshBoard } = await openBoard(t, [], {
      keepVersionConstant: true,
    });
    const legal = page.locator('.kanban-column[data-column="legal"]');
    const negotiation = page.locator('.kanban-column[data-column="negotiation"]');

    await card.dragTo(legal);
    await question.waitFor();
    const held = holdNextWrite();
    await question.getByRole("button", { name: "Move to Legal" }).click();
    await held.committed;

    setServerPhase(duringFlightPhase);
    await refreshBoard();
    setServerPhase("legal");

    held.release();
    await question.waitFor({ state: "hidden" });
    await legal.locator(card).waitFor();

    const undo = page.locator(".toast").getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    await undo.click();
    await negotiation.locator(card).waitFor();
    assert.deepEqual(writes, [
      { seen_change_id: 7, phase: { from: "negotiation", to: "legal" } },
      { seen_change_id: 7, phase: { from: "legal", to: "negotiation" } },
    ]);
  });
}
