import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page, Route } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { moduleExports, required } from "./test-values.ts";

const { handleDoctorcreRequest } = moduleExports<{
  handleDoctorcreRequest(request: Request, env: Record<string, unknown>): Promise<Response>;
}>(await import("../src/worker.ts"), { handleDoctorcreRequest: "function" });

async function routeAccountRequests(page: Page, env: Record<string, unknown>) {
  await page.route("**/auth/session", (route: Route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.route("**/api/**", (route: Route) => route.fulfill({ json: {} }));
  await page.route("**/mcp", async (route: Route) => {
    const request = route.request();
    if (
      !["deal-room-board", "create-national-account", "set-national-account-owner"].includes(
        request.postDataJSON().params.name,
      )
    )
      return route.fulfill({ json: { result: { content: [{ type: "text", text: "{}" }] } } });
    const response = await handleDoctorcreRequest(
      new Request(request.url(), {
        method: "POST",
        headers: await request.allHeaders(),
        body: request.postData(),
      }),
      env,
    );
    return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  });
}

for (const width of [390, 1440])
  test(`use a company on file as a national account at ${width}px`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const demoId = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
    const [missing, existing, chosen, fresh, promoted] = [demoId(31), demoId(32), demoId(33), demoId(34), demoId(35)];
    const candidates = [
      { id: missing, name: "Demo Company", city: "Austin", deal_count: 3, is_national_account: false },
      { id: existing, name: "Demo Company", city: null, deal_count: 1, is_national_account: true },
      { id: chosen, name: "Demo Company", city: "Waco", deal_count: 0, is_national_account: false },
      { id: promoted, name: "Demo Company", city: "Denton", deal_count: 2, is_national_account: false },
    ] as const;
    const account = (id: string, name: string) => ({
      account_client_id: id,
      account_name: name,
      account_owner: "dell",
      base_version: 0,
      open_deals: 0,
      overdue_deals: 0,
      parked_deals: 0,
    });
    const accounts = [account(existing, candidates[1].name)],
      writes: Record<string, unknown>[] = [];
    const env = {
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          if (new URL(request.url).pathname === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [], accounts });
          const args = await request.json();
          writes.push(args);
          if (args.company_id === missing) return Response.json({ error: "not_found" }, { status: 404 });
          if (args.company_id === promoted)
            return Response.json({ error: "already_national_account" }, { status: 409 });
          if (args.company_id === chosen) {
            if (accounts.some((item) => item.account_client_id === chosen))
              return Response.json({
                account_client_id: chosen,
                name: candidates[2].name,
                owner: args.owner,
                replayed: true,
              });
            accounts.push(account(chosen, candidates[2].name));
            return new Response(null, { status: 503 });
          }
          if (args.name === candidates[0].name)
            return Response.json({ error: "account_name_exists", candidates }, { status: 409 });
          accounts.push(account(fresh, args.name));
          return Response.json({ account_client_id: fresh, name: args.name, owner: args.owner }, { status: 201 });
        },
      },
    };
    await routeAccountRequests(page, env);
    await page.goto(`${server.origin}/deals?view=national&mode=live`);
    const add = () => page.getByRole("button", { name: "Add national account", exact: true }).click();
    const submit = page.getByRole("button", { name: "Create account", exact: true });
    const companyName = page.getByLabel("Company name", { exact: true });
    const owner = page.getByLabel("Account owner", { exact: true });
    const start = async (name: string) => {
      await add();
      await companyName.fill(name);
      await owner.selectOption("dell");
      await submit.click();
    };
    const pick = page.getByRole("button", { name: "Make this company a national account", exact: true });
    await start(candidates[0].name);
    const matches = page.locator("#nationalCandidates");
    const row = (details: string) =>
      matches.getByRole("listitem").filter({
        has: page.getByText(`Demo Company · ${details}`, { exact: true }),
      });
    const missingRow = row("Austin · 3 deals");
    const existingRow = row("No city recorded · 1 deal");
    const chosenRow = row("Waco · 0 deals");
    const promotedRow = row("Denton · 2 deals");
    await missingRow.waitFor({ timeout: 3000 });
    await existingRow.waitFor({ timeout: 3000 });
    assert.equal(await pick.count(), 3);
    for (const { id } of candidates) assert.equal(await matches.getByText(id, { exact: false }).count(), 0);
    assert.equal(await missingRow.getByRole("button").evaluate((button) => button.classList.contains("primary")), true);
    assert.equal(
      await page
        .getByRole("button", { name: "Create separate company", exact: true })
        .evaluate((button) => button.classList.contains("secondary")),
      true,
    );
    await mkdir("out/test-artifacts/name-matches", { recursive: true });
    await page.locator("#formDialog").screenshot({ path: `out/test-artifacts/name-matches/national-${width}.png` });
    assert.equal(
      await page.locator("#formDialog").evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
      true,
    );
    await missingRow.getByRole("button").click();
    await page.getByText("That company is no longer available.", { exact: false }).waitFor();
    assert.equal(await missingRow.getByRole("button").isDisabled(), true);
    await promotedRow.getByRole("button", { name: "Make this company a national account" }).click();
    await page.getByText("This company is already a national account.", { exact: true }).waitFor();
    await promotedRow.getByRole("button", { name: "Open account" }).waitFor();
    await existingRow.getByRole("button", { name: "Open account", exact: true }).click();
    await page.locator("#workspaceTitle").getByText(candidates[1].name, { exact: true }).waitFor();
    await page.goto(`${server.origin}/deals?view=national&account=${existing}&mode=live`);
    await page.locator("#workspaceTitle").getByText(candidates[1].name, { exact: true }).waitFor();
    await page.locator("#accountBack").click();

    await start(candidates[0].name);
    await chosenRow.getByRole("button").click();
    await page.getByRole("button", { name: "Check creation outcome", exact: true }).waitFor();
    await chosenRow.getByText("Checking creation outcome.", { exact: true }).waitFor();
    assert.equal(await existingRow.getByRole("button").isDisabled(), true);
    await page.keyboard.press("Escape");
    await add();
    const retry = page.getByRole("button", { name: "Check creation outcome", exact: true });
    await chosenRow.getByText("Checking creation outcome.", { exact: true }).waitFor();
    const confirmSeparate = page.getByRole("checkbox", { name: /separate company/ });
    assert.equal(await confirmSeparate.isChecked(), false);
    assert.equal(await confirmSeparate.isDisabled(), true);
    await retry.click();
    const created = page.locator(`[data-account="${chosen}"]`);
    await created.getByText(candidates[2].name, { exact: true }).waitFor();
    assert.equal(await created.count(), 1);
    assert.deepEqual(writes[5], writes[4]);
    assert.deepEqual(writes[4], {
      name: candidates[0].name,
      owner: "dell",
      company_id: chosen,
      idempotency_key: required(writes[4]).idempotency_key,
    });
    assert.notEqual(required(writes[4]).idempotency_key, required(writes[3]).idempotency_key);
    assert.equal(required(writes[1]).company_id, missing);
    assert.equal(required(writes[2]).company_id, promoted);

    await start("Demo New Company");
    await page.locator(`[data-account="${fresh}"]`).getByText("Demo New Company", { exact: true }).waitFor();
  });

test("engine-backed national accounts confirm separate companies and save owner changes", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const accountId = "00000000-0000-4000-8000-000000000021";
  const account = {
    account_client_id: accountId,
    account_name: "Demo Separate Company",
    account_client_ref: "C-999999",
    account_owner: "joe",
    base_version: 0,
    open_deals: 0,
    overdue_deals: 0,
    parked_deals: 0,
  };
  const accounts: (typeof account)[] = [],
    writes: { path: string; args: Record<string, unknown> }[] = [];
  let ownerAttempts = 0;
  const env = {
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [], accounts });
        const args = await request.json();
        writes.push({ path, args });
        if (path === "/api/engine/national-accounts") {
          if (!args.force_new)
            return Response.json(
              { error: "account_name_exists", candidates: [{ id: "demo-company", name: account.account_name }] },
              { status: 409 },
            );
          accounts.push(account);
        } else {
          if (++ownerAttempts === 1)
            return Response.json({ error: "invalid_field_value", fields: ["owner"] }, { status: 422 });
          account.account_owner = args.owner;
          account.base_version++;
        }
        return Response.json({ account_client_id: accountId, owner: account.account_owner });
      },
    },
  };
  await routeAccountRequests(page, env);

  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  await page.locator("#accountGrid [data-add-account]").waitFor();
  assert.equal(await page.locator("#accountGrid [data-account]").count(), 0);
  await page.getByRole("button", { name: "Add national account", exact: true }).click();
  await page.getByLabel("Company name", { exact: true }).fill(account.account_name);
  await page.getByLabel("Account owner", { exact: true }).selectOption("joe");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByText("This name is already on file.", { exact: false }).waitFor();
  assert.equal(await page.getByText("demo-company", { exact: false }).count(), 0);
  await page.getByRole("button", { name: "Create separate company", exact: true }).click();
  assert.equal(writes.length, 1);
  await page.getByRole("checkbox", { name: /separate company/ }).check();
  await page.getByRole("button", { name: "Create separate company", exact: true }).click();

  const card = page.locator(`#accountGrid [data-account="${accountId}"]`);
  await card.waitFor();
  assert.equal(await card.count(), 1);
  await card.getByText("Late deals", { exact: true }).waitFor();
  assert.equal(required(await card.textContent()).includes(account.account_client_ref), false);
  const forced = required(writes[1]).args;
  assert.deepEqual(forced, {
    name: account.account_name,
    owner: "joe",
    force_new: true,
    idempotency_key: forced.idempotency_key,
  });
  assert.notEqual(required(writes[0]).args.idempotency_key, forced.idempotency_key);
  await card.click();
  await page.locator("#ownerButton").click();
  await page.getByLabel("Account owner", { exact: true }).selectOption("dell");
  const saveOwner = page.getByRole("button", { name: "Save owner", exact: true });
  await saveOwner.click();
  const refusal = page.locator("#formError");
  await refusal.waitFor();
  assert.equal(await refusal.textContent(), "Choose Joe or Dell as the owner.");
  await saveOwner.click();
  await page.locator("#ownerButton").getByText("Owned by Dell").waitFor();
  const savedOwner = required(writes.at(-1));
  assert.equal(savedOwner.path, `/api/engine/national-accounts/${accountId}/owner`);
  assert.deepEqual(savedOwner.args, {
    owner: "dell",
    base_version: 0,
    idempotency_key: savedOwner.args.idempotency_key,
  });
  await page.locator("#accountBack").click();
  await card.getByTitle("Owned by Dell", { exact: true }).waitFor();
  assert.equal(
    await card.locator('.account-owner [aria-hidden="true"]').textContent(),
    "D",
    "the owner mark shows one initial, never the full name",
  );
});

test("engine-backed market deals use account locations and an optional existing agent", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const [account, market, location, agent] = [id(1), id(2), id(3), id(4)];
  const deals: {
      id: string;
      name: unknown;
      phase: string;
      owner: string;
      account_client_id: string;
      market: string;
      market_agent: string | null;
    }[] = [],
    writes: Record<string, unknown>[] = [];
  let marketReadFailed = false;
  const env = {
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const { pathname, search } = new URL(request.url);
        if (pathname === "/api/engine/deals" && request.method === "GET")
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals,
            accounts: [
              {
                account_client_id: account,
                account_name: "Demo National Company",
                account_owner: "joe",
                open_deals: deals.length,
              },
            ],
          });
        if (pathname === "/api/engine/markets") {
          if (!marketReadFailed) {
            marketReadFailed = true;
            return new Response(null, { status: 503 });
          }
          return Response.json([{ market_id: market, name: "Demo Metro" }]);
        }
        if (pathname === `/api/engine/national-accounts/${account}/locations`)
          return Response.json([{ party_id: location, name: "Demo Existing Location", kind: "person" }]);
        if (pathname === "/api/engine/parties/search") {
          assert.equal(search, "?kind=person&query=Demo+Agent");
          return Response.json({
            ok: true,
            schema_version: "party-search.v1",
            parties: [{ id: agent, display_name: "Demo Agent", kind: "person" }],
          });
        }
        if (pathname.startsWith("/api/engine/deals/")) {
          const row = required(deals.find((deal) => pathname.endsWith(deal.id)));
          return Response.json({ ...row, deal_id: row.id, actor: "joe" });
        }
        assert.equal(pathname, "/api/engine/deals");
        const args = await request.json();
        const prior = writes.find((write) => write.idempotency_key === args.idempotency_key);
        writes.push(args);
        if (prior) return Response.json({ deal_id: required(deals[0]).id, change_id: 24, replayed: true });
        if (!args.client_id && args.new_location.name === "Demo Existing Location")
          return Response.json({ error: "location_name_exists" }, { status: 409 });
        const dealId = id(10 + writes.length);
        deals.push({
          id: dealId,
          name: args.name,
          phase: "pending",
          owner: "joe",
          account_client_id: account,
          market: "Demo Metro",
          market_agent: args.market_agent_id ? "Demo Agent" : null,
        });
        if (writes.length === 1) return new Response(null, { status: 503 });
        return Response.json({ deal_id: dealId, change_id: 24 }, { status: 201 });
      },
    },
  };
  const marketReads = /\/api\/engine\/(markets|national-accounts\/[^/]+\/locations)$/;
  await page.route("**/auth/session", (route: Route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.route("**/api/**", (route: Route) => route.fulfill({ json: {} }));
  const answerThroughWorker = async (route: Route) => {
    const request = route.request();
    const response = await handleDoctorcreRequest(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData(),
      }),
      env,
    );
    return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  };
  await page.route("**/deals?deal=*", (route: Route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("mode")) return route.continue();
    url.searchParams.set("mode", "live");
    return route.fulfill({ status: 302, headers: { location: url.href } });
  });
  await page.route(marketReads, answerThroughWorker);
  await page.route("**/mcp", async (route: Route) => {
    if (
      ["deal-room-board", "get-deal-room", "create-national-market-deal", "search-parties-v1"].includes(
        route.request().postDataJSON().params.name,
      )
    )
      return answerThroughWorker(route);
    return route.fulfill({ json: { result: { content: [{ type: "text", text: "{}" }] } } });
  });

  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  await page
    .locator("#accountGrid")
    .getByRole("button", { name: /Demo National Company/ })
    .click();
  const open = page.getByRole("button", { name: "+ Add market deal", exact: true });
  const submit = page.getByRole("button", { name: "Create market deal", exact: true });
  const chooseMarket = page.getByLabel("Market", { exact: true });
  await open.click();
  await page.getByLabel("Deal name", { exact: true }).fill("Demo First Market Deal");
  await page.getByRole("button", { name: "Reload choices", exact: true }).click();
  await chooseMarket.selectOption({ label: "Demo Metro" });
  await page.getByLabel("Existing location", { exact: true }).selectOption({ label: "Demo Existing Location" });
  await page.getByLabel("Search people", { exact: true }).fill("Demo Agent");
  await page.getByRole("button", { name: "Find people", exact: true }).click();
  await page.getByLabel("Market agent (optional)", { exact: true }).selectOption({ label: "Demo Agent" });
  await submit.click();
  await page.getByRole("button", { name: "Check creation outcome", exact: true }).click();
  const first = page.locator("#accountKanban").getByRole("button", { name: "Demo First Market Deal", exact: true });
  await first.waitFor();
  assert.equal(await first.count(), 1);
  assert.deepEqual(writes[1], writes[0]);
  assert.match(required(await first.locator("xpath=ancestor::article").textContent()), /Demo Metro/);
  await page.locator("#search").fill("Demo First Market Deal");
  await page.locator("#rows").getByText("Demo Agent", { exact: true }).waitFor();
  await page.locator("#search").fill("");
  assert.deepEqual(writes[0], {
    idempotency_key: required(writes[0]).idempotency_key,
    name: "Demo First Market Deal",
    national_account_id: account,
    market_id: market,
    client_id: location,
    market_agent_id: agent,
    owner: "joe",
    phase: "pending",
    reason: "start_up",
  });
  await first.click();
  await page.getByRole("heading", { name: "Demo First Market Deal", exact: true }).waitFor();
  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  await page
    .locator("#accountGrid")
    .getByRole("button", { name: /Demo National Company/ })
    .click();

  await open.click();
  await chooseMarket.selectOption({ label: "Demo Metro" });
  await page.getByLabel("Deal name", { exact: true }).fill("Demo Second Market Deal");
  await page.getByLabel("Location", { exact: true }).selectOption({ label: "New location" });
  await page.getByLabel("Location type", { exact: true }).selectOption({ label: "Company" });
  await page.getByLabel("Name", { exact: true }).fill("Demo Existing Location");
  await submit.click();
  await page.getByText("Choose the existing location with that name.", { exact: true }).waitFor();
  await page.getByLabel("Name", { exact: true }).fill("Demo New Location");
  await submit.click();
  await page.locator("#accountKanban").getByRole("button", { name: "Demo Second Market Deal", exact: true }).waitFor();
  assert.deepEqual(writes.at(-1), {
    idempotency_key: required(writes.at(-1)).idempotency_key,
    name: "Demo Second Market Deal",
    national_account_id: account,
    market_id: market,
    new_location: { name: "Demo New Location", kind: "company" },
    owner: "joe",
    phase: "pending",
    reason: "start_up",
  });

  await open.click();
  await chooseMarket.selectOption({ label: "Demo Metro" });
  await page.getByLabel("Deal name", { exact: true }).fill("Demo Third Market Deal");
  await page.getByLabel("Location", { exact: true }).selectOption({ label: "New location" });
  await page.getByLabel("Location type", { exact: true }).selectOption({ label: "Person" });
  await page.getByLabel("Name", { exact: true }).fill("Demo New Person");
  await submit.click();
  await page.locator("#accountKanban").getByRole("button", { name: "Demo Third Market Deal", exact: true }).waitFor();
  assert.deepEqual(required(writes.at(-1)).new_location, { name: "Demo New Person", kind: "person" });
  assert.notEqual(required(writes.at(-2)).idempotency_key, required(writes.at(-1)).idempotency_key);
  await page.locator("#accountBack").click();
  await page.getByRole("button", { name: /Demo National Company.*3 Open deals/ }).waitFor();
});
