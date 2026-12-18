import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { uiBundle } from "../scripts/ui-bundle.ts";
import { chromium } from "./browser-harness.ts";
import { componentDocument } from "./component-document.ts";
// The fixture value carries fields the declared type leaves out.
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

type Pending = { resolve(value: unknown): void; reject(reason: unknown): void; signal: AbortSignal };
type Panel = { dispose(): void };
type DocumentsWindow = {
  documentCap: Panel;
  documentsTest: DocumentsTest;
  handoffNotes: Handoff[];
  handoffEmails: Handoff[];
  openedDocs: { documentId: string; version: number }[];
  offerPanel: Panel;
  standaloneOffers: Panel & { update(offers: unknown): void };
  nextOffersSample: unknown;
};
type Handoff = { baseRound: number; text: string; body: string };
type DocumentsTest = {
  requests: unknown[];
  panel: Panel;
  resolve(next?: string | null): void;
  reject(): void;
  aborted(): boolean;
};
type MountModule = {
  mountDealDocuments(element: Element, options: Record<string, unknown>): Panel;
  mountDealOfferRounds(element: Element, options: Record<string, unknown>): Panel & { update(offers: unknown): void };
};

const deal = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const filedDocument = {
  id,
  display_name: "Demo email LOI.pdf",
  document_type: "application/pdf",
  page_count: null,
  content_hash: "a".repeat(64),
  stored_at: "2026-01-01T00:00:00Z",
};
const result = (documents: (typeof filedDocument)[], has_more = false, next_cursor: string | null = null) => ({
  ok: true,
  schema_version: "deal-documents.v1",
  documents,
  has_more,
  next_cursor,
});

test("Documents shows a canonical email PDF and follows the panel statechart", async (t) => {
  const artifact = await temporaryDirectory("doctorcre-documents-", t);
  await buildArtifact({
    root: fileURLToPath(new URL("../", import.meta.url)),
    outDir: artifact,
    commit: "1".repeat(40),
  });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const fixtureEntry = "src/ui/fixtures/deal-documents.ts";
  const canned = await readFile(new URL(`../${fixtureEntry}`, import.meta.url), "utf8");
  const fixtureSource = canned
    .replaceAll('"d14"', JSON.stringify(deal))
    .replace(
      /listDealDocuments: [^\n]+/,
      `listDealDocuments: async (args: unknown) => { const response = await fetch('/fixture-documents', {method:'POST',body:JSON.stringify(args)}); if (!response.ok) throw Object.assign(new Error('private diagnostic'),{status:response.status}); return response.json(); },`,
    );
  assert.match(fixtureSource, /fixture-documents/);
  const fixture = await uiBundle(
    (path) =>
      path === fixtureEntry ? Promise.resolve(fixtureSource) : readFile(new URL(`../${path}`, import.meta.url)),
    fixtureEntry,
  );
  const seed = JSON.parse(
    (await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8"))
      .replaceAll('"d14"', JSON.stringify(deal))
      .replaceAll('"d15"', JSON.stringify(other)),
  );
  seed.deals.push({ ...seed.deals.find((row: { id: string }) => row.id === deal), id: other, name: "Demo other deal" });
  await mkdir(new URL("../out/test-artifacts/deal-documents/", import.meta.url), { recursive: true });
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"])
      await t.test(`${width} ${theme}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 1000 } });
        try {
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.addInitScript(
            (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
            theme,
          );
          await page.route("**/data/board-seed.json", (route) => route.fulfill({ json: seed }));
          await page.route("**/js/ui-deal-documents-fixture.generated.js{,?v=*}", (route) =>
            route.fulfill({ body: fixture, contentType: "text/javascript" }),
          );
          let mode = "ready",
            held: (() => void) | undefined,
            requested: ((value?: unknown) => void) | undefined;
          const requests: Record<string, unknown>[] = [];
          await page.route("**/fixture-documents", async (route) => {
            const args = route.request().postDataJSON();
            if (args.limit !== 50) return route.fulfill({ json: result([]) });
            requests.push(args);
            if (mode === "held") {
              held = () => route.fulfill({ json: result([filedDocument]) }).catch(() => {});
              requested?.();
              return;
            }
            if (mode === "outage" || mode === "expired")
              return route.fulfill({ status: mode === "expired" ? 401 : 503, json: { error: "private diagnostic" } });
            if (mode === "malformed")
              return route.fulfill({ json: result([{ ...filedDocument, content_hash: "bad" }]) });
            if (mode === "empty" || args.deal_id === other) return route.fulfill({ json: result([]) });
            const row = !args.cursor
              ? filedDocument
              : {
                  ...filedDocument,
                  id: args.cursor === "page-2" ? other : "44444444-4444-4444-8444-444444444444",
                  display_name: args.cursor === "page-2" ? "Demo site plan.pdf" : "Demo rejected page.pdf",
                };
            return route.fulfill({ json: result([row], true, args.cursor ? "page-3" : "page-2") });
          });
          await page.goto(`${server.url}/deals?deal=${deal}`);
          const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
          await overview.getByRole("region", { name: "Deal snapshot", exact: true }).waitFor({ timeout: 3000 });
          assert.equal(await overview.getByRole("region", { name: "Terms", exact: true }).count(), 0);
          assert.equal(await page.getByRole("button", { name: "Show sourced terms" }).count(), 0);
          await page.getByRole("tab", { name: "Documents", exact: true }).click({ timeout: 3000 });
          const panel = page.getByRole("region", { name: "Deal documents", exact: true });
          await panel.getByText(filedDocument.display_name, { exact: true }).waitFor();
          assert.equal(
            await panel.locator(`[data-document-id="${id}"]`).getAttribute("data-content-hash"),
            filedDocument.content_hash,
          );
          assert.equal(await panel.getByRole("link").count(), 0);
          assert.equal(required(requests.at(-1)).limit, 50);
          await page.screenshot({
            path: new URL(`../out/test-artifacts/deal-documents/${width}-${theme}.png`, import.meta.url).pathname,
          });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await panel.getByRole("button", { name: "Load more documents" }).click();
          await panel.getByText("Demo site plan.pdf", { exact: true }).waitFor();
          assert.equal(required(requests.at(-1)).cursor, "page-2");
          await panel.getByRole("button", { name: "Load more documents" }).click();
          await panel.getByText("Documents unavailable.", { exact: false }).waitFor();
          assert.equal(await panel.locator("[data-document-id]").count(), 2);
          assert.equal(await panel.getByText("Demo rejected page.pdf", { exact: true }).count(), 0);
          mode = "empty";
          await panel.getByRole("button", { name: "Refresh documents" }).click();
          await panel.getByText("No documents filed for this deal.", { exact: true }).waitFor();
          mode = "outage";
          await panel.getByRole("button", { name: "Refresh documents" }).click();
          await panel.getByText("Documents unavailable.", { exact: false }).waitFor();
          assert.doesNotMatch(required(await panel.textContent()), /private diagnostic/);
          mode = "ready";
          await panel.getByRole("button", { name: "Retry documents" }).click();
          await panel.getByText(filedDocument.display_name, { exact: true }).waitFor();
          mode = "malformed";
          await panel.getByRole("button", { name: "Refresh documents" }).click();
          await panel.getByText("Documents unavailable.", { exact: false }).waitFor();
          assert.equal(await panel.getByText(filedDocument.display_name, { exact: true }).count(), 1);
          assert.equal(
            await panel.locator(`[data-document-id="${id}"]`).getAttribute("data-content-hash"),
            filedDocument.content_hash,
          );
          await panel.getByText("Last successful read. Documents may be out of date.", { exact: true }).waitFor();
          mode = "held";
          const started = new Promise((resolve) => {
            requested = resolve;
          });
          await panel.getByRole("button", { name: "Retry documents" }).click();
          await started;
          await panel.getByText("Loading documents…", { exact: true }).waitFor();
          await page.getByRole("button", { name: "Back to deals", exact: true }).click();
          mode = "empty";
          await page.locator(`.kanban-column [data-id="${other}"] .card-open`).click();
          await page.getByRole("tab", { name: "Documents", exact: true }).click();
          mode = "empty";
          required(held)();
          await panel.getByText("No documents filed for this deal.", { exact: true }).waitFor();
          assert.equal(await page.getByText(filedDocument.display_name, { exact: true }).count(), 0);
          mode = "expired";
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
          await page.getByText("Session expired. Sign in again to view documents.", { exact: true }).waitFor();
          assert.equal(await page.locator("[data-document-id]").count(), 0);
          await page.goto(`${server.url}/deals?deal=${deal}`);
          await page.getByRole("tab", { name: "Documents", exact: true }).click();
          await page.getByText("Session expired. Sign in again to view documents.", { exact: true }).waitFor();
          assert.equal(await page.locator("[data-document-id]").count(), 0);
          await componentDocument(page, server.url, {
            owner: "documents cap",
            // The documents fixture keeps its panels and recorded calls on the page window.
            dispose: (page) =>
              // The documents fixture keeps its panels and recorded calls on the page window.
              page.evaluate(() => (Object(window) as DocumentsWindow).documentCap?.dispose()),
          });
          await page.evaluate(async (document: typeof filedDocument) => {
            const { mountDealDocuments }: MountModule = await import(String("/js/ui-deal-documents.generated.js"));
            const target = window.document.createElement("div");
            window.document.body.append(target);
            let offset = 0;
            // The documents fixture keeps its panels and recorded calls on the page window.
            Object.defineProperty(window, "documentCap", {
              value: mountDealDocuments(target, {
                dealId: "11111111-1111-4111-8111-111111111111",
                client: {
                  async listDealDocuments(args: { limit: number }) {
                    if (args.limit !== 50) throw Error("Unbounded page");
                    const documents = Array.from({ length: 49 }, () => ({
                      ...document,
                      id: `00000000-0000-4000-8000-${String(++offset).padStart(12, "0")}`,
                    }));
                    return {
                      ok: true,
                      schema_version: "deal-documents.v1",
                      documents,
                      has_more: true,
                      next_cursor: String(offset),
                    };
                  },
                },
              }),
            });
          }, filedDocument);
          const cap = page.getByRole("region", { name: "Deal documents", exact: true }).last();
          for (let count = 49; count < 500; count += 49) {
            await page.waitForFunction(
              (count) => window.document.querySelectorAll("[data-document-id]").length === count,
              count,
            );
            await cap.getByRole("button", { name: "Load more documents" }).focus();
            await page.keyboard.press("Enter");
          }
          await cap.getByText("Showing the first 500 documents. Refresh to start again.", { exact: true }).waitFor();
          assert.equal(await cap.locator("[data-document-id]").count(), 500);
          assert.equal(await cap.getByRole("button", { name: "Load more documents" }).count(), 0);
          // The documents fixture keeps its panels and recorded calls on the page window.
          await page.evaluate(() => (Object(window) as DocumentsWindow).documentCap.dispose());
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
});

test("Documents retries next pages and clears or disposes every in-flight state", async (t) => {
  const artifact = await temporaryDirectory("doctorcre-documents-lifecycle-", t);
  await buildArtifact({
    root: fileURLToPath(new URL("../", import.meta.url)),
    outDir: artifact,
    commit: "1".repeat(40),
  });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      for (const scenario of [
        "retry next page",
        "expire ready",
        "expire loading",
        "expire loading more",
        "expire unavailable",
        "dispose loading more",
      ]) {
        await t.test(`${scenario} ${width} ${theme}`, async () => {
          const page = await browser.newPage({ viewport: { width, height: 1000 } });
          try {
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            await page.addInitScript(
              (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
              theme,
            );
            await componentDocument(page, server.url, {
              owner: "documents lifecycle",
              // The documents fixture keeps its panels and recorded calls on the page window.
              dispose: (page) =>
                // The documents fixture keeps its panels and recorded calls on the page window.
                page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest?.panel.dispose()),
            });
            await page.evaluate(
              async ({ deal, document }: { deal: string; document: typeof filedDocument }) => {
                const { mountDealDocuments }: MountModule = await import(String("/js/ui-deal-documents.generated.js"));
                const target = window.document.createElement("div");
                window.document.body.replaceChildren(target);
                const pending: Pending[] = [],
                  requests: unknown[] = [];
                const panel = mountDealDocuments(target, {
                  dealId: deal,
                  client: {
                    listDealDocuments(args: unknown, { signal }: { signal: AbortSignal }) {
                      requests.push(args);
                      return new Promise((resolve, reject) => pending.push({ resolve, reject, signal }));
                    },
                  },
                });
                // The documents fixture keeps its panels and recorded calls on the page window.
                Object.defineProperty(window, "documentsTest", {
                  value: {
                    requests,
                    panel,
                    resolve(next: string | null = "page-2") {
                      const pendingRequest = pending.shift();
                      if (pendingRequest === undefined) throw new Error("Expected a pending document request");
                      pendingRequest.resolve({
                        ok: true,
                        schema_version: "deal-documents.v1",
                        documents: [
                          {
                            ...document,
                            id: requests.length === 1 ? document.id : "44444444-4444-4444-8444-444444444444",
                          },
                        ],
                        has_more: next !== null,
                        next_cursor: next,
                      });
                    },
                    reject() {
                      const pendingRequest = pending.shift();
                      if (pendingRequest === undefined) throw new Error("Expected a pending document request");
                      pendingRequest.reject(new Error("Synthetic outage"));
                    },
                    aborted() {
                      const first = pending[0];
                      if (first === undefined) throw new Error("Expected a pending document request");
                      return first.signal.aborted;
                    },
                  },
                });
              },
              { deal, document: filedDocument },
            );
            const panel = page.getByRole("region", { name: "Deal documents", exact: true });
            const rows = panel.locator("[data-document-id]");
            await panel.getByText("Loading documents…", { exact: true }).waitFor();
            if (scenario !== "expire loading") {
              // The documents fixture keeps its panels and recorded calls on the page window.
              await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.resolve());
              await rows.first().waitFor();
              assert.equal(await rows.count(), 1);
            }
            if (!["expire ready", "expire loading"].includes(scenario)) {
              await panel.getByRole("button", { name: "Load more documents" }).click();
              await panel.getByText("Loading documents…", { exact: true }).waitFor();
              assert.equal(await rows.count(), 1);
            }
            if (["retry next page", "expire unavailable"].includes(scenario)) {
              // The documents fixture keeps its panels and recorded calls on the page window.
              await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.reject());
              await panel.getByText("Documents unavailable.", { exact: false }).waitFor();
              assert.equal(await rows.count(), 1);
            }
            if (scenario === "retry next page") {
              await panel.getByRole("button", { name: "Retry documents" }).click();
              await panel.getByText("Loading documents…", { exact: true }).waitFor();
              assert.equal(await rows.count(), 1);
              // The documents fixture keeps its panels and recorded calls on the page window.
              assert.deepEqual(
                await page.evaluate(
                  // The documents fixture keeps its panels and recorded calls on the page window.
                  () => (Object(window) as DocumentsWindow).documentsTest.requests,
                ),
                [
                  { deal_id: deal, limit: 50 },
                  { deal_id: deal, limit: 50, cursor: "page-2" },
                  { deal_id: deal, limit: 50, cursor: "page-2" },
                ],
              );
              // The documents fixture keeps its panels and recorded calls on the page window.
              await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.resolve(null));
              await page.waitForFunction(() => document.querySelectorAll("[data-document-id]").length === 2);
              assert.equal(await panel.getByRole("button", { name: "Load more documents" }).count(), 0);
            } else {
              if (scenario === "dispose loading more") {
                // The documents fixture keeps its panels and recorded calls on the page window.
                await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.panel.dispose());
                assert.equal(await page.getByRole("region", { name: "Deal documents", exact: true }).count(), 0);
              } else {
                await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
                await panel.getByText("Session expired. Sign in again to view documents.", { exact: true }).waitFor();
                assert.equal(await rows.count(), 0);
                assert.equal(await panel.getByRole("button").count(), 0);
              }
              if (["expire loading", "expire loading more", "dispose loading more"].includes(scenario)) {
                // The documents fixture keeps its panels and recorded calls on the page window.
                assert.equal(
                  // The documents fixture keeps its panels and recorded calls on the page window.
                  await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.aborted()),
                  true,
                );
                await page.evaluate(async () => {
                  // The documents fixture keeps its panels and recorded calls on the page window.
                  (Object(window) as DocumentsWindow).documentsTest.resolve(null);
                  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                });
                assert.equal(await page.locator("[data-document-id]").count(), 0);
                if (scenario !== "dispose loading more")
                  await panel.getByText("Session expired. Sign in again to view documents.", { exact: true }).waitFor();
                else assert.equal(await page.getByRole("region", { name: "Deal documents", exact: true }).count(), 0);
              }
            }
            // The documents fixture keeps its panels and recorded calls on the page window.
            await page.evaluate(() => (Object(window) as DocumentsWindow).documentsTest.panel.dispose());
            assert.deepEqual(errors, []);
          } finally {
            await page.close();
          }
        });
      }
    }
});

test("Documents compares filed offer rounds per property and models editable counteroffers", async (t) => {
  const artifact = await temporaryDirectory("doctorcre-documents-offers-", t);
  await buildArtifact({
    root: fileURLToPath(new URL("../", import.meta.url)),
    outDir: artifact,
    commit: "1".repeat(40),
  });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const propA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const propB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const doc1 = "33333333-3333-4333-8333-333333333333";
  const doc2 = "44444444-4444-4444-8444-444444444444";
  const partyClient = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const partyLandlord = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const offers = [
    {
      id: "00000000-0000-4000-8000-000000000001",
      deal_id: deal,
      property_id: propA,
      round: 1,
      answers_round: null,
      from_party_id: partyClient,
      from_party_name: "Demo Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-02T15:00:00Z",
      expires_on: null,
      status: "countered",
      rent_per_sf_yr: 26.5,
      nnn_per_sf_yr: null,
      term_months: 48,
      ti_per_sf: 0,
      free_rent_months: 0,
      escalation_pct: 0,
      commencement_on: "2026-07-01",
      commencement_days_after_delivery: null,
      other_terms: null,
      submarket_condition: null,
      documents: [{ document_id: doc1, version: 1 }],
      claims: [
        {
          claim_type: "rent_floor",
          claim_type_label: "Rent floor",
          floor_rent_per_sf_yr: 25.75,
          quote: "Twenty-five seventy-five is our floor.",
          note: "Heard on Tuesday call.",
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      deal_id: deal,
      property_id: propB,
      round: 2,
      answers_round: null,
      from_party_id: partyLandlord,
      from_party_name: null,
      from_role: "listing_agent",
      from_role_label: null,
      offered_at: "2026-01-12T15:00:00Z",
      expires_on: "2026-02-01",
      status: "open",
      rent_per_sf_yr: 31,
      nnn_per_sf_yr: 0,
      term_months: 84,
      ti_per_sf: null,
      free_rent_months: 2,
      escalation_pct: 3,
      commencement_on: null,
      commencement_days_after_delivery: 90,
      other_terms: null,
      submarket_condition: "tight",
      documents: [],
      claims: [
        {
          claim_type: "finality",
          claim_type_label: "Best and final",
          floor_rent_per_sf_yr: null,
          quote: "Best and final from ownership.",
          note: null,
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      deal_id: deal,
      property_id: propA,
      round: 3,
      answers_round: 1,
      from_party_id: partyClient,
      from_party_name: "Demo Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-22T15:00:00Z",
      expires_on: "2026-02-10",
      status: "open",
      rent_per_sf_yr: 24.25,
      nnn_per_sf_yr: 6.2,
      term_months: 60,
      ti_per_sf: 12.5,
      free_rent_months: 1.5,
      escalation_pct: 2.75,
      commencement_on: null,
      commencement_days_after_delivery: 0,
      other_terms: "Two 5-year renewal options",
      submarket_condition: "balanced",
      documents: [{ document_id: doc2, version: 2 }],
      claims: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000099",
      deal_id: other,
      property_id: propA,
      round: 9,
      answers_round: null,
      from_party_id: partyClient,
      from_party_name: "Wrong Deal Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-30T15:00:00Z",
      expires_on: null,
      status: "open",
      rent_per_sf_yr: 99,
      nnn_per_sf_yr: 9,
      term_months: 120,
      ti_per_sf: 50,
      free_rent_months: 6,
      escalation_pct: 4,
      commencement_on: null,
      commencement_days_after_delivery: null,
      other_terms: "Foreign deal round",
      submarket_condition: null,
      documents: [],
      claims: [],
    },
  ];
  const docs = [
    { ...filedDocument, id: doc1, display_name: "Demo LOI Round 1.pdf" },
    { ...filedDocument, id: doc2, display_name: "Demo Counter Round 3.pdf" },
  ];

  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`offers and counteroffer ${width} ${theme}`, async () => {
        const page = await browser.newPage({
          viewport: { width, height: 1000 },
          // The value is narrowed to the type this call or fixture expects.
          colorScheme: theme as "light" | "dark",
        });
        try {
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.route("**/offers-harness", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/system.css"><link rel="stylesheet" href="/css/pipeline.css"><link rel="stylesheet" href="/css/deal-documents.css"></head><body><main></main></body></html>`,
            }),
          );
          await page.goto(`${server.url}/offers-harness`);
          await page.evaluate(
            async ({
              dealId,
              offers,
              docs,
              propA,
              propB,
            }: {
              dealId: string;
              offers: unknown;
              docs: unknown;
              propA: string;
              propB: string;
            }) => {
              const { mountDealDocuments }: MountModule = await import(String("/js/ui-deal-documents.generated.js"));
              // The documents fixture keeps its panels and recorded calls on the page window.
              Object.assign(Object(window), { handoffNotes: [] });
              // The documents fixture keeps its panels and recorded calls on the page window.
              Object.assign(Object(window), { handoffEmails: [] });
              // The documents fixture keeps its panels and recorded calls on the page window.
              (Object(window) as DocumentsWindow).openedDocs = [];
              // The documents fixture keeps its panels and recorded calls on the page window.
              Object.defineProperty(window, "offerPanel", {
                value: mountDealDocuments(
                  // The documents fixture mounts its panel on the page main element.
                  window.document.querySelector("main") as Element,
                  {
                    dealId,
                    dealName: "Demo Dental Lease",
                    offers,
                    propertyLabels: { [propA]: "100 Example Road", [propB]: "200 Example Avenue" },
                    squareFeet: 2000,
                    commissionRatePct: 4,
                    onSaveDealNote(payload: Handoff) {
                      // The documents fixture keeps its panels and recorded calls on the page window.
                      (Object(window) as DocumentsWindow).handoffNotes.push(payload);
                    },
                    onDraftCounterEmail(payload: Handoff) {
                      // The documents fixture keeps its panels and recorded calls on the page window.
                      (Object(window) as DocumentsWindow).handoffEmails.push(payload);
                    },
                    onOpenDocument(documentId: string, version: number) {
                      // The documents fixture keeps its panels and recorded calls on the page window.
                      (Object(window) as DocumentsWindow).openedDocs.push({ documentId, version });
                    },
                    client: {
                      async listDealDocuments() {
                        return {
                          ok: true,
                          schema_version: "deal-documents.v1",
                          documents: docs,
                          has_more: false,
                          next_cursor: null,
                        };
                      },
                    },
                  },
                ),
              });
            },
            { dealId: deal, offers, docs, propA, propB },
          );

          const offersRegion = page.getByRole("region", { name: "Filed offer rounds", exact: true });
          await offersRegion.waitFor();

          // Foreign deal round never appears.
          assert.equal(await offersRegion.getByText("Wrong Deal Clinic").count(), 0);
          assert.equal(await offersRegion.getByText("Round 9").count(), 0);

          // Property groups render separately, no cross-property diff on Property B Round 2.
          const groupA = offersRegion.locator(`[data-offer-property="${propA}"]`);
          const groupB = offersRegion.locator(`[data-offer-property="${propB}"]`);
          await groupA.getByText("100 Example Road").waitFor();
          await groupB.getByText("200 Example Avenue").waitFor();
          assert.equal(await groupA.locator("[data-offer-round]").count(), 2);
          assert.equal(await groupB.locator("[data-offer-round]").count(), 1);
          assert.equal(await groupB.locator('[data-term-changed="true"]').count(), 0);

          // Property A Round 3 marks changes vs Round 1 and preserves 0 vs unknown.
          assert.ok((await groupA.locator('[data-term-changed="true"]').count()) >= 6);
          assert.ok(required(await groupA.textContent()).includes("$0.00/SF"));
          assert.ok(required(await groupA.textContent()).includes("0 days after delivery"));
          assert.ok(required(await groupB.textContent()).includes("$0.00/SF/yr"));
          assert.ok(required(await groupA.textContent()).includes("Rent floor"));
          assert.ok(required(await groupA.textContent()).includes("$25.75/SF/yr"));
          assert.ok(required(await groupA.textContent()).includes("Twenty-five seventy-five is our floor."));
          assert.ok(required(await groupB.textContent()).includes("Best and final"));

          // Linked document opens via callback.
          await groupA.getByRole("button", { name: /Demo Counter Round 3\.pdf/ }).click();
          // The documents fixture keeps its panels and recorded calls on the page window.
          assert.deepEqual(await page.evaluate(() => (Object(window) as DocumentsWindow).openedDocs), [
            { documentId: doc2, version: 2 },
          ]);

          // Mobile and desktop have zero horizontal page overflow.
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

          // Start editable counteroffer from Round 3 without mutating the filed round.
          await groupA.getByRole("button", { name: "Try terms from Round 3" }).click();
          const modeler = page.getByRole("region", { name: "Try counteroffer terms", exact: true });
          await modeler.waitFor();

          const rentInput = modeler.getByLabel("Base rent ($/SF/yr)");
          const tiInput = modeler.getByLabel("TI allowance ($/SF)");
          const freeRentInput = modeler.getByLabel("Free rent (months)");
          const escInput = modeler.getByLabel("Annual escalation (%)");
          await rentInput.fill("22");
          await tiInput.fill("20");
          await freeRentInput.fill("3");
          await escInput.fill("0");

          // Filed Round 3 column stays intact at $24.25/SF/yr.
          assert.ok(required(await groupA.locator('[data-offer-round="3"]').textContent()).includes("$24.25/SF/yr"));
          // Modeler shows live deterministic total TI ($40,000) and net effective rent.
          assert.ok(required(await modeler.textContent()).includes("$40,000"));

          // Clearing TI marks TI total & net effective rent as unknown (never invents 0).
          await tiInput.fill("");
          assert.equal(await modeler.locator('[data-estimate="tiTotal"]').getAttribute("data-unknown"), "true");
          assert.equal(
            await modeler.locator('[data-estimate="netEffectiveRentPerSfYr"]').getAttribute("data-unknown"),
            "true",
          );
          // Setting TI back to 0 displays $0 (distinct from unknown).
          await tiInput.fill("0");
          assert.equal(await modeler.locator('[data-estimate="tiTotal"]').getAttribute("data-unknown"), "false");
          assert.ok(required(await modeler.locator('[data-estimate="tiTotal"]').textContent()).includes("$0"));

          // Explicit handoff actions fire callbacks without changing filed round.
          await modeler.getByRole("button", { name: "Save as deal note" }).click();
          await modeler.getByRole("button", { name: "Draft counter email" }).click();
          // The documents fixture keeps its panels and recorded calls on the page window.
          const handoffs = await page.evaluate(() => ({
            // The documents fixture keeps its panels and recorded calls on the page window.
            notes: (Object(window) as DocumentsWindow).handoffNotes,
            // The documents fixture keeps its panels and recorded calls on the page window.
            emails: (Object(window) as DocumentsWindow).handoffEmails,
          }));
          assert.equal(handoffs.notes.length, 1);
          assert.equal(required(handoffs.notes[0]).baseRound, 3);
          assert.match(required(handoffs.notes[0]).text, /\$22\.00\/SF\/yr/);
          assert.equal(handoffs.emails.length, 1);
          assert.equal(required(handoffs.emails[0]).baseRound, 3);
          assert.match(required(handoffs.emails[0]).body, /Round 3/);

          // Still fits viewport width with counteroffer modeler and email draft open.
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

          // Session invalidation clears offers and counteroffer state.
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
          assert.equal(await page.getByRole("region", { name: "Filed offer rounds", exact: true }).count(), 0);
          assert.equal(await page.getByRole("region", { name: "Try counteroffer terms", exact: true }).count(), 0);

          // The documents fixture keeps its panels and recorded calls on the page window.
          await page.evaluate(() => (Object(window) as DocumentsWindow).offerPanel.dispose());

          // Standalone mountDealOfferRounds renders empty state, updates, and retires on session expiry.
          await page.evaluate(
            async ({ dealId, offers }: { dealId: string; offers: unknown }) => {
              const { mountDealOfferRounds }: MountModule = await import(String("/js/ui-deal-documents.generated.js"));
              // The documents fixture keeps its panels and recorded calls on the page window.
              Object.defineProperty(window, "standaloneOffers", {
                value: mountDealOfferRounds(
                  // The documents fixture mounts its panel on the page main element.
                  window.document.querySelector("main") as Element,
                  {
                    dealId,
                    offers: [],
                  },
                ),
              });
              // The documents fixture keeps its panels and recorded calls on the page window.
              Object.assign(Object(window), { nextOffersSample: offers });
            },
            { dealId: deal, offers },
          );
          await page.getByText("No offer rounds filed for this deal.", { exact: true }).waitFor();
          // The documents fixture keeps its panels and recorded calls on the page window.
          await page.evaluate(() =>
            // The documents fixture keeps its panels and recorded calls on the page window.
            (Object(window) as DocumentsWindow).standaloneOffers.update(
              // The documents fixture keeps its panels and recorded calls on the page window.
              (Object(window) as DocumentsWindow).nextOffersSample,
            ),
          );
          await page
            .getByRole("region", { name: "Filed offer rounds", exact: true })
            .getByRole("heading", { name: "Round 3", exact: true })
            .waitFor();
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
          assert.equal(await page.getByRole("region", { name: "Filed offer rounds", exact: true }).count(), 0);
          // The documents fixture keeps its panels and recorded calls on the page window.
          await page.evaluate(() => (Object(window) as DocumentsWindow).standaloneOffers.dispose());
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  }
});

test("Deal Analysis tab mounts full-width outside Documents and opens via tab=analysis and openOffers", async (t) => {
  const artifact = await temporaryDirectory("doctorcre-deal-analysis-tab-", t);
  await buildArtifact({
    root: fileURLToPath(new URL("../", import.meta.url)),
    outDir: artifact,
    commit: "1".repeat(40),
  });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const seed = JSON.parse(
    (await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8")).replaceAll(
      '"d14"',
      JSON.stringify(deal),
    ),
  );
  for (const query of ["tab=analysis", "openOffers=1"]) {
    await t.test(`deep-link ${query}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/data/board-seed.json", (route) => route.fulfill({ json: seed }));
        await page.goto(`${server.url}/deals?deal=${deal}&${query}`);
        const analysisTab = page.getByRole("tab", { name: "Deal Analysis", exact: true });
        await analysisTab.waitFor({ timeout: 5000 });
        assert.equal(await analysisTab.getAttribute("aria-selected"), "true");
        const analysisPanel = page.locator("#workspace-analysis");
        await analysisPanel.getByRole("region", { name: "Filed offer rounds", exact: true }).waitFor();
        // Documents tab stays free of #dealOfferRounds.
        assert.equal(await page.locator("#workspace-documents #dealOfferRounds").count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }
});
