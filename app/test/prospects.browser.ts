import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import worker from "../src/worker.ts";
import { chromium, pausedClock, settles } from "./browser-harness.ts";
import { workspace } from "./leads-workspace-fixture.ts";

const party = "00000000-0000-4000-8000-000000000001";
const note = { activity_id: party, by: "dell", at: "2026-11-18T15:40:00Z", summary: "First line\nSecond line" };

function wordsSplitAcrossLines(elements: Element[]) {
  return elements.flatMap((element) => {
    // v2 wraps a card's name in a title span, so measure the first text inside the element.
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    if (!text?.textContent) return [];
    return [...text.textContent.matchAll(/\S+/g)].flatMap((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return new Set([...range.getClientRects()].map((rect) => rect.top)).size > 1 ? [word[0]] : [];
    });
  });
}

async function routeWorker(page: Page, env: Parameters<typeof worker.fetch>[1]) {
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
}

test("partners see and manage prospects from Deals", async (t) => {
  const actor = "joe";
  const session = { actor: { slug: actor }, csrf_token: "synthetic-csrf" };
  const PARTNER_APP = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
  t.after(() => server.close());
  await mkdir("out/test-artifacts/name-matches", { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const { page, close } = await browser.newRoutedPage({ viewport: { width, height: 900 } });
    try {
      await page.clock.setFixedTime(new Date("2026-11-18T17:00:00Z"));
      let notes = [note];
      const step = { next_step_id: party, owner: actor, what: "Call again", due_on: "2026-11-19", change_id: 8 };
      const prospect = {
        party_id: party,
        name: "Example Elm Practice",
        how_found: "referral",
        referred_by_name: "Example Referrer",
        owner: null,
        needs_attention: true,
        follow_ups: [step],
        latest_note: note,
        change_id: 12,
      };
      const birchProspect = {
        ...prospect,
        party_id: "00000000-0000-4000-8000-000000000006",
        name: "Example Birch Practice",
        owner: "dell",
        how_found: "not_recorded",
        needs_attention: false,
        latest_note: { ...note, by: "agent" },
        follow_ups: [{ ...step, owner: "dell", due_on: "2026-11-12" }],
      };
      const qualified = {
        ...birchProspect,
        party_id: "00000000-0000-4000-8000-000000000012",
        name: "Example Qualified Practice",
        stage: "qualified",
      };
      const known = { id: "00000000-0000-4000-8000-000000000002", display_name: "Known Example", kind: "person" };
      const matchedClient = {
        id: "00000000-0000-4000-8000-000000000004",
        display_name: "Client Example",
        kind: "company",
        city: "Austin",
        deal_count: 3,
        is_national_account: true,
      };
      const renewalLease = {
        lease_id: "00000000-0000-4000-8000-000000000010",
        address: "10 Example Road",
        expiration_on: "2031-06-01",
        renewed_by: { deal_id: party, name: "Example Prior Renewal" },
      };
      const storedParty = {
        ...matchedClient,
        id: "00000000-0000-4000-8000-000000000007",
        kind: "person",
        city: null,
        deal_count: 1,
        is_national_account: false,
      };
      const storedTwin = { ...storedParty, id: "00000000-0000-4000-8000-000000000009", city: "Waco", deal_count: 0 };
      const missingHowFound = {
        ...storedParty,
        id: "00000000-0000-4000-8000-000000000008",
        display_name: "Example Outside Practice",
      };
      const dealId = "00000000-0000-4000-8000-000000000003";
      const newName = "Example Pine Prospect";
      let prospects = [prospect, birchProspect];
      const convertedNotes: { kind: string; text: string }[] = [];
      let conversionAttempts = 0;
      type CreatedDeal = { id: string; name: string; owner: string; phase: string; client_name: string };
      let converted: CreatedDeal | undefined;
      let conversionKey: string | undefined;
      let refuseConversion = true;
      const existingDeal = {
        id: "00000000-0000-4000-8000-000000000011",
        name: "Example Maple Deal",
        owner: actor,
        phase: "pending",
        client_name: "Example Maple",
      };
      const deals: CreatedDeal[] = [existingDeal];
      const board = { schema_version: "local-deals-board.v2", actor, deals };
      let enabled = false;
      let savesEnabled = false,
        prospectsDown = false,
        firstNote = true;
      const writeKeys: string[] = [];
      const env = {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        ENGINE_ROUTING: {
          get: async (key: string) => (enabled && (key === "deals-from-engine" || savesEnabled) ? "on" : null),
        },
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (path === "/auth/session") return Response.json(session);
            if (request.method === "POST") {
              const body = await request.json();
              assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
              assert.match(body.idempotency_key, /^[\da-f-]{36}$/);
              if (path === "/api/engine/prospects") {
                if (body.party_id === known.id)
                  return Response.json(
                    { error: "not_a_prospect", party_id: known.id, deal_ids: [dealId] },
                    { status: 409 },
                  );
                if (body.party_id === matchedClient.id)
                  return Response.json({ error: "already_client", party_id: matchedClient.id }, { status: 409 });
                assert.partialDeepStrictEqual(body, {
                  name: newName,
                  kind: "company",
                  how_found: "referral",
                  referred_by_party_id: known.id,
                  note: "First conversation",
                });
                const party_id = "00000000-0000-4000-8000-000000000005";
                prospects.push({ ...prospect, party_id, name: newName, needs_attention: false });
                return Response.json({ party_id }, { status: 201 });
              }
              if (path.endsWith("/changes")) {
                assert.equal(body.seen_change_id, prospect.change_id++);
                Object.assign(prospect, body.fields);
                return Response.json({ party_id: party, change_id: prospect.change_id });
              }
              if (path.endsWith("/drop")) {
                assert.equal(body.reason, "No longer looking");
                prospects = prospects.filter((row) => row.party_id !== party);
                return Response.json({ party_id: party, stage: "archived" });
              }
              if (path === "/api/engine/deals") {
                conversionAttempts++;
                if (body.client_id === missingHowFound.id)
                  return Response.json(
                    { error: "database_refused_the_statement", rule: "lead_or_client_how_found" },
                    { status: 422 },
                  );
                assert.deepEqual(body, {
                  idempotency_key: body.idempotency_key,
                  prospect_id: birchProspect.party_id,
                  client_id: width === 1440 ? matchedClient.id : storedParty.id,
                  name: "Example Edited Deal",
                  owner: "joe",
                  phase: "research",
                  kind: "lease",
                  ...(width === 1440
                    ? { reason: "renewal", renews_lease_id: renewalLease.lease_id }
                    : { reason: "start_up" }),
                });
                if (refuseConversion) {
                  refuseConversion = false;
                  return Response.json({ error: "not_a_prospect" }, { status: 409 });
                }
                const replay = body.idempotency_key === conversionKey;
                assert.ok(replay || !converted, "a retry must keep the original key");
                if (!replay) {
                  conversionKey = body.idempotency_key;
                  converted = {
                    id: dealId,
                    name: body.name,
                    owner: body.owner,
                    phase: body.phase,
                    client_name: matchedClient.display_name,
                  };
                  board.deals.push(converted);
                  prospects = prospects.filter((row) => row.party_id !== birchProspect.party_id);
                  if (width === 1440) return Response.json({ error: "engine_unavailable" }, { status: 503 });
                }
                return Response.json(
                  { deal_id: dealId, change_id: 24, phase_changed_at: note.at, ...(replay && { replayed: true }) },
                  { status: replay ? 200 : 201 },
                );
              }
              if (path.endsWith("/activities")) {
                if (body.about[0].deal_id) {
                  assert.deepEqual(body.about, [{ deal_id: dealId }]);
                  assert.equal(body.summary, "Edited before saving");
                  convertedNotes.push({ kind: "note", text: body.summary });
                  return Response.json({ activity_id: party }, { status: 201 });
                }
                assert.deepEqual(body.about, [{ party_id: party }]);
                assert.equal(body.kind, "note");
                if (body.summary === "Save refused for account")
                  return Response.json({ error: "actor_not_provisioned" }, { status: 422 });
                if (body.summary === "Save refused for data")
                  return Response.json({ error: "database_refused_the_statement" }, { status: 422 });
                if (!writeKeys.includes(body.idempotency_key))
                  notes = [{ ...note, activity_id: crypto.randomUUID(), summary: body.summary, by: actor }, ...notes];
                writeKeys.push(body.idempotency_key);
                if (firstNote) {
                  firstNote = false;
                  return Response.json({ error: "engine_unavailable" }, { status: 503 });
                }
                return Response.json({ activity_id: party }, { status: 201 });
              }
              assert.equal(path, "/api/engine/next-steps");
              assert.equal(body.replaces, "current");
              assert.equal(body.party_id, party);
              assert.equal(body.seen_current_step.next_step_id, step.next_step_id);
              if (body.seen_current_step.change_id !== step.change_id)
                return Response.json({ error: "version_conflict" }, { status: 409 });
              Object.assign(step, { what: body.what, due_on: body.due_on });
              return Response.json({ next_step_id: party }, { status: 201 });
            }
            if (path.endsWith("/leases"))
              return Response.json(path === `/api/engine/clients/${matchedClient.id}/leases` ? [renewalLease] : []);
            if (path.endsWith("/parties/search")) {
              const params = new URL(request.url).searchParams;
              const query = params.get("query");
              assert.equal(params.has("role"), false);
              if (query === "Knownx") return Response.json({ error: "engine_unavailable" }, { status: 503 });
              return Response.json({
                parties: [known, matchedClient, storedParty, storedTwin, missingHowFound].filter((match) =>
                  match.display_name.startsWith(query ?? ""),
                ),
              });
            }
            if (path === `/api/engine/deals/${dealId}`)
              return Response.json({ ...converted, deal_id: dealId, email_follow_ups: [], thread: convertedNotes });
            if (path.endsWith("/prospects")) {
              return savesEnabled && !prospectsDown
                ? Response.json({ count: prospects.length, prospects })
                : Response.json({ error: "engine_unavailable" }, { status: 503 });
            }
            if (path.endsWith(qualified.party_id))
              return new URL(request.url).searchParams.get("convert") === "1"
                ? Response.json({ ...qualified, notes: [qualified.latest_note] })
                : Response.json({ error: "not_found" }, { status: 404 });
            if (path.endsWith(birchProspect.party_id))
              return converted
                ? new Response(null, { status: 404 })
                : Response.json({
                    ...birchProspect,
                    notes: [birchProspect.latest_note, { ...note, activity_id: birchProspect.party_id, by: null }],
                  });
            if (path.endsWith(party)) return Response.json({ ...prospect, notes });
            const newProspect = prospects.find((row) => path === `/api/engine/prospects/${row.party_id}`);
            if (newProspect) return Response.json({ ...newProspect, notes: [] });
            return Response.json(board);
          },
        },
      };
      assert.equal((await worker.fetch(new Request(`${server.origin}/api/engine/prospects`), env)).status, 404);
      enabled = true;
      const blocked = await worker.fetch(
        new Request(`${server.origin}/api/engine/prospects/note`, { method: "POST" }),
        env,
      );
      assert.equal(blocked.status, 404);
      await routeWorker(page, env);
      const birchName = page.getByRole("button", { name: birchProspect.name, exact: true });
      const birchDetail = page.getByRole("dialog", { name: birchProspect.name });
      const turn = birchDetail.getByRole("button", { name: "Turn into deal" });
      await page.goto(`${server.origin}/deals?mode=live`);
      await page
        .locator("#boardAsOf")
        .filter({ hasText: /^Updated / })
        .waitFor({ state: "attached" });
      const lane = page.locator("#prospectsLane");
      const loadError = page.getByRole("alert").filter({ hasText: "Could not load prospects." });
      assert.equal(await lane.getByRole("button", { name: "Add prospect" }).count(), 0);
      assert.equal(await lane.getByRole("button", { name: existingDeal.name, exact: true }).isVisible(), true);
      assert.equal(await loadError.count(), 0);
      assert.equal(await turn.count(), 0);
      for (const suffix of ["", `/${party}`, "/search?query=Example"]) {
        const response = await worker.fetch(new Request(`${server.origin}/api/engine/prospects${suffix}`), env);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: "not_found" });
      }

      const blockedConversion = await worker.fetch(
        new Request(`${server.origin}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-carr-csrf": session.csrf_token },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "new-deal",
              arguments: { prospect_id: birchProspect.party_id },
            },
          }),
        }),
        env,
      );
      const { result } = await blockedConversion.json();
      assert.equal(JSON.parse(result.content[0].text).error, "reload_deals");

      savesEnabled = true;
      await page.reload();
      const open = page.getByRole("button", { name: "Example Elm Practice" });
      await open.waitFor();
      assert.equal(await open.count(), 1);
      assert.equal(await loadError.count(), 0);
      const lanes = await page.locator("#kanban > .kanban-column").evaluateAll((columns) =>
        columns
          .filter((column) => column.getClientRects().length > 0)
          .map((column) => ({
            top: Math.round(column.getBoundingClientRect().top),
            left: Math.round(column.getBoundingClientRect().left),
          })),
      );
      if (width === 390) assert.equal(new Set(lanes.map((lane) => lane.left)).size, 1, "a phone stacks its lanes");
      else {
        assert.equal(lanes.length, 7, "the board shows seven lanes, Prospects first");
        assert.equal(new Set(lanes.map((lane) => lane.top)).size, 1, "a computer sets the lanes side by side");
      }
      if (width === 1440) {
        await page.setViewportSize({ width: 1280, height: 900 });
        const kanban = page.locator("#kanban");
        assert.equal(await page.locator("#appTodayToggle").count(), 0);
        assert.equal(await page.locator("#appToday").isVisible(), false);
        const columnsKeepWidth = () =>
          kanban
            .locator(".kanban-column[data-column]")
            .evaluateAll((columns) => columns.every((column) => column.getBoundingClientRect().width >= 119.5));
        assert.equal(await columnsKeepWidth(), true, "columns keep their minimum width at 1280px");
        const longName = "Example Electroencephalographyassociates";
        deals.push(
          ...["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"].flatMap(
            (phase, p) =>
              Array.from({ length: 12 }, (_, i) => ({
                ...existingDeal,
                id: `00000000-0000-4000-8000-0000000${p + 1}${String(i).padStart(4, "0")}`,
                name: `Example Sonography Garabadian ${i}`,
                phase,
              })),
          ),
          { ...existingDeal, id: "00000000-0000-4000-8000-000000080000", name: longName, phase: "research" },
        );
        await page.reload();
        await open.waitFor();
        const headings = kanban.locator(".kanban-column > h3");
        for (const narrow of [1400, 1280, 1024]) {
          await page.setViewportSize({ width: narrow, height: 900 });
          assert.match((await headings.allTextContents()).join(" "), /Negotiating\s*12/);
          if (narrow === 1280)
            assert.equal(await columnsKeepWidth(), true, "columns with a two-digit count keep their width at 1280px");
          assert.deepEqual(
            await headings.locator("button > span").evaluateAll(wordsSplitAcrossLines),
            [],
            `no phase name breaks inside a word at ${narrow}px`,
          );
          if (narrow !== 1024)
            assert.deepEqual(
              await kanban.locator(".kanban-column[data-column] .card-open").evaluateAll(wordsSplitAcrossLines),
              [longName.split(" ")[1]],
              `only a word wider than its card breaks at ${narrow}px`,
            );
          assert.deepEqual(
            await kanban
              .locator(".kanban-card")
              .evaluateAll((cards) =>
                cards.filter((card) => card.scrollWidth > card.clientWidth).map((card) => card.textContent),
              ),
            [],
            `card contents stay inside their cards at ${narrow}px`,
          );
          assert.equal(
            new Set(await headings.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height)))
              .size,
            1,
            `phase headings keep one height at ${narrow}px`,
          );
        }
        deals.splice(1);
        await page.setViewportSize({ width: 1280, height: 900 });
        prospectsDown = true;
        await page.reload();
        const retry = lane.getByRole("button", { name: "Try again" });
        await retry.waitFor();
        assert.equal(await columnsKeepWidth(), true);
        for (const narrow of [1280, 1100]) {
          await page.setViewportSize({ width: narrow, height: 900 });
          const [laneBox, retryBox] = await Promise.all([lane.boundingBox(), retry.boundingBox()]);
          assert.ok(
            laneBox && retryBox && retryBox.x + retryBox.width <= laneBox.x + laneBox.width,
            `Try again stays inside the lane at ${narrow}px`,
          );
        }
        prospectsDown = false;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.reload();
        await open.waitFor();
      }
      assert.match((await lane.textContent()) ?? "", /Unclaimed[\s\S]*Needs attention[\s\S]*Thu, Nov 19/);
      assert.equal(
        await lane
          .locator("#prospectRecords .work-card-meta")
          .first()
          .evaluate((element) => element.clientWidth > (element.parentElement?.clientWidth ?? 0) / 2),
        true,
      );
      if (width === 1440) {
        // The headline counts open deals only; the Prospects lane lists the prospects the filters keep.
        const shownProspects = () => lane.locator("#prospectRecords").getByRole("article").count();
        const chips = page.locator("#boardChips");
        const birch = lane.getByRole("button", { name: "Example Birch Practice" });
        await birch.waitFor();
        await settles(async () => assert.equal(await shownProspects(), 2));
        assert.match((await lane.textContent()) ?? "", /Dell · Due Thu, Nov 12 \(6 days late\)/);
        assert.match((await lane.textContent()) ?? "", /Written by the assistant · Wed, Nov 18(?:,| at) 9:40 AM/);
        await chips.getByRole("button", { name: "Joe", exact: true }).click();
        await birch.waitFor({ state: "detached" });
        await open.waitFor();
        await settles(async () => assert.equal(await shownProspects(), 1));
        await chips.getByRole("button", { name: "Dell", exact: true }).click();
        await birch.waitFor();
        await open.waitFor();
        await settles(async () => assert.equal(await shownProspects(), 2));
        await birch.click();
        const claimedDetail = page.getByRole("dialog", { name: "Example Birch Practice" });
        await claimedDetail.getByText("Claimed by Dell", { exact: true }).waitFor();
        await claimedDetail.getByText("How found · Not recorded", { exact: true }).waitFor();
        await claimedDetail.getByText(/^Author not recorded ·/).waitFor();
        await page.goto(`${server.origin}/deals?mode=live&filter=flagged`);
        await open.waitFor();
        assert.equal(await birch.count(), 0);
        await settles(async () => assert.equal(await shownProspects(), 1));
        await page.goto(`${server.origin}/deals?mode=live`);
        await open.waitFor();
      }
      const prospectNames = [prospect.name, birchProspect.name];
      const entries = lane.locator("#prospectRecords").getByRole("article");
      const deal = page.getByRole("button", { name: existingDeal.name, exact: true });
      await deal.waitFor();
      assert.equal(await deal.evaluate((button) => button.closest("[data-column]")?.id), "prospectsLane");
      const titles = () => entries.getByRole("heading").allTextContents();
      assert.deepEqual(await titles(), prospectNames);
      const tileRadius = await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius);
      assert.notEqual(tileRadius, "0px");
      const tileText = await entries.allTextContents();
      await page.screenshot({ path: `out/test-artifacts/prospect-list-rows/board-${width}.png` });

      // A phone shows only the grouped board; the List view and its columns are a computer's.
      const showView = (view: string) => page.locator(`#dealView [data-view="${view}"]`).click();
      if (width > 760) {
        await showView("list");
        await settles(async () =>
          assert.equal(await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius), "0px"),
        );
        assert.deepEqual(await titles(), prospectNames);
        assert.deepEqual(await entries.allTextContents(), tileText);
        const dealBox = await deal.boundingBox();
        const prospectBox = await entries.first().boundingBox();
        assert.ok(dealBox && prospectBox && dealBox.y + dealBox.height <= prospectBox.y);
        const noteBox = await entries.first().getByText("First line", { exact: true }).boundingBox();
        const row = entries.first();
        const columns = page.locator(".deal-list-head");
        const followUp = await row.getByText("Joe · Due Thu, Nov 19", { exact: true }).boundingBox();
        const author = await row.getByText(/^Dell · Wed, Nov 18/).boundingBox();
        const claimant = await row.locator(".work-card-meta").boundingBox();
        const nextStep = await columns.getByText("Next step", { exact: true }).boundingBox();
        const owner = await columns.getByText("Owner", { exact: true }).boundingBox();
        assert.ok(noteBox && followUp && author && claimant && nextStep && owner);
        assert.equal(followUp.x, noteBox.x, "the follow-up aligns with the note");
        assert.equal(author.x, noteBox.x, "the author aligns with the note");
        assert.equal(noteBox.x, nextStep.x, "prospect details align with Next step");
        assert.equal(claimant.x, owner.x, "the claimant aligns with Owner");
        await page.screenshot({ path: `out/test-artifacts/prospect-list-rows/list-${width}.png` });
      }
      await birchName.click();
      await birchDetail.getByText("Claimed by Dell", { exact: true }).waitFor();
      await birchDetail.getByRole("button", { name: "Back to Deals" }).click();
      await open.click();
      const dialog = page.getByRole("dialog", { name: "Example Elm Practice" });
      await dialog.waitFor();
      assert.match((await dialog.textContent()) ?? "", /Referral[\s\S]*Call again[\s\S]*First line/);
      await dialog.getByRole("button", { name: "Back to Deals" }).click();
      if (width > 760) {
        await showView("board");
        await settles(async () =>
          assert.equal(await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius), tileRadius),
        );
        assert.deepEqual(await titles(), prospectNames);
        await showView("list");
      }
      await open.click();
      await dialog.getByRole("button", { name: "Turn into deal" }).click();
      const unclaimedForm = page.getByRole("dialog", { name: "Add deal" });
      const unclaimedOwner = unclaimedForm.getByLabel("Owner");
      assert.equal(await unclaimedOwner.inputValue(), "");
      assert.equal(await unclaimedOwner.evaluate((control) => control.matches(":invalid")), true);
      await unclaimedForm.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor();
      // The Leads drawer's Turn into deal lands here and opens the same Add deal, once.
      const listPage = page.url();
      await page.goto(`${server.origin}/deals?mode=live&prospect=${party}&convert=1`);
      await unclaimedForm.waitFor();
      assert.equal(await unclaimedForm.getByLabel("Deal name").inputValue(), prospect.name);
      assert.equal(new URL(page.url()).searchParams.get("convert"), null, "a reload does not open Add deal again");
      await unclaimedForm.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor();
      assert.equal(await unclaimedForm.isVisible(), false);
      const attemptsBeforeCancel = conversionAttempts;
      await page.goto(`${server.origin}/deals?mode=live&prospect=${qualified.party_id}&convert=1`);
      await unclaimedForm.waitFor();
      assert.equal(await unclaimedForm.getByLabel("Deal name").inputValue(), qualified.name);
      assert.equal(await unclaimedForm.getByLabel("Owner").inputValue(), qualified.owner);
      assert.equal(await unclaimedForm.getByLabel("Notes").inputValue(), qualified.latest_note.summary);
      await unclaimedForm.getByRole("button", { name: "Cancel" }).click();
      const qualifiedDetail = page.getByRole("dialog", { name: qualified.name });
      await qualifiedDetail.waitFor();
      assert.deepEqual(await qualifiedDetail.getByRole("button").allTextContents(), [
        "Reload prospect",
        "Back to Deals",
      ]);
      assert.equal(await qualifiedDetail.getByRole("textbox").count(), 0);
      assert.equal(conversionAttempts, attemptsBeforeCancel);
      await page.goto(listPage);
      await open.click();
      await dialog.waitFor();
      notes = [{ ...note, activity_id: crypto.randomUUID(), summary: "Other partner update" }, ...notes];
      await dialog.getByRole("button", { name: "Reload prospect" }).click();
      await dialog.getByText("Other partner update", { exact: true }).waitFor();
      const summary = dialog.getByRole("textbox", { name: "Your follow-up", exact: true });
      const date = dialog.getByLabel("Follow-up date");
      const saveFollowUp = dialog.getByRole("button", { name: "Set your follow-up" });
      await summary.fill("Send the details");
      assert.equal(await date.evaluate((input) => input.matches(":invalid")), true);
      await date.fill("   ");
      await saveFollowUp.click();
      assert.equal(await date.getAttribute("aria-invalid"), "true", "a spaces-only required date is rejected");
      await dialog.getByText("Enter a date.", { exact: true }).waitFor();
      assert.equal(await date.and(page.locator(":focus")).count(), 1);

      const input = dialog.getByRole("textbox", { name: "Add note" });
      if (width === 1440) {
        await input.fill("Ask about sample parking");
        await page.route("**/draft-history-away", (route) =>
          route.fulfill({ contentType: "text/html", body: "<title>Away</title>" }),
        );
        await page.goto(`${server.origin}/draft-history-away`);
        await page.goBack();
        await open.click();
        assert.equal(await input.inputValue(), "Ask about sample parking");
        await dialog.getByRole("button", { name: "Back to Deals" }).click();
        await page.reload();
        await open.click();
        assert.equal(await input.inputValue(), "", "closing the prospect discards its note draft");
      }
      await input.fill("- Ask about parking");
      await input.press("End");
      await input.press("Shift+Enter");
      assert.equal(await input.inputValue(), "- Ask about parking\n- ", "a prospect note continues dash bullets");
      await page.keyboard.insertText("Check access");
      const multiline = "- Ask about parking\n- Check access";
      assert.equal(await dialog.getByRole("button", { name: "Save note", exact: true }).count(), 0);
      await input.press("Enter");
      const checkOutcome = dialog.getByRole("button", { name: "Check outcome" });
      await checkOutcome.waitFor();
      if (width === 1440) {
        await dialog.getByRole("button", { name: "Back to Deals" }).click();
        await open.click();
        await input.fill("New draft");
        await input.press("Enter");
        await checkOutcome.click();
        await settles(async () => assert.equal(await input.isEnabled(), true));
        assert.equal(await input.inputValue(), "New draft");
        assert.equal(writeKeys.length, 2);
        assert.equal(writeKeys[0], writeKeys[1]);
        assert.equal(notes[0]?.summary, multiline);
        await input.press("Enter");
        await dialog.getByText("New draft", { exact: true }).waitFor();
        assert.equal(await input.inputValue(), "");
        assert.notEqual(writeKeys[2], writeKeys[1]);
        await page.reload();
        await open.click();
        assert.equal(await input.inputValue(), "", "a saved note stays clear after reload");
        await input.fill("Save refused for account");
        await input.press("Enter");
        await dialog.getByText("Your account is not set up to save prospects. Ask the app administrator.").waitFor();
        await input.fill("Save refused for data");
        await input.press("Enter");
        await dialog.getByText("The change was refused. Reload the prospect, then try again.").waitFor();
        await summary.fill("Send the details");
        await date.fill("2026-11-20");
        assert.equal(await date.getAttribute("aria-invalid"), "false");
        step.change_id++;
        step.what = "Other follow-up";
        await dialog.getByRole("button", { name: "Reload prospect", exact: true }).click();
        await dialog.getByText(/Other follow-up/).waitFor();
        await saveFollowUp.click();
        await dialog.getByText("This prospect changed while you were editing.").waitFor();
        assert.equal(await summary.inputValue(), "Send the details");
        await dialog.getByRole("button", { name: "Reload changes", exact: true }).click();
        await dialog.getByText(/Other follow-up/).waitFor();
        await saveFollowUp.click();
        await dialog.getByText(/Send the details · Due Fri, Nov 20/).waitFor();
      } else {
        await checkOutcome.click();
        await dialog.getByText(/Check access/).waitFor();
        assert.equal(notes[0]?.summary, multiline);
      }

      const claim = dialog.getByRole("button", { name: "Claim", exact: true });
      const reason = dialog.getByLabel("Reason", { exact: true });
      const drop = dialog.getByRole("button", { name: "Drop prospect", exact: true });
      const background = (button: HTMLElement) => getComputedStyle(button).backgroundColor;
      await settles(async () => assert.equal(await drop.evaluate(background), await claim.evaluate(background)));
      assert.equal(await reason.isVisible(), false);
      await claim.click();
      await dialog.getByRole("button", { name: "Hand off to Dell" }).click();
      await dialog.getByText(/^Claimed by Dell/).waitFor();
      await dialog.getByRole("button", { name: "Unclaim" }).click();
      await claim.waitFor();
      await dialog.getByRole("button", { name: "Clear needs attention" }).click();
      await dialog.getByRole("button", { name: "Mark needs attention" }).click();
      await dialog.getByRole("button", { name: "Clear needs attention" }).waitFor();
      await drop.click();
      if (width === 1440) {
        await reason.fill("Needs more time");
        await page.reload();
        await open.click();
        await drop.click();
        assert.equal(await reason.inputValue(), "Needs more time");
        await drop.click();
        await drop.click();
        assert.equal(await reason.inputValue(), "", "closing Drop prospect discards the reason");
      }
      await reason.fill("No longer looking");
      await dialog.getByRole("button", { name: "Confirm drop" }).click();
      await open.waitFor({ state: "detached" });

      await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
      const name = lane.getByRole("textbox", { name: "Prospect name" });
      const noteInput = lane.getByRole("textbox", { name: "Optional first note" });
      if (width === 1440) {
        await name.fill("Sample new prospect");
        await noteInput.fill("Ask about the sample lease");
        await page.reload();
        await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
        assert.equal(await name.inputValue(), "Sample new prospect");
        assert.equal(await noteInput.inputValue(), "Ask about the sample lease");
        await lane.getByRole("button", { name: "Cancel", exact: true }).click();
        await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
        assert.equal(await name.inputValue(), "");
        assert.equal(await noteInput.inputValue(), "");
        const known = lane.getByRole("button", { name: "Known Example · person" });
        await name.fill("Known");
        await known.waitFor();
        const failedSearch = page.waitForResponse((response) => response.url().includes("query=Knownx"));
        await name.fill("Knownx");
        assert.equal((await failedSearch).status(), 503);
        await known.waitFor({ state: "hidden" });
        await name.fill("Known");
        await known.click();
        await noteInput.fill("First conversation");
        await noteInput.press("Enter");
        const deal = lane.getByRole("link", { name: "Open deal" });
        await deal.waitFor();
        assert.equal(await deal.getAttribute("href"), `/deals?deal=${dealId}`);
        assert.equal(await name.inputValue(), "Known Example");
        assert.equal(await noteInput.inputValue(), "First conversation");
        await name.fill("Client");
        await lane.getByRole("button", { name: "Client Example · company" }).click();
        await noteInput.press("Enter");
        await lane.getByRole("button", { name: "Add deal" }).click();
        const addDeal = page.getByRole("dialog", { name: "Add deal" });
        assert.equal(
          await addDeal.getByRole("textbox", { name: "Client", exact: true }).inputValue(),
          "Client Example",
        );
        assert.equal(await addDeal.getByLabel("Deal name").inputValue(), "Client Example");
        await addDeal.getByLabel("Phase", { exact: true }).waitFor();
        await addDeal.getByLabel("Deal kind", { exact: true }).waitFor();
        await addDeal
          .getByLabel("Deal reason", { exact: true })
          .locator("option")
          .filter({ hasText: /^Start-up$/ })
          .waitFor({ state: "attached" });
        await addDeal.getByRole("button", { name: "Cancel" }).click();
      }
      await name.fill(newName);
      await noteInput.fill("First conversation");
      const person = lane.getByRole("button", { name: "Person", exact: true });
      const company = lane.getByRole("button", { name: "Company", exact: true });
      const add = lane.getByRole("button", { name: "Save prospect", exact: true });
      assert.equal((await name.boundingBox())?.y === (await add.boundingBox())?.y, width === 1440);
      await person.click();
      assert.equal(await person.getAttribute("aria-pressed"), "true");
      await company.click();
      assert.equal(await person.getAttribute("aria-pressed"), "false");
      const howFound = lane.getByLabel("How found");
      const referral = lane.getByRole("searchbox", { name: "Who referred them?" });
      await referral.fill("Known");
      await lane.getByRole("button", { name: "Known Example", exact: true }).press("Enter");
      assert.equal(await howFound.inputValue(), "referral");
      await howFound.selectOption({ index: 2 });
      await referral.waitFor({ state: "hidden" });
      await howFound.selectOption("referral");
      assert.equal(await referral.inputValue(), "");
      await referral.fill("Known");
      await lane.getByRole("button", { name: "Known Example", exact: true }).click();
      await noteInput.press("Enter");
      await lane.getByRole("button", { name: newName }).waitFor();
      await lane.getByRole("button", { name: newName }).click();
      const newDetail = page.getByRole("dialog", { name: newName });
      await newDetail.getByText("Referred by · Example Referrer", { exact: true }).waitFor();
      await newDetail.press("Escape");
      const saved = lane.getByText("Prospect saved", { exact: true });
      await saved.waitFor();
      assert.equal(await name.inputValue(), "");
      assert.equal(await noteInput.inputValue(), "");
      await name.focus();
      await saved.waitFor({ state: "hidden" });
      if (width === 1440) {
        await page.reload();
        await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
        assert.equal(await name.inputValue(), "");
        assert.equal(await noteInput.inputValue(), "", "a saved first note stays clear after reload");
        await noteInput.press("Escape");
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole("button", { name: "All", exact: true }).click();
      await birchName.click();
      await birchDetail.getByRole("heading", { name: "Notes" }).waitFor();
      assert.equal(await birchDetail.getByText("First line Second line", { exact: true }).count(), 2);
      assert.equal(await turn.isVisible(), true);
      await turn.click();
      const form = page.getByRole("dialog", { name: "Add deal" });
      const nameField = form.getByLabel("Deal name");
      const clientField = form.getByRole("textbox", { name: "Client", exact: true });
      const ownerField = form.getByLabel("Owner");
      const phaseField = form.getByLabel("Phase");
      const notesField = form.getByLabel("Notes");
      const dealKind = form.getByLabel("Deal kind", { exact: true });
      const dealReason = form.getByLabel("Deal reason", { exact: true });
      await dealKind.waitFor();
      await dealReason
        .locator("option")
        .filter({ hasText: /^Start-up$/ })
        .waitFor({ state: "attached" });
      assert.equal(await form.getByLabel("Type", { exact: true }).isVisible(), false);
      const save = form.getByRole("button", { name: "Create deal" });
      assert.equal(await nameField.inputValue(), birchProspect.name);
      assert.equal(await notesField.inputValue(), note.summary);
      assert.equal(await ownerField.inputValue(), "dell");
      assert.equal(await phaseField.inputValue(), "");
      assert.equal(await clientField.inputValue(), "");
      assert.equal(await form.evaluate((element) => element.getBoundingClientRect().width <= innerWidth), true);
      await nameField.fill("Example Edited Deal");
      await notesField.fill("Edited before saving");
      await ownerField.selectOption("joe");
      await dealKind.selectOption("lease");
      if (width === 1440) {
        assert.equal(
          await form.evaluate((dialog) => {
            const body = dialog.querySelector(".dialog-body");
            const fields = dialog.querySelector("fieldset");
            if (!body || !fields) return false;
            const offset = fields.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
            return Math.abs(offset - Number.parseFloat(getComputedStyle(body).paddingTop)) < 1;
          }),
          true,
          "an empty alert leaves no gap above the form",
        );
        await dealReason.selectOption("renewal");
        await form.getByRole("button", { name: `Use ${birchProspect.name} as client` }).click();
        await form.getByText("No leases found for this client.").waitFor();
        await clientField.fill("Client Ex");
        const company = form.getByRole("button", { name: "Client Example · Company · Austin · 3 deals", exact: true });
        await company.waitFor();
        await form.screenshot({ path: `out/test-artifacts/name-matches/prospect-${width}.png` });
        await company.click();
        const lease = form.getByLabel("Lease to renew");
        await lease
          .locator("option")
          .filter({ hasText: "10 Example Road · Expires Sun, Jun 1, 2031 · already renewed by Example Prior Renewal" })
          .waitFor({
            state: "attached",
          });
        await phaseField.selectOption("Research");
        await save.click();
        assert.equal(conversionAttempts, 0, "a renewal must name a lease");
        await lease.selectOption(renewalLease.lease_id);
        await phaseField.selectOption("");
      } else {
        await dealReason.selectOption("start_up");
        await clientField.fill("Clint Example");
        await form.getByText("No matching people or companies.").waitFor({ timeout: 5000 });
        await clientField.fill("Client Ex");
        await form
          .getByRole("button", { name: "Client Example · Company · Austin · 3 deals" })
          .waitFor({ timeout: 5000 });
        const openAccount = form.getByRole("link", { name: "Open account", exact: true });
        assert.equal(
          await openAccount.getAttribute("href"),
          `/deals?view=national&account=${matchedClient.id}&mode=live`,
        );
        assert.equal(await form.getByText(storedTwin.id, { exact: false }).count(), 0);
        await form.getByRole("button", { name: "Client Example · Person · Waco · 0 deals", exact: true }).waitFor();
        assert.equal(
          await form.getByRole("list", { name: "Matching people and companies" }).evaluate((list) => {
            const right = list.closest("dialog")?.getBoundingClientRect().right ?? 0;
            return [...list.querySelectorAll("button")].every(
              (button) => button.getBoundingClientRect().right <= right,
            );
          }),
          true,
          "each client match fits inside the dialog",
        );
        await form.screenshot({ path: `out/test-artifacts/name-matches/prospect-${width}.png` });
        await form
          .getByRole("button", { name: "Client Example · Person · No city recorded · 1 deal", exact: true })
          .click();
        assert.equal(await clientField.inputValue(), storedParty.display_name);
      }
      await save.click();
      assert.equal(conversionAttempts, 0, "phase must be chosen");
      await phaseField.selectOption("Research");

      if (width === 390) {
        await clientField.fill("Example Outside");
        await form.getByRole("button", { name: "Example Outside Practice · Person" }).click();
        await save.click();
        await form.getByText("Record how you found this person or company before using them as a client.").waitFor();
        await clientField.fill("Client Ex");
        await save.click();
        await form.getByText("Choose a client from the matches.").waitFor();
        assert.equal(conversionAttempts, 1, "typing a name does not pick a client");
        await form
          .getByRole("button", { name: "Client Example · Person · No city recorded · 1 deal", exact: true })
          .click();
      }
      await save.click();
      await form.getByText("This person or company is no longer a prospect.").waitFor();
      assert.equal(await nameField.inputValue(), "Example Edited Deal");
      assert.equal(await notesField.inputValue(), "Edited before saving");
      await save.click();
      if (width === 1440) await form.getByRole("button", { name: "Check creation outcome" }).click();
      await page.getByRole("heading", { name: "Example Edited Deal", exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("deal"), dealId);
      await page.locator("#workspaceFacts").getByText(matchedClient.display_name).waitFor();
      assert.equal(await birchDetail.count(), 0);
      await page.getByRole("button", { name: "All activity" }).click();
      const activity = page.getByRole("dialog", { name: "Activity" });
      await activity.getByRole("button", { name: "Notes", exact: true }).click();
      const dealNote = activity.getByText("Edited before saving", { exact: true });
      await dealNote.waitFor();
      assert.equal(await dealNote.count(), 1);
      assert.equal(conversionAttempts, 3);
      assert.equal(convertedNotes.length, 1);
      await activity.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "Back to deals" }).click();
      await settles(async () => assert.equal(await lane.locator("#prospectRecords").getByRole("article").count(), 1));
      assert.equal(await birchName.count(), 0);
      assert.equal(await lane.getByRole("heading", { name: "Prospects · 2" }).count(), 1);
      if (width === 1440) {
        await page.goto(`${server.origin}/deals?mode=live&prospect=${party}`);
        await drop.click();
        assert.equal(await reason.inputValue(), "", "a saved drop reason stays clear when the prospect is reopened");
        await reason.fill("Joe's unsent sample reason");
        await input.fill("Joe's unsent sample note");
        const joe = structuredClone(session);
        Object.assign(session, { actor: { slug: "dell" }, csrf_token: "synthetic-dell-csrf" });
        await page.reload();
        assert.equal(await input.inputValue(), "");
        await drop.click();
        assert.equal(await reason.inputValue(), "");
        Object.assign(session, joe);
      }
    } finally {
      await close();
    }
  }
});

test("Add prospect uses the source from a matching party", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { PARTNER_APP: { fetch: async () => Response.json(session) } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const referrer = {
    id: "00000000-0000-4000-8000-000000000002",
    display_name: "Example Referrer",
    kind: "person",
  };

  for (const source of ["inbound", "referral", null, "not_recorded"]) {
    await t.test(`matching party with source ${source}`, async (t) => {
      const match = { id: party, display_name: "Example Elm Practice", kind: "company", how_found: source };
      const { page, close } = await browser.newRoutedPage();
      t.after(close);
      await routeWorker(page, {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        ENGINE_ROUTING: { get: async () => "on" },
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const { pathname, searchParams } = new URL(request.url);
            if (pathname === "/auth/session") return Response.json(session);
            if (pathname === "/api/engine/parties/search")
              return Response.json({
                parties: [match, referrer].filter(({ display_name }) =>
                  display_name.startsWith(searchParams.get("query") ?? ""),
                ),
              });
            if (pathname === "/api/engine/prospects") {
              return request.method === "POST"
                ? Response.json({ party_id: match.id }, { status: 201 })
                : Response.json({ prospects: [], count: 0 });
            }
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
          },
        },
      });
      await page.goto(`${server.origin}/deals?mode=live`);
      const lane = page.locator("#prospectsLane");
      await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
      await lane.getByRole("textbox", { name: "Prospect name" }).fill(match.display_name);
      const howFound = lane.getByLabel("How found");
      const referral = lane.getByRole("searchbox", { name: "Who referred them?" });
      const referrerOption = lane.getByRole("button", { name: referrer.display_name, exact: true });
      if (source === "inbound") {
        await howFound.selectOption("referral");
        await referral.fill(referrer.display_name);
        await referrerOption.click();
      }
      await lane.getByRole("button", { name: `${match.display_name} · company` }).click();

      const unrecorded = source === null || source === "not_recorded";
      assert.equal(await howFound.isVisible(), unrecorded);
      assert.equal(
        await lane.getByText("Who referred them?", { exact: true }).isVisible(),
        source === "referral" || unrecorded,
      );
      if (source !== "inbound") {
        await referral.fill(referrer.display_name);
        await referrerOption.click();
      }
      if (unrecorded) assert.equal(await howFound.inputValue(), "referral");

      const sent = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/engine/prospects" && request.method() === "POST",
      );
      await lane.getByRole("button", { name: "Save prospect", exact: true }).click();
      await lane.getByText("Prospect saved", { exact: true }).waitFor();
      const { idempotency_key, ...saved } = (await sent).postDataJSON();
      assert.match(idempotency_key, /^[\da-f-]{36}$/);
      assert.deepEqual(saved, {
        party_id: match.id,
        ...(unrecorded && { how_found: "referral" }),
        ...(source !== "inbound" && { referred_by_party_id: referrer.id }),
      });
    });
  }
});

test("Add deal records who referred the client, never the client itself, and not on a renewal", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { PARTNER_APP: { fetch: async () => Response.json(session) } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const client = { id: party, display_name: "Example Referred Practice", kind: "company", how_found: "inbound" };
  const referrer = { id: "00000000-0000-4000-8000-000000000002", display_name: "Example Referrer", kind: "person" };
  const created: unknown[] = [];
  const { page, close } = await browser.newRoutedPage();
  t.after(close);
  await routeWorker(page, {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const { pathname, searchParams } = new URL(request.url);
        if (pathname === "/auth/session") return Response.json(session);
        if (pathname === "/api/engine/parties/search")
          return Response.json({
            parties: [client, referrer].filter(({ display_name }) =>
              display_name.startsWith(searchParams.get("query") ?? ""),
            ),
          });
        if (pathname === "/api/engine/prospects")
          return request.method === "POST"
            ? Response.json({ error: "already_client", party_id: client.id }, { status: 409 })
            : Response.json({ prospects: [], count: 0 });
        if (pathname === "/api/engine/deals" && request.method === "POST") {
          created.push(await request.json());
          return Response.json({ error: "deal_name_exists" }, { status: 409 });
        }
        if (pathname.endsWith("/leases")) return Response.json([]);
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
      },
    },
  });
  await page.goto(`${server.origin}/deals?mode=live`);
  const lane = page.locator("#prospectsLane");
  await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
  await lane.getByRole("textbox", { name: "Prospect name" }).fill("Example");
  await lane.getByRole("button", { name: `${client.display_name} · company` }).click();
  await lane.getByRole("button", { name: "Save prospect", exact: true }).click();
  await lane.getByRole("button", { name: "Add deal" }).click();
  const form = page.getByRole("dialog", { name: "Add deal" });
  const reason = form.getByLabel("Deal reason", { exact: true });
  const referral = form.getByRole("searchbox", { name: "Who referred them?" });
  const chip = form.locator(".referrer-chip");
  const choices = form.getByRole("list", { name: "Matching referrers" }).getByRole("button");
  const pickReferrer = async () => {
    await referral.fill("Example");
    await choices.first().waitFor();
    assert.deepEqual(await choices.allTextContents(), [referrer.display_name]);
    await choices.first().click();
    await chip.waitFor();
  };
  const expectNoReferrer = async () => {
    await referral.waitFor();
    assert.equal(await referral.inputValue(), "");
    assert.equal(await chip.count(), 0);
  };
  const createDeal = async () => {
    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && (response.request().postData() ?? "").includes(`"${client.id}"`),
    );
    await form.getByRole("button", { name: "Create deal" }).click();
    await answered;
  };
  await reason.selectOption("start_up");
  await pickReferrer();
  await reason.selectOption("renewal");
  await form.getByText("No leases found for this client.").waitFor();
  assert.equal(await form.getByText("Who referred them?").count(), 0);
  await reason.selectOption("start_up");
  await expectNoReferrer();

  await pickReferrer();
  const clientField = form.getByRole("textbox", { name: "Client", exact: true });
  await clientField.fill(referrer.display_name);
  await form.getByRole("button", { name: /^Example Referrer · Person/ }).click();
  await expectNoReferrer();
  await clientField.fill(client.display_name);
  await form.getByRole("button", { name: /^Example Referred Practice · Company/ }).click();
  await expectNoReferrer();
  await form.getByLabel("Phase").selectOption("Research");
  await createDeal();
  await form.getByText("A deal with this name already exists.", { exact: false }).waitFor();

  await pickReferrer();
  await createDeal();
  assert.partialDeepStrictEqual(created, [
    { client_id: client.id, reason: "start_up" },
    { client_id: client.id, reason: "start_up", referred_by_party_id: referrer.id },
  ]);
  assert.equal(Object.hasOwn(Object(created[0]), "referred_by_party_id"), false);
});

const earlierName = "Example Ash Practice";
const earlierNote = "Ask about parking";
const newerName = "Example Cedar Practice";
const newerNote = "Ask about a second location";
for (const { changed, draftName, draftNote } of [
  { changed: "both fields changed", draftName: newerName, draftNote: newerNote },
  { changed: "only the name changed", draftName: newerName, draftNote: earlierNote },
  { changed: "only the note changed", draftName: earlierName, draftNote: newerNote },
]) {
  test(`checking an earlier Add prospect save keeps the draft when ${changed}`, async (t) => {
    const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
    const PARTNER_APP = { fetch: async () => Response.json(session) };
    const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
    t.after(() => server.close());
    const browser = await chromium.launch();
    const { page, close } = await browser.newRoutedPage();
    t.after(close);
    t.after(() => browser.close());
    const writes: unknown[] = [];
    const env = {
      GIT_SHA: "0".repeat(40),
      APP_ENV: "fixture",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json(session);
          if (pathname === "/api/engine/prospects") {
            if (request.method === "POST") {
              writes.push(await request.json());
              if (writes.length === 1) return Response.json({ error: "engine_unavailable" }, { status: 503 });
              return Response.json({ party_id: party }, { status: 201 });
            }
            return Response.json({ prospects: [], count: 0 });
          }
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
        },
      },
    };
    await routeWorker(page, env);
    await page.goto(`${server.origin}/deals?mode=live`);
    const lane = page.locator("#prospectsLane");
    const open = lane.getByRole("button", { name: "Add prospect", exact: true });
    const name = lane.getByRole("textbox", { name: "Prospect name" });
    const firstNote = lane.getByRole("textbox", { name: "Optional first note" });
    const save = lane.getByRole("button", { name: "Save prospect" });
    const check = lane.getByRole("button", { name: "Check outcome" });
    async function submitDraft(prospectName: string, noteText: string) {
      await open.click();
      await name.fill(prospectName);
      await firstNote.fill(noteText);
      await lane.getByRole("button", { name: "Company", exact: true }).click();
      await lane.getByLabel("How found").selectOption("referral");
      await save.click();
    }

    await submitDraft(earlierName, earlierNote);
    await check.waitFor();
    await lane.getByRole("button", { name: "Cancel", exact: true }).click();
    await submitDraft(draftName, draftNote);
    await lane.getByText("Check the earlier save before sending this draft.").waitFor();
    await check.click();
    await settles(async () => assert.equal(await save.isEnabled(), true));
    assert.equal(writes.length, 2);
    assert.partialDeepStrictEqual(writes[0], { name: earlierName, note: earlierNote });
    assert.deepEqual(writes[1], writes[0]);
    assert.equal(await name.inputValue(), draftName);
    assert.equal(await firstNote.inputValue(), draftNote);
    assert.equal(await lane.getByRole("status").filter({ hasText: "Earlier prospect save confirmed." }).count(), 1);

    await page.reload();
    await open.click();
    assert.equal(await name.inputValue(), draftName);
    assert.equal(await firstNote.inputValue(), draftNote);
  });
}

test("an open prospect shows a partner's new note without disturbing the draft or focus", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const PARTNER_APP = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const { page, close } = await browser.newRoutedPage({ viewport: { width, height: 900 } });
    try {
      await pausedClock(page, new Date("2026-11-18T17:00:00Z").getTime());
      const oldNote = { ...note, summary: "Asked about the second location" };
      const newNote = { ...note, activity_id: "second-note", summary: "Sent the floor plan" };
      const prospect = {
        party_id: party,
        name: "Example Elm Practice",
        how_found: "referral",
        owner: null,
        needs_attention: false,
        follow_ups: [],
        latest_note: oldNote,
        change_id: 12,
      };
      const path = `/api/engine/prospects/${party}`;
      await page.addInitScript((path) => {
        let count = 0;
        Object.defineProperty(window, "prospectDetailFetchCount", { get: () => count });
        const fetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : input;
          if (new URL(url, location.href).pathname === path) count++;
          return fetch(input, init);
        };
      }, path);
      const detailFetchCount = () =>
        page.evaluate(() => {
          const count: unknown = Reflect.get(window, "prospectDetailFetchCount");
          if (typeof count !== "number") throw Error("Missing prospect detail fetch count");
          return count;
        });
      const tags: (string | null)[] = [];
      let notes = [oldNote];
      const env = {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        ENGINE_ROUTING: { get: async () => "on" },
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const route = new URL(request.url).pathname;
            if (route === "/auth/session") return Response.json(session);
            if (route === path) {
              const etag = `"${notes.length}"`;
              const condition = request.headers.get("if-none-match");
              tags.push(condition);
              const headers = { etag };
              return condition === etag
                ? new Response(null, { status: 304, headers })
                : Response.json({ ...prospect, latest_note: notes[0], notes }, { headers });
            }
            if (route === "/api/engine/prospects") return Response.json({ prospects: [prospect], count: 1 });
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
          },
        },
      };
      await routeWorker(page, env);
      await page.goto(`${server.origin}/deals?mode=live&prospect=${party}&focus=follow-up`);
      const dialog = page.getByRole("dialog", { name: prospect.name });
      const followUps = dialog.getByRole("heading", { name: "Follow-ups" });
      await settles(async () => assert.equal(await followUps.evaluate((el) => el === document.activeElement), true));
      const draft = dialog.getByRole("textbox", { name: "Add note" });
      await draft.fill("Draft about next week");
      await draft.evaluate((input) => {
        if (input instanceof HTMLTextAreaElement) input.setSelectionRange(6, 6);
      });
      const checkDraft = async () => {
        assert.equal(await draft.inputValue(), "Draft about next week");
        assert.equal(await draft.evaluate((el) => el === document.activeElement), true);
        assert.equal(await draft.evaluate((el) => el instanceof HTMLTextAreaElement && el.selectionStart), 6);
      };
      const detailResponse = (status: number) =>
        page.waitForResponse((response) => new URL(response.url()).pathname === path && response.status() === status, {
          timeout: 5000,
        });
      const visibility = (value: DocumentVisibilityState) =>
        page.evaluate((value) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);

      await Promise.all([detailResponse(304), page.clock.fastForward(5000)]);
      await checkDraft();
      assert.equal(await dialog.getByText(oldNote.summary, { exact: true }).count(), 1);

      notes = [newNote, oldNote];
      await Promise.all([detailResponse(200), page.clock.fastForward(5000)]);
      await dialog.getByText(newNote.summary, { exact: true }).waitFor();
      assert.match((await dialog.textContent()) ?? "", /Sent the floor plan[\s\S]*Asked about the second location/);
      await checkDraft();

      await visibility("hidden");
      await page.clock.fastForward(15_000);
      assert.equal(await detailFetchCount(), 3, "the hidden tab starts no prospect detail fetches");
      await Promise.all([detailResponse(304), visibility("visible")]);
      assert.deepEqual(tags, [null, '"1"', '"1"', '"2"']);
      await dialog.getByRole("button", { name: "Back to Deals" }).click();
      await page.locator("dialog.prospect-dialog").waitFor({ state: "detached" });
      await page.clock.fastForward(15_000);
      assert.equal(await detailFetchCount(), 4, "closing the dialog stops prospect detail fetches");
    } finally {
      await close();
    }
  }
});

test("an automatic check-in on a prospect says who to check in with", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const PARTNER_APP = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
  t.after(() => server.close());
  await mkdir("out/test-artifacts/prospect-check-in", { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const stored = "Relationship touch — Example Person. 45-day client cadence.";
  const checkIn = "Check in with Example Person (client)";
  const step = (id: string, owner: string, what: string, display_title?: string) => ({
    next_step_id: `00000000-0000-4000-8000-00000000002${id}`,
    owner,
    what,
    ...(display_title && { display_title }),
    due_on: "2026-11-20",
    change_id: 3,
  });
  const prospect = {
    party_id: party,
    name: "Example Elm Practice",
    how_found: "referral",
    owner: "joe",
    needs_attention: false,
    follow_ups: [step("1", "joe", stored, checkIn), step("2", "dell", "Call about the lease")],
    latest_note: null,
    change_id: 12,
  };
  const completed = step(
    "3",
    "joe",
    "Relationship touch — Example Other. 90-day lead cadence.",
    "Check in with Example Other (lead)",
  );
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const route = new URL(request.url).pathname;
        if (route === "/auth/session") return Response.json(session);
        if (route === `/api/engine/prospects/${party}`)
          return Response.json({ ...prospect, notes: [], completed_follow_up: completed });
        if (route === "/api/engine/prospects") return Response.json({ prospects: [prospect], count: 1 });
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
      },
    },
  };

  for (const width of [1280, 390]) {
    const { page, close } = await browser.newRoutedPage({ viewport: { width, height: 900 } });
    try {
      await pausedClock(page, new Date("2026-11-18T17:00:00Z").getTime());
      await routeWorker(page, env);
      await page.goto(`${server.origin}/deals?mode=live`);
      const card = page.locator("#prospectsLane").getByRole("article");
      // A board tile shows only the name and owner; a computer's List row carries the follow-up.
      if (width > 760) {
        await page.locator('#dealView [data-view="list"]').click();
        await card.getByText(checkIn, { exact: true }).waitFor();
        await card.getByText("Joe · Due Fri, Nov 20", { exact: true }).waitFor();
      }
      await page.screenshot({ path: `out/test-artifacts/prospect-check-in/lane-${width}.png` });
      await card.getByRole("button", { name: prospect.name }).click();
      const dialog = page.getByRole("dialog", { name: prospect.name });
      await dialog.getByText(`Joe · ${checkIn} · Due Fri, Nov 20`).waitFor();
      await dialog.getByText("Joe · Check in with Example Other (lead) · Done").waitFor();
      await dialog.getByText("Dell · Call about the lease · Due Fri, Nov 20").waitFor();
      assert.doesNotMatch((await page.locator("body").textContent()) ?? "", /Relationship touch|cadence/);
      assert.equal(await dialog.getByLabel("Your follow-up").inputValue(), "");
      await page.screenshot({ path: `out/test-artifacts/prospect-check-in/detail-${width}.png` });
    } finally {
      await close();
    }
  }
});

test("a follow-up with a blank display title shows its stored wording on the List row", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const PARTNER_APP = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const step = {
    next_step_id: "00000000-0000-4000-8000-000000000031",
    owner: "dell",
    what: "Call about the lease",
    display_title: " ",
    due_on: "2026-11-20",
    change_id: 3,
  };
  const prospect = {
    party_id: party,
    name: "Example Elm Practice",
    how_found: "referral",
    owner: null,
    needs_attention: false,
    follow_ups: [step],
    latest_note: null,
    change_id: 1,
  };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname === "/api/engine/prospects"
          ? Response.json({ prospects: [prospect], count: 1 })
          : Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] }),
    },
  };
  const { page, close } = await browser.newRoutedPage({ viewport: { width: 1280, height: 800 } });
  t.after(close);
  t.after(() => browser.close());
  await routeWorker(page, env);
  await page.goto(`${server.origin}/deals?mode=live`);
  await page.locator('#dealView [data-view="list"]').click();
  const card = page.locator("#prospectsLane").getByRole("article");
  await card.getByText(step.what, { exact: true }).waitFor();
});

test("Add prospect and Add deal offer the client's likely referrer from the email trail, and Use only fills the picker", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { PARTNER_APP: { fetch: async () => Response.json(session) } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const client = { id: party, display_name: "Example Referred Practice", kind: "company", how_found: "not_recorded" };
  const other = { id: "00000000-0000-4000-8000-000000000002", display_name: "Example Other Practice", kind: "person" };
  const sender = "00000000-0000-4000-8000-000000000003";
  const lender = "00000000-0000-4000-8000-000000000004";
  const suggestions = {
    [client.id]: {
      party_id: sender,
      name: "Example Sender",
      basis: "email",
      email_subject: "Meet a practice",
      happened_on: "2025-03-01",
    },
    [other.id]: {
      party_id: lender,
      name: "Example Lender",
      basis: "introduction",
      email_subject: null,
      happened_on: null,
    },
  };
  const { promise: otherAnswered, resolve: answerOther } = Promise.withResolvers<void>();
  const created: Record<string, unknown>[] = [];
  const { page, close } = await browser.newRoutedPage();
  t.after(close);
  await routeWorker(page, {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const { pathname, searchParams } = new URL(request.url);
        if (pathname === "/auth/session") return Response.json(session);
        const asked = /^\/api\/engine\/parties\/([^/]+)\/referrer-suggestion$/.exec(pathname)?.[1];
        if (asked === other.id) await otherAnswered;
        if (asked) return Response.json({ suggestion: suggestions[asked] ?? null });
        if (pathname === "/api/engine/parties/search")
          return Response.json({
            parties: [client, other].filter(({ display_name }) =>
              display_name.startsWith(searchParams.get("query") ?? ""),
            ),
          });
        if (pathname === "/api/engine/prospects")
          return request.method === "POST"
            ? Response.json({ error: "already_client", party_id: client.id }, { status: 409 })
            : Response.json({ prospects: [], count: 0 });
        if (pathname === "/api/engine/deals" && request.method === "POST") {
          created.push(await request.json());
          return Response.json({ error: "deal_name_exists" }, { status: 409 });
        }
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
      },
    },
  });
  await page.goto(`${server.origin}/deals?mode=live`);
  const lane = page.locator("#prospectsLane");
  await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
  await lane.getByRole("textbox", { name: "Prospect name" }).fill("Example Referred");
  const name = lane.getByRole("textbox", { name: "Prospect name" });
  await lane.getByRole("button", { name: `${client.display_name} · company` }).click();
  await lane.getByRole("button", { name: "Use Example Sender as referrer" }).waitFor();
  await name.fill("Example Other");
  await lane.getByRole("button", { name: `${other.display_name} · person` }).click();
  await lane.getByText(/Example Sender/).waitFor({ state: "detached" });
  answerOther();
  await lane.getByText("Recorded introduction: Example Lender", { exact: true }).waitFor();
  await name.fill("Example Referred");
  await lane.getByRole("button", { name: `${client.display_name} · company` }).click();
  await lane.getByRole("button", { name: "Use Example Sender as referrer" }).waitFor();
  await lane.getByRole("button", { name: "Save prospect", exact: true }).click();
  await lane.getByRole("button", { name: "Add deal" }).click();
  const form = page.getByRole("dialog", { name: "Add deal" });
  await form.getByLabel("Deal reason", { exact: true }).selectOption("start_up");
  await form.getByText("From email: Example Sender · “Meet a practice” · Sat, Mar 1, 2025", { exact: true }).waitFor();
  await form.getByRole("button", { name: "Use Example Sender as referrer" }).click();
  await form.locator(".referrer-chip").getByText("Example Sender", { exact: true }).waitFor();
  assert.equal(created.length, 0);
  await form.getByRole("button", { name: "Clear" }).click();
  await form.getByRole("button", { name: "Use Example Sender as referrer" }).click();

  const clientField = form.getByRole("textbox", { name: "Client", exact: true });
  await clientField.fill(other.display_name);
  await form.getByRole("button", { name: /^Example Other Practice · Person/ }).click();
  await form.getByLabel("Phase").selectOption("Research");
  const createDeal = async () => {
    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && (response.request().postData() ?? "").includes(`"${other.id}"`),
    );
    await form.getByRole("button", { name: "Create deal" }).click();
    await answered;
  };
  await createDeal();
  assert.equal(created[0]?.client_id, other.id);
  assert.equal(created[0]?.referred_by_party_id, undefined, "Client A's referrer stays off Client B's deal");
  await form.getByText("Recorded introduction: Example Lender", { exact: true }).waitFor();
  await form.getByRole("button", { name: "Use Example Lender as referrer" }).click();
  await createDeal();
  assert.partialDeepStrictEqual(created[1], { client_id: other.id, referred_by_party_id: lender });
});

test("Add prospect from another screen opens once the prospects code arrives after the board", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const PARTNER_APP = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { PARTNER_APP } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const { from, width, lane } of [
    { from: "Add lead", width: 1440, lane: "arrives" },
    { from: "Add lead", width: 390, lane: "arrives" },
    { from: "Quick add", width: 1440, lane: "arrives" },
    { from: "Add lead", width: 1440, lane: "fails" },
    { from: "Add lead", width: 1440, lane: "off" },
  ]) {
    await t.test(`${from} at ${width}px when the lane ${lane}`, async (t) => {
      const { promise: boardChecked, resolve: releaseLane } = Promise.withResolvers<void>();
      t.after(() => releaseLane());
      const { page, close } = await browser.newRoutedPage({ viewport: { width, height: 900 } });
      t.after(close);
      await routeWorker(page, {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        ENGINE_ROUTING: { get: async (key: string) => (lane !== "off" || key === "deals-from-engine" ? "on" : null) },
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const { pathname } = new URL(request.url);
            if (pathname === "/auth/session") return Response.json(session);
            if (pathname === "/api/engine/prospects") return Response.json({ prospects: [], count: 0 });
            if (pathname === "/api/engine/deals")
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
            return Response.json({ error: "not_found" }, { status: 404 });
          },
        },
      });
      await page.route("**/js/ui-deal-prospects.generated.js*", async (route) => {
        await boardChecked;
        await (lane === "fails" ? route.abort() : route.fallback());
      });

      await page.goto(`${server.origin}/leads?mode=live`);
      // Leads' page ships this button; its script adds the plus as it wires the click.
      await page.locator("#addLead > svg").waitFor();
      await page.getByRole("button", { name: from, exact: true }).click();
      if (from === "Quick add") {
        await page
          .getByRole("dialog", { name: "Add a record" })
          .getByRole("button", { name: "Prospect", exact: true })
          .click();
      }
      await page.waitForURL("**/deals?mode=live");
      await page
        .locator("#boardAsOf")
        .filter({ hasText: /^Updated / })
        .waitFor({ state: "attached" });
      const refusal = page.getByText("Prospect creation is unavailable.", { exact: true });
      const name = page.locator("#prospectsLane").getByRole("textbox", { name: "Prospect name" });
      if (lane === "off") await refusal.waitFor();
      else {
        await page.locator("#prospectRecords").waitFor({ state: "attached" });
        assert.equal(await refusal.count(), 0, "the board alone does not refuse the form");
      }
      releaseLane();
      if (lane === "arrives") {
        await name.waitFor();
        await settles(async () => assert.equal(await name.evaluate((node) => node === document.activeElement), true));
        assert.equal(await page.locator(".toast").count(), 0);
      } else {
        await refusal.waitFor();
        assert.equal(await name.count(), 0);
      }
    });
  }
});

test("Deals and Leads keep their add controls and the prospect form in reach", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const prospects = Array.from({ length: 12 }, (_, index) => ({
    party_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    name: `Example Practice ${index + 1}`,
    how_found: "referral",
    owner: "joe",
    needs_attention: false,
    follow_ups: [],
    latest_note: null,
    change_id: index + 1,
  }));
  const deals = Array.from({ length: 12 }, (_, index) => ({
    id: `00000000-0000-4000-8001-${String(index + 1).padStart(12, "0")}`,
    name: `Example Pending Deal ${index + 1}`,
    client_name: `Example Client ${index + 1}`,
    owner: "joe",
    phase: "pending",
  }));
  const prospectBoard = (pending = deals.length, records = prospects) => ({
    fetch: async (request: Request) => {
      switch (new URL(request.url).pathname) {
        case "/auth/session":
          return Response.json(session);
        case "/api/engine/prospects":
          return Response.json({ prospects: records, count: records.length });
        case "/api/engine/leads":
          return Response.json(workspace());
        case "/api/engine/deals":
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: deals.slice(0, pending),
          });
        default:
          return Response.json({ error: "not_found" }, { status: 404 });
      }
    },
  });
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { PARTNER_APP: prospectBoard(), WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true" },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const { width, height } of [
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
  ]) {
    for (const { path, title, add, filter, filterPanel } of [
      { path: "/deals", title: "Deals", add: "#addDealOpen", filter: "#dealFilterOpen", filterPanel: "#dealFilters" },
      { path: "/leads", title: "Leads", add: "#addLead", filter: "#leadFilter", filterPanel: "#leadFilterPanel" },
    ]) {
      await t.test(`${title} keeps its header above the scrolling tabs at ${width}×${height}`, async (t) => {
        const { page, close } = await browser.newRoutedPage({
          viewport: { width, height },
          hasTouch: true,
          isMobile: true,
        });
        t.after(close);
        await routeWorker(page, {
          PARTNER_APP: prospectBoard(),
          ENGINE_ROUTING: { get: async () => "on" },
          APP_ENV: "fixture",
        });
        await page.goto(`${server.origin}${path}?mode=live`);
        await page.locator(`${add} > svg`).waitFor();
        const rows = page.locator(
          path === "/deals" ? "#prospectRecords article" : "#leadBoard :is(.lead-card, .lead-row)",
        );
        await rows.first().waitFor({ timeout: 5000 });
        await page.waitForFunction(() => document.documentElement.scrollHeight >= innerHeight + 40);

        await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
        await page.waitForFunction(() => scrollY === 40, undefined, { timeout: 3000 });
        const header = page.locator("#appTopbar");
        const heading = header.getByRole("heading", { name: new RegExp(title) });
        const [headingBox, addBox, tabs] = await Promise.all([
          heading.boundingBox(),
          page.locator(add).boundingBox(),
          page.locator(".app-layout-tabbar").boundingBox(),
        ]);
        assert.ok(headingBox && addBox && tabs);
        for (const [label, box, selector] of [
          ["title", headingBox, "#appTopbar"],
          ["add button", addBox, add],
        ] as const) {
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          assert.ok(y >= tabs.y && y < tabs.y + tabs.height, `${label} overlaps the scrolled tab row`);
          assert.equal(
            await page.evaluate(({ x, y, selector }) => Boolean(document.elementFromPoint(x, y)?.closest(selector)), {
              x,
              y,
              selector,
            }),
            true,
            `${title} ${label} is the hit target`,
          );
        }
        await page.getByRole("button", { name: "Search and quick switcher" }).tap();
        await page.getByRole("dialog", { name: "Quick switcher" }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /account and settings/i }).tap();
        await page.locator("#accountMenu").getByRole("button", { name: "Color assist" }).tap();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "More", exact: true }).tap();
        await page.getByRole("dialog", { name: "More destinations" }).getByRole("button", { name: "Close" }).tap();
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await page.locator(filter).tap();
        const panel = page.locator(filterPanel);
        await panel.waitFor();
        if (path === "/deals") await panel.getByText("No next step", { exact: true }).tap();
        else await panel.locator("select").first().tap({ trial: true });
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
        await page.locator(add).tap();
        if (path === "/deals") await page.getByRole("dialog", { name: "Add deal" }).waitFor();
        else await page.getByRole("textbox", { name: "Prospect name" }).waitFor();
      });
    }
  }

  for (const { width, height, records } of [
    { width: 1280, height: 800, records: prospects },
    { width: 1440, height: 900, records: [] },
  ]) {
    await t.test(`inline Add prospect reveals the form at ${width}×${height}`, async (t) => {
      const { page, close } = await browser.newRoutedPage({ viewport: { width, height } });
      t.after(close);
      await routeWorker(page, {
        PARTNER_APP: prospectBoard(deals.length, records),
        ENGINE_ROUTING: { get: async () => "on" },
        APP_ENV: "fixture",
      });
      await page.goto(`${server.origin}/deals?mode=live`);
      const lane = page.locator("#prospectsLane");
      const rows = lane.locator(records.length ? "#prospectRecords" : "#prospectDealCards").getByRole("article");
      await rows.last().waitFor();
      assert.equal(await rows.count(), records.length || deals.length);
      assert.ok(await lane.evaluate((node) => node.scrollHeight > node.clientHeight), "the Prospects column scrolls");
      const open = lane.getByRole("button", { name: "Add prospect", exact: true });
      await open.evaluate((button) => {
        const column = button.closest("#prospectsLane");
        if (column)
          column.scrollTop += button.getBoundingClientRect().bottom - column.getBoundingClientRect().bottom + 16;
      });
      await open.click();
      const name = lane.getByRole("textbox", { name: "Prospect name" });
      const note = lane.getByRole("textbox", { name: "Optional first note" });
      const save = lane.getByRole("button", { name: "Save prospect" });
      await settles(async () => assert.equal(await name.evaluate((node) => node === document.activeElement), true));
      const column = await lane.boundingBox();
      assert.ok(column);
      const controls = [
        ["Name", name],
        ["Note", note],
        ["Save", save],
      ] as const;
      for (const typing of [false, true]) {
        if (typing) await name.fill("Example New Prospect");
        for (const [label, control] of typing
          ? ([
              ...controls,
              ["Person or company", lane.getByRole("group", { name: "Person or company" })],
              ["How found", lane.getByRole("combobox", { name: "How found" })],
              ["Who referred them?", lane.getByRole("searchbox", { name: "Who referred them?" })],
            ] as const)
          : controls) {
          const box = await control.boundingBox();
          assert.ok(
            box && box.y >= column.y && box.y + box.height <= column.y + column.height,
            `${label} must fit in the visible Prospects column${typing ? " after typing" : ""}: ${JSON.stringify({ box, column })}`,
          );
        }
      }
    });
  }

  for (const { from, width, height, pending } of [
    { from: "Add lead", width: 728, height: 900 },
    { from: "Quick add", width: 728, height: 900 },
    { from: "Add lead", width: 430, height: 932 },
    { from: "Quick add", width: 430, height: 932 },
    { from: "Add lead", width: 390, height: 844, pending: 9 },
    { from: "Add lead", width: 820, height: 1180 },
  ]) {
    await t.test(`${from} at ${width}×${height}`, async (t) => {
      const { page, close } = await browser.newRoutedPage({
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
      });
      t.after(close);
      await routeWorker(page, {
        PARTNER_APP: prospectBoard(pending),
        ENGINE_ROUTING: { get: async () => "on" },
        APP_ENV: "fixture",
      });
      const path = from === "Add lead" ? "/leads" : "/invoices";
      await page.goto(`${server.origin}${path}?mode=live`);
      if (from === "Add lead") await page.locator("#addLead > svg").waitFor();
      await page.getByRole("button", { name: from, exact: true }).click();
      if (from === "Quick add") {
        await page
          .getByRole("dialog", { name: "Add a record" })
          .getByRole("button", { name: "Prospect", exact: true })
          .click();
      }
      const rows = page.locator("#prospectRecords").getByRole("article");
      await rows.last().waitFor();
      assert.equal(await rows.count(), prospects.length);
      const form = page.locator(".prospect-add");
      const name = form.getByRole("textbox", { name: "Prospect name" });
      const note = form.getByRole("textbox", { name: "Optional first note" });
      const save = form.getByRole("button", { name: "Save prospect" });
      await settles(async () => assert.equal(await name.evaluate((node) => node === document.activeElement), true));
      const [nav, row, nameBox, noteBox, saveBox] = await Promise.all([
        page.locator(".app-phone-navigation").boundingBox(),
        rows.last().boundingBox(),
        name.boundingBox(),
        note.boundingBox(),
        save.boundingBox(),
      ]);
      assert.ok(nav && row && nameBox && noteBox && saveBox, "the bottom bar, row and form controls are rendered");
      await t.test("Name and Save are both above the bottom bar", () => {
        for (const [label, box] of [
          ["Name", nameBox],
          ["Save", saveBox],
        ] as const) {
          assert.ok(
            box.y >= 0 && box.y + box.height <= nav.y,
            `${label} is at ${box.y}–${box.y + box.height}, bar at ${nav.y}`,
          );
        }
      });
      await t.test("form fields line up with the rows and fit the viewport", async () => {
        assert.equal(nameBox.x, row.x, "Name lines up with the prospect row");
        assert.equal(nameBox.x, 16, "the form has a 16 px inset");
        assert.ok(saveBox.height >= 44, "Save meets the touch target height");
        if (width <= 430) {
          assert.ok(nameBox.width > 250, "Name is wide enough to read on a phone");
          assert.equal(nameBox.x, noteBox.x, "both fields start at the same inset");
          assert.equal(nameBox.width, width - 32, "Name fills the available row");
          assert.equal(noteBox.width, nameBox.width, "Note fills its own row");
          assert.ok(nameBox.y + nameBox.height <= noteBox.y, "Note is below Name");
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      });
    });
  }
});
