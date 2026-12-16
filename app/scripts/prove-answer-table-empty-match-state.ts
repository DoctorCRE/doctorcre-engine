import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { init, parse } from "es-module-lexer";
import type { Browser, LaunchOptions } from "playwright";
import { chromium } from "playwright";
import recordingsFixture from "../test/fixtures/answer-table-empty-match-state/recordings.json" with { type: "json" };
import { launchProofBrowser, proofFetch, readAppRelease } from "./app-release-reader.mjs";
import { CHROMIUM_SAFETY_ARGS } from "./chromium-safety-args.mjs";

type Assertion = { name: string; passed: boolean };

export async function assertAnswerTables(recordings: typeof recordingsFixture) {
  const api: {
    mountAnswerBlocks(host: HTMLElement, blocks: unknown, identity: string): void;
    disposeAnswerBlocks(host: HTMLElement): void;
  } = await import("/js/ui-answers.generated.js" satisfies string);
  const assertions: Assertion[] = [];
  function check(name: string, ok: unknown): asserts ok {
    assertions.push({ name, passed: Boolean(ok) });
    if (!ok) throw new Error(name);
  }
  const host = document.createElement("div");
  document.body.append(host);
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const render = async (blocks: unknown, identity = "answer") => {
    api.mountAnswerBlocks(host, blocks, identity);
    await settle();
  };
  const filter = async (section: Element, value: string) => {
    const input = section.querySelectorAll("input").item(0);
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  };
  const click = async (section: Element, text: string) => {
    const button = [...section.querySelectorAll("button")].find((button) => button.textContent === text);
    check(`control ${text}`, button);
    button.click();
    await settle();
  };
  const rows = (section: Element) => [...section.querySelectorAll("tbody tr")].map((row) => row.textContent);
  const status = (section: Element) => section.querySelector('[role="status"]')?.textContent;
  try {
    await render(recordings.empty);
    check("empty recorded table message", host.textContent.includes("No recorded rows in this answer"));
    check("empty recorded table live count", status(host) === "0 of 0 rows");
    await filter(host, "absent");
    check(
      "empty filter remains source empty",
      host.textContent.includes("No recorded rows in this answer") &&
        !host.textContent.includes("No loaded rows match this filter"),
    );
    await click(host, "Reset table");
    check("empty reset remains source empty", status(host) === "0 of 0 rows");
    api.disposeAnswerBlocks(host);
    check("empty disposal", host.childNodes.length === 0);
    await render(recordings.populated);
    const original = rows(host);
    check("recorded producer rows rendered", original.length >= 2);
    await click(host, "Proposed rent ($/SF/year)");
    const sorted = rows(host);
    const sources = [...host.querySelectorAll(".answer-source")].map((node) => node.textContent);
    check("sort changes order", JSON.stringify(sorted) !== JSON.stringify(original));
    await filter(host, "s38-absent-cell-value");
    check("local no match message", host.textContent.includes("No loaded rows match this filter"));
    check("local no match live count", status(host) === `0 of ${original.length} rows` && rows(host).length === 0);
    check(
      "message associated with correct table",
      host.querySelector(".answer-table")?.textContent.includes("No loaded rows match this filter"),
    );
    await click(host, "Proposed rent ($/SF/year)");
    check("sort while unmatched stays unmatched", status(host) === `0 of ${original.length} rows`);
    await click(host, "Proposed rent ($/SF/year)");
    await click(host, "Clear filter");
    check("clear preserves sorted rows", JSON.stringify(rows(host)) === JSON.stringify(sorted));
    check(
      "clear preserves source disclosures",
      JSON.stringify([...host.querySelectorAll(".answer-source")].map((node) => node.textContent)) ===
        JSON.stringify(sources),
    );
    check("clear keeps ascending sort", host.querySelector('[aria-sort="ascending"]') !== null);
    check("clear restores count", status(host) === `${original.length} of ${original.length} rows`);
    host.querySelectorAll<HTMLElement>(".answer-source summary").item(0).click();
    check("source disclosure opens", host.querySelectorAll<HTMLDetailsElement>(".answer-source").item(0).open);
    await filter(host, "Synthetic Alpha");
    check("matching filter", status(host) === `1 of ${original.length} rows`);
    await click(host, "Reset table");
    check(
      "matching reset clears sort",
      JSON.stringify(rows(host)) === JSON.stringify(original) && !host.querySelector('[aria-sort="ascending"]'),
    );
    await filter(host, "s38-absent-cell-value");
    await render(recordings.populated);
    check("identical mount preserves no matches", status(host) === `0 of ${original.length} rows`);
    await click(host, "Reset table");
    check(
      "unmatched reset restores original order",
      JSON.stringify(rows(host)) === JSON.stringify(original) && host.querySelectorAll("input").item(0).value === "",
    );
    // The populated recording contains one table for both replacement checks.
    const populated = recordings.populated as [(typeof recordings.populated)[number]];
    const second = structuredClone(populated[0]);
    second.id = "second";
    await render([...recordings.populated, second]);
    const tables = host.querySelectorAll(".answer-table");
    await filter(tables.item(0), "s38-absent-cell-value");
    check(
      "independent tables",
      status(tables.item(0)) === `0 of ${original.length} rows` &&
        rows(tables.item(1)).length === original.length &&
        !tables.item(1).textContent.includes("No loaded rows match"),
    );
    await filter(tables.item(1), "Synthetic Alpha");
    await click(tables.item(0), "Clear filter");
    check("independent clear", rows(tables.item(0)).length === original.length && rows(tables.item(1)).length === 1);
    await filter(tables.item(0), "s38-absent-cell-value");
    await render(recordings.populated, "replacement");
    check(
      "identity replacement resets local filter",
      rows(host).length === original.length && host.querySelectorAll("input").item(0).value === "",
    );
    await filter(host, "s38-absent-cell-value");
    const changed = structuredClone(populated);
    changed[0].rows.reverse();
    await render(changed, "replacement");
    check(
      "content replacement resets local filter",
      rows(host).length === original.length && host.querySelectorAll("input").item(0).value === "",
    );
    await render([{ type: "html", id: "invalid" }]);
    check(
      "invalid block refuses table",
      host.textContent === "Interactive answer unavailable" && !host.querySelector("table"),
    );
    await render(recordings.populated);
    check("valid replacement after invalid", rows(host).length === original.length);
    await render([{ type: "html", id: "invalid" }]);
    api.disposeAnswerBlocks(host);
    check("invalid disposal", host.childNodes.length === 0);
    await render(recordings.populated);
    check("valid remount", rows(host).length === original.length);
    api.disposeAnswerBlocks(host);
    check("matching disposal", host.childNodes.length === 0);
    await render(recordings.populated);
    await filter(host, "s38-absent-cell-value");
    api.disposeAnswerBlocks(host);
    api.disposeAnswerBlocks(host);
    check("unmatched disposal idempotent", host.childNodes.length === 0);
    return assertions;
  } finally {
    api.disposeAnswerBlocks(host);
    host.remove();
  }
}

export async function prove({
  origin,
  timeoutMs = 30000,
  fixture = false,
  engine = chromium,
}: {
  origin: string;
  timeoutMs?: number;
  fixture?: boolean;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}) {
  const started = Date.now();
  const receipt: {
    release: Awaited<ReturnType<typeof readAppRelease>> | null;
    assets: { url: string; sha256: string }[];
    assertions: Assertion[];
  } = { release: null, assets: [], assertions: [] };
  let browser: Browser | undefined;
  let timer: NodeJS.Timeout | undefined;
  const controller = new AbortController();
  const unavailable = (message: string) => Object.assign(new Error(message), { unavailable: true });
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(unavailable("total deadline exceeded"));
      reject(controller.signal.reason);
    }, timeoutMs);
  });
  try {
    await Promise.race([
      deadline,
      (async () => {
        let requests = 0;
        let bytes = 0;
        const get = async (url: string) => {
          if (++requests > 20) throw unavailable("twenty-fetch cap exceeded");
          let response: Response;
          try {
            response = await proofFetch(url, { signal: controller.signal, redirect: "error", cache: "no-store" });
          } catch {
            throw unavailable("asset fetch unavailable");
          }
          if (!response.ok) throw unavailable(`asset unavailable ${new URL(url).pathname}`);
          const chunks = [];
          // A successful proof read requires a body. A null body must fail iteration.
          for await (const chunk of response.body as ReadableStream<Uint8Array>) {
            bytes += chunk.length;
            if (bytes > 16 * 1024 * 1024) throw unavailable("asset byte cap exceeded");
            chunks.push(chunk);
          }
          return Buffer.concat(chunks);
        };
        receipt.release = await readAppRelease(origin, async (url) => ({
          type: "application/json",
          body: await get(url.href),
        }));
        const assets = new Map<string, Buffer>();
        const pending = [`${origin}/js/ui-answers.generated.js`];
        function queueDependencies(url: string, contents: Buffer) {
          for (const entry of parse(contents.toString())[0]) {
            if (entry.d === -2) continue;
            if (!entry.n) throw unavailable("unresolved module dependency");
            const dependency = new URL(entry.n, url);
            if (
              dependency.origin !== origin ||
              dependency.search ||
              dependency.hash ||
              !/^\/js\/[a-zA-Z0-9_-]+\.generated\.js$/.test(dependency.pathname)
            )
              throw unavailable("module outside generated asset allowlist");
            if (!assets.has(dependency.href) && !pending.includes(dependency.href)) pending.push(dependency.href);
            if (assets.size + pending.length > 19) throw unavailable("twenty-fetch cap exceeded");
          }
        }
        await init;
        for (let url = pending.shift(); url !== undefined; url = pending.shift()) {
          if (assets.has(url)) continue;
          const contents = await get(url);
          assets.set(url, contents);
          receipt.assets.push({ url, sha256: createHash("sha256").update(contents).digest("hex") });
          queueDependencies(url, contents);
        }
        browser = await launchProofBrowser(
          engine,
          { headless: true, args: [...CHROMIUM_SAFETY_ARGS], timeout: Math.max(1, timeoutMs - (Date.now() - started)) },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) {
          await browser.close();
          throw unavailable("total deadline exceeded");
        }
        const context = await browser.newContext({ serviceWorkers: "block" });
        await context.route("**/*", (route) => {
          const url = route.request().url();
          if (url === `${origin}/__answer-proof`)
            return route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
          const body = assets.get(url);
          return body ? route.fulfill({ contentType: "text/javascript", body }) : route.abort();
        });
        const page = await context.newPage();
        await page.goto(`${origin}/__answer-proof`);
        receipt.assertions = await page.evaluate(assertAnswerTables, recordingsFixture);
      })(),
    ]);
    return {
      ...receipt,
      status: fixture ? "fixture_passed" : "insufficient_evidence",
      natural: "Signed-in natural answer and read count require separate authorized audit",
      exitCode: fixture ? 0 : 78,
    };
  } catch (cause) {
    const error: Error & { exitCode?: number; unavailable?: boolean } =
      cause instanceof Error ? cause : Error(String(cause));
    if (!error.unavailable) receipt.assertions.push({ name: error.message, passed: false });
    return {
      ...receipt,
      status: error.unavailable || error.exitCode === 78 ? "insufficient_evidence" : "failed",
      error: error.message,
      exitCode: error.unavailable || error.exitCode === 78 ? 78 : 1,
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
    await browser?.close();
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        origin: { type: "string" },
        "timeout-ms": { type: "string", default: "30000" },
        fixture: { type: "boolean", default: false },
      },
    });
    const url = new URL(values.origin ?? "");
    const timeoutMs = Number(values["timeout-ms"]);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.href !== `${url.origin}/` ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 30000
    )
      throw new Error("Use --origin <origin> --timeout-ms <1..30000>");
    if (values.fixture && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      throw new Error("Fixtures require loopback origin");
    const result = await prove({ origin: url.origin, timeoutMs, fixture: values.fixture });
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode;
  } catch (cause) {
    const error: Error & { exitCode?: number } = cause instanceof Error ? cause : Error(String(cause));
    console.log(JSON.stringify({ status: "failed", error: error.message, exitCode: 1 }));
    process.exitCode = error.exitCode || 1;
  }
}
