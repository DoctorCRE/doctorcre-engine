import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

const nextPaint = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

const paginated = JSON.parse(await readFile(new URL("./fixtures/vendor-meetings/page.json", import.meta.url), "utf8"));

for (const path of ["/vendors", "/vendors?view=suggested"]) {
  test(`Vendor meetings opens Research at ${path}`, async (t) => {
    const { page, section, requests } = await setup(t, 1440, path);
    assert.equal(requests[0]?.view, "research");
    assert.equal(await section.getByRole("tab", { name: "Suggested", exact: true }).count(), 0);
    await section.getByText("A verified office is needed", { exact: true }).waitFor();
    await section.getByRole("link", { name: "Ada Synthetic" }).click();
    await page.getByRole("complementary").getByRole("heading", { name: "Demo Partner 01", exact: true }).waitFor();
  });
}

test("Unavailable calendar keeps Research rows and retries in place", async (t) => {
  const recording = JSON.parse(
    await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
  );
  const recovered = JSON.parse(
    await readFile(new URL("./fixtures/vendor-meetings/ready.json", import.meta.url), "utf8"),
  );
  let meetingReads = 0;
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: directoryFixture(r.request().url()) }));
  await page.route("**/mcp", (r) => {
    const req = r.request().postDataJSON();
    return r.fulfill({
      json: {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                req.params.name === "read-vendor-meetings"
                  ? (++meetingReads === 1 ? recording : recovered).research
                  : {},
              ),
            },
          ],
        },
      },
    });
  });
  await page.goto(`${server.url}/vendors?all=true`);
  await page.getByRole("button", { name: "People worth meeting", exact: true }).click();
  const section = page.getByRole("region", { name: "People worth meeting" });
  await section.getByText("Ada Synthetic", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await section.getByText("A verified office is needed", { exact: true }).count(), 1);
  assert.equal(await section.getByRole("alert").textContent({ timeout: 1000 }), "Calendar unavailable.");
  await section.getByRole("button", { name: "Retry calendar" }).click();
  await section.getByRole("heading", { name: "Possible meetings" }).waitFor();
  assert.equal(await section.getByRole("alert").count(), 0);
  assert.equal(meetingReads, 2);
});

test("a person opened from People worth meeting on a turned phone keeps its card beside the overview", async (t) => {
  const { page, section } = await setup(t, 844);
  await page.setViewportSize({ width: 844, height: 390 });
  await section.getByRole("link", { name: "Ada Synthetic" }).click();
  await page.getByRole("complementary").getByRole("heading", { name: "Demo Partner 01", exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() => ({
      modal: document.getElementById("recordPanel")?.getAttribute("aria-modal") ?? null,
      inert: Boolean(document.querySelector(".vendor-meetings-host")?.closest("[inert]")),
    })),
    { modal: null, inert: false },
  );
});

async function setup(t: import("node:test").TestContext, width = 1440, path = "/vendors", items?: object[]) {
  const recording = JSON.parse(
    await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
  );
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: directoryFixture(r.request().url()) }));
  const requests: { view: string; q: string; cursor?: string }[] = [];
  if (items) {
    recording.research.items = items;
    recording.research.total = items.length;
  }
  recording.research.items[0].vendor_id = "00000000-0000-4000-8000-000000000001";
  let mode = "ready";
  let release: (() => void) | undefined;
  await page.route("**/mcp", async (route) => {
    const request = route.request().postDataJSON();
    let payload: unknown = {};
    let isError = false;
    if (request.params.name === "read-vendor-meetings") {
      requests.push(request.params.arguments);
      const query = request.params.arguments;
      const held = mode === "hold";
      const failed = mode === "fail";
      payload = structuredClone(recording[query.view]);
      if (mode === "page") payload = structuredClone(paginated[query.view]);
      if (mode === "empty") payload = { ...recording[query.view], items: [], total: 0, calendar: { state: "empty" } };
      if (failed) {
        payload = { error: "vendor_meetings_unavailable" };
        isError = true;
      }
      if (held)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
    }
    await route
      .fulfill({
        json: {
          jsonrpc: "2.0",
          id: request.id,
          result: { isError, content: [{ type: "text", text: JSON.stringify(payload) }] },
        },
      })
      .catch(() => {});
  });
  await page.goto(`${server.url}${path}`);
  const section = page.getByRole("region", { name: "People worth meeting" });
  await page.getByRole("button", { name: "People worth meeting", exact: true }).click();
  await section.getByText("Ada Synthetic", { exact: true }).waitFor();
  return {
    page,
    section,
    requests,
    setMode: (next: string) => {
      mode = next;
    },
    release: () => release?.(),
  };
}

for (const width of [320, 390, 1440])
  test(`meeting requests are copy-only and usable at ${width}px`, async (t) => {
    const recording = JSON.parse(
      await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
    );
    const [ada] = recording.research.items;
    const territory = "Example Coast";
    const draft = {
      subject: "A quick meeting about Example Coast",
      body: "Hi Ada,\n\nCould we talk about your coverage in Example Coast on Tuesday at 10:00 AM Central?\n\nI'd like to pick up on clinic lending and review draw schedules.",
    };
    const context = {
      territories: [{ name: territory, has_office: false }],
      last_contact: { kind: "call", on: "2026-11-10", summary: "Discussed clinic lending" },
      open_steps: [{ id: "example-step", what: "Review draw schedules", due_on: null }],
      cadence: { repeat: "every_quarter" },
      suggested_time: "2026-11-17T16:00:00Z",
    };
    const visit = {
      title: "Example visit",
      start: "2026-11-17T16:00:00Z",
      end: "2026-11-17T17:00:00Z",
      location: null,
    };
    const { page, section } = await setup(t, width, "/vendors", [
      {
        ...ada,
        service_coverage: territory,
        plan: { ...context, status: "ready", quiet_follow_up: true, draft },
      },
      {
        ...ada,
        contact: { ...ada.contact, id: "booked", name: "Booked Example" },
        possible_meetings: [visit, visit],
        plan: { ...context, status: "booked", quiet_follow_up: true, draft: null, suggested_time: null },
      },
      ...["avoid", "hold"].map((status) => ({
        ...ada,
        contact: { ...ada.contact, id: status, name: `${status} Example` },
        plan: { ...context, status, quiet_follow_up: false, draft: null, suggested_time: null },
      })),
    ]);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await section.getByText("Remote — serves Example Coast", { exact: true }).first().waitFor({ timeout: 3000 });
    assert.equal(await section.locator("[data-meeting-office]").count(), 0);
    assert.equal(await section.getByText(/Example visit/).count(), 1);
    assert.equal(await section.getByText("Quiet follow-up due", { exact: true }).count(), 1);
    assert.equal(await section.getByText("Avoid", { exact: true }).count(), 1);
    assert.equal(await section.getByText("Contact on hold", { exact: true }).count(), 1);
    const request = section.getByRole("button", { name: "Meeting request", exact: true });
    assert.equal(await request.count(), 1);
    const writes: string[] = [];
    page.on("request", (req) => {
      if (req.method() !== "GET") writes.push(req.url());
    });
    await request.click();
    const copy = section.getByRole("button", { name: "Copy request" });
    await copy.click();
    await section.getByText("Copied", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `Subject: ${draft.subject}\n\n${draft.body}`,
    );
    assert.deepEqual(writes, []);
    assert.equal(await section.locator('a[href^="mailto:"], [style]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(
      await section.locator("#vendor-meetings-results").evaluate((el) => el.scrollWidth <= el.clientWidth),
      true,
    );
    if (width < 700) {
      const boxes = await Promise.all([
        request.boundingBox(),
        copy.boundingBox(),
        section.getByRole("searchbox").boundingBox(),
      ]);
      assert.ok(
        boxes.every((box) => box && box.width >= 44 && box.height >= 44),
        JSON.stringify(boxes),
      );
    }
  });

test("empty, failure and retry remain distinct", async (t) => {
  const { section, setMode } = await setup(t);
  setMode("empty");
  await section.getByRole("searchbox").fill("empty");
  await section.getByText("No people need research", { exact: true }).waitFor();
  assert.equal(await section.getByRole("alert").count(), 0);
  setMode("fail");
  await section.getByRole("searchbox").fill("failure");
  await section.getByText("People could not be loaded. Try again.", { exact: true }).waitFor();
  assert.equal(await section.getByText("Ada Synthetic", { exact: true }).count(), 0);
  setMode("ready");
  await section.getByRole("button", { name: "Retry people" }).click();
  await section.getByText("Ada Synthetic", { exact: true }).waitFor();
  setMode("fail");
  await section.getByRole("searchbox").fill("another failure");
  await section.getByText("People could not be loaded. Try again.", { exact: true }).waitFor();
  setMode("ready");
  await section.getByRole("searchbox").fill("recovered query");
  await section.getByText("Ada Synthetic", { exact: true }).waitFor();
});
test("pagination is query-bound when a new search retires the pending page", async (t) => {
  const { page, section, requests, setMode, release } = await setup(t);
  setMode("page");
  await section.getByRole("searchbox").fill("Ada");
  await section.getByRole("button", { name: "Next page" }).waitFor();
  setMode("hold");
  const nextPage = page.waitForRequest(
    (request) => request.url().endsWith("/mcp") && Boolean(request.postDataJSON()?.params?.arguments?.cursor),
  );
  await section.getByRole("button", { name: "Next page" }).click();
  const request = await nextPage;
  assert.equal(request.postDataJSON()?.params?.arguments?.cursor, paginated.research.next_cursor);
  setMode("ready");
  await section.getByRole("searchbox").fill("");
  await section.getByText("A verified office is needed", { exact: true }).waitFor();
  assert.equal(requests.at(-1)?.cursor, undefined);
  release();
  setMode("page");
  await section.getByRole("searchbox").fill("Ada");
  await section.getByRole("button", { name: "Next page" }).click();
  await section.getByRole("button", { name: "First page" }).waitFor();
  setMode("ready");
  await section.getByRole("searchbox").fill("new");
  await section.getByText("A verified office is needed", { exact: true }).waitFor();
  assert.equal(requests.at(-1)?.cursor, undefined);
});
test("session retirement erases results and ignores pending responses", async (t) => {
  const { page, section, setMode, release } = await setup(t);
  setMode("hold");
  const requested = page.waitForRequest((request) => {
    if (new URL(request.url()).pathname !== "/mcp") return false;
    const { params } = request.postDataJSON();
    return params?.name === "read-vendor-meetings" && params.arguments.q === "pending";
  });
  await section.getByRole("searchbox").fill("pending");
  const request = await requested;
  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  release();
  await request.response();
  await nextPaint(page);
  assert.equal(await section.count(), 0);
});
for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`vendor meetings fit ${width} ${theme}`, async (t) => {
      const { page, section } = await setup(t, width);
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await section.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const { mkdir } = await import("node:fs/promises");
      await mkdir("out/test-artifacts/vendor-meetings", { recursive: true });
      await page.screenshot({
        path: `out/test-artifacts/vendor-meetings/research-${width}-${theme}.png`,
        fullPage: true,
      });
    });

test("query changes retire successful and failed late reads even when the adapter ignores cancellation", async (t) => {
  const { page } = await setup(t);
  const recording = JSON.parse(
    await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
  );
  const panel = await page.evaluateHandle(async (recording) => {
    const path = "/js/ui-vendor-meetings.generated.js";
    const { mountVendorMeetings } = await import(path);
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    type Read = { resolve: (value: unknown) => void; reject: (error: Error) => void };
    const reads = Array.from({ length: 5 }, () => Promise.withResolvers<Read>());
    let count = 0;
    const mounted = mountVendorMeetings(host, {
      load: () => {
        const read = reads[count++];
        if (!read) throw Error("Unexpected extra read");
        return new Promise((resolve, reject) => read.resolve({ resolve, reject }));
      },
      href: () => "/vendors",
      nameLabel: (value: string) => value,
      phoneLabel: (value: string) => value,
      timeLabel: (value: string) => value,
      open: () => {},
    });
    return {
      started: (index: number) => reads[index]?.promise.then(() => count),
      finish: async (index: number, failed: boolean) => {
        const read = await reads[index]?.promise;
        if (!read) throw Error("Missing held read");
        if (failed) read.reject(Error("Old failure"));
        else read.resolve(recording.research);
      },
      dispose: mounted.dispose,
    };
  }, recording);
  assert.equal(await panel.evaluate((view) => view.started(0)), 1);
  const search = page.getByRole("searchbox");
  const result = page.getByText("A verified office is needed", { exact: true });
  await search.fill("new");
  assert.equal(await panel.evaluate((view) => view.started(1)), 2);
  await panel.evaluate((view) => view.finish(1, false));
  await result.waitFor();
  await panel.evaluate((view) => view.finish(0, true));
  await nextPaint(page);
  assert.equal(await result.isVisible(), true, "late failure preserves the current result");

  await search.fill("third");
  assert.equal(await panel.evaluate((view) => view.started(2)), 3);
  await search.fill("fourth");
  assert.equal(await panel.evaluate((view) => view.started(3)), 4);
  await panel.evaluate((view) => view.finish(2, false));
  await nextPaint(page);
  assert.equal(await page.locator("#vendor-meetings-results").getAttribute("aria-busy"), "true");
  await panel.evaluate((view) => view.finish(3, false));
  await result.waitFor();
  assert.equal(await result.isVisible(), true, "current success renders after the retired read");
  await search.fill("fifth");
  assert.equal(await panel.evaluate((view) => view.started(4)), 5);
  await panel.evaluate(async (view) => {
    view.dispose();
    await view.finish(4, false);
  });
  await nextPaint(page);
  assert.equal(await page.locator("body").textContent(), "", "disposed mount stays empty");
});

for (const mode of ["ready", "empty", "fail"])
  test(`session retirement clears ${mode} answers`, async (t) => {
    const { page, section, setMode } = await setup(t);
    if (mode !== "ready") {
      setMode(mode);
      await section.getByRole("searchbox").fill(mode);
      if (mode === "fail") await section.getByText("People could not be loaded. Try again.", { exact: true }).waitFor();
      else await section.getByText("No people need research", { exact: true }).waitFor();
    }
    await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
    assert.equal(await section.count(), 0);
  });

test("possible meetings show Central times and a short partial-calendar warning", async (t) => {
  const { page, section } = await setup(t);
  const ready = JSON.parse(await readFile(new URL("./fixtures/vendor-meetings/ready.json", import.meta.url), "utf8"));
  await page.route("**/mcp", (route) => {
    const request = route.request().postDataJSON();
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: request.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                request.params.name === "read-vendor-meetings" ? ready[request.params.arguments.view] : {},
              ),
            },
          ],
        },
      },
    });
  });
  await section.getByRole("searchbox").fill("meeting");
  await section.getByText("Synthetic office visit", { exact: false }).waitFor();
  assert.deepEqual(await section.locator("h3 + ul time").allTextContents(), ["Nov 10, 2026, 6:50 PM", "7:50 PM"]);
  assert.equal(await section.getByText("Calendar incomplete", { exact: true }).count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  const order = await section.locator(".vendor-meetings-list > li").evaluateAll((rows) =>
    rows
      .filter((row) => row.querySelector('ul[aria-label="Research needed"]') && row.querySelector("h3"))
      .map((row) => ({
        warning: row.querySelector('ul[aria-label="Research needed"]')?.getBoundingClientRect().top ?? 0,
        meetings: row.querySelector("h3")?.getBoundingClientRect().top ?? 0,
      })),
  );
  assert.ok(order.length > 0 && order.every(({ warning, meetings }) => warning < meetings));
  for (const note of ready.research.calendar.notes)
    assert.equal(await section.getByText(note, { exact: true }).count(), 0);
});

test("the Categories tab restores the tiles and People worth meeting keeps its search", async (t) => {
  const { page, section } = await setup(t, 390);
  const search = section.getByRole("searchbox");
  await search.fill("Ada");
  await section.getByText("A verified office is needed", { exact: true }).waitFor();
  await page.locator(".v2-tab", { hasText: /^Categories$/ }).click();
  await page.locator('#vendorTiles [data-tile="all"]').waitFor();
  assert.equal(await section.isVisible(), false);
  await page.getByRole("button", { name: "People worth meeting", exact: true }).focus();
  await page.keyboard.press("Enter");
  await section.getByText("A verified office is needed", { exact: true }).waitFor();
  assert.equal(await search.inputValue(), "Ada");
});
