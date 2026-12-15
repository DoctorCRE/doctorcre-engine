import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import type { PartnerSplit, SplitSaveBody } from "../src/ui/commission-split-model.ts";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

test("Commission splits save, survive a reload, and ask for a reload after a concurrent save", async (t) => {
  const path = "/api/engine/commission-splits";
  const brokerage = { party_id: "00000000-0000-4000-8000-000000000011", name: "Example Grove Realty" };
  const addedPartyId = "00000000-0000-4000-8000-000000000012";
  let joe: PartnerSplit = {
    user: "joe",
    partner_user: "dell",
    partner_share: "0.25",
    brokerage,
    closed_volume: "1234.50",
    tiers: [
      { from_volume: "0.00", agent_share: "0.55" },
      { from_volume: null, agent_share: "0.65" },
    ],
    next_agent_share: "0.55",
    base_version: 7,
  };
  const dell: PartnerSplit = {
    ...joe,
    user: "dell",
    partner_user: "joe",
    tiers: [{ from_volume: "0", agent_share: "0.65" }],
    next_agent_share: "0.65",
  };
  const writes: SplitSaveBody[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
          }
          if (pathname === path && request.method === "GET") return Response.json({ partners: [dell, joe] });
          if (pathname !== `${path}/joe` || request.method !== "POST") return new Response(null, { status: 404 });
          const body: SplitSaveBody = await request.json();
          writes.push(body);
          if (body.base_version !== joe.base_version) {
            return Response.json({ error: "version_conflict", current_version: joe.base_version }, { status: 409 });
          }
          joe = {
            ...joe,
            ...body,
            brokerage: "name" in body.brokerage ? { party_id: addedPartyId, name: body.brokerage.name } : brokerage,
            next_agent_share: body.tiers[0]?.agent_share ?? null,
            base_version: Number(joe.base_version) + 1,
          };
          return Response.json({ ok: true, base_version: joe.base_version });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(`${server.origin}/settings?mode=live#commissionSplits`);
  const section = page.getByRole("region", { name: "Commission splits" });
  const card = section.getByRole("form", { name: "Joe" });
  const dellCard = section.getByRole("form", { name: "Dell" });
  const picker = card.getByRole("combobox", { name: "Brokerage" });
  const save = card.getByRole("button", { name: "Save" });
  await expect(page.getByRole("link", { name: "Commission splits" })).toBeVisible();
  await expect(card.getByText("Closed volume to date $1,234.50 · next deal at 55% / 45%")).toBeVisible();
  await expect(card.getByText("Threshold not set yet")).toBeVisible();
  await expect(picker.locator("option", { hasText: brokerage.name })).toHaveCount(1);
  await expect(save).toBeDisabled();
  await dellCard.getByLabel("Partner gets").fill("27");
  await card.getByLabel("You", { exact: true }).fill("57.5");
  await expect(card.getByText("brokerage 42.5%")).toBeVisible();
  await picker.selectOption({ label: "Add a brokerage…" });
  await card.getByLabel("Brokerage name").fill("Example Elm Realty");
  await save.click();
  await expect(card.getByText("Commission splits saved.")).toBeVisible();
  await expect(picker).toHaveValue(addedPartyId);
  await expect(dellCard.getByRole("option", { name: "Example Elm Realty" })).toHaveCount(1);
  await expect(dellCard.getByLabel("Partner gets")).toHaveValue("27");
  const firstWrite = writes[0];
  assert.ok(firstWrite);
  const { idempotency_key, ...body } = firstWrite;
  assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(body, {
    base_version: 7,
    partner_user: "dell",
    partner_share: "0.25",
    brokerage: { name: "Example Elm Realty" },
    tiers: [
      { from_volume: "0", agent_share: "0.575" },
      { from_volume: null, agent_share: "0.65" },
    ],
  });

  await page.reload();
  await expect(picker).toHaveValue(addedPartyId);
  await expect(card.getByLabel("You", { exact: true })).toHaveValue("57.5");
  await expect(card.getByText("Closed volume to date $1,234.50 · next deal at 57.5% / 42.5%")).toBeVisible();
  await card.getByLabel("Partner gets").fill("26");
  joe = { ...joe, partner_share: "0.28", base_version: 9 };
  await save.click();
  await expect(card.getByRole("alert")).toContainText("Reload Settings");
  await expect(save).toBeDisabled();
  assert.ok(writes[1]);
  assert.notEqual(writes[1].idempotency_key, idempotency_key);
  await card.getByRole("button", { name: "Reload Settings" }).click();
  await expect(card.getByLabel("Partner gets")).toHaveValue("28");
  assert.equal(writes.length, 2);
});

test("A partner's selected brokerage stays visible when the other partner saves", async (t) => {
  const path = "/api/engine/commission-splits";
  const grove = { party_id: "00000000-0000-4000-8000-000000000011", name: "Example Grove Realty" };
  const elm = { party_id: "00000000-0000-4000-8000-000000000012", name: "Example Elm Realty" };
  const plans: PartnerSplit[] = [
    { user: "dell", partner_user: "joe", brokerage: grove },
    { user: "joe", partner_user: "dell", brokerage: elm },
  ].map((plan) => ({
    ...plan,
    partner_share: "0.25",
    closed_volume: "0",
    tiers: [{ from_volume: "0", agent_share: "0.55" }],
    next_agent_share: "0.55",
    base_version: 7,
  }));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
          }
          if (pathname === path && request.method === "GET") return Response.json({ partners: plans });
          const plan = plans.find(({ user }) => pathname === `${path}/${user}`);
          if (!plan || request.method !== "POST") return new Response(null, { status: 404 });
          const { brokerage }: SplitSaveBody = await request.json();
          if (!("party_id" in brokerage)) return new Response(null, { status: 400 });
          plan.brokerage = [grove, elm].find(({ party_id }) => party_id === brokerage.party_id) ?? null;
          plan.base_version = 8;
          return Response.json({ ok: true, base_version: plan.base_version });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${server.origin}/settings?mode=live#commissionSplits`);
  const dell = page.getByRole("form", { name: "Dell" });
  const joe = page.getByRole("form", { name: "Joe" });
  const dellPicker = dell.getByRole("combobox", { name: "Brokerage" });
  const joePicker = joe.getByRole("combobox", { name: "Brokerage" });

  await dellPicker.selectOption({ label: elm.name });
  await joePicker.selectOption({ label: grove.name });
  await joe.getByRole("button", { name: "Save" }).click();
  await expect(joe.getByRole("status")).toHaveText("Commission splits saved.");
  await expect(dellPicker.locator("option:checked")).toHaveText(elm.name);
  const selectedPartyId = await dellPicker.inputValue();
  assert.equal(selectedPartyId, elm.party_id);
  const dellSave = page.waitForRequest(
    (request) => request.url().endsWith(`${path}/dell`) && request.method() === "POST",
  );
  await dell.getByRole("button", { name: "Save" }).click();
  const body: SplitSaveBody = (await dellSave).postDataJSON();
  assert.deepEqual(body.brokerage, { party_id: selectedPartyId });
  await expect(dell.getByRole("status")).toHaveText("Commission splits saved.");
});
