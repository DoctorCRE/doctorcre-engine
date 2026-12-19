import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { init, parse } from "es-module-lexer";
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { launchProofBrowser, proofFetch, readAppRelease } from "./app-release-reader.ts";
import { CHROMIUM_SAFETY_ARGS } from "./chromium-safety-args.ts";

type Board = {
  schema_version: string;
  actor: string;
  deals: { id: string; name: string; last_touch?: unknown }[];
  missing_next_action: { owner: string | null; deal_ids: string[] }[];
};
type AgendaClient = { getHomeAgenda(): Promise<Board> };
const { createFixtureClient }: { createFixtureClient(options: { seedUrl: string }): Promise<AgendaClient> } =
  await import("../src/ui/js/fixture-client.ts" satisfies string);
const {
  createLiveClient,
}: {
  createLiveClient(options: { fetchImpl(url: string, request: { body: string }): Promise<Response> }): AgendaClient;
} = await import("../src/ui/js/live-client.ts" satisfies string);
type Check = { name: string; passed: boolean };

export async function syntheticBoard(overrides: Record<string, unknown> = {}) {
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url));
  const fixture = await createFixtureClient({ seedUrl: `data:application/json;base64,${seed.toString("base64")}` });
  const snapshot = await fixture.getHomeAgenda();
  const deals = snapshot.deals.slice(0, 4).map((deal, i) => ({
    ...deal,
    id: `synthetic/${i}?`,
    name: `Synthetic deal ${i}`,
    owner: i === 2 ? "dell" : i === 3 ? null : "joe",
    phase: "Negotiation",
    last_touch: ["2026-02-31", "2028-02-29", null, "2026-03-01"][i],
    short_name: `Synthetic ${i}`,
    item_schema_version: "deal-items.v1",
    items: [],
    needs_next_action: true,
    ...(i === 0 ? overrides : {}),
  }));
  const [, , third, fourth] = deals;
  assert.ok(third && fourth);
  const payload = {
    schema_version: snapshot.schema_version,
    actor: "joe",
    deals,
    missing_next_action: [
      { owner: "joe", deal_ids: deals.slice(0, 2).map((d) => d.id) },
      { owner: "dell", deal_ids: [third.id] },
      { owner: null, deal_ids: [fourth.id] },
    ],
  };
  const client = createLiveClient({
    fetchImpl: async (_url, request) => {
      const rpc = JSON.parse(request.body);
      assert.equal(rpc.params.name, "read-home-agenda");
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      });
    },
  });
  return client.getHomeAgenda();
}

export async function exerciseHomeDates(board: Board) {
  const { mountMissingNextStep } = await import("/js/ui-next-step.generated.js" satisfies string);
  const results: Check[] = [];
  const check = (name: string, condition: boolean) => {
    if (!condition) throw Error(name);
    results.push({ name, passed: true });
  };
  const host = document.createElement("main");
  document.body.append(host);
  const drawn = async (name: string, condition: () => boolean) => {
    const deadline = performance.now() + 5000;
    while (!condition() && performance.now() < deadline) await new Promise(requestAnimationFrame);
    check(name, condition());
  };
  // The proof requires a toggle whenever the section is expandable.
  const button = (host: HTMLElement) => host.querySelector("button") as HTMLButtonElement;
  const links = () => host.querySelectorAll("a").length;
  const view = mountMissingNextStep(host, { joe: "Joe", dell: "Dell" });
  const update = (scope: string) => view.update(board, scope);
  let disposed = false;
  try {
    update("team");
    await drawn("collapsed shows one deal per owner", () => links() === 3);
    check(
      "impossible date unavailable without Mar 3",
      host.textContent.includes("Last touch unavailable") && !host.textContent.includes("Mar 3"),
    );
    check("explicit missing date differs", host.textContent.includes("No last touch"));
    check(
      "owner groups and phase retained",
      host.querySelectorAll('[role="group"], .home-missing-next-step > section').length === 3 &&
        host.textContent.includes("Negotiation"),
    );
    const toggle = button(host);
    toggle.focus();
    toggle.click();
    await drawn(
      "expanded shows all and retains focus",
      () => links() === 4 && document.activeElement === toggle && toggle.getAttribute("aria-expanded") === "true",
    );
    check("valid leap date formatted without timezone shift", host.textContent.includes("Last touch Feb 29"));
    check(
      "links and names retained",
      [...host.querySelectorAll("a")].every((link) =>
        board.deals.some(
          (deal) =>
            link.getAttribute("href") === `/deals?deal=${encodeURIComponent(deal.id)}&focus=next-step` &&
            link.textContent.includes(deal.name),
        ),
      ),
    );
    update("mine");
    await drawn("expanded mine keeps own and unassigned", () => links() === 3 && !host.textContent.includes("Dell"));
    button(host).click();
    await drawn("show less collapses", () => links() === 2 && button(host).getAttribute("aria-expanded") === "false");
    update("team");
    await drawn("collapsed team restores owners", () => links() === 3);
    // The seed supplies four synthetic deals for the three owner groups.
    const [first] = board.deals as [Board["deals"][number], ...Board["deals"]];
    for (const [value, text] of [
      ["2028-02-29", "Last touch Feb 29"],
      [null, "No last touch"],
      ["2026-02-31", "Last touch unavailable"],
      ["2026-03-01", "Last touch Mar 1"],
      ["2025-02-29", "Last touch unavailable"],
      ["1900-02-29", "Last touch unavailable"],
      ["2000-02-29", "Last touch Feb 29"],
      ["2026-00-01", "Last touch unavailable"],
      ["2026-01-00", "Last touch unavailable"],
      ["", "Last touch unavailable"],
      [0, "Last touch unavailable"],
      [false, "Last touch unavailable"],
      ["2026-02-28T23:00:00-06:00", "Last touch unavailable"],
      ["2026-02-28junk", "Last touch unavailable"],
    ]) {
      const name = `Synthetic deal for ${JSON.stringify(value)}`;
      first.name = name;
      first.last_touch = value;
      update("team");
      // The name confirms a commit even when consecutive inputs have the same date label.
      await drawn(
        `refresh date ${JSON.stringify(value)}`,
        () =>
          host.querySelector("a strong")?.textContent === name &&
          host.querySelector("a div span")?.textContent === text,
      );
    }
    board.missing_next_action = [];
    update("team");
    await drawn("collapsed empty hides panel", () => host.childElementCount === 0);
    board.missing_next_action = [{ owner: "joe", deal_ids: board.deals.slice(0, 2).map((d) => d.id) }];
    update("team");
    await drawn("empty recovers collapsed", () => links() === 1);
    button(host).click();
    await drawn("show all expands again", () => links() === 2);
    board.missing_next_action = [];
    update("team");
    await drawn("expanded empty hides panel", () => host.childElementCount === 0);
    board.missing_next_action = [{ owner: "joe", deal_ids: board.deals.slice(0, 2).map((d) => d.id) }];
    update("team");
    await drawn("empty recovers expanded", () => links() === 2);
    board.missing_next_action = [];
    update("team");
    await drawn("empty panel clears before disposal", () => host.childElementCount === 0);
    view.dispose();
    disposed = true;
    check("empty dispose removes island", host.childElementCount === 0);
  } finally {
    if (!disposed) view.dispose();
    host.remove();
  }
  for (const expanded of [false, true]) {
    const host = document.createElement("main");
    document.body.append(host);
    const view = mountMissingNextStep(host, {});
    board.missing_next_action = [{ owner: "joe", deal_ids: board.deals.slice(0, 2).map((d) => d.id) }];
    view.update(board, "team");
    await drawn("panel draws before disposal", () => host.querySelectorAll("a").length === 1);
    if (expanded) {
      button(host).click();
      await drawn("panel expands before disposal", () => host.querySelectorAll("a").length === 2);
    }
    view.dispose();
    check(`${expanded ? "expanded" : "collapsed"} dispose removes island`, host.childElementCount === 0);
    host.remove();
  }
  return results;
}

const unavailable = (message: string) => Object.assign(Error(message), { exitCode: 78 });
export function options(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      origin: { type: "string" },
      "timeout-ms": { type: "string", default: "30000" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true } as const;
  const base = new URL(values.origin ?? "");
  assert.ok(
    base.protocol === "https:" ||
      (base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)),
  );
  assert.equal(base.href, `${base.origin}/`);
  const timeoutMs = Number(values["timeout-ms"]);
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000);
  return { origin: base.origin, timeoutMs };
}

export async function prove({ origin, timeoutMs }: { origin: string; timeoutMs: number }) {
  const assets = new Map<string, Buffer>(),
    hashes: { path: string; sha256: string }[] = [];
  const controller = new AbortController();
  let browser: Browser | undefined,
    timer: NodeJS.Timeout | undefined,
    release: Awaited<ReturnType<typeof readAppRelease>> | undefined,
    requests = 0,
    assertions: Check[] = [];
  const read = async (url: URL) => {
    if (++requests > 22) throw unavailable("Request cap exceeded");
    let response: Response;
    try {
      response = await proofFetch(url, { signal: controller.signal, redirect: "error", cache: "no-store" });
    } catch {
      throw unavailable("Release or asset unavailable");
    }
    if (!response.ok) throw unavailable(`Unavailable ${new URL(url).pathname}`);
    const chunks = [];
    let size = 0;
    // The fetch declaration includes bodyless responses. These proofs read asset bytes.
    for await (const chunk of response.body as ReadableStream<Uint8Array>) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw unavailable("Asset byte cap exceeded");
      chunks.push(chunk);
    }
    return { type: response.headers.get("content-type") || "", body: Buffer.concat(chunks) };
  };
  const work = async () => {
    release = await readAppRelease(origin, read);
    await init;
    const queue = ["/js/ui-next-step.generated.js"];
    const enqueueDependencies = (path: string, body: Buffer) => {
      for (const entry of parse(body.toString())[0]) {
        if (entry.d === -2) continue;
        if (!entry.n) throw unavailable("Uninspectable dependency");
        const url = new URL(entry.n, new URL(path, origin));
        if (
          url.origin !== origin ||
          url.search ||
          url.hash ||
          !/^\/js\/ui-shared-[A-Z0-9]+\.generated\.js$/.test(url.pathname)
        )
          throw unavailable("Dependency outside generated chunk allowlist");
        if (!queue.includes(url.pathname)) queue.push(url.pathname);
      }
    };
    for (const path of queue) {
      if (controller.signal.aborted) throw unavailable("Proof deadline exceeded");
      if (queue.length > 20) throw unavailable("Asset cap exceeded");
      const response = await read(new URL(path, origin));
      if (!/javascript/.test(response.type)) throw unavailable("Asset is not JavaScript");
      assets.set(path, response.body);
      hashes.push({ path, sha256: createHash("sha256").update(response.body).digest("hex") });
      enqueueDependencies(path, response.body);
    }
    const board = await syntheticBoard();
    const launched = await launchProofBrowser(chromium, { args: [...CHROMIUM_SAFETY_ARGS], timeout: timeoutMs });
    if (controller.signal.aborted) {
      await launched.close();
      throw unavailable("Proof deadline exceeded");
    }
    browser = launched;
    const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "America/Los_Angeles" });
    context.setDefaultTimeout(timeoutMs);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
      if (url.pathname === "/__home_dates_proof__")
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Synthetic Home date proof</title>",
        });
      const bytes = assets.get(url.pathname);
      return bytes ? route.fulfill({ contentType: "text/javascript", body: bytes }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(`${origin}/__home_dates_proof__`);
    assertions = await page.evaluate(exerciseHomeDates, board);
    const after = await readAppRelease(origin, read);
    assert.deepEqual(after, release, "Release changed during proof");
    return {
      release,
      assets: hashes,
      assertions,
      requests,
      scope: "Deployed synthetic behavior only. No signed-in customer journey.",
    };
  };
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(unavailable("Proof deadline exceeded"));
        }, timeoutMs);
      }),
    ]);
  } catch (cause) {
    const error: Error & { receipt?: unknown } = cause instanceof Error ? cause : Error(String(cause));

    error.receipt = {
      release,
      assets: hashes,
      assertions: [...assertions, { name: error.message, passed: false }],
      requests,
    };
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await browser?.close();
  }
}
if (import.meta.main) {
  try {
    const parsed = options(process.argv.slice(2));
    if ("help" in parsed)
      console.log(
        "Usage: node scripts/prove-home-next-step-touch-date-integrity.ts --origin <origin> --timeout-ms <1..30000>\nExits 0 passed, 1 contradiction or invalid arguments, 78 unavailable.",
      );
    else console.log(JSON.stringify(await prove(parsed)));
  } catch (cause) {
    const error: Error & { exitCode?: number; receipt?: unknown } =
      cause instanceof Error ? cause : Error(String(cause));
    console.log(JSON.stringify(error.receipt || { error: error.message }));
    process.exitCode = error.exitCode || 1;
  }
}
