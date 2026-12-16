import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import type { Browser, BrowserContext, LaunchOptions, Page } from "playwright";
import { chromium as driver } from "playwright";
import { launchProofBrowser, proofFetch, readAppRelease } from "./app-release-reader.mjs";
import { chromium } from "./proof-browser.mjs";
import { closeProofResource } from "./script-errors.ts";

const insufficient = (message: string) => Object.assign(Error(message), { exitCode: 78 });
const renderedText = "innerText";
export async function prove({
  origin,
  expectedCommit,
  cdpUrl,
  timeoutMs = 30000,
}: {
  origin: string;
  expectedCommit: string;
  cdpUrl?: string | undefined;
  timeoutMs?: number;
}) {
  const controller = new AbortController();
  const deadline = performance.now() + timeoutMs;
  const remaining = () => {
    const ms = Math.ceil(deadline - performance.now());
    if (ms <= 0) throw insufficient("Total proof deadline expired");
    return ms;
  };
  const timer = setTimeout(() => controller.abort(insufficient("Total proof deadline expired")), timeoutMs);
  let browser: Pick<Browser, "close" | "newPage"> | undefined,
    page: Page | undefined,
    containing = false,
    snapshotObserved = false;
  const release = () =>
    readAppRelease(origin, async (url) => {
      const response = await proofFetch(url, { signal: controller.signal, cache: "no-store" });
      return { type: response.headers.get("content-type") || "", body: Buffer.from(await response.arrayBuffer()) };
    });
  const bounded = (pending: ReturnType<typeof release>) =>
    new Promise<Awaited<typeof pending>>((resolve, reject) => {
      const abort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", abort, { once: true });
      if (controller.signal.aborted) abort();
      Promise.resolve(pending)
        .then(resolve, reject)
        .finally(() => controller.signal.removeEventListener("abort", abort));
    });
  try {
    const before = await bounded(release());
    if (!/^[a-f0-9]{40}$/.test(expectedCommit || "")) throw insufficient("Expected merge commit required");
    if (before.source_commit !== expectedCommit) {
      try {
        await new Promise<void>((resolve, reject) => {
          const child = execFile(
            "git",
            ["merge-base", "--is-ancestor", expectedCommit, before.source_commit],
            { timeout: remaining(), signal: controller.signal },
            (error) => (error ? reject(error) : resolve()),
          );
          child.on("error", reject);
        });
      } catch {
        throw insufficient("Release ancestry is insufficient");
      }
    }
    containing = true;
    let pendingPage: Promise<Page> | undefined, closing: Promise<void> | undefined;
    const selected = cdpUrl
      ? {
          async launch(options: LaunchOptions) {
            const connection = await driver.connectOverCDP(
              cdpUrl,
              options.timeout === undefined ? {} : { timeout: options.timeout },
            );
            return {
              newPage() {
                // The existing signed-in context must provide the owned page.
                pendingPage = (connection.contexts()[0] as BrowserContext).newPage();
                return pendingPage;
              },
              close() {
                closing ||= (async () => {
                  try {
                    const ownedPage = await pendingPage;
                    await ownedPage?.close();
                  } finally {
                    await connection.close();
                  }
                })();
                return closing;
              },
            };
          },
        }
      : chromium;
    browser = await launchProofBrowser(selected, { timeout: remaining() }, { signal: controller.signal });
    page = await browser.newPage();
    await page.goto(`${origin}/leases?mode=live`, { timeout: remaining() });
    const snapshot = await page.evaluate(async () => {
      const { createClientAnniversariesClient } = await import(
        "/js/ui-client-anniversaries.generated.js" satisfies string
      );
      return createClientAnniversariesClient().read();
    });
    if (!["ready", "empty"].includes(snapshot.state)) throw insufficient("Natural anniversary snapshot unavailable");
    snapshotObserved = true;
    const section = page.getByRole("region", { name: "Closing anniversaries", exact: true });
    await section.locator('[aria-busy="false"]').waitFor({ timeout: remaining() });
    const text = await section[renderedText]();
    if (await section.getByRole("alert").count()) throw insufficient("Anniversary panel read unavailable");
    assert.doesNotMatch(text, /America\/Chicago|\bC[SD]T\b|\bCentral\b/);
    assert.equal(
      await section.locator("p").filter({ hasText: "As of " })[renderedText](),
      `As of ${snapshot.as_of}. Scanned ${snapshot.coverage.scanned}. Skipped invalid ${snapshot.coverage.skipped_invalid}.`,
    );
    const rows = section.locator("tbody > tr");
    const inWords = (day: string) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
    const farOff = (days: number) => (days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`);
    assert.equal(await rows.count(), snapshot.rows.length);
    for (let i = 0; i < snapshot.rows.length; i++) {
      const r = snapshot.rows[i],
        row = rows.nth(i),
        cells = row.locator("td");
      assert.equal(await row.locator("a").nth(0)[renderedText](), r.client_name);
      assert.equal(await row.locator("a").nth(1)[renderedText](), r.deal_name);
      assert.equal(await cells.nth(2)[renderedText](), `${inWords(r.anniversary_on)} · ${r.years} years`);
      assert.equal(await cells.nth(3)[renderedText](), farOff(r.days_until));
      assert.equal(
        await row.locator("a").nth(0).getAttribute("href"),
        `/clients?record=${encodeURIComponent(r.client_id)}`,
      );
      assert.equal(await row.locator("a").nth(1).getAttribute("href"), `/deals?deal=${encodeURIComponent(r.deal_id)}`);
    }
    assert.equal(text.includes("First 20 shown."), snapshot.next_offset !== null);
    if (snapshot.state === "empty") assert.ok(text.includes("None in the first 20."));
    const after = await bounded(release());
    if (after.source_commit !== before.source_commit) throw insufficient("Release changed during observation");
    return { status: "passed", state: snapshot.state, rows: snapshot.rows.length, source_commit: before.source_commit };
  } catch (cause) {
    const error: Error & { exitCode?: number } = cause instanceof Error ? cause : Error(String(cause));
    if (error.exitCode === 78) throw error;
    if (
      !snapshotObserved ||
      !containing ||
      controller.signal.aborted ||
      error.name === "TimeoutError" ||
      !page ||
      /session|unavailable|sign in/i.test(error.message)
    )
      throw insufficient("Natural session or observation unavailable");
    throw error;
  } finally {
    clearTimeout(timer);
    await closeProofResource("Client anniversary proof page close failed", page);
    await closeProofResource("Client anniversary proof browser close failed", browser);
  }
}

async function main() {
  try {
    const args = process.argv.slice(2),
      values: Record<string, string | undefined> = {};
    for (let i = 0; i < args.length; i += 2) values[String(args[i])] = args[i + 1];
    const url = new URL(String(values["--origin"]));
    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
    )
      throw insufficient("HTTPS or loopback origin required");
    const timeoutMs = Number(values["--timeout-ms"] || 30000);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw insufficient("Invalid deadline");
    console.log(
      JSON.stringify(
        await prove({
          origin: url.origin,
          expectedCommit: values["--expected-commit"] ?? "",
          cdpUrl: values["--cdp-url"],
          timeoutMs,
        }),
      ),
    );
  } catch (cause) {
    const error: Error & { exitCode?: number } = cause instanceof Error ? cause : Error(String(cause));
    console.log(JSON.stringify({ status: "unproven", error: error.message }));
    process.exitCode = error.exitCode || 1;
  }
}

if (import.meta.main) await main();
