import assert from "node:assert/strict";
import test from "node:test";
import { type DOMWindow, JSDOM } from "jsdom";

type OriginationQuery = { limit?: number; before_id?: string | null };
type OriginationCard = {
  name: string;
  why_now: string;
  route: string;
  evidence_date: string;
  source_url: string;
  client_refs?: string[];
};
type OriginationPage = {
  contract: string;
  cards: OriginationCard[];
  coverage: { source: string; status: string }[];
  next_cursor: string | null;
  outreach_started: boolean;
};
type Client = { listPracticeOrigination(args?: OriginationQuery): Promise<OriginationPage> };
type FetchInit = { credentials: string; body: string };
type ClientOptions = {
  docContext: boolean;
  fetchImpl(path: string, init: FetchInit): Promise<{ ok: boolean; json(): Promise<unknown> }>;
};

import { ensureBrowserAssets } from "./browser-assets.ts";

await ensureBrowserAssets();
type LiveClientModule = {
  createLiveClient(options: ClientOptions): Client;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClient: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClient)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClient;
type LeadsClientModule = {
  createLeadBoardClient(options: ClientOptions): Client;
};
function isLeadsClientModule(value: unknown): value is LeadsClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLeadBoardClient" in value &&
    typeof value.createLeadBoardClient === "function"
  );
}
const leadsClient: unknown = await import(import.meta.resolve("../src/ui/js/leads-client.ts"));
if (!isLeadsClientModule(leadsClient)) throw new Error("Missing expected exports from ../src/ui/js/leads-client.ts");
const { createLeadBoardClient } = leadsClient;
type FixtureClientModule = {
  createFixtureClient(options: { docContext: boolean; seedUrl: string }): Promise<Client>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClient: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClient))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClient;
type PracticeOriginationModule = {
  practiceOriginationFixture(args?: OriginationQuery): OriginationPage;
};
function isPracticeOriginationModule(value: unknown): value is PracticeOriginationModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "practiceOriginationFixture" in value &&
    typeof value.practiceOriginationFixture === "function"
  );
}
const practiceOrigination: unknown = await import(import.meta.resolve("../src/ui/fixtures/practice-origination.ts"));
if (!isPracticeOriginationModule(practiceOrigination))
  throw new Error("Missing expected exports from ../src/ui/fixtures/practice-origination.ts");
const { practiceOriginationFixture } = practiceOrigination;
type ContactReasonsModule = {
  mountContactReasons(options: {
    host: HTMLElement;
    window: DOMWindow;
    home?: boolean;
    client: { listPracticeOrigination(args: OriginationQuery): Promise<unknown> };
  }): { refresh(): Promise<void>; dispose(): void };
};
function isContactReasonsModule(value: unknown): value is ContactReasonsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountContactReasons" in value &&
    typeof value.mountContactReasons === "function"
  );
}
const contactReasons: unknown = await import(import.meta.resolve("../js/ui-contact-reasons.generated.js"));
if (!isContactReasonsModule(contactReasons))
  throw new Error("Missing expected exports from ../js/ui-contact-reasons.generated.js");
const { mountContactReasons } = contactReasons;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function params(body: string): unknown {
  const value: unknown = JSON.parse(body);
  if (typeof value !== "object" || value === null || !("params" in value)) throw new Error("Expected request params");
  return value.params;
}

const empty = {
  ok: true,
  contract: "practice-origination.v1",
  cards: [],
  coverage: [],
  next_cursor: null,
  outreach_started: false,
};
for (const create of [createLiveClient, createLeadBoardClient])
  test(`${create.name} reads paged origination evidence without writes`, async () => {
    const calls: { path: string; init: FetchInit }[] = [];
    const client = create({
      docContext: false,
      fetchImpl: async (path, init) => {
        calls.push({ path, init });
        return {
          ok: true,
          json: async () => ({ result: { content: [{ type: "text", text: JSON.stringify(empty) }] } }),
        };
      },
    });
    assert.deepEqual(await client.listPracticeOrigination({ limit: 25, before_id: "42" }), empty);
    assert.equal(required(calls[0]).path, "/mcp");
    assert.equal(required(calls[0]).init.credentials, "same-origin");
    assert.deepEqual(params(required(calls[0]).init.body), {
      name: "list-practice-origination",
      arguments: { limit: 25, before_id: "42" },
    });
  });

test("fixture provides dated synthetic routes and explicit source coverage with pagination", async () => {
  const { readFile } = await import("node:fs/promises");
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url));
  const client = await createFixtureClient({
    docContext: false,
    seedUrl: `data:application/json;base64,${seed.toString("base64")}`,
  });
  const first = await client.listPracticeOrigination({ limit: 2 });
  assert.equal(first.contract, "practice-origination.v1");
  assert.equal(first.cards.length, 2);
  assert.equal(required(first.cards[0]).why_now, "NPI enumerated on 2026-10-26");
  assert.equal(first.next_cursor, "5");
  const rest = await client.listPracticeOrigination({ before_id: first.next_cursor });
  const rows = [...first.cards, ...rest.cards];
  assert.deepEqual([...new Set(rows.map((c) => c.route))].sort(), [
    "identity_review",
    "relationship_follow_up",
    "research",
  ]);
  assert.ok(rows.every((c) => c.name.startsWith("Demo ") && c.evidence_date && c.source_url.startsWith("https://")));
  assert.equal(required(first.coverage.find((c) => c.source === "nppes")).status, "available");
  assert.equal(required(first.coverage.find((c) => c.source === "formation-fl")).status, "unavailable");
  assert.equal(required(first.coverage.find((c) => c.source === "recorder-other")).status, "uncovered");
  assert.equal(rest.outreach_started, false);
  required(first.cards[0]).name = "Changed";
  assert.notEqual(required((await client.listPracticeOrigination()).cards[0]).name, "Changed");
});

test("rendered reasons preserve date meaning, relationship routing, review holds and coverage", async (t) => {
  const dom = new JSDOM('<section id="reasons"></section>', { url: "http://localhost/leads" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.getElementById("reasons"));
  const view = mountContactReasons({
    host,
    window: dom.window,
    client: { listPracticeOrigination: async () => practiceOriginationFixture() },
  });
  t.after(() => view.dispose());
  await view.refresh();
  required(host.querySelector<HTMLButtonElement>("[data-show-reasons]")).click();
  assert.equal(host.querySelectorAll(".work-card").length, 6);
  assert.equal(
    required(host.querySelector('a[href="/clients?record=demo-client"]')).textContent,
    "Follow up with DEMO-CLIENT",
  );
  const review = required(
    [...host.querySelectorAll("article")].find((c) => required(c.textContent).includes("Needs review")),
  );
  assert.match(required(review.textContent), /Demo Similar Practice/);
  assert.equal(review.querySelectorAll("button").length, 0);
  assert.equal(review.querySelectorAll("a").length, 1);
  assert.match(required(host.textContent), /Practice registered in NPPES/);
  assert.match(required(host.textContent), /Medicare enrollment evidence corrected/);
  assert.match(required(host.textContent), /Publication date/);
  assert.match(required(host.textContent), /Oct 26, 2026/);
  assert.doesNotMatch(required(host.textContent), /Alabama formations · Not yet covered/);
  assert.match(required(host.textContent), /NPPES · Covered/);
  assert.equal(host.querySelectorAll('a[target="_blank"]').length, 6);
  assert.equal(host.querySelectorAll("button").length, 1);
});

test("The reasons preview caps research reasons at two and keeps the evidence links", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  const view = mountContactReasons({
    host,
    window: dom.window,
    home: true,
    client: { listPracticeOrigination: async () => practiceOriginationFixture() },
  });
  t.after(() => view.dispose());
  await view.refresh();
  assert.equal(host.querySelectorAll("article").length, 2);
  assert.equal(host.querySelectorAll("h3 a").length, 0);
  assert.equal(host.querySelectorAll("header a").length, 0);
  assert.equal(host.querySelectorAll('article a[target="_blank"]').length, 2);
  assert.doesNotMatch(required(host.textContent), /Follow up with|Needs review/);
});

test("failed reads stay distinct from empty results, retry recovers, and session retirement rejects late data", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/leads" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  let result: { contract: string } = { contract: "wrong" };
  const client = { listPracticeOrigination: async () => result };
  const view = mountContactReasons({ host, window: dom.window, client });
  t.after(() => view.dispose());
  await view.refresh();
  assert.match(required(host.textContent), /Contact reasons unavailable/);
  assert.doesNotMatch(required(host.textContent), /No new reasons/);
  result = practiceOriginationFixture();
  await view.refresh();
  assert.equal(host.querySelectorAll("article").length, 2);
  let release: ((value: { contract: string }) => void) | undefined;
  client.listPracticeOrigination = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = view.refresh();
  await Promise.resolve();
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  required(release)(result);
  await pending;
  assert.equal(host.querySelectorAll("article").length, 0);
  assert.doesNotMatch(required(host.textContent), /Demo /);
  assert.match(required(host.textContent), /Sign in/);
});

test("follow-up identifies the matched client even when its name differs from public evidence", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/leads" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  const payload = practiceOriginationFixture();
  payload.cards = [required(payload.cards[1])];
  required(payload.cards[0]).client_refs = ["C-DEMO"];
  const view = mountContactReasons({
    host,
    window: dom.window,
    client: { listPracticeOrigination: async () => payload },
  });
  t.after(() => view.dispose());
  await view.refresh();
  assert.equal(required(host.querySelector("h3 a")).textContent, "Follow up with C-DEMO");
  assert.match(required(host.textContent), /Demo Client Practice/);
});

test("More reasons pages without duplicates and preserves the focused source on refresh", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/leads" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  let lastArgs: OriginationQuery | undefined;
  const view = mountContactReasons({
    host,
    window: dom.window,
    client: {
      listPracticeOrigination: async (args) => {
        lastArgs = args;
        return practiceOriginationFixture({ ...args, limit: 2 });
      },
    },
  });
  t.after(() => view.dispose());
  await view.refresh();
  assert.equal(host.querySelectorAll("article").length, 2);
  required(host.querySelector<HTMLButtonElement>("[data-more-reasons]")).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(required(lastArgs).before_id, "5");
  required(host.querySelector<HTMLButtonElement>("[data-show-reasons]")).click();
  assert.equal(host.querySelectorAll("article").length, 4);
  const source = required(host.querySelector<HTMLAnchorElement>('a[target="_blank"]'));
  source.focus();
  await view.refresh();
  const focused = dom.window.document.activeElement;
  if (!(focused instanceof dom.window.HTMLAnchorElement)) throw new Error("Expected focus on an evidence link");
  assert.equal(focused.href, source.href);
});

test("Home hides empty results and skips malformed cards", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  let payload: { contract: string; cards: ({ id: string } | OriginationCard)[] } = { ...empty };
  const view = mountContactReasons({
    host,
    window: dom.window,
    home: true,
    client: { listPracticeOrigination: async () => payload },
  });
  t.after(() => view.dispose());
  await view.refresh();
  assert.equal(host.hidden, true);
  payload = practiceOriginationFixture();
  payload.cards.unshift({ id: "broken" });
  await view.refresh();
  assert.equal(host.hidden, false);
  assert.equal(host.querySelectorAll("article").length, 2);
  assert.doesNotMatch(required(host.textContent), /unavailable/);
});

test("reason content remains text when public evidence contains markup", async (t) => {
  const dom = new JSDOM("<section></section>", { url: "http://localhost/leads" });
  t.after(() => dom.window.close());
  const host = required(dom.window.document.querySelector("section"));
  const payload = practiceOriginationFixture();
  required(payload.cards[0]).name = "<img src=x onerror=alert(1)>";
  const view = mountContactReasons({
    host,
    window: dom.window,
    client: { listPracticeOrigination: async () => payload },
  });
  t.after(() => view.dispose());
  await view.refresh();
  assert.match(host.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(host.querySelector("img"), null);
});
