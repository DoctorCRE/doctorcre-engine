import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium, waitForAsync } from "./browser-harness.ts";
import { required } from "./test-values.ts";

type DealDetail = { deal: Record<string, unknown> | null; [field: string]: unknown };
type PipelineModule = {
  state: {
    deals: Map<string, Record<string, unknown>>;
    panelDetail: { deal: { id?: unknown } } | null;
    fieldBase: Map<string, unknown>;
    filter: unknown;
    attention: unknown;
    boardSync: {
      refreshBoard(options: { reason: string }): Promise<unknown>;
      requestRefresh(reason?: string): unknown;
    };
    client: {
      getDeal(id: string): Promise<DealDetail>;
      setNextStep(request: Record<string, unknown>): Promise<unknown>;
      addDealNote(request: Record<string, unknown>): Promise<unknown>;
      patchDealField(request: Record<string, unknown>): Promise<unknown>;
      resolveConflict(request: Record<string, unknown>): Promise<unknown>;
    };
  };
};
declare const window: Window & {
  beforeLiveDetail: unknown;
  nextRefreshes: unknown[];
  finishNext: (outcome?: unknown) => void;
  nextSends: number;
  calls: unknown[];
  releasePark: (value?: unknown) => void;
  releaseOwner: () => void;
  resolutions: unknown[];
  originalRead: (id: string) => Promise<DealDetail>;
  failOld: () => void;
};

const root = new URL("../", import.meta.url);
const phases = ["On Deck", "Research", "Site selection", "Negotiation", "Legal", "Diligence", "Closing", "Closed"];
async function open(
  t: TestContext,
  {
    width = 1440,
    reducedMotion = "no-preference",
    many = false,
    query = "",
  }: { width?: number; reducedMotion?: "reduce" | "no-preference"; many?: boolean; query?: string } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 960 }, reducedMotion });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const seed = JSON.parse(await readFile(new URL("data/board-seed.json", root), "utf8"));
  seed.deals.forEach((d: Record<string, unknown>, i: number) => {
    Object.assign(d, {
      phase: phases[i % 8],
      next_step: "Confirm the next appointment",
      last_touch: "2026-10-01",
      last_review_at: "2026-10-01T16:00:00Z",
      next_date: null,
      attention: null,
    });
  });
  seed.deals.find((d: { id: string }) => d.id === "d14").phase = "Negotiation";
  Object.assign(
    seed.deals.find((d: { id: string }) => d.id === "d14"),
    { owner: "joe", attention: { reason: "A next step is late.", since: "2026-10-01" }, next_date: "2026-09-30" },
  );
  Object.assign(
    seed.deals.find((d: { id: string }) => d.id === "d20"),
    { owner: "dell", needs_attention: true },
  );
  seed.deals.find((d: { id: string }) => d.id === "d20").phase = "Closed";
  seed.deals.find((d: { id: string }) => d.id === "d23").invoiced_on = "2026-10-01";
  seed.seed_events = [
    {
      id: "auto-loi",
      actor: "claude",
      verb: "patch-deal-field",
      subject_type: "deal",
      subject_id: "d14",
      field: "phase",
      old_value: "Research",
      new_value: "Negotiation",
      automatic: true,
      change_reason: "LOI sent",
      evidence_date: "2026-10-03",
      recorded_at: "2026-10-03T12:00:00Z",
    },
    {
      id: "auto-invoice",
      actor: "claude",
      verb: "patch-deal-field",
      subject_type: "deal",
      subject_id: "d20",
      field: "phase",
      old_value: "Closing",
      new_value: "Closed",
      automatic: true,
      change_reason: "invoice",
      evidence_date: "2026-10-03",
      recorded_at: "2026-10-03T12:00:00Z",
    },
  ];
  seed.threads.d14 = [
    {
      id: "demo-note",
      kind: "note",
      actor: "joe",
      at: "2026-10-01",
      text: `LOI submitted. ${"Full original demo entry. ".repeat(30)}`,
    },
  ];
  if (many)
    for (let i = 20; i < 72; i++)
      seed.deals.push({
        ...seed.deals[9],
        id: `demo-${i}`,
        name: `Demo Assignment ${i}`,
        phase: "Research",
        outcome: null,
      });
  await page.clock.install({ time: new Date("2026-10-04T17:00:00Z") });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/data/board-seed.json")
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(seed) });
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ actor: { slug: "joe" }, csrf_token: "synthetic-only" }),
      });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release")
      return route.fulfill({ contentType: "application/json", body: "{}" });
    const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(`http://localhost/deals${query}`);
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.deals.size > 0;
  });
  return { page, errors };
}
async function detail(page: Page) {
  await page.locator('.kanban-column [data-id="d14"] .card-open').click();
  await page.waitForSelector("#detailUpdateForm");
}
async function readPanel(page: Page) {
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.waitForTimeout(30);
}

// Exercise refusal through the live HTTP adapter, with synthetic authorized data.
async function liveDetailRead(page: Page) {
  const wire = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const detail = await state.client.getDeal("d14");
    return {
      ...detail.deal,
      client_id: "demo-account-001",
      deal_id: "d14",
      thread: detail.thread,
      critical_dates: [],
      events: [],
    };
  });
  const reads: { status: number; delayed: ((value: unknown) => void) | null; delayNext: boolean } = {
    status: 200,
    delayed: null,
    delayNext: false,
  };
  await page.route("**/mcp", async (route) => {
    const request = route.request().postDataJSON();
    assert.equal(request.params.name, "get-deal-room");
    const status = reads.status;
    if (reads.delayNext) {
      reads.delayNext = false;
      await new Promise((resolve) => {
        reads.delayed = resolve;
      });
    }
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: JSON.stringify(wire) }] },
      }),
    });
  });
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const { createLiveClient }: { createLiveClient(): { getDeal(id: string): Promise<DealDetail> } } = await import(
      String("/js/ui-live-client.generated.js")
    );
    window.beforeLiveDetail = state.panelDetail;
    state.client.getDeal = createLiveClient().getDeal;
  });
  await readPanel(page);
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.panelDetail !== window.beforeLiveDetail && state.panelDetail?.deal.id === "d14";
  });
  return reads;
}

for (const status of [401, 403])
  test(`PR129 R1 loaded detail clears protected state on HTTP ${status}`, async (t) => {
    const { page, errors } = await open(t);
    await detail(page);
    const reads = await liveDetailRead(page);
    await page.locator("#dealUpdate").fill("Private unsaved draft");
    reads.status = status;
    await page.clock.fastForward(60_000);
    await page.waitForFunction(() => !document.querySelector("#panelBody .deal-opening-snapshot"));
    assert.equal(
      await page.evaluate(async () => {
        const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
        return state.panelDetail;
      }),
      null,
    );
    assert.equal(await page.locator("#panelTitle").textContent(), "Deal");
    assert.match(required(await page.locator("#panelBody").textContent()), /Unavailable/);
    assert.equal(await page.locator("#panelBody input, #panelBody textarea, #panelBody select").count(), 0);
    reads.status = 200;
    await page.locator("[data-refresh-detail]").click();
    await page.waitForSelector("#detailUpdateForm");
    assert.equal(await page.locator("#dealUpdate").inputValue(), "");
    assert.deepEqual(errors, []);
  });

for (const status of [401, 403])
  for (const outcome of ["ok", "refused"])
    test(`PR129 R2 pending next-step ${outcome} settles after HTTP ${status} clearing`, async (t) => {
      const { page, errors } = await open(t);
      await detail(page);
      const reads = await liveDetailRead(page);
      await page.evaluate(async () => {
        const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
        window.nextRefreshes = [];
        state.boardSync.requestRefresh = (reason) => window.nextRefreshes.push(reason);
        state.client.addDealNote = () =>
          new Promise(
            (resolve, reject) =>
              (window.finishNext = (outcome) => {
                if (outcome === "ok") resolve({ ok: true });
                else reject(Object.assign(Error("Synthetic refusal"), { payload: { error: "synthetic_refusal" } }));
              }),
          );
      });
      // The one-minute poll must land while the write is pending, before the
      // write's 30-second outcome deadline: spend most of the minute first.
      await page.clock.fastForward(40_000);
      await page.locator("#dealUpdate").fill("Pending synthetic next step");
      await page.locator("#detailUpdateForm button[type=submit]").click();
      await page.waitForFunction(() => typeof window.finishNext === "function");
      reads.status = status;
      await page.clock.fastForward(21_000);
      await page.waitForFunction(() => !document.querySelector("#detailUpdateForm"));
      // A completion must not implicitly reopen a detail, even if later reads succeed.
      reads.status = 200;
      await page.evaluate((outcome) => window.finishNext(outcome), outcome);
      await page.waitForFunction((outcome) => {
        const node = document.querySelector(outcome === "ok" ? ".toast" : "#receiptDock");
        return node?.textContent?.includes("Deal update") && !node.textContent.includes("Sending");
      }, outcome);
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.evaluate(() => window.nextRefreshes.filter((reason) => reason === "deal-update")), [
        "deal-update",
      ]);
      assert.equal(
        await page.evaluate(async () => {
          const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
          return state.panelDetail;
        }),
        null,
      );
      assert.equal(await page.locator("#detailUpdateForm").count(), 0);
      assert.match(required(await page.locator("#panelBody").textContent()), /Unavailable/);
      if (outcome === "ok") {
        assert.match(required(await page.locator(".toast").textContent()), /Deal update/);
        assert.equal(await page.locator("#receiptDock .receipt").count(), 0);
      } else assert.match(required(await page.locator("#receiptDock").textContent()), /synthetic refusal/);
    });

test("PR129 R1 refused next-step revalidation clears detail without sending the draft", async (t) => {
  const { page, errors } = await open(t);
  await detail(page);
  const reads = await liveDetailRead(page);
  await page.locator("#dealUpdate").fill("Private unsaved draft");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    window.nextSends = 0;
    state.client.addDealNote = async () => {
      window.nextSends++;
      throw Object.assign(Error("Forbidden"), { status: 403 });
    };
  });
  reads.status = 403;
  await page.locator("#detailUpdateForm button[type=submit]").click();
  await page.waitForFunction(() => !document.querySelector("#panelBody .deal-opening-snapshot"));
  assert.equal(await page.evaluate(() => window.nextSends), 1);
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      return state.panelDetail;
    }),
    null,
  );
  assert.match(required(await page.locator("#panelBody").textContent()), /Unavailable/);
  assert.deepEqual(errors, []);
});

test("PR129 transient detail failure keeps the authorized next-step draft", async (t) => {
  const { page, errors } = await open(t);
  await detail(page);
  await page.locator("#dealUpdate").fill("Draft retained through outage");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.getDeal = async () => ({ deal: null });
  });
  await readPanel(page);
  assert.match(required(await page.locator("#detailReadStatus").textContent()), /Updates temporarily unavailable/);
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Draft retained through outage");
  assert.deepEqual(errors, []);
});

test("append-only updates preserve a partner next step and start empty after refresh", async (t) => {
  const { page } = await open(t);
  await detail(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const { deal } = await state.client.getDeal("d14");
    if (!deal) throw Error("Expected the deal");
    await state.client.setNextStep({
      deal: "d14",
      base_version: deal.version,
      text: "Partner step",
      next_date: "2026-11-01",
      idempotency_key: "external-1",
    });
  });
  await readPanel(page);
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
  await page.locator("#dealUpdate").fill("My status update");
  await page.locator("#detailUpdateForm button[type=submit]").click();
  await page.waitForFunction(() => {
    const updates = document.querySelector(".deal-updates");
    if (!updates) throw Error("Expected deal updates");
    return updates.textContent?.includes("My status update");
  });
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      const { deal } = await state.client.getDeal("d14");
      if (!deal) throw Error("Expected the deal");
      return deal.next_step;
    }),
    "Partner step",
  );
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
});

test("R2 unknown next step replays exact key and intent; reopened pending form remains guarded", async (t) => {
  const { page } = await open(t);
  await detail(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const send = state.client.addDealNote.bind(state.client);
    window.calls = [];
    state.client.addDealNote = async (r) => {
      window.calls.push(r);
      const result = await send(r);
      if (window.calls.length === 1) throw Error("lost reply");
      return result;
    };
  });
  await page.locator("#dealUpdate").fill("Retained step");
  await page.locator("#detailUpdateForm button[type=submit]").click();
  await page.waitForTimeout(30);
  assert.match(required(await page.locator("#detailUpdateForm button[type=submit]").textContent()), /Check outcome/);
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await detail(page);
  assert.equal(await page.locator("#dealUpdate").isDisabled(), true);
  await page.locator("#detailUpdateForm button[type=submit]").click();
  await page.waitForTimeout(30);
  assert.equal(await page.evaluate(() => window.calls.length), 2);
  assert.deepEqual(await page.evaluate(() => window.calls[0]), await page.evaluate(() => window.calls[1]));
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.addDealNote = (r) =>
      new Promise((resolve) => {
        window.calls.push(r);
        window.finishNext = () => resolve({ ok: true });
      });
  });
  await page.locator("#dealUpdate").fill("Pending step");
  await page.locator("#detailUpdateForm button[type=submit]").click();
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await detail(page);
  assert.equal(await page.locator("#detailUpdateForm button[type=submit]").isDisabled(), true);
  await page.evaluate(() => window.finishNext());
});

test("R3 superseded park reply preserves newer active state and open detail", async (t) => {
  const { page } = await open(t);
  await detail(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.patchDealField = async () => {
      await new Promise((resolve) => (window.releasePark = resolve));
      return { ok: true, event_id: "old-park", event_recorded_at: "2026-10-04T17:00:01Z" };
    };
  });
  await page.locator("button[data-open-park]").click();
  await page.locator("#detailParkForm input").fill("Old park");
  await page.locator("#detailParkForm button[type=submit]").click();
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.fieldBase.set("d14|operating_state", { id: "new-revive", recorded_at: "2026-10-04T17:00:02Z" });
    const deal = state.deals.get("d14");
    if (!deal) throw Error("Expected the deal");
    deal.operating_state = "active";
    state.boardSync.requestRefresh = () => {};
    window.releasePark();
  });
  await page.waitForTimeout(30);
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      const deal = state.deals.get("d14");
      if (!deal) throw Error("Expected the deal");
      return deal.operating_state;
    }),
    "active",
  );
  assert.equal(await page.locator("#recordPanel").evaluate((e: HTMLElement) => !e.hidden), true);
  assert.doesNotMatch(required(await page.locator(".toast").textContent()), /^Deal parked$/);
});

test("R4 accepted unassigned owner stays null despite a later selector change", async (t) => {
  const { page } = await open(t);
  await detail(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.patchDealField = () =>
      new Promise(
        (resolve) =>
          (window.releaseOwner = () =>
            resolve({ ok: true, event_id: "owner-clear", event_recorded_at: "2026-10-04T17:00:01Z" })),
      );
    state.boardSync.requestRefresh = () => {};
  });
  await page.locator("#detailOwner").selectOption("");
  await page.locator("#detailOwner").selectOption("dell");
  await page.evaluate(() => window.releaseOwner());
  await page.waitForTimeout(30);
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      const deal = state.deals.get("d14");
      if (!deal) throw Error("Expected the deal");
      return deal.owner;
    }),
    null,
  );
});

async function parkingConflict(page: Page) {
  await detail(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.patchDealField = async () => ({
      status: "conflict",
      conflict: {
        conflict_id: "synthetic-conflict",
        field: "operating_state",
        a: {
          actor: "joe",
          recorded_at: "2026-10-04T16:00:00Z",
          value: { state: "parked", reason: "other", note: "Awaiting landlord" },
        },
        b: {
          actor: "dell",
          recorded_at: "2026-10-04T17:00:00Z",
          value: { state: "active", reason: null, note: "Tour booked" },
        },
      },
    });
  });
  await page.locator("button[data-open-park]").click();
  await page.locator("#detailParkForm input").fill("Test conflict");
  await page.locator("#detailParkForm button[type=submit]").click();
  await page.waitForFunction(() => {
    const dialog = document.querySelector<HTMLDialogElement>("#conflictDialog");
    if (!dialog) throw Error("Expected the conflict dialog");
    return dialog.open;
  });
}
test("R5 operating-state conflict renders structured choices and attribution", async (t) => {
  const { page } = await open(t);
  await parkingConflict(page);
  const text = required(await page.locator("#conflictChoices").textContent());
  assert.match(text, /parked/);
  assert.match(text, /Awaiting landlord/);
  assert.match(text, /active/);
  assert.match(text, /Tour booked/);
  assert.match(text, /Joe/);
  assert.match(text, /Dell/);
  assert.doesNotMatch(text, /object Object/);
});
test("R6 resolution retains unknown request, reports refusal and never loses check outcome", async (t) => {
  const { page, errors } = await open(t);
  await parkingConflict(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    window.resolutions = [];
    state.client.resolveConflict = async (r) => {
      window.resolutions.push(r);
      if (window.resolutions.length === 1) throw Error("lost response");
      if (window.resolutions.length === 2)
        throw Object.assign(Error("refused"), {
          payload: { error: "choice_declined", hint: "Read both values again" },
        });
      return { ok: true };
    };
  });
  await page.locator('#conflictForm button[type="submit"]').click();
  await page.waitForTimeout(30);
  assert.equal(await page.locator("#conflictDialog").evaluate((e: HTMLDialogElement) => e.open), true);
  assert.match(required(await page.locator("#conflictStatus").textContent()), /confirmed/);
  assert.match(required(await page.locator('#conflictForm button[type="submit"]').textContent()), /Check outcome/);
  await page.locator('#conflictForm button[type="submit"]').click();
  await page.waitForTimeout(30);
  assert.deepEqual(await page.evaluate(() => window.resolutions[0]), await page.evaluate(() => window.resolutions[1]));
  assert.match(required(await page.locator("#conflictStatus").textContent()), /Read both values again/);
  await page.locator('#conflictForm button[type="submit"]').click();
  await page.waitForFunction(() => {
    const dialog = document.querySelector<HTMLDialogElement>("#conflictDialog");
    if (!dialog) throw Error("Expected the conflict dialog");
    return !dialog.open;
  });
  assert.deepEqual(errors, []);
});
test("R7 detail outages recover automatically and late failure cannot replace another detail", async (t) => {
  const { page } = await open(t, { many: true });
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    window.originalRead = state.client.getDeal.bind(state.client);
    state.client.getDeal = async () => {
      throw Error("offline");
    };
  });
  await page.locator('.kanban-column [data-id="d14"] .card-open').click();
  await page.waitForTimeout(30);
  assert.match(required(await page.locator("#panelBody").textContent()), /Updates temporarily unavailable/);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.getDeal = window.originalRead;
  });
  await page.clock.fastForward(61_000);
  await page.waitForSelector("#detailUpdateForm");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.getDeal = async () => ({ deal: null });
  });
  await readPanel(page);
  assert.match(required(await page.locator("#detailReadStatus").textContent()), /Updates temporarily unavailable/);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.getDeal = (id) =>
      id === "d14"
        ? new Promise((_, reject) => (window.failOld = () => reject(Error("old"))))
        : window.originalRead(id);
    dispatchEvent(new Event("online"));
  });
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator('.kanban-column [data-id="demo-20"] .card-open').click();
  await page.waitForSelector("#detailUpdateForm");
  await page.evaluate(() => window.failOld());
  await page.waitForTimeout(30);
  assert.doesNotMatch(required(await page.locator("#panelBody").textContent()), /Updates temporarily unavailable/);
});
for (const width of [1440, 390])
  test(`R8 list history has no persistent Undo at ${width}`, async (t) => {
    const { page } = await open(t, { width });
    // A phone shows only the grouped board, whose cards carry no history; the List view is a computer's.
    if (width > 760) await page.locator('#dealView [data-view="list"]').click();
    assert.equal(await page.locator('[data-id="d14"] [data-undo]').count(), 0);
    if (width > 760)
      assert.equal(await page.locator('[data-id="d14"] .auto-move').count(), 1, "automatic history remains visible");
  });
test("R9 original prior step and actors survive without synthetic activity echo", async (t) => {
  const { page } = await open(t);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getDeal.bind(state.client);
    state.client.getDeal = async (id) => ({
      ...(await read(id)),
      activities: [],
      thread: [{ id: "prior", kind: "archived_step", text: "Original prior step", actor: "dell", at: "2026-10-01" }],
    });
  });
  await detail(page);
  assert.match(required(await page.locator(".deal-note").textContent()), /Prior next step/);
  assert.match(required(await page.locator(".deal-note").textContent()), /Dell/);
  assert.match(required(await page.locator(".deal-note").textContent()), /Original prior step/);
});
test("R10 Home flagged personal URL reaches only flagged records for current actor", async (t) => {
  const { page } = await open(t, { query: "?workspace=team&filter=flagged&owner=me" });
  const observed = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return {
      filter: state.filter,
      attention: state.attention,
      expected: ["d14"],
      shown: [...document.querySelectorAll<HTMLElement>(".kanban-column [data-id]")].map((e) => e.dataset.id).sort(),
    };
  });
  assert.equal(observed.filter, "joe");
  assert.equal(observed.attention, true);
  assert.deepEqual(observed.shown, observed.expected);
});

test("R6 command dock reconciliation settles the retained conflict and closes its chooser", async (t) => {
  const { page } = await open(t);
  await parkingConflict(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    window.calls = [];
    state.client.resolveConflict = async (r) => {
      window.calls.push(r);
      if (window.calls.length === 1) throw Error("lost reply");
      return { ok: true };
    };
  });
  await page.locator('#conflictForm button[type="submit"]').click();
  await page.waitForTimeout(30);
  await page.locator("#conflictCancel").click();
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator('#receiptDock [data-event="reconcile"]').click();
  await page.waitForTimeout(30);
  assert.match(required(await page.locator(".toast").textContent()), /Conflict resolved/);
  await parkingConflict(page);
  // A new conflict with this fixture id must start as a new choice after settlement.
  assert.equal(await page.locator("#conflictChoices input:disabled").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls[0]), await page.evaluate(() => window.calls[1]));
});
