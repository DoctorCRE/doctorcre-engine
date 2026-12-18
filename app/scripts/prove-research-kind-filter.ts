import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import type { ConnectOverCDPOptions, Page } from "playwright";
import { chromium } from "playwright";
import type { LeadDetail } from "../../shared/leads.ts";
import { proofFetch, readAppRelease } from "./app-release-reader.ts";
import { guardProofReads } from "./proof-read-guard.ts";
import { closeProofResource } from "./script-errors.ts";

const renderedText = "innerText";
type Connection = { contexts(): { newPage(): Promise<{ close(): Promise<unknown> }> }[]; close(): Promise<unknown> };
type Options = {
  origin?: string | undefined;
  expectedCommit?: string | undefined;
  cdpUrl?: string | undefined;
  timeoutMs?: number;
  ancestryCwd?: string;
  engine?: { connectOverCDP(endpoint: string, options: ConnectOverCDPOptions): Promise<Connection> };
};
const unavailable = (message: string) => Object.assign(new Error(message), { exitCode: 78 });

export async function prove({
  origin,
  expectedCommit = "",
  cdpUrl,
  timeoutMs = 30000,
  engine = chromium,
  ancestryCwd,
}: Options = {}) {
  let base: URL;
  try {
    base = new URL(origin || "http://localhost");
  } catch {
    throw unavailable("Origin required");
  }
  if (
    !(
      base.href === `${base.origin}/` &&
      !base.username &&
      !base.password &&
      (base.protocol === "https:" || (base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname)))
    )
  )
    throw unavailable("Origin required");
  if (!(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300000))
    throw unavailable("Bounded deadline required");
  const controller = new AbortController(),
    deadline = performance.now() + timeoutMs;
  const remaining = () => {
    const ms = Math.ceil(deadline - performance.now());
    if (ms <= 0) throw unavailable("Total proof deadline exceeded");
    return ms;
  };
  let guard: Awaited<ReturnType<typeof guardProofReads>> | undefined;
  let page: Page | undefined,
    connection: Connection | undefined,
    pendingConnection: Promise<Connection> | undefined,
    pendingPage: Promise<{ close(): Promise<unknown> }> | undefined,
    timer: NodeJS.Timeout | undefined;
  const release = () =>
    readAppRelease(base, async (url) => {
      const response = await proofFetch(url, { signal: controller.signal });
      return { type: response.headers.get("content-type") || "", body: Buffer.from(await response.arrayBuffer()) };
    });
  const work = async () => {
    const before = await release();
    if (!/^[a-f0-9]{40}$/.test(expectedCommit || "") || /^0+$/.test(expectedCommit))
      throw unavailable("Expected merge commit required");
    if (before.source_commit !== expectedCommit) {
      try {
        await new Promise<void>((resolve, reject) => {
          const child = execFile(
            "git",
            ["merge-base", "--is-ancestor", expectedCommit, before.source_commit],
            { cwd: ancestryCwd, timeout: remaining(), signal: controller.signal, killSignal: "SIGKILL" },
            (error) => (error ? reject(error) : resolve()),
          );
          child.on("error", reject);
        });
      } catch {
        throw unavailable("Release containment is unproved");
      }
    }
    if (!cdpUrl) throw unavailable("Existing signed-in browser required");
    pendingConnection = Promise.resolve().then(() => engine.connectOverCDP(cdpUrl, { timeout: remaining() }));
    connection = await pendingConnection.catch(() => {
      throw unavailable("Existing signed-in browser unavailable");
    });
    controller.signal.throwIfAborted();
    const context = connection.contexts()[0];
    if (!context) throw unavailable("Existing signed-in context required");
    pendingPage = Promise.resolve().then(() => context.newPage());
    // Deadline tests supply a partial page that never completes navigation or evaluation.
    page = (await pendingPage.catch(() => {
      throw unavailable("Existing signed-in page unavailable");
    })) as Page;
    controller.signal.throwIfAborted();
    page.setDefaultTimeout(remaining());
    let calls = 0;
    guard = await guardProofReads(page, base.origin, ["lead-board", "quiet-follow-ups"]);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin === base.origin && (url.pathname === "/mcp" || url.pathname === "/api/v1/business/relationships"))
        calls++;
    });
    await page.goto(new URL("/leads", base).href, { timeout: remaining(), waitUntil: "domcontentloaded" }).catch(() => {
      throw unavailable("Natural lead page unavailable");
    });
    const detail = await page
      .evaluate(async () => {
        const { createLeadBoardClient } = await import("/js/ui-leads-client.generated.js" satisfies string);
        const client = createLeadBoardClient();
        if (!(await client.getActor())) return null;
        const board = await client.getWorkspace();
        for (const lead of board.leads.slice(0, 20)) {
          const { detail }: { detail: LeadDetail } = await client.getLeadDetail(lead);
          if (detail?.research?.evidence.some((item) => item.kind.trim())) return detail;
        }
        return null;
      })
      .catch(() => {
        throw unavailable("Signed-in business read unavailable");
      });
    if (!detail) throw unavailable("No eligible natural subject in first 20 loaded leads");
    const button = page.locator(`[data-open="${detail.id}"]`).first();
    await button.waitFor({ timeout: remaining() }).catch(() => {
      throw unavailable("Natural subject is not visible");
    });
    await button.click();
    const panel = page.locator("#sourcedResearch");
    await panel.waitFor();
    const kind = detail.research.evidence.find((item) => item.kind.trim())?.kind;
    assert.ok(kind);
    const beforeCalls = calls;
    await panel.getByLabel("Finding kind", { exact: true }).selectOption(kind);
    assert.deepEqual(
      await panel.locator("li").evaluateAll((nodes) => nodes.map((n) => n.dataset.flagId)),
      detail.research.evidence.filter((item) => item.kind === kind).map((item) => item.flag_id),
    );
    assert.equal(
      await panel.locator(":scope > p").nth(0)[renderedText](),
      { needs_review: "Needs review", needs_research: "Needs research", verified: "Verified" }[detail.research.state],
      "server state preserved",
    );
    assert.equal(
      await panel.locator(":scope > p").nth(1)[renderedText](),
      detail.research.next_step,
      "server guidance preserved",
    );
    assert.equal(
      await panel.getByRole("status")[renderedText](),
      `${detail.research.evidence.filter((item) => item.kind === kind).length} of ${detail.research.evidence.length} loaded findings`,
      "matching count",
    );
    await panel.getByLabel("Finding kind", { exact: true }).selectOption("");
    assert.equal(await panel.locator("li").count(), detail.research.evidence.length);
    assert.equal(calls, beforeCalls, "selection performs no RPC");
    guard.assertSafe();
    const after = await release();
    assert.equal(after.source_commit, before.source_commit, "stable release");
    guard.assertSafe();
    return {
      status: "passed",
      writes: 0,
      before,
      after,
      subject: detail.id,
      kind,
      count: detail.research.evidence.length,
    };
  };
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(unavailable("Total proof deadline exceeded"));
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    guard?.assertSafe();
    if (controller.signal.aborted) throw unavailable("Total proof deadline exceeded");
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await closeProofResource("Research kind filter proof page cleanup failed", page ?? pendingPage);
    await closeProofResource("Research kind filter proof connection cleanup failed", connection ?? pendingConnection);
    guard?.assertSafe();
  }
}
if (import.meta.main) {
  const args = process.argv.slice(2),
    value = (flag: string) => args[args.indexOf(flag) + 1];
  try {
    const receipt = await prove({
      origin: args.includes("--origin") ? value("--origin") : undefined,
      expectedCommit: args.includes("--expected-commit") ? value("--expected-commit") : undefined,
      cdpUrl: args.includes("--cdp-url") ? value("--cdp-url") : undefined,
      timeoutMs: Number(args.includes("--timeout-ms") ? value("--timeout-ms") : 30000),
    });
    console.log(JSON.stringify(receipt));
  } catch (cause) {
    const error: Error & { exitCode?: number } = cause instanceof Error ? cause : Error(String(cause));
    console.log(
      JSON.stringify({
        status: error.exitCode === 78 ? "insufficient_evidence" : "assertion_failure",
        error: error.message,
      }),
    );
    process.exitCode = error.exitCode || 1;
  }
}
