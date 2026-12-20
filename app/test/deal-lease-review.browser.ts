import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { richDocumentsId, richDocumentsRoom } from "../tests/fixtures/deal-documents-spatial.ts";
import { chromium } from "./browser-harness.ts";

const deal = richDocumentsId;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const documentId = id(50001);
const property = id(50002);
const otherProperty = id(50003);
const suite = id(50004);
const replacementProperty = id(50009);
const dealPath = `/api/engine/deals/${deal}`;
const candidatePath = `${dealPath}/documents/${documentId}/lease-candidate`;
const missing = { status: "missing" };
const cited = (value: string, page = 0, start = 10, end = 20) => ({
  value,
  citations: [{ page, start, end, method: "pdf_text" }],
});
const found = (value: string, page?: number) => ({ ...cited(value, page), status: "found" });
const source = {
  id: documentId,
  name: "Example signed lease.pdf",
  kind: "other",
  version: 1,
  content_type: "application/pdf",
  prepared_at: "2026-12-01T15:00:00Z",
};
const nonLease = { ...source, id: id(50005), name: "Example invoice.pdf", kind: "invoice" };
const currentLease = {
  version: 1,
  evidence_ref: "Example prior signed lease.pdf",
  executed_on: "2026-11-01",
  commencement_on: "2027-01-01",
  expiration_on: "2032-01-01",
};

function engineFixture(
  resolved: boolean,
  projected?: { coverage: string; fileSuite?: string | null },
  reconciliation?: "signed" | "estimate",
) {
  const gate = Promise.withResolvers<void>();
  const state: {
    candidateGate: typeof gate;
    current: typeof currentLease | null;
    afterSaveReads: number;
    extraction: string;
    writes: {
      base_version: number | null;
      extraction_id?: string;
      attested_executed?: boolean;
      idempotency_key: string;
      property_id: string;
      suite_ids: string[];
      terms: Record<string, unknown>;
      options: unknown[];
    }[];
    reject: (number | "target_changed" | "concurrent")[];
    saved: boolean;
    concurrent: boolean;
  } = {
    candidateGate: gate,
    current: projected ? currentLease : null,
    afterSaveReads: 0,
    extraction: id(50010),
    writes: [],
    reject: [],
    saved: false,
    concurrent: false,
  };
  let choices = [
    { id: property, name: "Example Plaza", address: "100 Example Way" },
    { id: otherProperty, name: "Example Center", address: "200 Example Way" },
  ];
  async function serveCandidate() {
    await gate.promise;
    const read = {
      document_id: documentId,
      candidate: {
        document_id: documentId,
        document_type: "lease",
        executed: projected?.coverage !== "partial",
        sha256: "a".repeat(64),
        savable: false,
        problems: ["rent_per_sf_yr_contradictory"],
        terms: {
          executed_on: found("2026-12-01"),
          commencement_on: found("2027-01-01", 1),
          expiration_on: found("2032-01-01"),
          rent_starts_on: missing,
          rent_days_after_delivery: missing,
          term_months: missing,
          rent_per_sf_yr: { status: "contradictory", values: [cited("25.00", 1, 81, 87), cited("30.00", 2, 16, 22)] },
          nnn_per_sf_yr: missing,
          premises_address: found("100 Example Way"),
          suite_label: found("210"),
        },
        options: [{ number: 1, kind: found("renewal"), notice_on: found("2031-10-01"), terms: found("Five years") }],
      },
      target: resolved
        ? { status: "resolved", property_id: property, suite_ids: [suite] }
        : { status: "property_unresolved", choices: choices.map(({ id }) => id) },
    };
    if (reconciliation)
      return Response.json({
        ...read,
        candidate: {
          ...read.candidate,
          terms: {
            ...read.candidate.terms,
            ...(reconciliation === "estimate" && {
              commencement_on: missing,
              commencement_estimate_on: found("2027-03-01", 1),
            }),
          },
        },
        prior: {
          version: 1,
          document_id: id(50011),
          evidence_ref: "Example prior signed lease.pdf",
          terms: {
            executed_on: "2026-11-01",
            commencement_on: "2026-12-15",
            expiration_on: "2032-01-01",
            rent_starts_on: null,
            rent_days_after_delivery: null,
            term_months: null,
            rent_per_sf_yr: "25.00",
            nnn_per_sf_yr: null,
          },
          options: [{ number: 1, kind: "renewal", notice_on: "2031-11-01", terms: "Five years" }],
        },
        negotiated: { round: 2, terms: { commencement_on: "2026-12-20" } },
        commencement_locked: reconciliation === "estimate" ? "2026-12-15" : null,
      });
    if (!projected) return Response.json(read);
    const saved = { status: "found", citations: [] };
    const { fileSuite = "210" } = projected;
    return Response.json({
      ...read,
      candidate: {
        ...read.candidate,
        terms: {
          ...read.candidate.terms,
          rent_per_sf_yr: { ...saved, value: state.concurrent ? "31.00" : "27.50" },
          suite_label: fileSuite === "210" ? found("210") : { ...saved, value: "210" },
        },
        options: state.concurrent ? [] : read.candidate.options,
      },
      observed: {
        ...read.candidate,
        terms: { ...read.candidate.terms, suite_label: fileSuite === null ? missing : found(fileSuite) },
        options: [
          ...read.candidate.options,
          { number: 2, kind: found("expansion"), notice_on: found("2030-01-01"), terms: found("Example expansion") },
        ],
      },
      base_version: state.current?.version ?? null,
      extraction_id: state.extraction,
      coverage: projected.coverage,
    });
  }

  async function save(request: Request) {
    const body: (typeof state.writes)[number] = await request.json();
    state.writes.push(body);
    switch (state.reject.shift()) {
      case "target_changed":
        state.extraction = id(50011);
        return Response.json({ error: "target_changed" }, { status: 409 });
      case 409:
        state.current = currentLease;
        return Response.json({ error: "version_conflict", current_version: 1 }, { status: 409 });
      case "concurrent":
        state.current = { ...currentLease, version: 2 };
        state.concurrent = true;
        return Response.json({ error: "version_conflict", current_version: 2 }, { status: 409 });
      case 422:
        choices = [{ id: replacementProperty, name: "Example Tower", address: "300 Example Way" }];
        return Response.json({ error: "property_unresolved", choices: [replacementProperty] }, { status: 422 });
      case 503:
        return Response.json({ error: "engine_unavailable" }, { status: 503 });
    }
    state.saved = true;
    return Response.json(
      {
        ok: true,
        lease_id: id(50006),
        lease_version_id: id(50007),
        version: (body.base_version ?? 0) + 1,
        proposed: [
          { kind: "lease_commencement", due_on: body.terms.commencement_on },
          { kind: "option_notice", due_on: "2031-10-01" },
          { kind: "lease_end", due_on: "2032-01-01" },
        ],
      },
      { status: 201 },
    );
  }

  async function fetch(request: Request) {
    const { pathname } = new URL(request.url);
    const room = { ...richDocumentsRoom, lease: state.current, properties: choices, documents: [source, nonLease] };
    switch (pathname) {
      case "/auth/session":
        return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
      case "/api/engine/deals":
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [room] });
      case dealPath:
        if (state.saved) state.afterSaveReads++;
        return Response.json(room);
      case candidatePath:
        return serveCandidate();
      case `${dealPath}/leases`:
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("x-carr-csrf"), "synthetic");
        return save(request);
      default:
        return Response.json({ error: "not_found" }, { status: 404 });
    }
  }
  return { state, fetch };
}

const desktopViewport = { width: 1440, height: 900 };
const viewports = [desktopViewport, { width: 390, height: 844 }];

async function openDeal(
  t: TestContext,
  fixture: ReturnType<typeof engineFixture>,
  viewport = desktopViewport,
  theme = "light",
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { ENGINE_ROUTING: { get: async () => "on" }, PARTNER_APP: { fetch: fixture.fetch } },
  });
  t.after(async () => {
    fixture.state.candidateGate.resolve();
    await server.close();
  });
  const page = await (await chromium.launch()).newPage({ viewport });
  t.after(() => page.context().close());
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.goto(`${server.origin}/deals?mode=live&deal=${deal}&tab=documents`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  return page;
}

async function expectLayout(page: Page, desktop: boolean, reviewing: boolean) {
  const fit = await page.evaluate(() => {
    const slot = document.querySelector(".app-layout-main");
    const dialog = document.querySelector(".lease-review-dialog[open]");
    const form = dialog?.querySelector(".lease-review-body");
    const box = dialog?.getBoundingClientRect();
    return {
      horizontal: document.documentElement.scrollWidth - innerWidth,
      vertical: document.documentElement.scrollHeight - innerHeight,
      workspace: slot ? slot.scrollHeight - slot.clientHeight : 0,
      dialogFits: !!box && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && box.top >= 0,
      formFits: form ? form.scrollWidth === form.clientWidth : false,
    };
  });
  assert.equal(fit.horizontal, 0);
  if (desktop) assert.deepEqual([fit.vertical, fit.workspace], [0, 0]);
  if (reviewing) assert.deepEqual([fit.dialogFits, fit.formFits], [true, true]);
}

for (const viewport of viewports) {
  for (const theme of ["light", "dark"]) {
    test(`the deal saves a cited lease at ${viewport.width} × ${viewport.height} in ${theme}`, async (t) => {
      const fixture = engineFixture(true);
      const page = await openDeal(t, fixture, viewport, theme);
      const desktop = viewport.width === 1440;
      const trigger = page.getByRole("button", { name: "Review lease terms" });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "Review lease terms" });
      await expect(dialog.getByText("Loading extracted lease terms…")).toBeVisible();
      fixture.state.candidateGate.resolve();
      await expect(dialog.getByText(/Page 2, offsets 81–87/)).toBeVisible();
      await expect(dialog.getByText(/Page 3, offsets 16–22/)).toBeVisible();
      await expect(dialog.getByText("Contradictory readings")).toBeVisible();
      await expect(dialog.getByText("Missing from extraction").first()).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "Link suite 210" })).toBeChecked();
      await expectLayout(page, desktop, true);

      await dialog.getByLabel("Lease commencement", { exact: true }).fill("2027-02-01");
      await dialog.getByLabel("Base rent ($/SF/yr)", { exact: true }).fill("27.50");
      const save = dialog.getByRole("button", { name: "Save signed lease" });
      const bounds = await save.boundingBox();
      // v2 draws a compact 28px-minimum control on a fine pointer and a 44px target on touch.
      const height = bounds?.height ?? 0;
      assert.ok(desktop ? height >= 28 && height <= 32 : height === 44, `Save is ${height}px tall`);
      await save.click();
      await expect(dialog).toHaveCount(0);
      const summary = page.getByRole("status", { name: "Lease saved" });
      await expect(summary).toContainText("Lease version 1 saved");
      await expect(summary).toContainText("Lease commencement");
      await expect(summary.locator('time[datetime="2027-02-01"]')).toHaveText("Feb 1, 2027");
      assert.deepEqual(
        fixture.state.writes.map(({ base_version, terms, suite_ids }) => [
          base_version,
          terms.rent_per_sf_yr,
          suite_ids,
        ]),
        [[null, "27.50", [suite]]],
      );
      await expect.poll(() => fixture.state.afterSaveReads).toBeGreaterThan(0);
      await expectLayout(page, desktop, false);
    });
  }
}

test("lease conflicts, refused premises, and interrupted saves keep the edited terms", async (t) => {
  const fixture = engineFixture(false);
  fixture.state.reject.push(409, 422, 503);
  fixture.state.candidateGate.resolve();
  const page = await openDeal(t, fixture);
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  const propertyPicker = dialog.getByLabel("Property", { exact: true });
  await expect(propertyPicker.locator("option")).toHaveText([
    "Choose a deal property",
    "Example Plaza · 100 Example Way",
    "Example Center · 200 Example Way",
  ]);
  await propertyPicker.selectOption(property);
  await dialog.getByLabel("Suite", { exact: true }).selectOption({ label: "Save without a linked suite" });
  const rent = dialog.getByLabel("Base rent ($/SF/yr)", { exact: true });
  await rent.fill("29.00");
  const save = dialog.getByRole("button", { name: "Save signed lease" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Version 1 is now current.");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Reload current lease" }).click();
  await expect(dialog.getByText("Save after version 1 · Example prior signed lease.pdf")).toBeVisible();
  await expect(rent).toHaveValue("29.00");

  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Confirm the property and suite");
  await expect(propertyPicker).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Reload deal properties" }).click();
  await expect(propertyPicker.locator("option")).toHaveText([
    "Choose a deal property",
    "Example Tower · 300 Example Way",
  ]);
  await expect(rent).toHaveValue("29.00");
  await propertyPicker.selectOption(replacementProperty);
  await dialog.getByLabel("Suite", { exact: true }).selectOption({ label: "Save without a linked suite" });
  await save.click();
  await expect(dialog.getByRole("alert").filter({ hasText: "Could not confirm the lease save" })).toBeVisible();
  await expect(rent).toHaveValue("29.00");
  await save.click();
  await expect(page.getByRole("status", { name: "Lease saved" })).toContainText("Lease version 2 saved");
  assert.deepEqual(
    fixture.state.writes.map(({ base_version, property_id }) => [base_version, property_id]),
    [
      [null, property],
      [1, property],
      [1, replacementProperty],
      [1, replacementProperty],
    ],
  );
  assert.equal(new Set(fixture.state.writes.map(({ idempotency_key }) => idempotency_key)).size, 3);
});

test("closing aborts the candidate read and an unavailable read can be reopened", async (t) => {
  const fixture = engineFixture(true);
  const page = await openDeal(t, fixture);
  const trigger = page.getByRole("button", { name: "Review lease terms" });
  const requested = page.waitForRequest((request) => new URL(request.url()).pathname === candidatePath);
  await trigger.click();
  const pending = await requested;
  const cancelled = page.waitForEvent("requestfailed", (request) => request === pending);
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  await expect(dialog.getByText("Loading extracted lease terms…")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await cancelled;
  await expect(dialog).toHaveCount(0);
  assert.match(pending.failure()?.errorText ?? "", /aborted/i);

  fixture.state.candidateGate.resolve();
  await page.route(`**${candidatePath}`, (route) => route.abort(), { times: 1 });
  await trigger.click();
  await expect(dialog.getByText("Could not load the extracted lease terms.")).toBeVisible();
  await dialog.getByRole("button", { name: "Retry lease review" }).click();
  await expect(dialog.getByLabel("Lease commencement", { exact: true })).toHaveValue("2027-01-01");
});

test("a saved lease reopens as saved beside the file's evidence and a re-read file needs a fresh review", async (t) => {
  const fixture = engineFixture(true, { coverage: "complete" });
  fixture.state.reject.push("target_changed");
  fixture.state.candidateGate.resolve();
  const page = await openDeal(t, fixture);
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  await expect(dialog.getByText("Showing the saved lease for this file.", { exact: false })).toBeVisible();
  const rent = dialog.getByLabel("Base rent ($/SF/yr)", { exact: true });
  await expect(rent).toHaveValue("27.50");
  await expect(dialog.getByText("Saved value: 27.50")).toBeVisible();
  await expect(dialog.getByText("Contradictory readings")).toBeVisible();
  await expect(dialog.getByText("Option 2 in the file")).toBeVisible();
  await expect(dialog.getByText("Save after version 1 · Example prior signed lease.pdf")).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save signed lease" });
  await rent.fill("28.00");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("This file was read again");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Reload lease review" }).click();
  await expect(rent).toHaveValue("27.50");
  await save.click();
  await expect(page.getByRole("status", { name: "Lease saved" })).toContainText("Lease version 2 saved");
  assert.deepEqual(
    fixture.state.writes.map(({ base_version, extraction_id, terms }) => [
      base_version,
      extraction_id,
      terms.rent_per_sf_yr,
    ]),
    [
      [1, id(50010), "28.00"],
      [1, id(50011), "27.50"],
    ],
  );
});

test("a concurrent save reloads the other partner's saved terms before the next save", async (t) => {
  const fixture = engineFixture(true, { coverage: "complete" });
  fixture.state.reject.push("concurrent");
  fixture.state.candidateGate.resolve();
  const page = await openDeal(t, fixture);
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  const rent = dialog.getByLabel("Base rent ($/SF/yr)", { exact: true });
  await expect(rent).toHaveValue("27.50");
  await rent.fill("28.00");
  const save = dialog.getByRole("button", { name: "Save signed lease" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Version 2 is now current.");
  await dialog.getByRole("button", { name: "Reload current lease" }).click();
  await expect(dialog.getByText("Save after version 2 · Example prior signed lease.pdf")).toBeVisible();
  await expect(rent).toHaveValue("31.00");
  await expect(dialog.getByText("Option 1 in the file")).toBeVisible();
  await save.click();
  await expect(page.getByRole("status", { name: "Lease saved" })).toContainText("Lease version 3 saved");
  assert.deepEqual(
    fixture.state.writes.map(({ base_version, terms, options }) => [
      base_version,
      terms.rent_per_sf_yr,
      options.length,
    ]),
    [
      [1, "28.00", 1],
      [2, "31.00", 0],
    ],
  );
});

test("a saved suite keeps its own label while the file names another suite or none", async (t) => {
  for (const fileSuite of ["220", null]) {
    const fixture = engineFixture(true, { coverage: "complete", fileSuite });
    fixture.state.candidateGate.resolve();
    const page = await openDeal(t, fixture);
    await page.getByRole("button", { name: "Review lease terms" }).click();
    const dialog = page.getByRole("dialog", { name: "Review lease terms" });
    await expect(dialog.getByRole("checkbox", { name: "Link suite 210" })).toBeChecked();
    const evidence = dialog.locator(".lease-review-field", { hasText: "Extracted suite" });
    await expect(evidence).toContainText(fileSuite ?? "Missing from extraction");
    await expect(evidence).not.toContainText("210");
    await dialog.getByRole("button", { name: "Save signed lease" }).click();
    await expect(page.getByRole("status", { name: "Lease saved" })).toBeVisible();
    assert.deepEqual(
      fixture.state.writes.map(({ suite_ids }) => suite_ids),
      [[suite]],
    );
  }
});

test("incomplete PDF text saves as a signed lease only after the partner confirms it", async (t) => {
  const fixture = engineFixture(true, { coverage: "partial" });
  fixture.state.candidateGate.resolve();
  const page = await openDeal(t, fixture);
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  await expect(dialog.getByText("Some pages of this file have no readable text", { exact: false })).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save signed lease" });
  const rent = dialog.getByLabel("Base rent ($/SF/yr)", { exact: true });
  await expect(save).toHaveCount(0);
  await expect(rent).toBeDisabled();
  const attest = dialog.getByRole("checkbox", { name: "Confirm this filed document is the executed lease" });
  const predecessor = dialog.getByText("Save after version 1 · Example prior signed lease.pdf");
  await expect(predecessor).toHaveCount(0);
  await attest.check();
  await expect(predecessor).toBeVisible();
  await rent.fill("26.00");
  await attest.uncheck();
  await expect(save).toHaveCount(0);
  await expect(rent).toBeDisabled();
  assert.equal(fixture.state.writes.length, 0);
  await attest.check();
  await save.click();
  await expect(page.getByRole("status", { name: "Lease saved" })).toContainText("Lease version 2 saved");
  assert.deepEqual(
    fixture.state.writes.map(({ attested_executed, base_version, terms }) => [
      attested_executed,
      base_version,
      terms.rent_per_sf_yr,
    ]),
    [[true, 1, "26.00"]],
  );
});

test("at 320px a partner sees comparisons and exact calendar changes and can copy the execution draft", async (t) => {
  const fixture = engineFixture(true, undefined, "signed");
  const page = await openDeal(t, fixture, { width: 320, height: 720 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  fixture.state.candidateGate.resolve();
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  const comparison = dialog.getByRole("group", { name: "Compare terms" });
  await expect(comparison).toContainText("Saved · Dec 15, 2026 → Jan 1, 2027 · Changed");
  await expect(comparison).toContainText("Negotiated · Dec 20, 2026 → Jan 1, 2027 · Changed");
  await expect(comparison).toContainText("Jan 1, 2032 → Jan 1, 2032 · Unchanged");
  await expect(dialog.getByRole("group", { name: "Calendar proposals" })).toContainText("Dec 15, 2026 → Jan 1, 2027");
  await expect(dialog.getByRole("group", { name: "Calendar proposals" })).toContainText("Nov 1, 2031 → Oct 1, 2031");
  await expect(dialog.getByRole("note").filter({ hasText: "Contradictory lease readings" })).toBeVisible();
  await dialog.getByLabel("Lease commencement", { exact: true }).fill("2027-02-01");
  await expect(dialog.getByRole("group", { name: "Calendar proposals" })).toContainText("Feb 1, 2027");
  await dialog.getByRole("button", { name: "Copy execution email" }).click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(clipboard, /Subject: Lease execution/);
  assert.match(clipboard, /Hi Joe and Dell,/);
  assert.deepEqual(fixture.state.writes, []);
  await expectLayout(page, false, true);
});

test("the browser shows a dated estimate beside a locked signed commencement", async (t) => {
  const fixture = engineFixture(true, undefined, "estimate");
  const page = await openDeal(t, fixture);
  fixture.state.candidateGate.resolve();
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  const commencement = dialog.getByLabel("Lease commencement", { exact: true });
  await expect(commencement).toHaveValue("2026-12-15");
  await expect(commencement).not.toBeEditable();
  await expect(dialog.getByText("Mar 1, 2027 · Page 2", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Calendar proposals" })).toContainText("Dec 15, 2026 → Dec 15, 2026");
});

test("a partner-confirmed document can replace a locked commencement and relocks when unconfirmed", async (t) => {
  const fixture = engineFixture(true, { coverage: "partial" }, "estimate");
  fixture.state.candidateGate.resolve();
  const page = await openDeal(t, fixture);
  await page.getByRole("button", { name: "Review lease terms" }).click();
  const dialog = page.getByRole("dialog", { name: "Review lease terms" });
  const commencement = dialog.getByLabel("Lease commencement", { exact: true });
  const locked = dialog.getByText("The signed or confirmed commencement of Dec 15, 2026 stays in place.");
  const attest = dialog.getByRole("checkbox", { name: "Confirm this filed document is the executed lease" });
  await expect(commencement).toHaveValue("2026-12-15");
  await expect(commencement).not.toBeEditable();
  await expect(locked).toBeVisible();
  await attest.check();
  await expect(commencement).toBeEditable();
  await expect(locked).toHaveCount(0);
  await commencement.fill("2027-03-01");
  await attest.uncheck();
  await expect(commencement).toHaveValue("2026-12-15");
  await expect(locked).toBeVisible();
  await expect(commencement).not.toBeEditable();
  await attest.check();
  await expect(commencement).toBeEditable();
  await commencement.fill("2027-03-01");
  await dialog.getByRole("button", { name: "Save signed lease" }).click();
  await expect(page.getByRole("status", { name: "Lease saved" })).toContainText("Lease version 2 saved");
  assert.deepEqual(
    fixture.state.writes.map(({ attested_executed, base_version, terms }) => [
      attested_executed,
      base_version,
      terms.commencement_on,
    ]),
    [[true, 1, "2027-03-01"]],
  );
});
