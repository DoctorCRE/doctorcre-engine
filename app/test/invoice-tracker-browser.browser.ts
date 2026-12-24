import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { WebSocketRoute } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import {
  createInvoiceFixture,
  type InvoiceSnapshot,
  invoiceTrackerFixture,
} from "../src/ui/js/invoice-tracker-fixture.ts";
import { validInvoiceTracker } from "../src/ui/js/invoice-tracker-model.ts";
import { chromium } from "./browser-harness.ts";
import { moduleExports, required } from "./test-values.ts";

const renderedText = "innerText";

// The partner engine double is the only binding these routes need.
const { default: worker } = moduleExports<{
  default: { fetch(request: Request, env: Record<string, unknown>): Promise<Response> };
}>(await import("../src/worker.ts"), { default: "object" });
type Engine = (request: Request) => Promise<Response>;
type OpenOptions = {
  width?: number;
  height?: number;
  theme?: "light" | "dark";
  reducedMotion?: "reduce" | "no-preference";
  query?: string;
  receipt?: string;
  engine?: Engine;
  data?: InvoiceSnapshot;
  liveNotices?: boolean;
  home?: boolean;
  readOnly?: boolean;
};

const root = new URL("../", import.meta.url),
  today = "2026-10-02";
async function open(
  t: TestContext,
  {
    width = 1440,
    height = 960,
    theme = "dark",
    reducedMotion = "no-preference",
    query = "",
    receipt = "ok",
    engine,
    data = invoiceTrackerFixture(today),
    liveNotices = false,
    readOnly = false,
  }: OpenOptions = {},
) {
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: "UTC", reducedMotion });
  await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
  await page.clock.install({ time: new Date(`${today}T17:00:00Z`) });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let failed = false,
    denied = false,
    reads = 0,
    dealReads = 0,
    writes = 0,
    csrf = "synthetic-session";
  const attempts: Record<string, unknown>[] = [],
    signInDestinations: (string | null)[] = [];
  const connection = Promise.withResolvers<WebSocketRoute>();
  let seq = 0;
  if (liveNotices) {
    await page.routeWebSocket("**/api/engine/live*", (socket) => {
      socket.onMessage((message) => {
        if (message === "ping") socket.send("pong");
      });
      socket.send(JSON.stringify({ type: "hello", epoch: "fixture", seq }));
      connection.resolve(socket);
    });
  }
  const routes = (await import("../src/ui/js/routes.ts")).routeContract.routes;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/auth/login") {
      const destination = url.searchParams.get("return_to");
      signInDestinations.push(destination);
      if (denied) csrf = "synthetic-renewed-session";
      denied = false;
      const next = new URL(destination || "/invoices", url.origin);
      next.searchParams.set("mode", "live");
      const href = next.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      return route.fulfill({ contentType: "text/html", body: `<a href="${href}">Continue to workspace</a>` });
    }
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({
        headers: liveNotices ? { "x-doctorcre-partner-sign-in": "engine" } : {},
        json: {
          csrf_token: csrf,
          actor: { slug: "joe", display_name: "Demo Partner" },
          ...(readOnly && { read_only: true }),
        },
      });
    if (url.pathname === "/mcp") {
      const req = route.request().postDataJSON().params;
      let response: unknown = {};
      if (engine && ["read-invoice-tracker", "record-commission-receipt"].includes(req.name)) {
        const answer = await worker.fetch(
          new Request(url, {
            method: "POST",
            headers: await route.request().allHeaders(),
            body: route.request().postData(),
          }),
          {
            PARTNER_APP: { fetch: engine },
          },
        );
        return route.fulfill({
          status: answer.status,
          headers: Object.fromEntries(answer.headers),
          body: await answer.text(),
        });
      }
      if (req.name === "read-invoice-tracker") {
        if (denied || route.request().headers()["x-carr-csrf"] !== csrf)
          return route.fulfill({ status: 401, body: "" });
        reads++;
        if (failed) return route.fulfill({ status: 503, body: "" });
        response = data;
      } else if (req.name === "record-commission-receipt") {
        writes++;
        attempts.push(structuredClone(req.arguments));
        if (receipt === "hung") return;
        if (receipt === "pending") return route.fulfill({ status: 502, body: "" });
        if (receipt === "conflict")
          return route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({
              result: { isError: true, content: [{ text: JSON.stringify({ error: "version_conflict" }) }] },
            }),
          });
        const row = required(data.entries.find((row) => row.commission_id === req.arguments.commission_id));
        row.status = "received";
        row.received_on = req.arguments.received_on;
        row.base_version = Number(row.base_version) + 1;
        if (receipt === "uncertain") return route.fulfill({ status: 502, body: "" });
        response = { ok: true, id: row.commission_id, base_version: row.base_version, received_on: row.received_on };
      } else if (req.name === "get-deal-room") {
        dealReads++;
        response = { deal_id: req.arguments.deal, client_name: "Demo Invoicing Client" };
      } else if (req.name === "deal-room-board") response = { actor: "joe", deals: [] };
      else if (req.name === "lead-board") response = { leads: [] };
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ result: { content: [{ text: JSON.stringify(response) }] } }),
      });
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release")
      return route.fulfill({ contentType: "application/json", body: "{}" });
    const file = routes[url.pathname] || url.pathname.slice(1);
    try {
      if (liveNotices && file === "invoices.html") {
        const html = await readFile(new URL(file, root), "utf8");
        return route.fulfill({
          contentType: "text/html",
          body: html.replace("<html ", '<html data-partner-sign-in="engine" '),
        });
      }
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
  await page.goto(`http://localhost/invoices?mode=live${query}`);
  await page.waitForFunction(() => document.querySelector("[data-invoice], #invoiceNotice:not([hidden])"));
  return {
    page,
    errors,
    attempts,
    signInDestinations,
    setReceipt(value: string) {
      receipt = value;
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    get dealReads() {
      return dealReads;
    },
    setFailed(value: boolean) {
      failed = value;
    },
    setDenied(value: boolean) {
      denied = value;
    },
    update(fn: (data: InvoiceSnapshot) => void) {
      fn(data);
    },
    async notice(topic: string, id: unknown) {
      const socket = await connection.promise;
      socket.send(JSON.stringify({ type: "notice", topic, id, seq: ++seq, version: seq }));
    },
  };
}
test("an invoice name with markup is literal in the list and drawer", async (t) => {
  const data = invoiceTrackerFixture(today);
  const name = "<script data-fixture>synthetic</script><b>Example invoice</b>";
  required(data.entries[0]).name = name;
  const { page } = await open(t, { data });
  const title = page.locator("#invoiceRows").getByText(name, { exact: true });
  await title.waitFor();
  assert.equal(await title.evaluate((node) => node.childElementCount), 0);
  assert.equal(await title.getAttribute("title"), name);
  await title.click();
  assert.equal(await page.locator("#invoiceDetail .v2-pane-eyebrow").textContent(), name);
  assert.equal(await page.locator("#invoiceDetail .v2-pane-eyebrow").evaluate((node) => node.childElementCount), 0);
});

test("the invoice question prompt fits a phone sheet even for a long deal name", async (t) => {
  const data = invoiceTrackerFixture(today);
  const row = required(data.entries[0]);
  row.name = "Example Orthodontics and Pediatric Dentistry Relocation";
  const { page } = await open(t, { data, width: 390 });
  await page.locator("#invoiceRows").getByText(row.name, { exact: true }).click();
  const question = page.getByRole("textbox", { name: "Ask Doc about this invoice" });
  await question.waitFor();
  const widths = await question.evaluate((input: HTMLInputElement) => {
    const style = getComputedStyle(input);
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) throw new Error("Missing canvas context");
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      text: canvas.measureText(input.placeholder).width,
      available: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    };
  });
  assert.ok(widths.text > 0 && widths.text <= widths.available, JSON.stringify(widths));
});

test("invoice details show each ledger row's client name without reading the deal", async (t) => {
  const data = invoiceTrackerFixture(today);
  required(data.entries[1]).client_name = null;
  const harness = await open(t, { data });
  const { page } = harness;
  const client = page.locator("#invoiceClient");
  const label = page.locator("#invoiceClientLabel");
  await client.getByText("Demo Client 4", { exact: true }).waitFor();
  for (const [row, name] of [
    ["Demo Oak Purchase", null],
    ["Demo Harbor Renewal", "Demo Client 1"],
    ["Demo Bay Relocation", "Demo Client 3"],
  ] as const) {
    await page.locator("[data-invoice]").filter({ hasText: row }).click();
    assert.equal(await client.textContent(), name ?? "", row);
    assert.equal(await client.isVisible(), Boolean(name), row);
    assert.equal(await label.isVisible(), Boolean(name), row);
  }
  assert.equal(harness.dealReads, 0);
});

test("a ledger from an older Engine without client names reads the selected deal once", async (t) => {
  const data = invoiceTrackerFixture(today);
  for (const entry of data.entries) delete entry.client_name;
  const harness = await open(t, { data });
  await harness.page.locator("#invoiceClient").getByText("Demo Invoicing Client", { exact: true }).waitFor();
  assert.equal(harness.dealReads, 1);
});

test("phone invoice keeps its title and actions in view while details scroll", async (t) => {
  const { page } = await open(t, { width: 390 });
  await page.setViewportSize({ width: 390, height: 560 });
  const row = page.locator("[data-invoice]").first();
  await row.click();
  const heading = page.locator("#invoiceDetail .v2-pane-band");
  const deal = page.getByRole("link", { name: "Open deal", exact: true });
  assert.equal(await heading.getByRole("link", { name: "Open deal", exact: true }).count(), 1);
  assert.equal(await deal.locator("svg.v2-icon").count(), 1);
  assert.equal(await deal.getAttribute("href"), "/deals?deal=demo-invoice-deal-4");
  await page.locator("#invoiceClient").getByText("Demo Client 4", { exact: true }).waitFor();
  const eyebrow = await page.locator("#invoiceDetail .v2-pane-eyebrow").evaluate((node) => {
    const sample = document.createElement("span");
    sample.style.color = "var(--fg-1)";
    node.append(sample);
    const style = getComputedStyle(node);
    const title = document.getElementById("invoiceDetailTitle");
    if (!title) throw Error("Expected the invoice title");
    const result = {
      weight: style.fontWeight,
      color: style.color,
      foreground: getComputedStyle(sample).color,
      aboveAmount: node.getBoundingClientRect().bottom <= title.getBoundingClientRect().top,
    };
    sample.remove();
    return result;
  });
  assert.equal(eyebrow.weight, "600");
  assert.equal(eyebrow.color, eyebrow.foreground);
  assert.equal(eyebrow.aboveAmount, true);
  assert.match(await page.locator("#invoiceDueNote")[renderedText](), /^\d+ days? overdue$/);
  assert.equal(await page.locator("#invoiceAgeLabel").isVisible(), false);
  assert.equal(await page.locator("#invoiceAge").isVisible(), false);
  assert.deepEqual(
    await page.locator("#invoiceTimeline dt").evaluateAll((nodes) => nodes.map((node) => node.dataset.step)),
    ["done", "done", "pending"],
  );
  const reminder = await page.getByRole("link", { name: "Draft reminder" }).getAttribute("href", { timeout: 5000 });
  const draft = new URL(required(reminder), page.url());
  assert.equal(draft.pathname, "/doc-chats");
  assert.match(
    required(new URLSearchParams(draft.hash.slice(1)).get("question")),
    /Draft a payment reminder for the invoice for \$9,400.00/,
  );
  const close = heading.getByRole("button", { name: "Close invoice", exact: true });
  await page.locator("#openInvoicePayment").click();
  const before = await heading.boundingBox();
  const scrolled = await page.locator("#invoiceDetail .v2-pane-body").evaluate((body) => {
    body.scrollTop = body.scrollHeight;
    return body.scrollTop;
  });
  assert.ok(scrolled > 0);
  assert.deepEqual(await heading.boundingBox(), before);
  await close.click();
  assert.equal(await row.evaluate((node) => node === document.activeElement), true);
});
test("due notes follow each selected invoice and paid invoices keep their payment age", async (t) => {
  const data = invoiceTrackerFixture(today);
  required(data.entries[0]).due_on = "2026-10-03";
  required(data.entries[1]).due_on = today;
  required(data.entries[2]).due_on = null;
  Object.assign(required(data.entries[3]), {
    due_on: "2026-10-01",
    invoiced_on: "2026-09-25",
    commission_invoiced_on: "2026-09-25",
  });
  Object.assign(required(data.entries[4]), {
    closed_on: "2026-05-25",
    invoiced_on: "2026-06-01",
    commission_invoiced_on: "2026-06-01",
    received_on: "2026-06-17",
    due_on: "2026-07-01",
  });
  const { page } = await open(t, { data });
  assert.deepEqual(await page.locator("[data-invoice] .v2-row-title").allTextContents(), [
    "Demo Cedar Expansion",
    "Demo Bay Relocation",
    "Demo Oak Purchase",
    "Demo Harbor Renewal",
    "Demo River Renewal",
    "Demo Meadow Renewal",
  ]);
  assert.equal(await page.getByRole("button", { name: /Demo River Renewal.*Paid in 16 days/ }).count(), 1);
  const note = page.locator("#invoiceDueNote");
  for (const [name, text, overdue] of [
    ["Demo Cedar Expansion", "1 day overdue", true],
    ["Demo Harbor Renewal", "due in 1 day", false],
    ["Demo Oak Purchase", "due today", false],
  ] as const) {
    await page.locator("[data-invoice]").filter({ hasText: name }).click();
    assert.equal(await note.isVisible(), true);
    assert.equal(await note[renderedText](), text);
    assert.equal(await note.evaluate((node) => node.classList.contains("invoice-overdue")), overdue);
  }
  for (const name of ["Demo Bay Relocation", "Demo Meadow Renewal", "Demo River Renewal"]) {
    await page.locator("[data-invoice]").filter({ hasText: name }).click();
    assert.equal(await note.isVisible(), false);
  }
  assert.equal(await page.locator("#invoiceAgeLabel")[renderedText](), "Days to payment");
  assert.equal(await page.locator("#invoiceAge")[renderedText](), "16");
});
for (const width of [1440, 390, 320])
  test(`invoice layout and wide detail at ${width}px`, async (t) => {
    const { page, errors } = await open(t, { width });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator("#appToolsSlot #invoiceSearch").count(), 1);
    assert.equal(
      await page
        .locator("#invoiceAging strong")
        .evaluateAll((nodes) => nodes.every((node) => node.getBoundingClientRect().height < 30)),
      true,
      "ordinary aging amounts stay on one line",
    );
    await page.locator("[data-invoice]").first().click();
    await page.waitForFunction(() => document.querySelector("#invoiceDetail"));
    assert.equal(
      await page.getByRole("link", { name: "Open deal", exact: true }).getAttribute("href"),
      "/deals?deal=demo-invoice-deal-4",
    );
    const box = required(await page.locator("#invoiceDetail").boundingBox());
    assert.ok(box.width <= width);
    if (width === 1440) assert.ok(box.width === 400);
    await page.locator("#openInvoicePayment").click();
    await mkdir(new URL("out/test-artifacts/w15/", root), { recursive: true });
    await page.screenshot({ path: new URL(`out/test-artifacts/w15/detail-${width}.png`, root).pathname });
    await page.locator("#closeInvoiceDetail").click();
    assert.ok(
      await page
        .locator("[data-invoice]")
        .first()
        .evaluate((node) => node === document.activeElement),
    );
    await page.screenshot({ path: new URL(`out/test-artifacts/w15/invoices-${width}.png`, root).pathname });
    await page.locator('[data-status="awaiting"]').click();
    assert.equal(await page.locator("[data-invoice]").count(), 1);
    await page.locator("[data-invoice]").click();
    assert.match(await page.locator("#invoiceDetailFacts")[renderedText](), /Awaiting invoice/);
    assert.equal(await page.locator("#invoicePayment").isVisible(), false);
    await page.locator("#closeInvoiceDetail").click();
    await page.locator('[data-status="unpaid"]').click();
    await page.locator("[data-invoice]").first().click();
    await page.locator("#openInvoicePayment").click();
    await page.locator("#invoicePaidDate").fill("2026-10-01");
    await page.locator("#markInvoicePaid").click();
    await page.waitForFunction(() => {
      const facts = document.querySelector("#invoiceDetailFacts");
      if (!facts) throw Error("Expected #invoiceDetailFacts");
      return /Paid/.test(String(facts.textContent));
    });
    assert.equal(await page.locator("#invoicePayment").isVisible(), false);
    assert.deepEqual(errors, []);
  });
test("filters, aging and live notices preserve drafts and recover failed data", async (t) => {
  const h = await open(t, { liveNotices: true }),
    page = h.page;
  await page.locator("#invoiceSearch").fill("Cedar");
  const invoice = page.locator("[data-invoice]");
  const id = await invoice.getAttribute("data-invoice");
  await invoice.click();
  await page.locator("#openInvoicePayment").click();
  await page.locator("#invoicePaidDate").fill("2026-09-30");
  h.update((data) => {
    required(data.entries.find((row) => row.commission_id === id)).gross_amount = "10000";
  });
  await h.notice("commission", id);
  await page.waitForFunction(() => {
    const title = document.querySelector("#invoiceDetailTitle");
    if (!title) throw Error("Expected #invoiceDetailTitle");
    return /10,000/.test(String(title.textContent));
  });
  assert.equal(await page.locator("#invoicePaidDate").inputValue(), "2026-09-30");
  assert.equal(await page.locator("#invoicePayment").isVisible(), true);
  const reads = h.reads;
  await page.clock.fastForward(61_000);
  assert.equal(h.reads, reads, "a quiet minute does not read invoices in the background");
  await page.locator("#closeInvoiceDetail").click();
  await page.locator("#clearInvoiceFilters").click();
  await page.locator('#invoiceAging [data-age="2"]').click();
  assert.equal(await page.locator("[data-invoice]").count(), 1);
  assert.match(await page.locator("[data-invoice]")[renderedText](), /Bay/);
  await page.getByRole("button", { name: "Remove filter: 61–90 days" }).click();
  assert.equal(await page.locator("[data-invoice]").count(), 6);
  h.setFailed(true);
  await page.locator("#appSyncRefresh").click();
  await page.waitForFunction(() => {
    const notice = document.querySelector<HTMLElement>("#invoiceNotice");
    if (!notice) throw Error("Expected #invoiceNotice");
    return !notice.hidden;
  });
  assert.equal(await page.locator("[data-invoice]").count(), 6);
  assert.match(await page.locator("#appSyncRefresh")[renderedText](), /Updated/);
  h.setFailed(false);
  await h.notice("commission", id);
  await page.waitForFunction(() => {
    const notice = document.querySelector<HTMLElement>("#invoiceNotice");
    if (!notice) throw Error("Expected #invoiceNotice");
    return notice.hidden;
  });
  assert.deepEqual(h.errors, []);
});
test("uncertain receipt reconciles without another write; conflict keeps the draft", async (t) => {
  const h = await open(t, { receipt: "uncertain" });
  await h.page.locator("[data-invoice]").first().click();
  await h.page.locator("#openInvoicePayment").click();
  await h.page.locator("#markInvoicePaid").click();
  await h.page.waitForFunction(() => {
    const facts = document.querySelector("#invoiceDetailFacts");
    if (!facts) throw Error("Expected #invoiceDetailFacts");
    return /Paid/.test(String(facts.textContent));
  });
  assert.equal(h.writes, 1);
  const c = await open(t, { receipt: "conflict" });
  await c.page.locator("[data-invoice]").first().click();
  await c.page.locator("#openInvoicePayment").click();
  await c.page.locator("#invoicePaidDate").fill("2026-09-30");
  await c.page.locator("#markInvoicePaid").click();
  await c.page.waitForFunction(() => {
    const notice = document.querySelector("#invoicePaymentNotice");
    if (!notice) throw Error("Expected #invoicePaymentNotice");
    return /Invoice changed/.test(String(notice.textContent));
  });
  assert.equal(await c.page.locator("#invoicePaidDate").inputValue(), "2026-09-30");
  assert.equal(c.writes, 1);
  assert.equal(await c.page.locator("#markInvoicePaid").isDisabled(), false);
});
test("Mark paid clears the pending attempt when the engine refuses its fields", async (t) => {
  const data = invoiceTrackerFixture(today);
  const { page } = await open(t, {
    engine: async (request) =>
      request.method === "GET"
        ? Response.json(data)
        : Response.json({ error: "invalid_field_value", fields: ["received_on"] }, { status: 400 }),
  });
  await page.locator("[data-invoice]").first().click();
  await page.locator("#openInvoicePayment").click();
  await page.locator("#invoicePaidDate").fill("2026-09-30");
  await page.locator("#markInvoicePaid").click();
  await page.waitForFunction(() => {
    const notice = document.getElementById("invoicePaymentNotice");
    if (!notice) throw Error("Expected #invoicePaymentNotice");
    return !notice.hidden && notice.textContent !== "Confirming payment…";
  });
  assert.equal(await page.locator("#invoicePaymentNotice")[renderedText](), "Check the payment details and try again.");
  assert.equal(await page.locator("#invoicePaidDate").isEnabled(), true);
  assert.equal(await page.locator("#invoicePaidDate").inputValue(), "2026-09-30");
});
test("pending receipt confirmations remain attached to each invoice across popup changes", async (t) => {
  const h = await open(t, { receipt: "pending", liveNotices: true }),
    page = h.page;
  const invoices = page.locator("[data-invoice]");
  const first = await invoices.nth(0).getAttribute("data-invoice");
  await invoices.nth(0).click();
  await page.locator("#openInvoicePayment").click();
  await page.locator("#markInvoicePaid").click();
  await page.locator("#invoicePaymentNotice").getByText("Payment confirmation pending.", { exact: true }).waitFor();
  await page.locator("#closeInvoiceDetail").click();
  await invoices.nth(1).click();
  await page.locator("#openInvoicePayment").click();
  await page.locator("#markInvoicePaid").click();
  await page.locator("#invoicePaymentNotice").getByText("Payment confirmation pending.", { exact: true }).waitFor();
  await page.locator("#closeInvoiceDetail").click();
  await invoices.nth(0).click();
  await page.locator("#openInvoicePayment").click();
  assert.equal(await page.locator("#markInvoicePaid")[renderedText](), "Retry payment");
  h.update((data) => {
    required(data.entries.find((row) => row.commission_id === first)).gross_amount = "9401";
  });
  await h.notice("commission", first);
  await page.waitForFunction(() => {
    const title = document.querySelector("#invoiceDetailTitle");
    if (!title) throw Error("Expected #invoiceDetailTitle");
    return /9,401/.test(String(title.textContent));
  });
  assert.equal(h.writes, 2);
  h.update((data) => {
    const row = required(data.entries.find((row) => row.commission_id === first));
    row.status = "received";
    row.received_on = today;
  });
  await h.notice("commission_payment", first);
  await page.waitForFunction(() => {
    const payment = document.querySelector<HTMLElement>("#invoicePayment");
    if (!payment) throw Error("Expected #invoicePayment");
    return payment.hidden;
  });
  await page.locator("#closeInvoiceDetail").click();
  await page.locator("[data-invoice]").filter({ hasText: "Demo Bay" }).click();
  await page.locator("#openInvoicePayment").click();
  assert.equal(await page.locator("#markInvoicePaid")[renderedText](), "Retry payment");
  assert.equal(h.writes, 2);
});
test("deep link, reduced motion and authentication loss keep the screen contract", async (t) => {
  const h = await open(t, {
    width: 390,
    reducedMotion: "reduce",
    query: "&invoice=00000000-0000-4000-8000-000000000002",
  });
  await h.page.waitForFunction(() => document.querySelector("#invoiceDetail"));
  assert.equal(await h.page.locator("#invoiceDetail .v2-pane-eyebrow")[renderedText](), "Demo Oak Purchase");
  const motion = await h.page.locator("#invoiceDetail:modal").evaluate((node) => getComputedStyle(node).animationName);
  assert.equal(motion, "none");
  await h.page.screenshot({ path: new URL("out/test-artifacts/w15/reduced-motion-390.png", root).pathname });
  await h.page.locator("#closeInvoiceDetail").click();
  h.setDenied(true);
  await h.page.locator("#appSyncRefresh").click();
  await h.page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
  assert.equal(await h.page.locator("[data-invoice]").count(), 0);
  assert.deepEqual(h.errors, []);
});
const awaitingDeal = "00000000-0000-4000-8000-000000000006";
for (const [key, title] of [
  ["00000000-0000-4000-8000-000000000002", "Demo Oak Purchase"],
  [`awaiting:${awaitingDeal}`, "Demo Meadow Renewal"],
] as const)
  test(`signing in after expiry reopens ${title} from a fresh authorized read`, async (t) => {
    const target = `/invoices?invoice=${encodeURIComponent(key)}`;
    const data = invoiceTrackerFixture(today);
    required(data.entries.find((row) => row.name === "Demo Meadow Renewal")).deal_id = awaitingDeal;
    const h = await open(t, { data, query: `&invoice=${encodeURIComponent(key)}`, liveNotices: true });
    const drawer = h.page.locator("#invoiceDetail .v2-pane-eyebrow");
    await drawer.getByText(title, { exact: true }).waitFor();

    h.setDenied(true);
    await h.notice("deal", required(data.entries.find((row) => row.name === title)).deal_id);
    await h.page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
    assert.equal(await h.page.getByText(title, { exact: true }).count(), 0);
    const reads = h.reads;
    h.update((data) => {
      required(data.entries.find((row) => row.name === title)).name = `${title} Updated`;
    });

    await h.page.getByRole("link", { name: "Sign in again" }).click();
    assert.deepEqual(h.signInDestinations, [target]);
    await h.page.getByRole("link", { name: "Continue to workspace" }).click();
    await drawer.getByText(`${title} Updated`, { exact: true }).waitFor();
    assert.ok(h.reads > reads);
    assert.deepEqual(h.errors, []);
  });

test("a computer opens the first invoice beside the table on arrival, once, without taking focus", async (t) => {
  const wide = await open(t, { width: 1440 });
  const first = await wide.page.locator("[data-invoice]").first().getAttribute("data-invoice");
  await wide.page.locator("#invoiceDetail").waitFor();
  assert.equal(await wide.page.locator('[data-invoice][aria-current="true"]').getAttribute("data-invoice"), first);
  assert.equal(await wide.page.evaluate(() => Boolean(document.activeElement?.closest("#invoiceDetail"))), false);
  await wide.page.locator("#closeInvoiceDetail").click();
  await wide.page.locator("#appSyncRefresh").click();
  await wide.page.waitForFunction(() => {
    const refresh = document.querySelector("#appSyncRefresh");
    if (!refresh) throw Error("Expected #appSyncRefresh");
    return refresh.textContent?.includes("Updated");
  });
  assert.equal(await wide.page.locator("#invoiceDetail").count(), 0);
  const narrow = await open(t, { width: 1024 });
  await narrow.page.locator("[data-invoice]").first().waitFor();
  assert.equal(await narrow.page.locator("#invoiceDetail").count(), 0);
});

test("unsafe session return destinations sign in to the local invoice list", async (t) => {
  // Below 1280px nothing opens on arrival, so any open invoice would have come from the return destination.
  const h = await open(t, { width: 1024 });
  for (const target of [
    "/invoices?invoice=",
    "//other.example/invoices",
    "https://other.example/invoices",
    "%2Finvoices",
    "javascript:void(0)",
    "/invoices?invoice=%300000000-0000-4000-8000-000000000002",
    "/invoices?invoice=00000000-0000-4000-8000-000000000002&invoice=duplicate",
  ]) {
    await h.page.goto(`http://localhost/public-shell/session-ended.html?return_to=${encodeURIComponent(target)}`);
    await h.page.getByRole("link", { name: "Sign in again" }).click();
    assert.equal(h.signInDestinations.at(-1), "/invoices", target);
    await h.page.getByRole("link", { name: "Continue to workspace" }).click();
    assert.equal(h.page.url(), "http://localhost/invoices?mode=live");
    await h.page.locator("[data-invoice]").first().waitFor();
    assert.equal(await h.page.locator("#invoiceDetail").count(), 0);
  }
  assert.deepEqual(h.errors, []);
});

for (const width of [1440, 390])
  test(`Home invoice attention fits ${width}px`, async (t) => {
    const h = await open(t, { home: true, width });
    const overflow = await h.page.evaluate(() => ({
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
      offenders: [...document.querySelectorAll("body *")]
        .filter((node) => node.getBoundingClientRect().right > innerWidth + 1)
        .map((node) => ({ id: node.id, cls: String(node.className), right: node.getBoundingClientRect().right }))
        .slice(0, 12),
    }));
    assert.ok(overflow.scroll <= overflow.width, JSON.stringify(overflow));
    await h.page.screenshot({ path: new URL(`out/test-artifacts/w15/home-attention-${width}.png`, root).pathname });
    assert.deepEqual(h.errors, []);
  });

test("status controls reconcile unpaid aging before showing Paid or Awaiting invoice", async (t) => {
  const { page } = await open(t);
  for (const status of ["paid", "awaiting"]) {
    await page.locator('#invoiceAging [data-age="3"]').click();
    await page.locator(`[data-status="${status}"]`).click();
    assert.equal(await page.locator("[data-invoice]").count(), 1);
    assert.equal(await page.locator("#invoiceFiltered")[renderedText](), "");
  }
});
test("owner scope survives an empty snapshot result", async (t) => {
  const h = await open(t);
  await h.page.locator('#invoiceOwner [data-owner="dell"]').click();
  h.update((data) => {
    data.entries = data.entries.filter((row) => row.owner !== "dell");
  });
  await h.page.locator("#appSyncRefresh").click();
  await h.page.waitForFunction(() => {
    const rows = document.querySelector("#invoiceRows");
    if (!rows) throw Error("Expected #invoiceRows");
    return rows.textContent?.includes("No invoices match");
  });
  assert.equal(await h.page.locator('#invoiceOwner [data-owner="dell"]').getAttribute("aria-pressed"), "true");
  assert.equal(await h.page.locator("[data-invoice]").count(), 0);
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`invoice rows distinguish amounts owed from deal commission at ${width}px`, async (t) => {
    const data = invoiceTrackerFixture(today);
    const awaiting = required(data.entries[5]);
    data.entries.push(
      Object.assign(
        { ...awaiting },
        {
          deal_id: "demo-unconfirmed-deal",
          name: "Demo Aardvark",
          closed_on: null,
          suggested_amount: "800.00",
        },
      ),
      { ...awaiting, deal_id: "demo-earlier-deal", name: "Demo Alder", closed_on: "2025-08-20" },
      Object.assign(
        { ...awaiting },
        {
          deal_id: "demo-recorded-commission",
          name: "Demo Juniper",
          closed_on: null,
          deal_commission: "3300.00",
        },
      ),
      {
        ...awaiting,
        deal_id: "demo-imported-invoice",
        name: "Demo Imported Invoice",
        invoiced_on: "2026-06-05",
        deal_commission: "4250.50",
      },
    );
    data.your_take_by_deal = { "demo-imported-invoice": "2850.00", "demo-recorded-commission": "2100.00" };
    const { page } = await open(t, { data, width, height });
    const rows = page.locator("#invoiceRows [data-invoice]");
    await page.locator('[data-status="unpaid"]').click();
    assert.equal(await page.locator("#invoiceOwedLabel")[renderedText](), "Recorded unpaid balance");
    assert.equal(await page.locator("#invoiceOwed")[renderedText](), "$47,600.00");
    const imported = rows.filter({ hasText: "Demo Imported Invoice" });
    for (const phrase of ["Amount not recorded", "Deal commission $4,250.50", "Your take $2,850.00"])
      assert.match(await imported[renderedText](), new RegExp(phrase.replaceAll("$", "\\$")));
    await page.locator('[data-status="awaiting"]').click();
    assert.deepEqual(await rows.locator(".v2-row-title").allTextContents(), [
      "Demo Meadow Renewal",
      "Demo Alder",
      "Demo Juniper",
      "Demo Aardvark",
    ]);
    assert.match(await rows.first()[renderedText](), /Closed Sep 25/);
    assert.match(await rows.first()[renderedText](), /7 days since close/);
    if (width === 390) {
      assert.equal(await rows.first().locator(".invoice-sub-closed")[renderedText](), " · Closed Sep 25");
      assert.equal(
        await rows.filter({ hasText: "Demo Alder" }).locator(".invoice-sub-closed")[renderedText](),
        " · Closed Aug 20, 2025",
      );
    }
    const commissionOnly = rows.filter({ hasText: "Demo Juniper" });
    assert.match(await commissionOnly[renderedText](), /Deal commission \$3,300\.00/);
    assert.match(await commissionOnly[renderedText](), /Your take \$2,100\.00/);
  });

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const) {
    test(`invoice amounts and drawer at ${width}px in ${theme}`, async (t) => {
      const h = await open(t, { width, theme, reducedMotion: "reduce" });
      const { page } = h;
      const totals = page.locator("#invoiceTotals");
      const owed = totals;
      const age = page.locator('#invoiceAging [data-age="0"]');
      const rows = page.locator("[data-invoice]");
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.match(await owed[renderedText](), /^Owed/);
      assert.equal(await page.locator("#invoiceOwed")[renderedText](), "$47,600.00");
      const ledger = page.getByRole("region", { name: "Invoice ledger" });
      assert.equal(
        await ledger.getByText("Overdue first. Confirmed closings first.", { exact: true }).isVisible(),
        true,
      );
      assert.equal(await ledger.getAttribute("aria-describedby"), "invoiceOrder");
      await page.locator('[data-status="paid"]').click();
      assert.equal(await rows.count(), 1);
      assert.match(await rows[renderedText](), /\$6,500.00/);

      await page.locator('[data-status="awaiting"]').click();
      const awaiting = await rows[renderedText]();
      assert.equal(awaiting.match(/Awaiting invoice/g)?.length, 1);
      assert.equal(await rows.locator(".row-money").textContent(), "—");
      assert.equal(await rows.locator(".row-date").textContent(), "Closed Sep 25, 2026");
      assert.equal(await rows.locator(".row-age").textContent(), "7 days since close");
      assert.doesNotMatch(awaiting, /days outstanding/);
      assert.match(await rows[renderedText](), /Joe/);
      assert.equal(await page.locator('#invoiceOwner [data-owner="dell"]')[renderedText](), "Dell");

      h.update((data) => {
        const known = { ...required(data.entries[0]), gross_amount: "42.20" };
        const awaiting = required(data.entries[5]);
        data.entries = [
          known,
          awaiting,
          {
            ...awaiting,
            deal_id: "demo-no-amount",
            name: "Demo Missing Amount",
            owner: "dell",
            invoiced_on: "2026-09-25",
          },
        ];
      });
      await page.locator("#clearInvoiceFilters").click();
      await page.locator("#appSyncRefresh").click();
      await page.waitForFunction(() => document.querySelectorAll("[data-invoice]").length === 3);
      assert.equal(await page.locator("#invoiceOwed")[renderedText](), "$42.20");
      assert.match(await owed[renderedText](), /1 without a recorded amount/);
      assert.equal(await age.getByText("$42.20", { exact: true }).isVisible(), true);
      assert.equal(
        await page
          .getByRole("button", {
            name: "0–30 days, $42.20, 2 invoices · 1 without a recorded amount",
            exact: true,
          })
          .count(),
        1,
      );

      await page.locator('#invoiceOwner [data-owner="dell"]').click();
      assert.equal(await page.locator("#invoiceOwed")[renderedText](), "—");
      assert.doesNotMatch(await owed[renderedText](), /\$/);
      assert.equal(await age.getAttribute("aria-label"), "0–30 days, —, 1 invoice · 1 without a recorded amount");
      assert.match(await age[renderedText](), /—/);
      assert.match(await rows[renderedText](), /Dell/);
      assert.match(await rows[renderedText](), /Amount not recorded/);
      const pageTitle = required(await page.getByRole("heading", { level: 1, name: "Invoices" }).boundingBox());
      const tabs = required(await page.locator("#invoiceTabs").boundingBox());
      assert.ok(
        pageTitle.y + pageTitle.height <= tabs.y || pageTitle.x + pageTitle.width <= tabs.x,
        "Invoices title reads before its tabs",
      );

      const evidence = new URL("out/test-artifacts/w15/", root);
      await mkdir(evidence, { recursive: true });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: new URL(`amounts-${width}-${theme}.png`, evidence).pathname });
      await rows.click();
      assert.equal(await page.locator("#invoiceDetailTitle")[renderedText](), "—");
      assert.equal(await page.locator("#invoiceDue")[renderedText](), "—");
      const drawer = page.locator("#invoiceDetail");
      const close = drawer.getByRole("button", { name: "Close invoice" });
      const openDeal = drawer.getByRole("link", { name: "Open deal", exact: true });
      assert.equal(await drawer.getByRole("button", { name: "Mark paid" }).isVisible(), false);
      await page.screenshot({ path: new URL(`missing-amount-${width}-${theme}.png`, evidence).pathname });
      await page.setViewportSize({ width, height: 360 });
      await close.focus();
      const panel = required(await drawer.boundingBox());
      const heading = drawer.locator(".v2-pane-band");
      const header = await heading.boundingBox();
      const scroll = await drawer.locator(".v2-pane-body").evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        return node.scrollTop;
      });
      assert.ok(scroll > 0);
      await page.screenshot({ path: new URL(`scrolled-${width}-${theme}.png`, evidence).pathname });

      assert.deepEqual(await heading.boundingBox(), header);
      const box = required(await close.boundingBox());
      assert.ok(box.x + box.width <= panel.x + panel.width, "close fits inside the pane");
      assert.equal(await openDeal.getAttribute("href"), "/deals?deal=demo-no-amount");
      assert.deepEqual(h.errors, []);
    });
  }
test("an unpaid amount recorded as zero still displays as money", async (t) => {
  const h = await open(t);
  h.update((data) => {
    data.entries = [{ ...required(data.entries[1]), gross_amount: "0" }];
  });
  await h.page.locator("#appSyncRefresh").click();
  await h.page.waitForFunction(() => document.querySelectorAll("[data-invoice]").length === 1);
  assert.equal(await h.page.locator("#invoiceOwed")[renderedText](), "$0.00");
  assert.equal(await h.page.locator(".row-money")[renderedText](), "$0.00");
  const bucket = h.page.getByRole("button", { name: "31–60 days, $0.00, 1 invoice", exact: true });
  assert.equal(await bucket.getByText("$0.00", { exact: true }).isVisible(), true);
});
test("payment uncertainty offers explicit immutable replay across close, live refresh and reload", async (t) => {
  const h = await open(t, { receipt: "pending", liveNotices: true }),
    page = h.page;
  const key = await page.locator("[data-invoice]").first().getAttribute("data-invoice");
  await page.locator("[data-invoice]").first().click();
  await page.locator("#openInvoicePayment").click();
  await page.locator("#invoicePaidDate").fill("2026-09-30");
  await page.locator("#markInvoicePaid").click();
  await page.waitForFunction(() => {
    const button = document.querySelector("#markInvoicePaid");
    if (!button) throw Error("Expected #markInvoicePaid");
    return button.textContent === "Retry payment";
  });
  await page.locator("#closeInvoiceDetail").click();
  await page.locator(`[data-invoice="${key}"]`).click();
  await page.locator("#openInvoicePayment").click();
  assert.equal(await page.locator("#invoicePaidDate").inputValue(), "2026-09-30");
  h.update((data) => {
    required(data.entries.find((row) => row.commission_id === key)).gross_amount = "9401";
  });
  await h.notice("commission", key);
  await page.waitForFunction(() => {
    const title = document.querySelector("#invoiceDetailTitle");
    if (!title) throw Error("Expected #invoiceDetailTitle");
    return /9,401/.test(String(title.textContent));
  });
  assert.equal(h.writes, 1);
  assert.equal(await page.locator("#markInvoicePaid").isEnabled(), true);
  await page.reload();
  await page.locator(`[data-invoice="${key}"]`).click();
  await page.locator("#openInvoicePayment").click();
  assert.equal(await page.locator("#invoicePaidDate").inputValue(), "2026-09-30");
  assert.equal(await page.locator("#invoicePaidDate").isDisabled(), true);
  h.setReceipt("ok");
  await page.locator("#markInvoicePaid").click();
  await page.waitForFunction(() => {
    const payment = document.querySelector<HTMLElement>("#invoicePayment");
    if (!payment) throw Error("Expected #invoicePayment");
    return payment.hidden;
  });
  assert.equal(h.writes, 2);
  assert.deepEqual(h.attempts[1], h.attempts[0]);
  assert.deepEqual(h.errors, []);
});
test("copied invoice without a change stamp stays visible and can be marked paid", async (t) => {
  const data = invoiceTrackerFixture(today);
  const copied = required(data.entries.find((row) => row.name === "Demo Harbor Renewal"));
  copied.base_version = null;
  const fixture = createInvoiceFixture({ entries: data.entries, today: () => today });
  const before = await fixture.getInvoiceTracker();
  const attempts: Record<string, unknown>[] = [];
  const { page } = await open(t, {
    engine: async (request) => {
      if (request.method === "GET") {
        return Response.json(attempts.length < 2 ? before : await fixture.getInvoiceTracker());
      }
      assert.equal(new URL(request.url).pathname, "/api/engine/invoices/mark-paid");
      const args = await request.json();
      attempts.push(args);
      const receipt = await fixture.markInvoicePaid(args);
      return attempts.length === 1
        ? new Response(null, { status: 502 })
        : Response.json({ ...receipt, replayed: true });
    },
  });

  const rows = page.locator("[data-invoice]");
  assert.equal(await rows.count(), data.entries.length, required(await page.locator("#invoiceNotice").textContent()));
  const row = page.getByRole("button", { name: /Demo Harbor Renewal/ });
  await row.click();
  await page.locator("#openInvoicePayment").click();
  await page.getByLabel("Paid on").fill(today);
  await page.locator("#markInvoicePaid").click();
  await page.getByRole("button", { name: "Retry payment" }).waitFor();
  assert.equal(attempts.length, 1);
  assert.equal(required(attempts[0]).base_version, null);
  assert.equal(required(attempts[0]).commission_id, copied.commission_id);
  await page.reload();
  await row.click();
  await page.locator("#openInvoicePayment").click();
  await page.getByRole("button", { name: "Retry payment" }).click();
  await row.getByText("Paid", { exact: true }).waitFor();
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  await page.reload();
  await row.getByText("Paid", { exact: true }).waitFor();
  assert.equal(await rows.count(), data.entries.length);
});

test("engine receipt confirms one payment even while tracker reads are stale", async (t) => {
  const data = invoiceTrackerFixture(today);
  required(data.entries.find((row) => row.name === "Demo Cedar Expansion")).gross_amount = null;
  const fixture = createInvoiceFixture({ entries: data.entries, today: () => today });
  const before = await fixture.getInvoiceTracker();
  const attempts: Record<string, unknown>[] = [];
  const engine = async (request: Request) => {
    if (request.method === "GET") return Response.json(before);
    assert.equal(new URL(request.url).pathname, "/api/engine/invoices/mark-paid");
    assert.equal(request.headers.get("x-carr-csrf"), "synthetic-session");
    const args = await request.json();
    attempts.push(args);
    const receipt = await fixture.markInvoicePaid(args);
    return attempts.length === 1 ? new Response(null, { status: 502 }) : Response.json({ ...receipt, replayed: true });
  };
  const { page, errors } = await open(t, { engine });
  assert.equal(await page.locator("[data-invoice]").count(), before.entries.length);
  for (const row of before.entries) {
    const invoice = page.locator("[data-invoice]").filter({ has: page.getByText(String(row.name), { exact: true }) });
    await invoice.click();
    assert.equal(await page.locator("#invoiceDetail .v2-pane-eyebrow")[renderedText](), row.name);
    assert.equal(await page.getByRole("button", { name: "Mark paid" }).isVisible(), row.status === "invoiced");
    await page.getByRole("button", { name: "Close invoice" }).click();
  }
  const invoice = page.locator("[data-invoice]").filter({ hasText: "Demo Cedar Expansion" });
  await invoice.click();
  await page.locator("#openInvoicePayment").click();
  await page.clock.setSystemTime(new Date(`${today}T04:30:00Z`));
  await page.evaluate(() => {
    const refresh = document.querySelector<HTMLElement>("#appSyncRefresh");
    if (!refresh) throw Error("Expected #appSyncRefresh");
    return refresh.click();
  });
  const date = page.locator("#invoicePaidDate");
  await page.waitForFunction(() => {
    const date = document.querySelector<HTMLInputElement>("#invoicePaidDate");
    if (!date) throw Error("Expected #invoicePaidDate");
    return date.max === "2026-10-01";
  });
  const invoiced = required(before.entries.find((row) => row.name === "Demo Cedar Expansion")).commission_invoiced_on;
  assert.equal(await date.getAttribute("min"), invoiced);
  for (const invalid of ["2026-01-01", today]) {
    await date.fill(invalid);
    await page.locator("#markInvoicePaid").click();
    assert.equal(await date.evaluate((input: HTMLInputElement) => input.validity.valid), false);
  }
  assert.deepEqual<typeof attempts>(attempts, []);
  await date.fill("2026-09-30");
  await page.locator("#markInvoicePaid").click();
  await page.getByRole("button", { name: "Retry payment" }).click();
  await page.locator("#invoiceDetailStatus").getByText("Paid", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator("#invoiceTimeline dt").allTextContents(), [
    "Deal closed",
    "Invoice sent",
    "Payment received",
  ]);
  assert.equal(await page.locator('#invoiceTimeline time[datetime="2026-09-30"]')[renderedText](), "Sep 30, 2026");
  assert.equal(await page.locator("#invoicePayment").isVisible(), false);
  assert.equal(await page.locator("[data-invoice]").count(), before.entries.length);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  const sent = required(attempts[0]);
  const saved = required(
    (await fixture.getInvoiceTracker()).entries.find((row) => row.commission_id === sent.commission_id),
  );
  assert.equal(saved.base_version, Number(sent.base_version) + 1);
  assert.equal(saved.received_on, "2026-09-30");
  assert.deepEqual(errors, []);
  const evidence = new URL("out/test-artifacts/w15/", root);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: new URL("engine-payment.png", evidence).pathname });
  await page.getByRole("button", { name: "Close invoice" }).click();
  await page.locator('[data-status="paid"]').click();
  assert.equal(await invoice.isVisible(), true);
});
for (const earlyPaid of [false, true])
  test(
    earlyPaid
      ? "a refresh before the engine receipt cannot let an older read undo Paid"
      : "a delayed payment check for another invoice cannot overwrite a confirmed row",
    async (t) => {
      const data = invoiceTrackerFixture(today);
      const first = required(data.entries.find((row) => row.name === "Demo Cedar Expansion"));
      const second = required(data.entries.find((row) => row.name === "Demo Bay Relocation"));
      const firstWrite = Promise.withResolvers<void>();
      const secondRead = Promise.withResolvers<void>();
      const confirmFirst = Promise.withResolvers<void>();
      const finishSecondRead = Promise.withResolvers<void>();
      const secondWrite = Promise.withResolvers<void>();
      const finishSecondWrite = Promise.withResolvers<Response>();
      let delayRead = false;
      const { page } = await open(t, {
        engine: async (request) => {
          if (request.method === "GET") {
            const snapshot = structuredClone(data);
            if (delayRead) {
              delayRead = false;
              if (!earlyPaid)
                required(snapshot.entries.find((row) => row.commission_id === first.commission_id)).gross_amount =
                  "9400";
              secondRead.resolve();
              await finishSecondRead.promise;
            }
            return Response.json(snapshot);
          }
          const args = await request.json();
          if (args.commission_id === first.commission_id) {
            firstWrite.resolve();
            await confirmFirst.promise;
            Object.assign(first, {
              status: "received",
              base_version: 2,
              received_on: args.received_on,
              gross_amount: "9401",
            });
            return Response.json({ ok: true, id: first.commission_id, base_version: 2, received_on: args.received_on });
          }
          assert.equal(args.commission_id, second.commission_id);
          secondWrite.resolve();
          return finishSecondWrite.promise;
        },
      });
      const invoice = (id: string | null) => page.locator(`[data-invoice="${id}"]`);
      const markPaid = page.getByRole("button", { name: "Mark paid" });
      const close = page.getByRole("button", { name: "Close invoice" });
      await invoice(first.commission_id).click();
      await markPaid.click();
      await page.locator("#markInvoicePaid").click();
      await firstWrite.promise;
      if (!earlyPaid) {
        confirmFirst.resolve();
        await invoice(first.commission_id).getByText("$9,401.00", { exact: true }).waitFor();
      }
      await close.click();
      await invoice(second.commission_id).click();
      delayRead = true;
      await markPaid.click();
      await page.locator("#markInvoicePaid").click();
      await secondRead.promise;
      if (earlyPaid) {
        Object.assign(first, { status: "received", base_version: 2, received_on: today, gross_amount: "9401" });
        second.gross_amount = "7200";
        await page.evaluate(() => {
          const refresh = document.querySelector<HTMLElement>("#appSyncRefresh");
          if (!refresh) throw Error("Expected #appSyncRefresh");
          return refresh.click();
        });
        await invoice(second.commission_id).getByText("$7,200.00", { exact: true }).waitFor();
        const receipt = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/mcp" &&
            response.request().postDataJSON().params.name === "record-commission-receipt",
        );
        confirmFirst.resolve();
        await receipt;
        await invoice(first.commission_id).getByText("$9,401.00", { exact: true }).waitFor();
      }
      finishSecondRead.resolve();
      await secondWrite.promise;
      try {
        const amount = "$7,200.00";
        assert.equal(
          await page.locator("#invoiceDetail").getByRole("heading", { level: 2, name: amount, exact: true }).count(),
          1,
        );
        await close.click();
        await invoice(first.commission_id).click();
        assert.equal(await page.locator("#invoiceDetailStatus")[renderedText](), "Paid");
        assert.equal(await markPaid.isVisible(), false);
        assert.equal(await invoice(first.commission_id).getByText("$9,401.00", { exact: true }).count(), 1);
        first.gross_amount = "9402";
        await page.evaluate(() => {
          const refresh = document.querySelector<HTMLElement>("#appSyncRefresh");
          if (!refresh) throw Error("Expected #appSyncRefresh");
          return refresh.click();
        });
        await invoice(first.commission_id).getByText("$9,402.00", { exact: true }).waitFor();
      } finally {
        finishSecondWrite.resolve(new Response(null, { status: 502 }));
      }
    },
  );

for (const paid of [true, false])
  test(
    paid
      ? "a stale payment preflight leaves a newer Paid refresh in place without writing"
      : "a newer unpaid amount requires another confirmation",
    async (t) => {
      const data = invoiceTrackerFixture(today);
      const invoice = required(data.entries.find((row) => row.name === "Demo Cedar Expansion"));
      const preflightStarted = Promise.withResolvers<void>();
      const releasePreflight = Promise.withResolvers<void>();
      const releaseWrite = Promise.withResolvers<Response>();
      let holdPreflight = false;
      const { page, errors } = await open(t, {
        engine: async (request) => {
          if (request.method === "POST") return releaseWrite.promise;
          const snapshot = structuredClone(data);
          if (holdPreflight) {
            holdPreflight = false;
            preflightStarted.resolve();
            await releasePreflight.promise;
          }
          return Response.json(snapshot);
        },
      });
      await page.locator(`[data-invoice="${invoice.commission_id}"]`).click();
      const writes: Record<string, unknown>[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname !== "/mcp") return;
        const { name, arguments: args } = request.postDataJSON().params;
        if (name === "record-commission-receipt") writes.push(args);
      });
      const markPaid = page.getByRole("button", { name: "Mark paid" });
      try {
        holdPreflight = true;
        await markPaid.click();
        await page.locator("#markInvoicePaid").click();
        await preflightStarted.promise;
        Object.assign(invoice, { base_version: 2, gross_amount: "9401" });
        if (paid) Object.assign(invoice, { status: "received", received_on: today });
        await page.evaluate(() => {
          const refresh = document.querySelector<HTMLElement>("#appSyncRefresh");
          if (!refresh) throw Error("Expected #appSyncRefresh");
          return refresh.click();
        });
        await page
          .locator("#invoiceDetail")
          .getByRole("heading", { level: 2, name: "$9,401.00", exact: true })
          .waitFor();

        releasePreflight.resolve();
        if (paid) {
          await page.waitForFunction(() => {
            const button = document.querySelector<HTMLButtonElement>("#markInvoicePaid");
            if (!button) throw Error("Expected #markInvoicePaid");
            if (!button.disabled) return true;
            const notice = document.querySelector("#invoicePaymentNotice");
            if (!notice) throw Error("Expected #invoicePaymentNotice");
            return notice.textContent === "Confirming payment…";
          });
          assert.equal(await page.locator("#invoiceDetailStatus")[renderedText](), "Paid");
          assert.equal(await markPaid.isVisible(), false);
          assert.deepEqual(writes, []);
        } else {
          await page
            .locator("#invoicePaymentNotice")
            .getByText(/Invoice changed/)
            .waitFor();
          assert.deepEqual<typeof writes>(writes, []);
          const sent = page.waitForRequest(
            (request) =>
              new URL(request.url()).pathname === "/mcp" &&
              request.postDataJSON().params.name === "record-commission-receipt",
          );
          await page.locator("#markInvoicePaid").click();
          await sent;
          assert.deepEqual(
            writes.map((args) => args.base_version),
            [2],
          );
          assert.equal(
            await page
              .locator("#invoiceDetail")
              .getByRole("heading", { level: 2, name: "$9,401.00", exact: true })
              .count(),
            1,
          );
        }
        assert.deepEqual(errors, []);
      } finally {
        releasePreflight.resolve();
        releaseWrite.resolve(new Response(null, { status: 502 }));
      }
    },
  );

test("only a read started after an uncertain save can clear Retry", async (t) => {
  const data = invoiceTrackerFixture(today);
  const invoice = required(data.entries.find((row) => row.name === "Demo Cedar Expansion"));
  const other = required(data.entries.find((row) => row.name === "Demo Bay Relocation"));
  const readStarted = Promise.withResolvers<void>();
  const releaseRead = Promise.withResolvers<void>();
  const freshRead = Promise.withResolvers<InvoiceSnapshot>();
  let holdRead = false;
  let saved: { id: unknown; base_version: number; received_on: unknown } | undefined;
  const { page } = await open(t, {
    engine: async (request) => {
      if (request.method === "POST") {
        const { commission_id, base_version, received_on } = await request.json();
        saved = { id: commission_id, base_version: base_version + 1, received_on };
        return new Response(null, { status: 502 });
      }
      let answer = structuredClone(data);
      if (holdRead) {
        holdRead = false;
        readStarted.resolve();
        await releaseRead.promise;
        const write = required(saved);
        Object.assign(required(answer.entries.find((row) => row.commission_id === write.id)), {
          status: "received",
          base_version: write.base_version,
          received_on: write.received_on,
        });
        required(answer.entries.find((row) => row.commission_id === other.commission_id)).gross_amount = "7200";
      } else if (saved) {
        answer = await freshRead.promise;
      }
      return Response.json(answer);
    },
  });
  await page.locator(`[data-invoice="${invoice.commission_id}"]`).click();
  const refresh = () =>
    page.evaluate(() => {
      const refresh = document.querySelector<HTMLElement>("#appSyncRefresh");
      if (!refresh) throw Error("Expected #appSyncRefresh");
      return refresh.click();
    });
  holdRead = true;
  await refresh();
  await readStarted.promise;
  const receipt = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/mcp" &&
      response.request().postDataJSON().params.name === "record-commission-receipt",
  );
  await page.locator("#openInvoicePayment").click();
  await page.locator("#markInvoicePaid").click();
  await receipt;
  releaseRead.resolve();
  await page.locator(`[data-invoice="${other.commission_id}"]`).getByText("$7,200.00", { exact: true }).waitFor();
  assert.equal(await page.locator("#invoiceDetailStatus")[renderedText](), "Overdue");
  const retry = page.getByRole("button", { name: "Retry payment" });
  await retry.waitFor();
  assert.equal(await retry.isEnabled(), true);
  const write = required(saved);
  Object.assign(invoice, { status: "received", base_version: write.base_version, received_on: write.received_on });
  freshRead.resolve(data);
  await refresh();
  await page.locator("#invoiceDetailStatus").getByText("Paid", { exact: true }).waitFor();
  assert.equal(await retry.isVisible(), false);
});

test("hung payment becomes recoverable after the write deadline without an automatic write", async (t) => {
  const h = await open(t, { receipt: "hung" });
  await h.page.locator("[data-invoice]").first().click();
  await h.page.locator("#openInvoicePayment").click();
  const sent = h.page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/mcp" &&
      request.postDataJSON()?.params?.name === "record-commission-receipt",
  );
  await h.page.locator("#markInvoicePaid").click();
  await sent;
  await h.page.clock.runFor(11000);
  await h.page.waitForFunction(() => {
    const button = document.querySelector("#markInvoicePaid");
    if (!button) throw Error("Expected #markInvoicePaid");
    return button.textContent === "Retry payment";
  });
  assert.equal(h.writes, 1);
  assert.equal(await h.page.locator("#markInvoicePaid").isEnabled(), true);
});
test("phone focus survives automatic invoice removal and filtered-out row repaint", async (t) => {
  const h = await open(t, { width: 320, liveNotices: true }),
    page = h.page;
  await page.locator("[data-invoice]").first().click();
  h.update((data) => {
    data.entries = data.entries.filter((row) => row.name !== "Demo Cedar Expansion");
  });
  await h.notice("deal", "demo-invoice-deal-4");
  await page.waitForFunction(() => !document.querySelector("#invoiceDetail"));
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("#appSyncRefresh")), true);
  await page.locator("[data-invoice]").first().focus();
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#invoiceSearch");
    if (!input) throw Error("Expected #invoiceSearch");
    input.value = "no match";
    input.dispatchEvent(new Event("input"));
  });
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("#appSyncRefresh")), true);
});
test("large and aggregate currency values fit 320px with unavailable web fonts", async (t) => {
  const h = await open(t, { width: 320 }),
    page = h.page;
  for (const amount of ["1000000", "10000000", "999999999999.99"]) {
    h.update((data) => {
      for (const row of data.entries) if (row.commission_id) row.gross_amount = amount;
    });
    await page.locator("#appSyncRefresh").click();
    await page.waitForFunction((value) => {
      const money = document.querySelector(".row-money");
      if (!money) throw Error("Expected .row-money");
      return money.textContent?.includes(Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 }));
    }, amount);
    const check = () =>
      page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
        agingAmountsFit: [...document.querySelectorAll("#invoiceAging button")].every((bucket) => {
          const text = document.createRange();
          const range = bucket.querySelector(".invoice-age-label");
          if (!range) throw Error("Expected an aging label");
          text.selectNodeContents(range);
          const label = text.getBoundingClientRect();
          const total = bucket.querySelector("strong");
          if (!total) throw Error("Expected an aging amount");
          text.selectNodeContents(total);
          const amount = text.getBoundingClientRect();
          return (
            (label.right <= amount.left + 1 || label.bottom <= amount.top + 1) &&
            amount.right <= bucket.getBoundingClientRect().right + 1
          );
        }),
        offenders: [...document.querySelectorAll("#invoiceOwed, .invoice-age strong, .row-money, #invoiceDetailTitle")]
          .filter((node) => node.getClientRects().length && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent),
      }));
    let result = await check();
    assert.equal(result.scroll <= result.width, true, JSON.stringify(result));
    assert.deepEqual(result.offenders, []);
    assert.equal(result.agingAmountsFit, true, "aging ranges and amounts fit without overlap");
    await page.locator("[data-invoice]").first().click();
    result = await check();
    assert.deepEqual(result.offenders, []);
    await page.locator("#closeInvoiceDetail").click();
  }
});

test("the phone ledger and reading pane show the partner's deal take", async (t) => {
  const data = invoiceTrackerFixture(today);
  data.your_take_by_deal = { [String(required(data.entries[3]).deal_id)]: "4125.00" };
  const { page } = await open(t, { data, width: 390 });
  const row = page.locator("[data-invoice]").first();
  const label = "Your take $4,125.00 (deal)";
  assert.ok(required(await row.getAttribute("aria-label")).includes(label));
  assert.ok(await row.locator(".invoice-sub").evaluate((line) => line.scrollWidth <= line.clientWidth));
  await row.click();
  await page.locator("#invoiceDetail").getByText(label, { exact: true }).waitFor();
});

test("a closed deal can record its first installment while splits are pending", async (t) => {
  const data = invoiceTrackerFixture(today);
  const row = required(data.entries.find((entry) => !entry.commission_id));
  row.suggested_amount = "2000.00";
  const id = "00000000-0000-4000-8000-000000002141";
  data.invoice_status_by_deal = {
    [String(row.deal_id)]: {
      invoiced_on: null,
      schedule: "unknown",
      received: "none",
      allocation: "pending",
      allocation_label: "split pending",
    },
  };
  const { page } = await open(t, { data, width: 1280, theme: "light" });
  const attempts: Record<string, unknown>[] = [];
  await page.route(`**/api/engine/deals/${row.deal_id}/commission-installments`, async (route) => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.fulfill({ status: 422, json: { error: "due_date_before_invoice" } });
    Object.assign(row, {
      commission_id: id,
      gross_amount: "1250.50",
      suggested_amount: null,
      status: "expected",
      base_version: 1,
    });
    if (attempts.length === 2) return route.fulfill({ status: 503, json: { error: "wire_unavailable" } });
    return route.fulfill({ json: { ok: true, id, base_version: 1 } });
  });
  await page.getByRole("button", { name: /Demo Meadow Renewal/ }).click();
  const drawer = page.locator("#invoiceDetail");
  assert.equal(await drawer.getByText("Split pending", { exact: true }).isVisible(), false);
  await drawer.getByRole("button", { name: "Record installment", exact: true }).click({ timeout: 3000 });
  const filled = drawer.getByText("Filled from the deal commission. Confirm before saving.");
  assert.equal(await filled.isVisible(), true);
  await drawer.getByLabel("Installment amount").fill("1250.50");
  assert.equal(await filled.isVisible(), false);
  const invoice = drawer.getByLabel("Invoice date (optional)");
  const due = drawer.getByLabel("Due date (optional)");
  assert.equal(await due.count(), 1);
  await invoice.fill("2026-10-01");
  assert.equal(await due.getAttribute("min"), "2026-10-01");
  await due.fill("2026-09-30");
  assert.equal(await due.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow), true);
  await invoice.clear();
  assert.equal(await due.evaluate((input: HTMLInputElement) => input.min), "");
  await invoice.fill("2026-09-30");
  const save = drawer.getByRole("button", { name: "Save installment" });
  await save.click();
  await drawer.getByText("Choose a due date on or after the invoice date.").waitFor();
  await due.fill("2026-10-15");
  await save.click();
  const retry = drawer.getByRole("button", { name: "Check outcome" });
  await retry.waitFor();
  await page.getByRole("button", { name: "Close invoice" }).click();
  await page.getByRole("button", { name: /Demo Meadow Renewal/ }).click();
  assert.equal(await due.getAttribute("min"), "2026-09-30");
  assert.equal(await due.inputValue(), "2026-10-15");
  assert.equal(await due.isDisabled(), true);
  assert.equal(await drawer.getByLabel("Installment amount").inputValue(), "1250.50");
  assert.equal(await filled.isVisible(), false);
  await retry.click();
  await drawer.getByText("Split pending", { exact: true }).waitFor();
  await page.locator("#invoiceRows").getByText("Split pending", { exact: true }).waitFor();
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts[1], attempts[2]);
  const { idempotency_key, ...request } = required(attempts[1]);
  assert.match(String(idempotency_key), /^[a-f0-9-]{36}$/);
  assert.deepEqual(request, { amount: "1250.50", invoiced_on: "2026-09-30", due_on: "2026-10-15", base_version: null });
  assert.equal(await page.locator("html").evaluate((node) => node.scrollWidth - node.clientWidth), 0);
  assert.equal(
    await page.evaluate(() => {
      const scroller = document.scrollingElement;
      if (!scroller) throw Error("Expected a scrolling element");
      return scroller.scrollHeight - scroller.clientHeight;
    }),
    0,
  );
});

test("a partner edits and removes an installment and undoes its receipt from the reading pane", async (t) => {
  const data = invoiceTrackerFixture(today);
  const harbor = required(data.entries[0]);
  const paid = required(data.entries[4]);
  const receipt = "00000000-0000-4000-8000-000000009001";
  paid.payment_receipt_id = receipt;
  const { page, errors } = await open(t, { data });
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/engine/deals/*/commission-installments/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const body = route.request().postDataJSON();
    sent.push({ path: pathname, body });
    if (pathname.endsWith("/remove")) {
      data.entries = data.entries.filter((row) => row !== harbor);
      return route.fulfill({ json: { ok: true, id: harbor.commission_id } });
    }
    if (sent.length === 1) {
      Object.assign(harbor, { gross_amount: 12600, base_version: 2 });
      return route.fulfill({ status: 409, json: { error: "version_conflict", current_version: 2 } });
    }
    Object.assign(harbor, { gross_amount: body.amount, due_on: body.due_on, base_version: 3 });
    return route.fulfill({ json: { ok: true, id: harbor.commission_id, base_version: 3 } });
  });
  await page.route("**/api/engine/payment-receipt-emails/*/undo", async (route) => {
    sent.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    Object.assign(paid, { status: "invoiced", received_on: null, payment_receipt_id: null, base_version: 2 });
    return route.fulfill({
      json: { ok: true, receipt_id: receipt, payment_id: paid.commission_id, payment_removed: false },
    });
  });

  const drawer = page.locator("#invoiceDetail");
  await page.getByRole("button", { name: /Demo Harbor Renewal/ }).click();
  assert.equal(await drawer.getByRole("button", { name: "Undo receipt" }).count(), 0);
  await drawer.getByText("Edit installment", { exact: true }).click();
  const amount = drawer.locator("#invoiceInstallmentEdit").getByLabel("Installment amount");
  assert.equal(await amount.inputValue(), "12500");
  await amount.fill("12000.50");
  await drawer.getByLabel("Due date (optional)").first().fill("2026-10-20");
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await drawer.locator(".v2-pane-title").getByText("$12,600").waitFor();
  assert.ok(
    await drawer.locator("#invoiceInstallmentEdit details").evaluate((details) => details.hasAttribute("open")),
  );
  assert.equal(await amount.inputValue(), "12000.50");
  assert.equal(await drawer.getByLabel("Due date (optional)").first().inputValue(), "2026-10-20");
  await drawer.getByText("This installment changed. Review the latest details and try again.").waitFor();
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await drawer.locator(".v2-pane-title").getByText("$12,000").waitFor();
  const [conflict, edit] = sent;
  const { idempotency_key, ...editBody } = required(edit).body;
  assert.match(String(idempotency_key), /^[a-f0-9-]{36}$/);
  assert.notEqual(idempotency_key, required(conflict).body.idempotency_key);
  assert.deepEqual(editBody, {
    amount: "12000.50",
    invoiced_on: harbor.commission_invoiced_on,
    due_on: "2026-10-20",
    received_on: null,
    base_version: 2,
  });
  assert.equal(
    required(edit).path,
    `/api/engine/deals/${harbor.deal_id}/commission-installments/${harbor.commission_id}`,
  );

  await page.getByRole("button", { name: /Demo River Renewal/ }).click();
  await drawer.getByRole("button", { name: "Undo receipt" }).click();
  await drawer.getByRole("button", { name: "Mark paid" }).waitFor();
  assert.equal(await drawer.getByRole("button", { name: "Undo receipt" }).count(), 0);
  const undo = required(sent.at(-1));
  assert.equal(undo.path, `/api/engine/payment-receipt-emails/${receipt}/undo`);
  assert.deepEqual(Object.keys(undo.body), ["idempotency_key"]);

  await page.getByRole("button", { name: /Demo Harbor Renewal/ }).click();
  await drawer.getByText("Edit installment", { exact: true }).click();
  const remove = drawer.getByRole("button", { name: "Remove installment" });
  await remove.click();
  assert.equal(sent.filter((call) => call.path.endsWith("/remove")).length, 0);
  await drawer.getByRole("button", { name: "Confirm remove" }).click();
  await page.locator("[data-invoice]", { hasText: "Demo Harbor Renewal" }).waitFor({ state: "detached" });
  const removal = required(sent.at(-1));
  assert.ok(removal.path.endsWith(`/commission-installments/${harbor.commission_id}/remove`));
  assert.deepEqual(Object.keys(removal.body).sort(), ["base_version", "idempotency_key"]);
  assert.equal(removal.body.base_version, 3);
  assert.deepEqual(errors, []);
});

test("a read-only session sees no installment edit, removal or receipt undo", async (t) => {
  const data = invoiceTrackerFixture(today);
  required(data.entries[4]).payment_receipt_id = "00000000-0000-4000-8000-000000009001";
  data.invoice_status_by_deal = Object.fromEntries(
    data.entries.map((entry) => [
      String(entry.deal_id),
      { invoiced_on: null, schedule: "unknown", received: "none", allocation: "pending", allocation_label: null },
    ]),
  );
  const { page } = await open(t, { data, readOnly: true });
  const drawer = page.locator("#invoiceDetail");
  await page.getByRole("button", { name: /Demo River Renewal/ }).click();
  await drawer.getByText("Payment history").waitFor();
  assert.equal(await drawer.getByText("Edit installment").count(), 0);
  assert.equal(await drawer.getByRole("button", { name: "Undo receipt" }).count(), 0);
  assert.equal(await drawer.getByRole("button", { name: "Record installment" }).isVisible(), false);
  assert.equal(await drawer.getByLabel("Installment amount").count(), 0);
});

test("an installment draft survives a conflict that applied a payment receipt", async (t) => {
  const data = invoiceTrackerFixture(today);
  const harbor = required(data.entries[0]);
  const receipt = "00000000-0000-4000-8000-000000009002";
  const { page, errors } = await open(t, { data });
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/engine/deals/*/commission-installments/**", async (route) => {
    const body = route.request().postDataJSON();
    sent.push({ path: new URL(route.request().url()).pathname, body });
    if (sent.length === 1) {
      Object.assign(harbor, { status: "received", received_on: today, payment_receipt_id: receipt, base_version: 2 });
      return route.fulfill({ status: 409, json: { error: "version_conflict", current_version: 2 } });
    }
    Object.assign(harbor, { gross_amount: body.amount, base_version: 3 });
    return route.fulfill({ json: { ok: true, id: harbor.commission_id, base_version: 3 } });
  });
  await page.route("**/api/engine/payment-receipt-emails/*/undo", async (route) => {
    sent.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return route.fulfill({ status: 409, json: { error: "receipt_superseded" } });
  });

  const drawer = page.locator("#invoiceDetail");
  const editor = drawer.locator("#invoiceInstallmentEdit");
  await page.getByRole("button", { name: /Demo Harbor Renewal/ }).click();
  assert.equal(await editor.getByRole("button", { name: "Undo receipt" }).count(), 0);
  await editor.getByText("Edit installment", { exact: true }).click();
  const amount = editor.getByLabel("Installment amount");
  await amount.fill("12000.50");
  await editor.getByRole("button", { name: "Save changes" }).click();
  await editor.getByRole("button", { name: "Undo receipt" }).waitFor();
  assert.equal(await amount.inputValue(), "12000.50");
  assert.ok(await editor.locator("details").evaluate((details) => details.hasAttribute("open")));
  await editor.getByText("This installment changed. Review the latest details and try again.").waitFor();

  await editor.getByRole("button", { name: "Undo receipt" }).click();
  await editor.getByText("The installment changed after the receipt. Edit the installment instead.").waitFor();
  assert.equal(required(sent.at(-1)).path, `/api/engine/payment-receipt-emails/${receipt}/undo`);
  assert.equal(await amount.inputValue(), "12000.50");

  await editor.getByRole("button", { name: "Save changes" }).click();
  await drawer.locator(".v2-pane-title").getByText("$12,000").waitFor();
  const { idempotency_key: _, ...edit } = required(sent.at(-1)).body;
  assert.deepEqual(edit, {
    amount: "12000.50",
    invoiced_on: harbor.commission_invoiced_on,
    due_on: harbor.due_on,
    received_on: null,
    base_version: 2,
  });
  assert.deepEqual(errors, []);
});

for (const width of [390, 1280, 1440])
  test(`an invoice without an amount starts its installment from the deal commission at ${width}px`, async (t) => {
    const data = invoiceTrackerFixture(today);
    const row = required(data.entries.find((entry) => !entry.commission_id));
    Object.assign(row, { invoiced_on: "2026-09-20", suggested_amount: "4250.50" });
    const status = { schedule: "unknown", received: "none", allocation: "pending", allocation_label: "split pending" };
    data.invoice_status_by_deal = {
      [String(row.deal_id)]: { ...status, invoiced_on: "2026-09-20" },
      "demo-invoice-deal-1": { ...status, invoiced_on: null },
    } as const;
    const { page, errors } = await open(t, { data, width });
    const attempts: Record<string, unknown>[] = [];
    await page.route(`**/api/engine/deals/${row.deal_id}/commission-installments`, async (route) => {
      attempts.push(route.request().postDataJSON());
      const id = "00000000-0000-4000-8000-000000002142";
      Object.assign(row, { commission_id: id, gross_amount: "4250.50", suggested_amount: null, base_version: 1 });
      return route.fulfill({ json: { ok: true, id, base_version: 1 } });
    });
    assert.equal(await page.locator("#invoiceOwed")[renderedText](), "$47,600.00");
    assert.match(await page.locator("#invoiceUnpaid")[renderedText](), /1 without a recorded amount/);
    await page.getByRole("button", { name: /Demo Meadow Renewal/ }).click();
    const drawer = page.locator("#invoiceDetail");
    const note = drawer.locator("#invoiceAmountNote");
    await note.waitFor();
    assert.equal(await note[renderedText](), "Amount not recorded. Deal commission shows $4,250.50.");
    const reminder = await drawer.getByRole("link", { name: "Draft reminder" }).getAttribute("href");
    const question = new URLSearchParams(new URL(required(reminder), page.url()).hash.slice(1)).get("question");
    assert.match(required(question), /^The amount for the invoice \(unpaid, invoiced Sep 20, 2026, 12 days open\)/);
    assert.match(required(question), /commission terms, filed documents and emails.*\$4,250\.50/);
    await drawer.getByRole("button", { name: "Record installment", exact: true }).click();
    const amount = drawer.getByLabel("Installment amount");
    const filled = drawer.getByText("Filled from the deal commission. Confirm before saving.");
    assert.equal(await amount.inputValue(), "4250.50");
    assert.equal(await drawer.getByLabel("Invoice date (optional)").inputValue(), "2026-09-20");
    assert.equal(await drawer.getByLabel("Due date (optional)").getAttribute("min"), "2026-09-20");
    assert.equal(await filled.isVisible(), true);
    assert.equal(await page.locator("html").evaluate((node) => node.scrollWidth - node.clientWidth), 0);
    await drawer.getByRole("button", { name: "Save installment" }).click();
    await drawer.getByText("Installment recorded.").waitFor();
    const { idempotency_key: _, ...request } = required(attempts[0]);
    assert.deepEqual(request, { amount: "4250.50", invoiced_on: "2026-09-20", due_on: null, base_version: null });
    assert.equal(await amount.inputValue(), "");
    assert.equal(await filled.isVisible(), false);
    await page.getByRole("button", { name: "Close invoice" }).click();
    await page.locator("[data-invoice]").filter({ hasText: "Demo Harbor" }).click();
    await drawer.getByRole("button", { name: "Record installment", exact: true }).click();
    const next = drawer.locator("#invoiceInstallment");
    assert.equal(await next.getByLabel("Installment amount").inputValue(), "");
    assert.equal(await next.getByLabel("Invoice date (optional)").inputValue(), "");
    assert.deepEqual(errors, []);
  });

function unbilledDeal(data: InvoiceSnapshot) {
  const row = required(data.entries.find((entry) => !entry.commission_id));
  Object.assign(row, { invoiced_on: "2026-09-20", suggested_amount: "4250.50" });
  data.invoice_status_by_deal = {
    [String(row.deal_id)]: {
      invoiced_on: "2026-09-20",
      schedule: "unknown",
      received: "none",
      allocation: "pending",
      allocation_label: "split pending",
    },
  };
  return row;
}

test("a live commission change refreshes an untouched installment prefill and keeps the partner's amount", async (t) => {
  const data = invoiceTrackerFixture(today);
  const row = unbilledDeal(data);
  const h = await open(t, { data, liveNotices: true });
  const { page, errors } = h;
  const attempts: Record<string, unknown>[] = [];
  await page.route(`**/api/engine/deals/${row.deal_id}/commission-installments`, async (route) => {
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, id: "00000000-0000-4000-8000-000000002143", base_version: 1 } });
  });
  await page.getByRole("button", { name: /Demo Meadow Renewal/ }).click();
  const drawer = page.locator("#invoiceDetail");
  const note = drawer.locator("#invoiceAmountNote");
  const amount = drawer.getByLabel("Installment amount");
  const invoiced = drawer.getByLabel("Invoice date (optional)");
  const filled = drawer.getByText("Filled from the deal commission. Confirm before saving.");
  const commissionChange = async (change: Partial<typeof row>, shown: string) => {
    h.update(() => Object.assign(row, change));
    await h.notice("commission", row.deal_id);
    await page.waitForFunction(
      (text) => document.querySelector("#invoiceAmountNote")?.textContent === text,
      `Amount not recorded.${shown}`,
    );
  };
  await note.waitFor();
  await commissionChange(
    { suggested_amount: "6250.50", invoiced_on: "2026-09-22" },
    " Deal commission shows $6,250.50.",
  );
  await drawer.getByRole("button", { name: "Record installment", exact: true }).click();
  assert.equal(await amount.inputValue(), "6250.50");
  assert.equal(await invoiced.inputValue(), "2026-09-22");
  assert.equal(await drawer.getByLabel("Due date (optional)").getAttribute("min"), "2026-09-22");
  assert.equal(await filled.isVisible(), true);

  await commissionChange({ suggested_amount: null }, "");
  assert.equal(await amount.inputValue(), "");
  assert.equal(await filled.isVisible(), false);

  await amount.fill("5000");
  await invoiced.fill("2026-09-21");
  await commissionChange(
    { suggested_amount: "7000.00", invoiced_on: "2026-09-25" },
    " Deal commission shows $7,000.00.",
  );
  assert.equal(await amount.inputValue(), "5000");
  assert.equal(await invoiced.inputValue(), "2026-09-21");
  assert.equal(await filled.isVisible(), false);
  await drawer.getByRole("button", { name: "Save installment" }).click();
  await drawer.getByText("Installment recorded.").waitFor();
  const { idempotency_key: _, ...request } = required(attempts[0]);
  assert.deepEqual(request, { amount: "5000", invoiced_on: "2026-09-21", due_on: null, base_version: null });
  assert.deepEqual(errors, []);
});

test("an uncertain save of an untouched prefill drops the confirm hint while it awaits its outcome", async (t) => {
  const data = invoiceTrackerFixture(today);
  const row = unbilledDeal(data);
  const { page, errors } = await open(t, { data });
  await page.route(`**/api/engine/deals/${row.deal_id}/commission-installments`, (route) =>
    route.fulfill({ status: 503, json: { error: "wire_unavailable" } }),
  );
  await page.getByRole("button", { name: /Demo Meadow Renewal/ }).click();
  const drawer = page.locator("#invoiceDetail");
  await drawer.getByRole("button", { name: "Record installment", exact: true }).click();
  const filled = drawer.getByText("Filled from the deal commission. Confirm before saving.");
  assert.equal(await filled.isVisible(), true);
  await drawer.getByRole("button", { name: "Save installment" }).click();
  await drawer.getByRole("button", { name: "Check outcome" }).waitFor();
  assert.equal(await drawer.getByLabel("Installment amount").inputValue(), "4250.50");
  assert.equal(await filled.isVisible(), false);
  assert.deepEqual(errors, []);
});

for (const width of [390, 1440])
  test(`malformed payment chronology blocks writes and recovers after read errors at ${width}px`, async (t) => {
    const data = invoiceTrackerFixture(today);
    assert.equal(validInvoiceTracker(data), true);
    const paid = required(data.entries.find((row) => row.status === "received"));
    const validDate = paid.received_on;
    paid.received_on = "2026-03-01";
    const h = await open(t, { width, data });
    const { page } = h;
    await page.getByText("Invoices unavailable", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-invoice]").count(), 0);
    assert.doesNotMatch((await page.locator("#invoiceRows").textContent()) ?? "", /No invoices/);
    assert.equal(await page.locator("#invoicePayment").isVisible(), false);
    const waitReadFailure = () =>
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/mcp") &&
          response.request().postDataJSON().params.name === "read-invoice-tracker" &&
          response.status() === 503,
      );
    h.setFailed(true);
    await Promise.all([waitReadFailure(), page.locator("#appSyncRefresh").click()]);
    await page.getByText("Invoices unavailable", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-invoice]").count(), 0);
    h.setFailed(false);
    paid.received_on = validDate;
    await page.locator("#appSyncRefresh").focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-invoice]").first().waitFor();
    assert.equal(await page.locator("#appSyncRefresh").evaluate((node) => node === document.activeElement), true);
    assert.equal(await page.locator("[data-invoice]").count(), 6);
    await page.locator("[data-invoice]").first().click();
    paid.received_on = "2026-03-01";
    await page.locator("#openInvoicePayment").click();
    await page.locator("#markInvoicePaid").click();
    await page.getByText("Payment not sent. Current invoice could not be verified.", { exact: true }).waitFor();
    assert.equal(h.writes, 0);
    await page.locator("#closeInvoiceDetail").click();
    paid.received_on = paid.commission_invoiced_on;
    await page.locator("#appSyncRefresh").click();
    await page.locator('[data-status="paid"]').click();
    await page.waitForFunction(() => document.querySelector(".row-age")?.textContent === "Paid in 0 days");
    await page.locator("[data-invoice]").click();
    assert.equal(await page.locator("#invoiceAgeLabel").textContent(), "Days to payment");
    assert.equal(await page.locator("#invoiceAge").textContent(), "0");
    assert.equal(
      await page.getByRole("link", { name: "Open deal", exact: true }).getAttribute("href"),
      "/deals?deal=demo-invoice-deal-5",
    );
    await page.locator("#closeInvoiceDetail").click();
    assert.equal(await page.locator("[data-invoice]").evaluate((node) => node === document.activeElement), true);
    paid.received_on = "2026-03-01";
    await page.locator("#appSyncRefresh").click();
    await page.getByText("Invoices temporarily unavailable", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-invoice]").count(), 1);
    paid.received_on = validDate;
    h.setFailed(true);
    await Promise.all([waitReadFailure(), page.locator("#appSyncRefresh").click()]);
    assert.equal(await page.locator("[data-invoice]").count(), 1);
    h.setFailed(false);
    await page.locator("#appSyncRefresh").click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>("#invoiceNotice")?.hidden);
    await page.waitForFunction(() => document.querySelector(".row-age")?.textContent === "Paid in 16 days");
    assert.equal(h.writes, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(h.errors, []);
  });
