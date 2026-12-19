import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium, settles, waitForAsync } from "./browser-harness.ts";
import { required } from "./test-values.ts";

const renderedText = "innerText";

type DealDetail = {
  deal: { next_step?: unknown; next_date?: unknown; version?: unknown; [field: string]: unknown };
  thread: { text?: unknown }[];
  [field: string]: unknown;
};
type PipelineModule = {
  state: {
    deals: ReadonlyMap<string, unknown>;
    panelDetail: DealDetail;
    boardSync: { refreshBoard(options: { reason: string }): Promise<unknown> };
    client: {
      getBoard(...args: unknown[]): Promise<Record<string, unknown>>;
      getDeal(...args: unknown[]): Promise<DealDetail>;
      addDealNote(request: Record<string, unknown>, ...rest: unknown[]): Promise<unknown>;
      setNextStep(request: Record<string, unknown>): Promise<unknown>;
      patchDealField(request: Record<string, unknown>): Promise<unknown>;
    };
  };
};
declare const window: Window & {
  releaseUpdate: () => Promise<void>;
  moveWrites: Record<string, unknown>[];
  noteWrites: Record<string, unknown>[];
};

const root = new URL("../", import.meta.url);
async function open(t: TestContext, path = "/deals", time?: Date, rename: string | null = null) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    timezoneId: "America/Chicago",
  });
  await page.clock.install(time ? { time } : undefined);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-only" } });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
    if (rename && url.pathname === "/data/board-seed.json") {
      const seed = JSON.parse(await readFile(new URL("data/board-seed.json", root), "utf8"));
      seed.deals.find((deal: { id: string }) => deal.id === "d14").name = rename;
      return route.fulfill({ json: seed });
    }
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
  await page.goto(`http://localhost${path}`);
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.deals.size > 0;
  });
  return page;
}
async function room(page: Page, id = "d14") {
  await page.locator(`.kanban-card[data-id="${id}"] .card-open`).click();
  await page.locator("#dealUpdate").waitFor();
  await page.getByText("Change next step", { exact: true }).click();
}

test("Deals renders markup-like names as text on the board and in the drawer", async (t) => {
  const label = "Demo <span data-fixture-text>Deal</span> & Partners";
  const page = await open(t, "/deals", undefined, label);
  const card = page.locator('.kanban-card[data-id="d14"] .card-open');
  assert.equal(await card.textContent(), label);
  assert.equal(await card.locator("[data-fixture-text]").count(), 0);
  await card.click();
  await page.locator(".deal-opening-snapshot").waitFor();
  assert.equal(await page.locator("#panelTitle").textContent(), label);
});

test("unsent deal updates survive close, another deal, refresh, and reopen without sending", async (t) => {
  const page = await open(t);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic callback notes still being composed");
  await page.locator("#panelClose").click();
  await page.locator('.kanban-card:not([data-id="d14"]) .card-open').first().click();
  await page.locator("#dealUpdate").waitFor();
  await page.locator("#dealUpdate").fill("Synthetic second deal draft");
  await page.locator("#panelClose").click();
  await room(page);
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Synthetic callback notes still being composed");
  assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /unsent/i);
  await page.locator("[data-refresh-detail]").click();
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Synthetic callback notes still being composed");
  assert.equal(
    await page.locator(".deal-note").filter({ hasText: "Synthetic callback notes still being composed" }).count(),
    0,
  );
  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
  await page.locator("#panelClose").click();
  await room(page);
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
});

test("a Deal update reload recovers the last stored text after a quota failure", async (t) => {
  const page = await open(t);
  await room(page);
  const update = page.locator("#dealUpdate");
  await update.fill("Earlier synthetic update.");
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && value === "Latest synthetic update.")
        throw new DOMException("Full", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await update.fill("Latest synthetic update.");
  assert.equal(await update.inputValue(), "Latest synthetic update.");
  await page.reload();
  await update.waitFor();
  assert.equal(await update.inputValue(), "Earlier synthetic update.");
});

test("phone Back closes a board-opened room and Forward restores its unsent draft", async (t) => {
  const page = await open(t);
  const before = await page.evaluate(() => history.length);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic phone interruption");
  assert.equal(await page.evaluate(() => history.length), before + 1);
  await page.goBack();
  await settles(async () => assert.equal(await page.locator("#recordPanel").isVisible(), false));
  assert.equal(new URL(page.url()).pathname, "/deals");
  await page.goForward();
  await page.locator("#dealUpdate").waitFor();
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Synthetic phone interruption");
});

test("direct-linked room closes safely to its board", async (t) => {
  const page = await open(t, "/deals?deal=d14");
  await page.locator("#dealUpdate").waitFor();
  await page.locator("#panelClose").click();
  await settles(async () => assert.equal(await page.locator("#recordPanel").isVisible(), false));
  assert.equal(new URL(page.url()).pathname, "/deals");
  assert.equal(new URL(page.url()).searchParams.has("deal"), false);
});

test("drafts are revoked when the board verifies a different actor", async (t) => {
  const page = await open(t);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic private draft");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getBoard;
    state.client.getBoard = async (...args) => ({ ...(await read(...args)), actor: "dell" });
    await state.boardSync.refreshBoard({ reason: "synthetic-account-change" });
  });
  await settles(async () => assert.equal(await page.locator("#dealUpdate").inputValue(), ""));
  await page.locator("#panelClose").click();
  await room(page);
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
});

test("confirmed save clears a draft even when its room closed before the reply", async (t) => {
  const page = await open(t);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic saved update");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const send = state.client.addDealNote;
    state.client.addDealNote = (...args) =>
      new Promise((resolve) => {
        window.releaseUpdate = async () => resolve(await send(...args));
      });
  });
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await page.locator("#panelClose").click();
  await page.evaluate(() => window.releaseUpdate());
  await room(page);
  await settles(async () => assert.equal(await page.locator("#dealUpdate").inputValue(), ""));
});

test("an actor change clears the previous detail from Doc while its replacement is pending", async (t) => {
  const page = await open(t);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getDeal;
    state.client.getDeal = async (...args) => {
      const detail = await read(...args);
      return { ...detail, deal: { ...detail.deal, next_step: "Synthetic actor-only detail" } };
    };
  });
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic actor-only draft");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getBoard;
    state.client.getBoard = async (...args) => ({ ...(await read(...args)), actor: "dell" });
    state.client.getDeal = () => new Promise(() => {});
    await state.boardSync.refreshBoard({ reason: "synthetic-actor-change-with-held-detail" });
  });
  assert.equal(await page.locator("#detailUpdateForm").count(), 0);
  const context = await page.evaluate(async () => {
    const { pageDocContext }: { pageDocContext: { snapshot(): unknown } } = await import(
      String("/js/ui-doc-context.generated.js")
    );
    return pageDocContext.snapshot();
  });
  assert.doesNotMatch(JSON.stringify(context), /Synthetic actor-only detail/);
});

test("update saves the next action and retries a failed action without duplicating the note", async (t) => {
  const page = await open(t);
  await room(page);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const send = state.client.setNextStep;
    let first = true;
    state.client.setNextStep = async (request) => {
      if (first) {
        first = false;
        throw new Error("Synthetic failure");
      }
      return send(request);
    };
  });
  await page.locator("#dealUpdate").fill("Synthetic weekly update");
  await page.getByLabel("Next step", { exact: true }).fill("Synthetic next action");
  await page.getByLabel("Next date", { exact: true }).fill("2099-01-01");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /next step not saved/i),
  );
  await mkdir(new URL("../out/test-artifacts/update-failure/", import.meta.url), { recursive: true });
  await page.screenshot({
    path: new URL("../out/test-artifacts/update-failure/dark-390.png", import.meta.url).pathname,
  });
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Synthetic weekly update");
  assert.equal(await page.getByLabel("Next step", { exact: true }).inputValue(), "Synthetic next action");
  await page.getByRole("button", { name: "Check outcome", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /update added/i),
  );
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.deal.next_step, "Synthetic next action");
  assert.equal(detail.deal.next_date, "2099-01-01");
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic weekly update").length, 1);
});

test("a next action with an unknown outcome can be checked after Central midnight", async (t) => {
  const page = await open(t, "/deals", new Date("2026-10-29T04:59:00Z"));
  await room(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const send = state.client.setNextStep;
    let first = true;
    state.client.setNextStep = async (request) => {
      if (first) {
        first = false;
        throw new Error("Synthetic failure");
      }
      return send(request);
    };
  });
  await page.locator("#dealUpdate").fill("Synthetic midnight update");
  await page.locator("#dealUpdateStep").fill("Synthetic midnight action");
  await page.locator("#dealUpdateDate").fill("2026-10-28");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /next step not saved/i),
  );
  await page.clock.setSystemTime(new Date("2026-10-29T05:01:00Z"));
  await page.getByRole("button", { name: "Check outcome", exact: true }).click();
  await settles(async () =>
    assert.equal(
      await page.evaluate(async () => {
        const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
        return (await state.client.getDeal("d14")).deal.next_step;
      }),
      "Synthetic midnight action",
    ),
  );
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.deal.next_step, "Synthetic midnight action");
  assert.equal(detail.deal.next_date, "2026-10-28");
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic midnight update").length, 1);
  assert.equal(await page.locator("#dealUpdateStep").isEnabled(), true);
});

test("an update with unchanged next action only records the note", async (t) => {
  const page = await open(t);
  await room(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.setNextStep = async () => {
      throw new Error("Unexpected next action write");
    };
  });
  await page.locator("#dealUpdate").fill("Synthetic note only");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /update added/i),
  );
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic note only").length, 1);
});

test("a crossed move uses the open deal snapshot and offers a reload", async (t) => {
  const page = await open(t);
  await room(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getDeal;
    let phase = "Research";
    let seen = 23;
    state.client.getDeal = async (id) => {
      const detail = await read(id);
      return { ...detail, deal: { ...detail.deal, phase, seen } };
    };
    window.moveWrites = [];
    state.client.patchDealField = async (request) => {
      window.moveWrites.push(request);
      if (request.field === "owner") return { ok: true };
      phase = "Negotiation";
      seen = 24;
      throw Object.assign(new Error("Crossed move"), { status: 409, payload: { error: "version_conflict" } });
    };
  });
  await page.locator("[data-refresh-detail]").click();
  await settles(async () =>
    assert.equal(await page.locator('.deal-path [aria-current="step"]').getAttribute("data-phase"), "research"),
  );
  await page.locator(".deal-path").getByRole("button", { name: "Site Selection", exact: true }).click();
  await page.getByRole("button", { name: "Move to Site Selection", exact: true }).click();
  await settles(async () => {
    const writes = await page.evaluate(() =>
      window.moveWrites.map(({ seen_change_id, phase_from }) => ({ seen_change_id, phase_from })),
    );
    assert.deepEqual(writes, [{ seen_change_id: 23, phase_from: "research" }]);
  });
  await settles(async () => assert.equal(await page.locator(".deal-path-ask").count(), 0));
  const receipt = page.locator("#receiptDock");
  assert.match(await receipt[renderedText](), /This deal changed/);
  assert.equal(await receipt.getByRole("button", { name: "Try again" }).count(), 0);
  await receipt.getByRole("button", { name: "Reload deal" }).click();
  await settles(async () =>
    assert.equal(await page.locator('.deal-path [aria-current="step"]').getAttribute("data-phase"), "negotiation"),
  );
  assert.equal(await page.evaluate(() => window.moveWrites.length), 1);
  await page.locator("#detailOwner").selectOption("dell");
  await settles(async () => {
    const { field, seen_change_id } = required(await page.evaluate(() => window.moveWrites[1]));
    assert.deepEqual({ field, seen_change_id }, { field: "owner", seen_change_id: 24 });
  });
});

test("retrying a note keeps its original deal snapshot and timestamp", async (t) => {
  const page = await open(t, "/deals", new Date("2026-10-29T12:00:00Z"));
  await room(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const read = state.client.getDeal;
    window.noteWrites = [];
    state.client.getDeal = async (id) => {
      const detail = await read(id);
      return { ...detail, deal: { ...detail.deal, seen: 23 + window.noteWrites.length } };
    };
    state.client.addDealNote = async (request) => {
      window.noteWrites.push(request);
      if (window.noteWrites.length === 1) throw new Error("Synthetic timeout");
      return { ok: true };
    };
  });
  await page.locator("[data-refresh-detail]").click();
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.panelDetail.deal.seen === 23;
  });
  await page.locator("#dealUpdate").fill("Synthetic retry note");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await page.locator("#receiptDock").getByRole("button", { name: "Check outcome" }).waitFor();
  await page.clock.setSystemTime(new Date("2026-10-29T13:00:00Z"));
  await page.locator("[data-refresh-detail]").press("Enter");
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.panelDetail.deal.seen === 24;
  });
  await page.locator("#receiptDock").getByRole("button", { name: "Check outcome" }).click();
  await settles(async () => {
    const [held, second] = await page.evaluate(() => window.noteWrites);
    const first = required(held);
    assert.equal(first.seen_change_id, 23);
    assert.match(String(first.happened_at), /^2026-10-29T12:/);
    assert.deepEqual(second, first);
  });
});

test("a changed next action requires review before the saved update can replace it", async (t) => {
  const page = await open(t);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic reviewed update");
  await page.getByLabel("Next step", { exact: true }).fill("Synthetic proposed action");
  await page.getByLabel("Next date", { exact: true }).fill("2099-01-01");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const deal = (await state.client.getDeal("d14")).deal;
    await state.client.setNextStep({
      deal: "d14",
      text: "Synthetic concurrent action",
      next_date: "2098-01-01",
      base_version: deal.version,
      idempotency_key: "synthetic-concurrent",
    });
  });
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /next step not saved/i),
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Review current next step" })
      .evaluate((el) => document.activeElement === el),
    true,
  );
  await page.getByRole("button", { name: "Review current next step" }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /Synthetic concurrent action/),
  );
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /update added/i),
  );
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.deal.next_step, "Synthetic proposed action");
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic reviewed update").length, 1);
});

for (const invalid of ["blank step", "past date"])
  test(`conflict review rejects ${invalid} on retry without locking the form`, async (t) => {
    const page = await open(t);
    await room(page);
    await page.locator("#dealUpdate").fill("Synthetic conflict update");
    await page.locator("#dealUpdateStep").fill("Synthetic proposed action");
    await page.locator("#dealUpdateDate").fill("2099-01-01");
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      const deal = (await state.client.getDeal("d14")).deal;
      await state.client.setNextStep({
        deal: "d14",
        text: "Synthetic concurrent action",
        next_date: "2098-01-01",
        base_version: deal.version,
        idempotency_key: "synthetic-conflict-validation",
      });
    });
    await page.getByRole("button", { name: "Add update", exact: true }).click();
    await settles(async () =>
      assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /next step not saved/i),
    );
    await page.getByRole("button", { name: "Review current next step" }).click();
    await settles(async () =>
      assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /Synthetic concurrent action/),
    );
    if (invalid === "blank step") await page.locator("#dealUpdateStep").fill("   ");
    else await page.locator("#dealUpdateDate").fill("2001-01-01");
    await page.getByRole("button", { name: "Add update", exact: true }).click();
    await settles(async () =>
      assert.match(
        required(await page.locator("#detailUpdateStatus").textContent()),
        invalid === "blank step" ? /enter.*next step/i : /today or later/i,
      ),
    );
    assert.equal(await page.locator("#dealUpdateStep").isEnabled(), true);
    assert.equal(await page.locator("#dealUpdateDate").isEnabled(), true);
    assert.equal(await page.getByRole("button", { name: "Discard draft" }).isEnabled(), true);
    const detail = await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      return state.client.getDeal("d14");
    });
    assert.equal(detail.deal.next_step, "Synthetic concurrent action");
    assert.equal(detail.thread.filter((item) => item.text === "Synthetic conflict update").length, 1);
  });

test("a future next date replaces an overdue next action", async (t) => {
  const page = await open(t);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    const deal = (await state.client.getDeal("d14")).deal;
    await state.client.setNextStep({
      deal: "d14",
      text: "Synthetic overdue action",
      next_date: "2001-01-01",
      base_version: deal.version,
      idempotency_key: "synthetic-overdue",
    });
    await state.boardSync.refreshBoard({ reason: "synthetic-setup" });
  });
  await room(page);
  assert.match(required(await page.locator("#detailUpdateForm").textContent()), /overdue/i);
  assert.equal(await page.locator("#dealUpdateDate").getAttribute("aria-describedby"), "detailUpdateDateHint");
  assert.equal(await page.locator("#detailUpdateDateHint").textContent(), "Current next date is overdue.");
  assert.match(
    required(await page.locator(".deal-current-action").textContent()),
    /^Overdue action: Synthetic overdue action · Due /,
  );
  assert.equal(await page.locator("#dealUpdateStep").inputValue(), "Synthetic overdue action");
  assert.equal(await page.locator("#dealUpdateDate").inputValue(), "2001-01-01");
  await page.locator("#dealUpdate").fill("Synthetic overdue update");
  await page.locator("#dealUpdateStep").fill("Synthetic changed action");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  assert.match(
    required(await page.locator("#detailUpdateStatus").textContent()),
    /current next date is overdue.*new date/i,
  );
  await page.locator("#dealUpdate").fill("Synthetic progress");
  await page.getByLabel("Next step", { exact: true }).fill("Synthetic future action");
  await page.getByLabel("Next date", { exact: true }).fill("2099-01-01");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /update added/i),
  );
  await page.getByRole("button", { name: "Refresh deal", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /update added/i),
  );
  await settles(async () =>
    assert.match(
      required(await page.locator(".deal-current-action").textContent()),
      /^Next action: Synthetic future action · Due /,
    ),
  );
  await page.locator("#panelClose").click();
  await settles(async () =>
    assert.equal(
      await page.evaluate(async () => {
        const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
        return (await state.client.getDeal("d14")).deal.next_date;
      }),
      "2099-01-01",
    ),
  );
});

test("blank replacement is rejected before saving the update", async (t) => {
  const page = await open(t);
  await room(page);
  await page.locator("#dealUpdate").fill("Synthetic unsaved note");
  await page.locator("#dealUpdateStep").fill("   ");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () =>
    assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /enter.*next step/i),
  );
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic unsaved note").length, 0);
  assert.equal(await page.locator("#dealUpdateStep").isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Discard draft" }).isEnabled(), true);
});

test("trailing whitespace does not replace the next step", async (t) => {
  const page = await open(t);
  await room(page);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    state.client.setNextStep = async () => {
      throw new Error("Unexpected write");
    };
  });
  const step = page.locator("#dealUpdateStep");
  await step.fill(`${await step.inputValue()}  `);
  await page.locator("#dealUpdate").fill("Synthetic note with whitespace");
  await page.getByRole("button", { name: "Add update", exact: true }).click();
  await settles(async () => assert.equal(await page.locator("#detailUpdateStatus").textContent(), "Update added"));
});

test("past replacement date is rejected before saving the update", async (t) => {
  const page = await open(t);
  await room(page);
  const date = page.locator("#dealUpdateDate");
  assert.equal(
    await date.getAttribute("min"),
    await page.evaluate(() => {
      const d = new Date();
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    }),
  );
  await page.locator("#dealUpdate").fill("Synthetic past date note");
  await date.fill("2001-01-01");
  await page
    .locator("#detailUpdateForm")
    .evaluate((form) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  assert.match(required(await page.locator("#detailUpdateStatus").textContent()), /date.*today|date.*past/i);
  const detail = await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.client.getDeal("d14");
  });
  assert.equal(detail.thread.filter((item) => item.text === "Synthetic past date note").length, 0);
});

for (const width of [390, 1440])
  test(`Deal Overview shows the whole next-step instruction at ${width}px`, async (t) => {
    const page = await open(t);
    await page.setViewportSize({ width, height: 844 });
    const instruction = "Check the dimensions and send the revised floor plan to the practice manager. "
      .repeat(8)
      .trim();
    await page.evaluate(async (text) => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      const { deal } = await state.client.getDeal("d14");
      await state.client.setNextStep({
        deal: "d14",
        text,
        base_version: deal.version,
        idempotency_key: "synthetic-long-step",
      });
    }, instruction);
    await room(page);
    const field = page.getByLabel("Next step", { exact: true });
    assert.equal(await field.inputValue(), instruction);
    assert.deepEqual(
      await field.evaluate((node) => [
        node.scrollWidth <= node.clientWidth,
        node.scrollHeight <= node.clientHeight,
        node.clientHeight > 44,
      ]),
      [true, true, true],
    );
  });

test("next step field bounds input and disables autocomplete", async (t) => {
  const page = await open(t);
  await room(page);
  assert.equal(await page.locator("#dealUpdateStep").getAttribute("maxlength"), "10000");
  assert.equal(await page.locator("#dealUpdateStep").getAttribute("autocomplete"), "off");
});
