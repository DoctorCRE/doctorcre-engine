import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { richDocumentsId, richDocumentsRoom } from "../tests/fixtures/deal-documents-spatial.ts";
import { chromium } from "./browser-harness.mjs";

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

function engineFixture(resolved: boolean) {
  const gate = Promise.withResolvers<void>();
  const state: {
    candidateGate: typeof gate;
    current: typeof currentLease | null;
    afterSaveReads: number;
    writes: {
      base_version: number | null;
      idempotency_key: string;
      property_id: string;
      suite_ids: string[];
      terms: Record<string, unknown>;
    }[];
    reject: number[];
    saved: boolean;
  } = {
    candidateGate: gate,
    current: null,
    afterSaveReads: 0,
    writes: [],
    reject: [],
    saved: false,
  };
  let choices = [
    { id: property, name: "Example Plaza", address: "100 Example Way" },
    { id: otherProperty, name: "Example Center", address: "200 Example Way" },
  ];
  async function serveCandidate() {
    await gate.promise;
    return Response.json({
      document_id: documentId,
      candidate: {
        document_id: documentId,
        document_type: "lease",
        executed: true,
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
    });
  }

  async function save(request: Request) {
    const body: (typeof state.writes)[number] = await request.json();
    state.writes.push(body);
    switch (state.reject.shift()) {
      case 409:
        state.current = currentLease;
        return Response.json({ error: "version_conflict", current_version: 1 }, { status: 409 });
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

test("Documents opens separate read-only closing drafts and puts verification first", async (t) => {
  const fixture = engineFixture(true);
  const methods: string[] = [];
  const serve = fixture.fetch;
  fixture.fetch = async (request) => {
    if (new URL(request.url).pathname !== `${dealPath}/closing-room`) return serve(request);
    methods.push(request.method);
    return Response.json({
      deal_id: deal,
      name: "Example closing",
      outcome: null,
      closed_on: null,
      warnings: ["Verify changed wire instructions independently.", "Unsigned closing statement."],
      closing_packet: {
        items: [{ label: "Attorney", details: ["Alex Example"] }],
        draft: "Confirm actual closing and possession.",
      },
      document_packet: { items: [{ label: "Estoppel", details: [] }], draft: "Confirm signed copies." },
    });
  };
  const page = await openDeal(t, fixture, { width: 390, height: 844 });
  const launch = page.getByRole("button", { name: "Closing room" });
  await expect(launch).toBeVisible({ timeout: 5000 });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "Closing room" });
  await expect(dialog.getByRole("alert")).toContainText(/wire.*Unsigned closing statement/);
  await expect(dialog).toContainText(/Closing packet.*Alex Example.*Confirm actual closing and possession/);
  await expect(dialog).toContainText(/Document packet.*Estoppel.*Needs review.*Confirm signed copies/);
  await expect(dialog.getByRole("button")).toHaveText(["Close"]);
  await expectLayout(page, false, true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(methods, ["GET"]);
});
