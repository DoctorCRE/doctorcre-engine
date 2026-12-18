import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import type * as LeadsFixture from "./leads-browser-fixture.ts";
import { lead, workspace } from "./leads-workspace-fixture.ts";

const renderedText = "innerText";

type LeadWrite = { arguments: { stage_review: { human_quote: string } } };
type FixtureOptions = NonNullable<Parameters<typeof LeadsFixture.routeLeads>[1]>;
const {
  routeLeads,
}: {
  routeLeads(
    page: Page,
    options?: Omit<FixtureOptions, "getBoard" | "onWrite"> & {
      getBoard?: (() => ReturnType<typeof workspace> | Promise<ReturnType<typeof workspace>>) | undefined;
      onRead?: () => void;
      onWrite?: (request: LeadWrite) => void;
    },
  ): Promise<void>;
} = await import(new URL("./leads-browser-fixture.ts", import.meta.url).href);

async function sessionPage(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  {
    baseline,
    actor = () => "example-partner",
    getBoard,
  }: {
    baseline?: string | undefined;
    actor?: () => string;
    getBoard?: (() => ReturnType<typeof workspace> | Promise<ReturnType<typeof workspace>>) | undefined;
  } = {},
) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const board = { ...workspace(), leads: Array.from({ length: 375 }, (_, i) => lead(i + 1)) };
  const reads = { session: 0, board: 0, workspace: 0 };
  await routeLeads(page, { getBoard: getBoard || (() => board), onRead: () => reads.workspace++ });
  await page.route("http://localhost/auth/session", (route) => {
    reads.session++;
    return route.fulfill({ json: { actor: { slug: actor() }, csrf_token: "synthetic-session" } });
  });
  await page.route("http://localhost/mcp", async (route) => {
    const request = route.request().postDataJSON().params;
    if (request.name !== "deal-room-board") return route.fallback();
    reads.board++;
    const value = {
      actor: actor(),
      deals: Array.from({ length: 54 }, (_, i) => ({ id: `synthetic-${i}`, detail: "Synthetic ".repeat(480) })),
    };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(value) }] } } });
  });
  if (baseline)
    await page.route("http://localhost/js/ui-leads-client.generated.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: baseline }),
    );
  return { page, reads };
}

test("Leads uses authenticated sessions and clears the previous actor before loading the next workspace", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let actor = "example-partner";
  const { page, reads } = await sessionPage(browser, { actor: () => actor });
  await page.goto("http://localhost/leads");
  await page.locator('#leadBoard[aria-busy="false"]').waitFor();
  assert.equal(await page.locator(".lead-card").count(), 5);
  assert.equal(reads.board, 0);
  await page.getByRole("button", { name: "Show all 375 New leads", exact: true }).click();
  assert.equal(await page.locator(".lead-card").count(), 375);
  const search = page.locator("#leadSearch");
  await search.fill("Example 1");
  actor = "another-example-partner";
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route("http://localhost/mcp", async (route) => {
    if (route.request().postDataJSON().params.name !== "lead-board") return route.fallback();
    await held;
    return route.fallback();
  });
  await page.locator("#refreshBoard").click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>("#leadSearch")?.value === "" &&
      document.querySelectorAll(".lead-card").length === 0,
  );
  release();
  await page.locator('#leadBoard[aria-busy="false"]').waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(await page.locator(".lead-card").count(), 5);
  assert.equal(reads.board, 0);
});

test("Lead review restores the answer after reload and keeps it through a version refusal", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const row = lead(1);
  if (
    !("doctor_name" in row) ||
    typeof row.doctor_name !== "string" ||
    !("base_version" in row) ||
    typeof row.base_version !== "number"
  )
    throw Error("Lead fixture is missing its name or version");
  const writes: LeadWrite[] = [];
  await routeLeads(page, {
    getBoard: () => ({ ...workspace(), leads: [row] }),
    onWrite: (request) => writes.push(request),
  });
  const opener = page.getByRole("button", { name: row.doctor_name, exact: true });
  const answer = page.locator("#stageQuestions textarea");
  const save = page.locator("#saveStage");
  const text = "Synthetic lead review answer";

  await page.goto("http://localhost/leads");
  await opener.press("Alt+ArrowRight");
  await answer.fill(text);
  await page.reload();
  await opener.press("Alt+ArrowRight");
  await answer.waitFor();
  assert.equal(await answer.inputValue(), text);
  row.base_version++;
  await save.click();
  await page
    .getByText("This lead changed. Review the current record before confirming again.", { exact: true })
    .first()
    .waitFor();
  assert.equal(writes.length, 0);
  assert.equal(await answer.inputValue(), text);
  await save.click();
  await page.locator("#stageDialog").waitFor({ state: "hidden" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.arguments.stage_review.human_quote, text);
  await page.reload();
  await opener.press("Alt+ArrowRight");
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "");
});

test("measure five alternating synthetic browser loads per revision", {
  skip: !process.env.LEADS_BENCHMARK_BASE,
}, async (t) => {
  const baseline = execFileSync("git", ["show", `${process.env.LEADS_BENCHMARK_BASE}:js/leads-client.js`], {
    encoding: "utf8",
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const runs: Record<"before" | "after", number[]> = { before: [], after: [] };
  const counts: Record<"before" | "after", { session: number; board: number; workspace: number }[]> = {
    before: [],
    after: [],
  };
  for (let i = 0; i < 5; i++)
    for (const side of ["before", "after"] satisfies ("before" | "after")[]) {
      let returned: ReturnType<typeof workspace> | undefined;
      const getBoard = process.env.LEADS_BENCHMARK_BACKEND
        ? async () => {
            const response = await fetch(`${process.env.LEADS_BENCHMARK_BACKEND}/${side}`);
            assert.equal(response.status, 200);
            const board: ReturnType<typeof workspace> = await response.json();
            returned = board;
            return board;
          }
        : undefined;
      const { page, reads } = await sessionPage(browser, {
        baseline: side === "before" ? baseline : undefined,
        getBoard,
      });
      const start = performance.now();
      await page.goto("http://localhost/leads");
      await page.locator('#leadBoard[aria-busy="false"]').waitFor();
      runs[side].push(performance.now() - start);
      assert.equal(await page.locator(".lead-card").count(), 5);
      assert.equal(await page.locator("#filterSummary")[renderedText](), `${returned ? 367 : 375} matching leads`);
      assert.equal(reads.workspace, 1);
      assert.equal(reads.board, side === "before" ? 1 : 0);
      counts[side].push(reads);
      await page.close();
    }
  const report = {
    fixture: process.env.LEADS_BENCHMARK_BACKEND
      ? "375 synthetic leads; live disposable PostgreSQL workspace reads through a loopback fixture API; no injected delay"
      : "375 synthetic leads; 54 synthetic deal records; local routes; no injected delay",
    metric: "navigation through completed leadBoard, including browser automation",
    samples_ms: runs,
    counts,
    median_ms: Object.fromEntries(
      Object.entries(runs).map(([side, samples]) => [side, [...samples].sort((a, b) => a - b)[2]]),
    ),
  };
  await mkdir("test-artifacts/leads-speed", { recursive: true });
  await writeFile("test-artifacts/leads-speed/browser.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
});
