import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { LaunchOptions, Locator, Page, Route } from "playwright";
import { chromium } from "playwright";
import { launchProofBrowser, proofFetch, readAppRelease } from "./app-release-reader.ts";
import { CHROMIUM_SAFETY_ARGS } from "./chromium-safety-args.ts";
import { requireContainingRelease } from "./containing-release.ts";
import { warnScriptError } from "./script-errors.ts";

type ProofPage = Pick<Page, "getByRole" | "evaluate"> & {
  route(pattern: string, handler: (route: Route) => Promise<void>): Promise<unknown>;
  goto(url: string): Promise<unknown>;
  waitForFunction(predicate: () => unknown): Promise<unknown>;
  locator(selector: string): Pick<Locator, "count" | "getAttribute" | "textContent">;
};
type AcquiredPage = ProofPage & Pick<Page, "close">;
type ProofBrowser = { newPage(): Promise<ProofPage>; close(): Promise<void> };
type ProofEngine = { launch(options: LaunchOptions): Promise<ProofBrowser> };
type Connection = { contexts(): { newPage(): Promise<AcquiredPage> }[]; close(): Promise<void> };
type Connector = { connectOverCDP(endpoint: string, options: { timeout?: number }): Promise<Connection> };
type ProofOptions = {
  origin: string;
  commit: string;
  ref: string;
  proposalId: string;
  foreignRef: string;
  timeoutMs?: number;
  engine?: ProofEngine | undefined;
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const insufficient = (message: string) => Object.assign(Error(message), { exitCode: 78 });
// Closing a tab over CDP can hang in real Chrome (Chromium bug 536385539).
const PAGE_CLOSE_MS = 5_000;

async function closesWithin(page: Pick<Page, "close">) {
  const settled = new AbortController();
  try {
    return await Promise.race([page.close().then(() => true), delay(PAGE_CLOSE_MS, false, { signal: settled.signal })]);
  } finally {
    settled.abort();
  }
}
export function signedInReplyEngine(endpoint: string, engine: Connector = chromium) {
  const url = new URL(endpoint);
  assert.ok(
    ["http:", "ws:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.username &&
      !url.password,
    "loopback CDP required",
  );
  return {
    async launch(options: LaunchOptions) {
      let connection: Connection;
      try {
        connection = await engine.connectOverCDP(
          endpoint,
          options.timeout === undefined ? {} : { timeout: options.timeout },
        );
      } catch {
        throw insufficient("Signed-in browser unavailable");
      }
      const acquisitions: Promise<AcquiredPage>[] = [];
      let closing = false;
      return {
        async newPage() {
          const context = connection.contexts()[0];
          if (!context) throw insufficient("Signed-in context unavailable");
          const pending = context.newPage().then(
            async (page) => {
              if (closing) await page.close();
              return page;
            },
            () => {
              throw insufficient("Signed-in page unavailable");
            },
          );
          acquisitions.push(pending);
          return pending;
        },
        async close() {
          closing = true;
          try {
            const closed = await Promise.all(acquisitions.map((pending) => pending.then(closesWithin, () => true)));
            if (closed.includes(false))
              throw insufficient(`A proof tab did not close within ${PAGE_CLOSE_MS} ms; close it in Chrome`);
          } finally {
            await connection.close();
          }
        },
      };
    },
  };
}

export async function prove({ origin, commit, ref, proposalId, foreignRef, timeoutMs = 30000, engine }: ProofOptions) {
  let stage = "release";
  const lifetime = new AbortController();
  const timer = setTimeout(() => lifetime.abort(insufficient(`Total proof deadline exceeded at ${stage}`)), timeoutMs);
  let browser: ProofBrowser | undefined;
  let acquisition: Promise<ProofBrowser> | undefined;
  try {
    const get = async (url: URL) => {
      const response = await proofFetch(url, { signal: lifetime.signal, cache: "no-store" });
      return { type: response.headers.get("content-type") || "", body: Buffer.from(await response.arrayBuffer()) };
    };
    const release: unknown = await readAppRelease(origin, get);
    assert.ok(object(release) && typeof release.source_commit === "string");
    assert.match(commit || "", /^[a-f0-9]{40}$/);
    assert.ok(!/^0+$/.test(commit));
    await requireContainingRelease(commit, release.source_commit, { signal: lifetime.signal });
    if (!engine) throw insufficient("Use --cdp-url with an existing authorized partner session");
    assert.match(ref || "", /^al1_[A-Za-z0-9_-]{1,120}$/);
    assert.match(foreignRef || "", /^al1_[A-Za-z0-9_-]{1,120}$/);
    assert.notEqual(ref, foreignRef);
    assert.match(proposalId || "", /^[0-9a-f-]{36}$/i);
    const launched: ProofBrowser = await launchProofBrowser(
      {
        launch(options: LaunchOptions) {
          acquisition = engine.launch({ ...options, args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])] });
          return acquisition;
        },
      },
      { timeout: timeoutMs, args: [...CHROMIUM_SAFETY_ARGS] },
      { signal: lifetime.signal },
    );
    browser = launched;
    const page = await launched.newPage();
    let requests = 0;
    let violation: string | undefined;
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (++requests > 512 || url.origin !== origin || !["GET", "POST"].includes(request.method())) {
        violation = "Network budget or origin violation";
        return route.abort();
      }
      if (request.method() === "POST") {
        let rpc: unknown;
        try {
          rpc = request.postDataJSON();
        } catch (error) {
          warnScriptError("Reply action proof request body could not be read", error);
        }
        if (
          object(rpc) &&
          object(rpc.params) &&
          typeof rpc.params.name === "string" &&
          rpc.method === "tools/call" &&
          ["deal-room-board", "morning-brief"].includes(rpc.params.name)
        )
          return route.fulfill({
            json: {
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                isError: true,
                content: [{ type: "text", text: JSON.stringify({ error: "proof_unrelated_read_refused" }) }],
              },
            },
          });
        if (
          url.pathname !== "/mcp" ||
          !object(rpc) ||
          rpc.method !== "tools/call" ||
          !object(rpc.params) ||
          !["read-engine-home-card", "read-engine-home-draft"].includes(String(rpc.params.name))
        ) {
          violation = "Only the linked review reads are authorized";
          return route.abort();
        }
      }
      return route.continue();
    });
    stage = "open authorized reference";
    await page.goto(`${origin}/a/${ref}?mode=live`);
    await page.waitForFunction(() =>
      Boolean(
        document.querySelector(".home-inline-review form") ||
          document.querySelector("main")?.textContent?.includes("This review is unavailable."),
      ),
    );
    if (!(await page.locator(".home-inline-review form").count()))
      throw insufficient("Authorized reply review unavailable or session not signed in");
    assert.equal(
      await page.evaluate(() => decodeURIComponent(location.pathname)),
      `/inbox/card/reply_draft:${proposalId}`,
      "exact displayed proposal identity",
    );
    stage = "independent read";
    const independent: unknown = await page.evaluate(async (id: string) => {
      const { sessionFetch } = await import(String("/js/ui-private-session.generated.js"));
      const response = await sessionFetch(`/api/engine/reply-drafts/${encodeURIComponent(id)}`, {});
      return response.ok ? response.json() : null;
    }, proposalId);
    if (!independent) throw insufficient("Independent Engine draft read unavailable");
    assert.ok(
      object(independent) &&
        independent.draft_id === proposalId &&
        typeof independent.subject === "string" &&
        typeof independent.body === "string" &&
        (typeof independent.to === "string" || independent.to === null) &&
        (typeof independent.cc === "string" || independent.cc === null),
      "Engine returned the exact draft with its message and recipients",
    );
    const paragraphs = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".home-inline-review form p"), (row) => row.textContent),
    );
    for (const text of [
      independent.subject,
      independent.body,
      `To: ${independent.to || "Unavailable"}`,
      `CC: ${independent.cc || "Unavailable"}`,
    ]) {
      assert.ok(paragraphs.includes(text), "Displayed draft matches Engine evidence");
    }
    stage = "foreign refusal";
    await page.goto(`${origin}/a/${foreignRef}?mode=live`);
    if (await page.getByRole("heading", { name: "Sign in", exact: true }).count())
      throw insufficient("Partner session expired");
    assert.equal(await page.locator(".home-inline-review").count(), 0, "foreign reference exposes no private review");
    assert.equal(
      await page.getByRole("heading", { name: "This link is no longer available", exact: true }).count(),
      1,
      "exact foreign refusal",
    );
    assert.equal(await page.getByRole("button", { name: "Send reply", exact: true }).count(), 0);
    assert.equal(violation, undefined);
    assert.deepEqual(await readAppRelease(origin, get), release, "stable containing release");
    return {
      status: "passed",
      evidence: "natural-signed-in-read-only",
      release,
      assertions: ["exact-proposal", "exact-content-and-recipients", "foreign-ref-refused", "zero-writes"],
      requests,
    };
  } finally {
    clearTimeout(timer);
    lifetime.abort();
    if (browser) await browser.close();
    else if (acquisition)
      await acquisition.then(
        (value) => value.close(),
        () => {},
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        origin: { type: "string" },
        commit: { type: "string" },
        ref: { type: "string" },
        "proposal-id": { type: "string" },
        "foreign-ref": { type: "string" },
        "cdp-url": { type: "string" },
        "timeout-ms": { type: "string", default: "30000" },
      },
    });
    assert.ok(values.origin && values.commit && values.ref && values["proposal-id"] && values["foreign-ref"]);
    const url = new URL(values.origin),
      timeoutMs = Number(values["timeout-ms"]);
    assert.ok(
      url.href === `${url.origin}/` &&
        !url.username &&
        !url.password &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) &&
        Number.isInteger(timeoutMs) &&
        timeoutMs > 0 &&
        timeoutMs <= 30000,
    );
    console.log(
      JSON.stringify(
        await prove({
          origin: url.origin,
          commit: values.commit,
          ref: values.ref,
          proposalId: values["proposal-id"],
          foreignRef: values["foreign-ref"],
          timeoutMs,
          engine: values["cdp-url"] ? signedInReplyEngine(values["cdp-url"]) : undefined,
        }),
      ),
    );
  } catch (error) {
    const exitCode = object(error) && typeof error.exitCode === "number" ? error.exitCode : 1;
    console.log(
      JSON.stringify({
        status: exitCode === 78 ? "insufficient_evidence" : "failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = exitCode;
  }
}
