import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { docCompanionReads } from "./doc-companion-fixture.ts";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

async function openApp(t: TestContext, colorScheme: "light" | "dark" = "light", width = 390, hasTouch = false) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: width < 800 ? 844 : 900 }, colorScheme, hasTouch });
  page.setDefaultTimeout(4500);
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, colorScheme);
  await page.route(/\/api\/v1\/business\/vendors(?:[/?]|$)/, (route) => {
    const body = directoryFixture(route.request().url());
    return route.fulfill({
      json: body.record
        ? {
            ...body,
            record: { ...body.record, loan_programs: ["Example Equipment Loan", "Example Bridge Loan"] },
          }
        : body,
    });
  });
  await page.route("https://**", (route) => route.abort());
  return { page, origin: server.url };
}

const filedTermPath = "/api/engine/documents/00000000-0000-4000-8000-00000000b005";

for (const theme of ["light", "dark"] as const) {
  test(`review an exact lender term and reopen the vendor program at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.goto(`${origin}/knowledge`);
    await page.getByRole("button", { name: "Filter" }).click();
    assert.equal(await page.getByLabel("Source", { exact: true }).count(), 0);
    assert.deepEqual(await page.locator(".knowledge-tabs [role=tab]").allTextContents(), ["Articles", "Deal playbook"]);
    await page.getByLabel("Practice type", { exact: true }).fill("dental");
    await page.getByRole("button", { name: "Apply filters" }).click();
    const term = page.getByRole("button", { name: /Example equipment financing/ });
    await term.click();
    const sources = page.getByRole("region", { name: "Sources", exact: true });
    const document = sources.getByRole("link", { name: "Filed document", exact: true });
    await document.waitFor({ timeout: 4000 });
    assert.equal(await document.getAttribute("href"), filedTermPath);
    assert.doesNotMatch((await sources.textContent()) ?? "", /Example program sheet/);
    assert.equal(await sources.getByRole("link").count(), 1);
    const publish = page.getByRole("button", { name: "Publish", exact: true });
    await publish.waitFor();
    await animationsSettled(page);
    const height = await publish.evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(height >= 44, `Publish is ${height}px tall`);
    await page.getByLabel("Effective on").fill("2026-11-20");
    await page.getByLabel("Last checked on").fill("2026-11-20");
    await publish.click();
    await page.getByText("Published.", { exact: true }).waitFor();
    assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Open vendor" }).click();
    const panel = page.locator("#recordPanel");
    await panel.getByText("Example Equipment Loan", { exact: true }).click();
    await panel.getByText("Example equipment financing", { exact: true }).waitFor();
    await panel.getByText("$100,000", { exact: true }).waitFor();
    await panel.getByText("3 deals chosen · 2 closed", { exact: true }).waitFor();
    await panel.getByText("Example Bridge Loan", { exact: true }).click();
    await panel.getByText("No sourced terms yet.", { exact: true }).waitFor();
    const vendorSources = panel.getByRole("list", { name: "Sources", exact: true });
    const vendorDocument = vendorSources.getByRole("link", { name: "Filed document", exact: true });
    assert.equal(await vendorDocument.getAttribute("href"), filedTermPath);
    assert.equal(await vendorSources.getByRole("link").count(), 1);
    await page.route(`${origin}${filedTermPath}`, (route) =>
      route.fulfill({ contentType: "text/plain", body: "Example filed lender evidence" }),
    );
    await vendorDocument.click();
    await page.getByText("Example filed lender evidence", { exact: true }).waitFor();
  });
}

const clientId = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const clientCard = (origin: string, sequence: number) => `${origin}/clients?all=true&record=${clientId(sequence)}`;

const exampleWorkflowId = "00000000-0000-4000-8000-00000000b011";
const exampleTownId = clientId(901);
const revisionCardId = clientId(900);
const observationId = clientId(904);
const observationTitle = "Example metro vacancy";
const observationPath = `/knowledge?item=${observationId}&version=1`;
const observationReviewPath = `/api/engine/knowledge/${observationId}/1`;
const checkedOn = "2026-11-19";
const dueOn = "2026-11-24";
const reviews = [
  {
    id: revisionCardId,
    title: "Recheck Example lease workflow",
    path: `/knowledge?item=${exampleWorkflowId}&version=1`,
    reviewPath: `/api/engine/knowledge/${exampleWorkflowId}/1`,
    heading: "Example lease workflow",
    reason: "Review due",
    review: { kind: "knowledge_revision", item_id: exampleWorkflowId, version: 1, stale_reasons: ["check_due"] },
  },
  {
    id: exampleTownId,
    title: "Recheck the town for Example office park",
    path: `/knowledge?confirmation=${exampleTownId}`,
    reviewPath: `/api/engine/home/cards/town_confirmation:${exampleTownId}`,
    heading: "Recheck the town for Example office park",
    reason: "Property geography changed",
    review: {
      kind: "town_confirmation",
      property_id: clientId(902),
      market_id: clientId(903),
      city: "Example town",
      source_locator: "agent-central:training/example.json",
      stale_reasons: ["geography_changed"],
    },
  },
];

for (const theme of ["light", "dark"] as const) {
  test(`Recheck reviews open exact records and use Home marks at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.clock.setFixedTime(new Date("2026-11-25T16:00:00Z"));
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route(`${origin}/?mode=live`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
      });
    });
    const sectionAction = (section: string) => (section === "snoozed" ? null : "Open");
    let cards = reviews.map(({ id, title, path, reviewPath, reason, review }) => ({
      item_id: `${review.kind}:${id}`,
      card_id: `${review.kind}:${id}`,
      source_type: "notification",
      source_id: id,
      source_state: "needs_attention",
      source_version: "1",
      title,
      why: `Last checked November 19, 2026 · ${reason}`,
      primary_action: sectionAction("inbox"),
      base_version: "1:0:inbox",
      activity_at: "2026-11-19T15:00:00.000Z",
      disposition: "inbox",
      section: "inbox",
      due_on: dueOn,
      completed_at: null,
      hold_until: null,
      snoozed_until: null,
      unseen: false,
      context_label: null,
      open_url: path,
      review_path: reviewPath,
      knowledge_review: { ...review, last_checked_on: checkedOn, due_on: dueOn },
      deal_id: null,
      kind_label: "Update",
      action_id: null,
      action_version: null,
      merged_source_ids: [],
      waiting_version: 0,
      waiting_on: null,
    }));
    const recheckCard = cards[0];
    assert.ok(recheckCard);
    const townReads: string[] = [];
    await page.route(`**/api/engine/home/cards/town_confirmation:${exampleTownId}`, (route) => {
      townReads.push(new URL(route.request().url()).pathname);
      return route.fulfill({ json: cards.find((card) => card.item_id === `town_confirmation:${exampleTownId}`) });
    });
    const group = (items: typeof cards) => ({ count: items.length, items });
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-inbox.v6",
          home_mark_drop: true,
          reminders: group([]),
          inbox: group(cards.filter((card) => card.section === "inbox")),
          waiting: group(cards.filter((card) => card.section === "snoozed")),
        },
      }),
    );
    await page.route("**/api/engine/home/today", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          today: "2026-11-25",
          viewer: "joe",
          meetings: { state: "empty", items: [] },
        },
      }),
    );
    const writes: unknown[] = [];
    await page.route("**/mcp", (route) => {
      const { id, params } = route.request().postDataJSON();
      let payload: unknown = { items: [] };
      if (params.name === "save-engine-home-mark") {
        const { item_id, action, until, base_version, reason } = params.arguments;
        writes.push({ item_id, action, base_version, ...(until && { until }), ...(reason && { reason }) });
        const card = cards.find((entry) => entry.item_id === item_id);
        if (card && card.base_version === base_version) {
          const section = action === "snooze" ? "snoozed" : "inbox";
          const version = action === "snooze" ? "1:1:snoozed" : "1:2:inbox";
          payload = {
            ok: true,
            item_id,
            base_version: version,
            previous: {
              disposition: card.section === "snoozed" ? "snoozed" : null,
              snoozed_until: card.snoozed_until,
            },
          };
          cards =
            action === "drop"
              ? cards.filter((entry) => entry !== card)
              : cards.map((entry) =>
                  entry === card
                    ? {
                        ...card,
                        section,
                        disposition: section,
                        base_version: version,
                        snoozed_until: until ?? null,
                        primary_action: sectionAction(section),
                      }
                    : entry,
                );
        }
      }
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    await page.goto(`${origin}/?mode=live`);
    // Rechecks are not email, so they sit in Your Moves; a row opens its sheet and a snoozed row leaves Home.
    const moves = page.getByRole("region", { name: "Your Moves", exact: true });
    const moveRow = (title: string) => moves.getByRole("button", { name: title });
    // On a phone the open sheet covers the list, so another row is reached by closing it first.
    const shownSheet = page.getByRole("region", { name: "Selected move", exact: true }).getByRole("dialog");
    const closeSheet = async () => {
      if (await shownSheet.isVisible()) await shownSheet.getByRole("button", { name: "Close", exact: true }).click();
    };
    const openSheet = async (title: string) => {
      const sheet = page.getByRole("dialog", { name: title, exact: true });
      if (!(await sheet.isVisible())) {
        await closeSheet();
        await moveRow(title).click();
      }
      await sheet.waitFor();
      return sheet;
    };
    for (const { id, title, path, heading, reason, review } of reviews) {
      const row = moveRow(title);
      await row.waitFor();
      assert.equal(await row.count(), 1);
      let sheet = await openSheet(title);
      await sheet.getByText(`Last checked November 19, 2026 · ${reason}`, { exact: true }).waitFor();
      await sheet.getByText(/^Nov 24(?: · |$)/).waitFor();
      assert.equal(await sheet.getByRole("button", { name: /done/i }).count(), 0);
      assert.ok(await page.locator("body").evaluate((body) => body.scrollWidth <= innerWidth));
      await sheet.getByRole("link", { name: "Open record", exact: true }).click();
      await page.waitForURL(`${origin}${path}`);
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      if (review.kind === "knowledge_revision") {
        assert.equal(await page.getByRole("region", { name: "Sources", exact: true }).count(), 0);
        await page.getByText("Version 1 · Current", { exact: true }).waitFor();
      } else {
        await page.goto(`${origin}${path}&mode=live`);
        await page.getByRole("heading", { name: heading, exact: true }).waitFor();
        await page.getByText("Example town", { exact: true }).waitFor();
        await expect(page.getByText(/agent-central:/)).toHaveCount(0);
        assert.deepEqual(townReads, [`/api/engine/home/cards/town_confirmation:${id}`]);
      }
      await page.goto(`${origin}/?mode=live`);
      sheet = await openSheet(title);
      await sheet.getByRole("button", { name: "Snooze", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Snooze cards" })
        .getByRole("button", { name: /Tomorrow/ })
        .click();
      await page.getByText(`Snoozed until Thu, Nov 26: ${title}.`).waitFor();
      await closeSheet();
      await row.waitFor({ state: "detached" });
      const item_id = `${review.kind}:${id}`;
      assert.deepEqual(writes.at(-1), {
        item_id,
        action: "snooze",
        base_version: "1:0:inbox",
        until: "2026-11-26T14:00:00.000Z",
      });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await row.waitFor();
      assert.deepEqual(writes.at(-1), { item_id, action: "unsnooze", base_version: "1:1:snoozed" });
      await page.getByText("Undone.", { exact: true }).waitFor({ state: "hidden", timeout: 8000 });
      sheet = await openSheet(title);
      await sheet.getByRole("button", { name: "Other…", exact: true }).click();
      await sheet.getByLabel("Reason for dropping").fill("Checked against the sample source");
      await sheet.getByRole("button", { name: "Drop card", exact: true }).click();
      await row.waitFor({ state: "detached" });
      assert.deepEqual(writes.at(-1), {
        item_id,
        action: "drop",
        base_version: "1:2:inbox",
        reason: "Checked against the sample source",
      });
    }

    if (theme === "light") {
      const card = {
        ...recheckCard,
        item_id: `knowledge_revision:${observationId}`,
        card_id: `knowledge_revision:${observationId}`,
        source_id: observationId,
        title: `Recheck ${observationTitle}`,
        open_url: observationPath,
        review_path: observationReviewPath,
        knowledge_review: {
          kind: "knowledge_revision",
          item_id: observationId,
          version: 1,
          last_checked_on: checkedOn,
          due_on: dueOn,
          stale_reasons: ["check_due"],
        },
      };
      cards = [card];
      const revision = {
        item_id: observationId,
        version: 1,
        kind: "market_observation",
        title: observationTitle,
        status: "approved",
        current: true,
        private: false,
        measure: "vacant_area",
        amount: "2000",
        denominator: "10000",
        denominator_unit: "square_feet",
        unit: "square_feet",
        effective_on: checkedOn,
        last_checked_on: checkedOn,
        due_on: dueOn,
        stale_reasons: ["check_due"],
        topics: [{ topic: "market" }],
        scopes: [{ id: clientId(905), market_id: clientId(906) }],
        sources: [{ id: clientId(907), locator: "Example September survey", observed_on: checkedOn }],
        steps: [],
      };
      let versionTwo: typeof revision | null = null;
      let versionThree: typeof revision | null = null;
      await page.route(`**${observationReviewPath}`, (route) =>
        route.fulfill({
          json: {
            revision: { ...revision, current: versionTwo?.status !== "approved", latest_version: versionTwo ? 2 : 1 },
          },
        }),
      );
      await page.route(`**/api/engine/knowledge/${observationId}/revisions`, (route) => {
        const body = route.request().postDataJSON();
        assert.equal(body.version, versionTwo ? 2 : 1);
        if (versionTwo?.status === "proposed")
          return route.fulfill({ status: 409, json: { error: "version_conflict" } });
        if (versionTwo?.status === "approved") {
          assert.equal(body.revision.amount, 1500);
          versionThree = { ...versionTwo, version: 3, current: false, status: "draft" };
          return route.fulfill({ status: 201, json: { item_id: observationId, version: 3 } });
        }
        assert.equal(body.revision.amount, 1500);
        assert.equal("steps" in body, false);
        assert.deepEqual(body.sources, [{ locator: "Example November survey", observed_on: "2026-11-24" }]);
        versionTwo = {
          ...revision,
          version: 2,
          status: "draft",
          current: false,
          amount: "1500",
          due_on: "",
          stale_reasons: [],
          sources: [{ id: clientId(908), ...body.sources[0] }],
        };
        return route.fulfill({ status: 201, json: { item_id: observationId, version: 2 } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) => {
        assert.ok(versionTwo);
        return route.fulfill({ json: { revision: { ...versionTwo, latest_version: 2 } } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/3`, (route) => {
        assert.ok(versionThree);
        return route.fulfill({ json: { revision: { ...versionThree, latest_version: 3 } } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/2/decision`, (route) => {
        assert.ok(versionTwo);
        const { decision } = route.request().postDataJSON();
        if (versionTwo.status === "draft" && decision === "submit") versionTwo.status = "proposed";
        else if (versionTwo.status === "proposed" && decision === "approve") {
          versionTwo.status = "approved";
          versionTwo.current = true;
          cards = [];
        } else assert.fail(`Unexpected decision ${decision}`);
        return route.fulfill({ json: { item_id: observationId, version: 2, status: versionTwo.status } });
      });
      const liveObservation = `${observationPath}&mode=live`;
      await page.route(`${origin}${observationPath}`, (route) =>
        route.fulfill({ status: 307, headers: { location: liveObservation } }),
      );
      await page.goto(`${origin}/?mode=live`);
      const recheck = moveRow(card.title);
      await recheck.waitFor();
      await (await openSheet(card.title)).getByRole("link", { name: "Open record", exact: true }).click();
      await page.waitForURL(`${origin}${liveObservation}`);
      await page.getByRole("heading", { name: observationTitle }).waitFor();
      await page.getByRole("button", { name: "Start revision" }).click();
      await page.getByLabel("Amount", { exact: true }).fill("1500");
      await page.getByRole("group", { name: "Edit draft" }).getByText("Sources", { exact: true }).click();
      await page.getByLabel("Source name or link").fill("Example November survey");
      await page.getByLabel("Observed on").fill("2026-11-24");
      await page.getByRole("button", { name: "Save draft" }).click();
      await page.getByText("Version 2 · Draft").waitFor();
      await page.getByRole("button", { name: "Submit for approval" }).click();
      await page.getByText("Version 2 · Proposed").waitFor();
      await page.goto(`${origin}${liveObservation}`);
      await page.getByRole("button", { name: "Start revision" }).click();
      const editor = page.getByRole("group", { name: "Edit draft" });
      assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
      await editor.getByRole("button", { name: "Save draft" }).click();
      await page.getByRole("status").getByRole("link", { name: "Reopen on the latest revision" }).waitFor();
      assert.equal(await editor.isVisible(), true);

      await page.goto(`${origin}/knowledge?item=${observationId}&version=2&mode=live`);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.locator(".knowledge-detail").getByText("Version 2 · Current", { exact: true }).waitFor();
      assert.equal(await page.locator(".knowledge-rows").getByText("Version 2 · Current").count(), 0);
      const cleared = page.waitForResponse((response) => response.url().includes("contract=home-inbox.v6"));
      await page.goto(`${origin}/?mode=live`);
      assert.deepEqual((await (await cleared).json()).inbox.items, []);
      assert.equal(await recheck.count(), 0);
      await page.goto(`${origin}${liveObservation}`);
      await page.getByText("Version 1 · Approved").waitFor();
      await page.getByRole("button", { name: "Start revision" }).click();
      await editor.getByRole("button", { name: "Save draft" }).click();
      await page.getByText("Version 3 · Draft").waitFor();
    }
  });

  test(`Plan shows to-do history in audit order at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.clock.setFixedTime(new Date("2026-11-25T02:30:00Z"));
    await page.goto(`${origin}/deals?deal=${clientId(101)}`);
    await page.getByRole("tab", { name: "Plan" }).click();
    const plan = page.getByRole("tabpanel", { name: "Plan" });
    await plan.getByRole("button", { name: "Example space estimate", exact: true }).click();
    await plan.getByRole("button", { name: "Guidance and actions" }).click();
    const dialog = page.getByRole("dialog", { name: "Example space estimate" });
    const history = dialog.getByRole("region", { name: "To-do history" });
    await history.getByText("Dell completed this to-do · November 19, 2026 at 9:30 PM", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Mark complete" }).click();
    await history.getByText(/Joe completed this to-do/).waitFor();
    await dialog.getByRole("button", { name: "Reopen to-do" }).click();
    await history.getByText(/Joe reopened this to-do/).waitFor();
    await dialog.getByRole("button", { name: "Skip to-do" }).click();
    await dialog.getByLabel("Reason for skipping").fill("The sample estimate is already documented");
    await dialog.getByRole("button", { name: "Save skip" }).click();
    await history.getByText(/Joe skipped this to-do/).waitFor();
    assert.deepEqual(await history.getByRole("listitem").allTextContents(), [
      "Joe skipped this to-do · November 24, 2026 at 8:30 PM · The sample estimate is already documented",
      "Joe reopened this to-do · November 24, 2026 at 8:30 PM",
      "Joe completed this to-do · November 24, 2026 at 8:30 PM",
      "Dell reopened this to-do · November 20, 2026 at 9:30 PM",
      "Dell completed this to-do · November 19, 2026 at 9:30 PM",
    ]);
    await dialog.getByRole("button", { name: "Reopen to-do" }).click();
    await dialog.getByText("To-do reopened.", { exact: true }).waitFor();
    assert.equal(await dialog.getByText(/Skip reason/).count(), 0);
    assert.equal(await plan.getByRole("list", { name: "Plan items" }).getByText("Skipped", { exact: true }).count(), 0);
    assert.equal(
      await history.getByRole("listitem").first().textContent(),
      "Joe reopened this to-do · November 24, 2026 at 8:30 PM",
    );
    assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  });
}

const latestObservation = {
  item_id: observationId,
  version: 2,
  latest_version: 2,
  kind: "market_observation",
  title: observationTitle,
  status: "approved",
  current: false,
  private: false,
  measure: "vacant_area",
  amount: "1500",
  unit: "square_feet",
  effective_on: "2027-01-01",
  last_checked_on: checkedOn,
  stale_reasons: [],
  topics: [],
  scopes: [],
  sources: [{ id: clientId(908), locator: "Example November survey", observed_on: checkedOn }],
  steps: [],
};

test("articles show only web links, deals and filed documents as sources", async (t) => {
  const { page, origin } = await openApp(t);
  const revision = {
    ...latestObservation,
    sources: [
      { id: clientId(910), locator: "agent-central:training/example.json" },
      { id: clientId(911), locator: "post:example/v2", deal_id: clientId(912) },
      { id: clientId(913), locator: "https://example.test/survey" },
      { id: clientId(914), locator: "javascript:example()" },
    ],
  };
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions: [revision] } }));
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) => route.fulfill({ json: { revision } }));
  await page.goto(`${origin}/knowledge?mode=live&item=${observationId}&version=2`);
  const sources = page.getByRole("region", { name: "Sources", exact: true });
  await sources.waitFor();
  assert.deepEqual(await sources.getByRole("listitem").allInnerTexts(), [
    "Open source deal",
    "https://example.test/survey",
  ]);
  assert.equal(
    await sources.getByRole("link", { name: "Open source deal" }).getAttribute("href"),
    `/deals?deal=${clientId(912)}`,
  );
});

test("Ask Doc keeps a signed-in partner on the exact Knowledge revision", async (t) => {
  const { page, origin } = await openApp(t, "dark");
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) =>
    route.fulfill({ json: { revisions: [latestObservation] } }),
  );
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) =>
    route.fulfill({ json: { revision: latestObservation } }),
  );
  await docCompanionReads(page);
  await page.goto(`${origin}/knowledge?mode=live&item=${observationId}&version=2`);
  const pane = page.locator(".knowledge-detail");
  const heading = pane.getByRole("heading", { name: observationTitle });
  await heading.waitFor();
  const address = page.url();
  const companion = page.locator("#docCompanion");
  await page.keyboard.press("Alt+j");
  await companion.getByRole("button", { name: "Check this revision" }).waitFor();
  await page.keyboard.press("Escape");
  await pane.getByRole("textbox", { name: "Ask Doc" }).fill("Has this changed?");
  await pane.getByRole("button", { name: "Ask", exact: true }).click();
  const draft = companion.locator("#docQuestion");
  await expect(draft).toHaveValue(`About "${observationTitle} · Version 2": Has this changed?`);
  assert.equal(page.url(), address);
  await page.keyboard.press("Escape");
  await expect(companion).toBeHidden();
  await heading.waitFor();
  assert.equal(await pane.getByRole("textbox", { name: "Ask Doc" }).inputValue(), "Has this changed?");
});

test("an older review starts a draft from the latest future-effective approval", async (t) => {
  const { page, origin } = await openApp(t);
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const revision = latestObservation;
  const listRequests: string[] = [];
  let latestVisible = false;
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => {
    listRequests.push(route.request().url());
    return route.fulfill({ status: 503 });
  });
  await page.route(`**${observationReviewPath}`, (route) =>
    route.fulfill({
      json: {
        revision: {
          ...revision,
          version: 1,
          current: true,
          amount: "2000",
          effective_on: checkedOn,
        },
      },
    }),
  );
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) =>
    route.fulfill(latestVisible ? { json: { revision } } : { status: 404, json: { error: "not_found" } }),
  );
  await page.route(`**/api/engine/knowledge/${observationId}/revisions`, (route) => {
    assert.equal(route.request().postDataJSON().version, 2);
    return route.fulfill({ status: 201, json: { item_id: observationId, version: 3 } });
  });
  await page.route(`**/api/engine/knowledge/${observationId}/3`, (route) =>
    route.fulfill({
      json: { revision: { ...revision, version: 3, latest_version: 3, status: "draft", effective_on: null } },
    }),
  );

  const exact = `${origin}${observationPath}&mode=live`;
  await page.goto(exact);
  await page.getByText("Version 1 · Current").waitFor();
  const editor = page.getByRole("group", { name: "Edit draft" });
  await page.getByRole("button", { name: "Start revision" }).click();
  await page.getByText("The latest revision is unavailable.").waitFor();
  assert.equal(await editor.count(), 0);
  await page.getByText("Version 1 · Current").waitFor();

  latestVisible = true;
  await page.getByRole("button", { name: "Start revision" }).click();
  assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Version 1 · Current").waitFor();
  await page.goto(`${exact}&edit=1`);
  assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
  await editor.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("Version 3 · Draft").waitFor();
  assert.deepEqual(listRequests, []);
});

test("a failed latest revision read keeps the exact revision visible", async (t) => {
  const { page, origin } = await openApp(t);
  let historicalReads = 0;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${observationReviewPath}`, (route) => {
    historicalReads++;
    return route.fulfill({
      json: { revision: { ...latestObservation, version: 1, current: true, amount: "2000" } },
    });
  });
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) => route.fulfill({ status: 503 }));

  await page.goto(`${origin}${observationPath}&mode=live`);
  const historical = page.getByText("Version 1 · Current");
  await historical.waitFor();
  await page.getByRole("button", { name: "Start revision" }).click();
  await page.getByText("The latest revision is unavailable.").waitFor();
  assert.equal(await historical.isVisible(), true);
  assert.equal(await page.getByRole("group", { name: "Edit draft" }).count(), 0);
  assert.equal(historicalReads, 1);
});

test("a save conflict lets the partner reopen the editor on the newest revision", async (t) => {
  const { page, origin } = await openApp(t);
  let latestVersion = 2;
  const api = `/api/engine/knowledge/${observationId}`;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${observationReviewPath}`, (route) =>
    route.fulfill({ json: { revision: { ...latestObservation, version: 1, latest_version: latestVersion } } }),
  );
  await page.route(`**${api}/2`, (route) => route.fulfill({ json: { revision: latestObservation } }));
  await page.route(`**${api}/3`, (route) =>
    route.fulfill({ json: { revision: { ...latestObservation, version: 3, latest_version: 3, amount: "1200" } } }),
  );
  await page.route(`**${api}/revisions`, (route) => {
    assert.equal(route.request().postDataJSON().version, 2);
    assert.equal(latestVersion, 3);
    return route.fulfill({ status: 409, json: { error: "version_conflict" } });
  });

  await page.goto(`${origin}${observationPath}&mode=live`);
  await page.getByRole("button", { name: "Start revision" }).click();
  const editor = page.getByRole("group", { name: "Edit draft" });
  const amount = editor.getByLabel("Amount", { exact: true });
  assert.equal(await amount.inputValue(), "1500");
  latestVersion = 3;
  await editor.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("status").getByRole("link", { name: "Reopen on the latest revision" }).click();
  assert.equal(await amount.inputValue(), "1200");
  await page.getByText("Version 3 · Approved").waitFor();
});

test("client deals share approved additions and client values, with one deal exception", async (t) => {
  const { page, origin } = await openApp(t);
  await page.route(/\/api\/v1\/business\/clients(?:[/?]|$)/, (route) => {
    const body = directoryFixture(route.request().url());
    if (body.record) Object.assign(body.record, { practice_type: "dental", practice_stage: "starting" });
    return route.fulfill({ json: body });
  });
  const dialog = page.getByRole("dialog", { name: /Client workflow|Example space estimate/ });
  const first = "Example first office";
  const second = "Example second office";
  const other = "Example third office";
  const common = "Example fourth office";
  async function clientWorkflow(sequence: number, deal: string) {
    await page.goto(clientCard(origin, sequence));
    await page
      .locator("article.client-deal")
      .filter({ hasText: deal })
      .getByRole("button", { name: "Client workflow" })
      .click();
  }
  async function value(scope: "client" | "deal", replacement: string, reason: string) {
    await page.getByRole("button", { name: `Use a ${scope} value` }).click();
    await page.getByLabel("Replacement value").fill(replacement);
    await page.getByLabel("Reason", { exact: true }).fill(reason);
    await page.getByRole("button", { name: "Save value" }).click();
    await page.getByText(scope === "client" ? "Client value saved." : "Deal value saved.", { exact: true }).waitFor();
  }
  async function addition(sequence: number, deal: string) {
    await clientWorkflow(sequence, deal);
    await page.getByRole("button", { name: "Add a to-do for this client" }).click();
    await page.getByLabel("To-do name").fill("Example readiness");
    await page.getByLabel("Phase", { exact: true }).selectOption("research");
    await page.getByLabel("Reason", { exact: true }).fill("Confirm readiness for this client");
    await page.getByRole("button", { name: "Save to-do draft" }).click();
    await page.getByRole("link", { name: "Open draft in Knowledge" }).click();
    await page
      .getByRole("region", { name: "Workflow to-dos" })
      .getByText("Example readiness", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByText("Published.", { exact: true }).waitFor();
  }
  async function openDeal(sequence: number, name: string) {
    await page.goto(clientCard(origin, sequence));
    await page.getByRole("link", { name, exact: true }).click();
    await page.getByRole("tab", { name: "Overview" }).waitFor();
    // The Command Center keeps the deal path in Edit details.
    await page.getByRole("button", { name: "Edit details" }).click();
  }
  const dealPath = page.getByRole("region", { name: "Deal path" });
  async function guidance() {
    await dealPath.getByRole("button", { name: "Example space estimate", exact: true }).click();
    await page.getByText("Last checked Nov 19, 2026", { exact: true }).waitFor();
  }

  await clientWorkflow(1, first);
  await dialog.getByLabel("To-do").selectOption({ label: "Example space estimate" });
  await value("client", "105", "Example client reason");
  await addition(1, first);
  await addition(2, other);

  await openDeal(1, first);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
    "Example readiness",
  ]);
  await guidance();
  await page
    .getByText("Client value · 105 square feet per operatory · Example client reason", { exact: true })
    .waitFor();
  await value("deal", "110", "Example deal reason");
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await dealPath.getByRole("button", { name: "Example readiness", exact: true }).click();
  await page.getByRole("button", { name: "Skip to-do" }).click();
  await page.getByLabel("Reason for skipping").fill("Already reviewed outside this deal");
  await page.getByRole("button", { name: "Save skip" }).click();
  await page.getByText("Skip reason · Already reviewed outside this deal", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await page.getByRole("dialog", { name: "Deal details" }).getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("tab", { name: "Plan" }).click();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  const rows = plan.getByRole("list", { name: "Plan items" });
  assert.deepEqual(await rows.getByRole("button").allTextContents(), ["Example space estimate", "Example readiness"]);
  await rows.getByText("Skipped", { exact: true }).waitFor();
  await rows.getByRole("button", { name: "Example readiness", exact: true }).click();
  await plan.getByRole("button", { name: "Guidance and actions" }).click();
  await page.getByText("Skip reason · Already reviewed outside this deal", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Reopen to-do" }).click();
  await page.getByText("To-do reopened.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Mark complete" }).click();
  await page.getByText("Partner checked", { exact: true }).waitFor();
  const todoCard = page.locator("dialog.workflow-card");
  await todoCard.getByRole("button", { name: "Add result" }).click();
  await todoCard.getByLabel("Summary").fill("Example readiness confirmed");
  await todoCard.getByRole("button", { name: "Save result" }).click();
  await todoCard.getByText("Example readiness confirmed", { exact: true }).waitFor();
  await todoCard.getByRole("button", { name: "Reopen to-do" }).click();
  await todoCard.getByText("To-do reopened.", { exact: true }).waitFor();
  await todoCard.getByRole("button", { name: "Mark complete" }).waitFor();
  await todoCard.getByText("Example readiness confirmed", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await rows.getByRole("button", { name: "Example space estimate", exact: true }).click();
  await plan.getByRole("button", { name: "Guidance and actions" }).click();
  await page.getByText("Deal value · 110 square feet per operatory · Example deal reason", { exact: true }).waitFor();

  await openDeal(1, second);
  await guidance();
  await page
    .getByText("Client value · 105 square feet per operatory · Example client reason", { exact: true })
    .waitFor();
  await openDeal(2, other);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
    "Example readiness",
  ]);
  await openDeal(3, common);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
  ]);
});

test("an unconfigured deal keeps all eleven fallback to-dos with the existing disclosures", async (t) => {
  const { page, origin } = await openApp(t);
  await page.goto(`${origin}/deals?deal=${clientId(105)}`);
  await page.getByRole("button", { name: "Edit details" }).click();
  const path = page.getByRole("region", { name: "Deal path" });
  await path.locator('[data-phase="research"]').getByText("Signed representation agreement").waitFor();
  assert.equal(await path.locator("[data-todo] > details > summary").count(), 11);
  assert.equal(await path.locator("button[data-workflow-todo]").count(), 0);
});

test("a lender edit omits empty steps and preserves version and hidden-row conflicts", async (t) => {
  const { page, origin } = await openApp(t);
  const item = clientId(911);
  const api = `/api/engine/knowledge/${item}`;
  let status = "proposed";
  let hidden = true;
  const saves: { body: unknown; csrf: string | undefined }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${api}/1`, (route) =>
    route.fulfill({
      json: {
        revision: {
          item_id: item,
          version: 1,
          latest_version: 1,
          title: "Example equipment amount",
          kind: "lender_term",
          status,
          current: status === "approved",
          private: false,
          measure: "loan_amount",
          unit: "usd",
          amount: "100000",
          changed_by: "dell",
          changed_at: "2026-11-19T15:00:00Z",
          approved_by: status === "approved" ? "joe" : null,
          approved_at: status === "approved" ? "2026-11-20T15:00:00Z" : null,
          vendor_party_id: clientId(1),
          loan_program: "Example Equipment Loan",
          steps: [],
          scopes: [],
          topics: [],
          sources: [
            {
              id: clientId(912),
              locator: "Example evidence",
              observed_on: "2026-11-19",
              document_id: null,
              activity_id: null,
              deal_id: null,
            },
          ],
        },
      },
    }),
  );
  await page.route(`**${api}/1/decision`, (route) => {
    saves.push({ body: route.request().postDataJSON(), csrf: route.request().headers()["x-carr-csrf"] });
    return route.fulfill({ status: 409, json: { error: "version_conflict" } });
  });
  await page.route(`**${api}/revisions`, (route) => {
    const body = route.request().postDataJSON();
    saves.push({ body, csrf: route.request().headers()["x-carr-csrf"] });
    if (hidden) return route.fulfill({ status: 409, json: { error: "hidden_rows" } });
    if ("steps" in body)
      return route.fulfill({ status: 400, json: { error: "invalid_field_value", fields: ["steps"] } });
    return route.fulfill({ status: 201, json: { item_id: item, version: 2 } });
  });
  await page.route(`**${api}/2`, (route) =>
    route.fulfill({
      json: {
        revision: {
          item_id: item,
          version: 2,
          latest_version: 2,
          title: "Example equipment amount",
          kind: "lender_term",
          status: "draft",
          current: false,
          private: false,
          amount: "125000",
          unit: "usd",
          sources: [],
          topics: [],
          scopes: [],
          steps: [],
        },
      },
    }),
  );
  const exact = `${origin}/knowledge?mode=live&item=${item}&version=1`;
  await page.goto(exact);
  await page.getByText(/Changed by Dell/).waitFor();
  await page.getByLabel("Effective on").fill("2026-11-20");
  await page.getByLabel("Last checked on").fill("2026-11-19");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("This revision changed. Reopen it before trying again.", { exact: true }).waitFor();
  const first = saves[0];
  assert.ok(first?.body && typeof first.body === "object" && "idempotency_key" in first.body);
  assert.match(String(first.body.idempotency_key), /^[a-f0-9-]{36}$/);
  assert.deepEqual(first, {
    body: {
      decision: "approve",
      effective_on: "2026-11-20",
      last_checked_on: "2026-11-19",
      idempotency_key: first.body.idempotency_key,
    },
    csrf: "synthetic",
  });

  status = "approved";
  await page.goto(exact);
  await page.getByText(/Approved by Joe/).waitFor();
  await page.getByRole("button", { name: "Propose term edit" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("125000");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("This item has private rows. Ask the other partner to review it.", { exact: true }).waitFor();
  hidden = false;
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("Version 2 · Draft", { exact: true }).waitFor();
  await page.getByText("Draft saved.", { exact: true }).waitFor();
  const second = saves[2];
  assert.ok(second?.body && typeof second.body === "object" && "idempotency_key" in second.body);
  assert.deepEqual(second, {
    body: {
      version: 1,
      idempotency_key: second.body.idempotency_key,
      revision: {
        title: "Example equipment amount",
        measure: "loan_amount",
        unit: "usd",
        amount: 125000,
        vendor_party_id: clientId(1),
        loan_program: "Example Equipment Loan",
      },
      scopes: [],
      topics: [],
      sources: [{ locator: "Example evidence", observed_on: "2026-11-19" }],
    },
    csrf: "synthetic",
  });
});

test("an exact workflow proposal shows the playbook changes before approval", async (t) => {
  const { page, origin } = await openApp(t);
  const id = clientId(923);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**/api/engine/knowledge/${id}/2`, (route) =>
    route.fulfill({
      json: {
        revision: {
          item_id: id,
          version: 2,
          latest_version: 2,
          title: "Example revised workflow",
          kind: "workflow",
          status: "proposed",
          current: false,
          private: false,
          sources: [],
          scopes: [],
          topics: [],
          notes: "## Revision heading\n\n**Revision bold**\n\n- Revision bullet",
          steps: [
            {
              todo_key: "example_walk",
              label: "Example site walk",
              phase: "research",
              position: 1,
              common: true,
              owner_role: "client",
              track: "alongside",
              notes: "Step introduction\n\n## Step heading\n\n### Step subheading\n\n**Step bold**\n\n- Step bullet",
              subtasks: ["Bring a floor plan"],
              coaching: ["Record entry points"],
              resources: [
                {
                  title: "Example visit guide",
                  guidance: "Use the blank checklist",
                  href: "https://example.test/guide",
                },
              ],
            },
          ],
          playbook_gates: [
            {
              key: "example_visit",
              target_phase: "site_selection",
              label: "Example review before selection",
              all_of: [{ label: "Findings recorded", todo_keys: ["example_walk"] }],
              any_of: [],
            },
          ],
        },
      },
    }),
  );
  await page.goto(`${origin}/knowledge?mode=live&item=${id}&version=2`);
  await page.getByText("Version 2 · Proposed", { exact: true }).waitFor();
  const detail = page.locator(".knowledge-detail-body");
  await detail.locator("h4", { hasText: "Revision heading" }).waitFor();
  assert.equal(await detail.locator("strong", { hasText: "Revision bold" }).count(), 1);
  assert.equal(await detail.locator("li", { hasText: "Revision bullet" }).count(), 1);
  const steps = page.getByRole("region", { name: "Workflow to-dos" });
  await steps.locator("h5", { hasText: "Step heading" }).waitFor();
  for (const [tag, title] of [
    ["h5", "Step heading"],
    ["h6", "Step subheading"],
  ] as const) {
    const style = await steps.locator(`.knowledge-notes ${tag}`, { hasText: title }).evaluate((node) => {
      const { fontSize, marginTop, marginBottom } = getComputedStyle(node);
      return { fontSize, marginTop, marginBottom };
    });
    assert.ok(["12px", "13px"].includes(style.fontSize), `${tag} font size is ${style.fontSize}`);
    assert.equal(style.marginTop, "10px", `${tag} top margin`);
    assert.equal(style.marginBottom, "4px", `${tag} bottom margin`);
  }
  assert.equal(await steps.locator("strong", { hasText: "Step bold" }).count(), 1);
  assert.equal(await steps.locator(".knowledge-notes li", { hasText: "Step bullet" }).count(), 1);
  assert.doesNotMatch((await detail.textContent()) ?? "", /##|\*\*/);
  assert.ok(await detail.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await steps.getByText(/Client.*Alongside/i).waitFor();
  await steps.getByText("Bring a floor plan", { exact: true }).waitFor();
  await steps.getByText("Record entry points", { exact: true }).waitFor();
  await steps.getByText("Example visit guide", { exact: true }).click();
  await steps.getByText("Use the blank checklist", { exact: true }).waitFor();
  assert.equal(
    await steps.getByRole("link", { name: "Open resource" }).getAttribute("href"),
    "https://example.test/guide",
  );
  const gates = page.getByRole("region", { name: "Workflow advisories" });
  await gates.getByText(/Example review before selection.*Before Site Selection/).waitFor();
  await gates.getByText("Findings recorded · Example site walk", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Publish", exact: true }).waitFor();
});

test("lesson drafts and workflow proposals offer only their valid decisions", async (t) => {
  const { page, origin } = await openApp(t);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  for (const [kind, status, valid, invalid] of [
    ["lesson", "draft", ["Keep as reference"], "Submit for approval"],
    ["workflow", "proposed", ["Publish", "Decline"], "Retire"],
  ] as const) {
    const id = kind === "lesson" ? clientId(921) : clientId(922);
    await page.route(`**/api/engine/knowledge/${id}/1`, (route) =>
      route.fulfill({
        json: {
          revision: {
            item_id: id,
            version: 1,
            title: `Example ${kind}`,
            kind,
            status,
            current: false,
            private: false,
            sources: [],
            scopes: [],
            topics: [],
            steps: [],
          },
        },
      }),
    );
    await page.goto(`${origin}/knowledge?mode=live&item=${id}&version=1`);
    for (const name of valid) await page.getByRole("button", { name, exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: invalid, exact: true }).count(), 0, kind);
  }
});

const shelfRevision = (sequence: number, title: string, kind: string, shelf?: { group: string; part: string }) => ({
  item_id: clientId(sequence),
  version: 1,
  title,
  kind,
  status: "approved",
  current: true,
  private: false,
  stale_reasons: [],
  topics: [{ topic: "deal_workflow" }],
  sources: [],
  scopes: [],
  ...(shelf && { category_group: shelf.group, subcategory: shelf.part }),
});
test("Needs review labels today's deadline and retains the year on older dates", async (t) => {
  const { page, origin } = await openApp(t);
  await page.clock.setFixedTime(new Date("2026-12-10T18:00:00Z"));
  const revisions = [
    {
      ...shelfRevision(960, "Example overdue review", "lender_term"),
      due_on: "2025-12-10",
      last_checked_on: "2026-11-02",
      stale_reasons: ["check_due", "deal_scope_changed"],
    },
    {
      ...shelfRevision(961, "Example review today", "lender_term"),
      due_on: "2026-12-10",
      stale_reasons: ["expired"],
    },
    {
      ...shelfRevision(962, "Example review without a date", "lender_term"),
      stale_reasons: ["geography_changed", "new_source"],
    },
    {
      ...shelfRevision(963, "Example review with a future check", "lender_term"),
      due_on: "2026-12-18",
      stale_reasons: ["deal_scope_changed"],
    },
  ];
  const town = {
    property_id: clientId(964),
    market_id: clientId(965),
    city: "Example town",
    source_locator: "https://example.test/map",
    due_on: "2026-12-09",
    stale_reasons: ["check_due", "geography_changed"],
  };
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\/stale)?(?:\?|$)/, (route) =>
    route.fulfill({
      json: { revisions: [revisions[1], revisions[0], ...revisions.slice(2)], town_confirmations: [town] },
    }),
  );
  await page.goto(`${origin}/knowledge?mode=live`);
  const due = page.getByRole("region", { name: "Needs review 5" });
  await due.getByRole("button", { name: /^Example review today/ }).waitFor();
  for (const view of [due, page.getByRole("region", { name: "Articles", exact: true })]) {
    if (view !== due) {
      await page.getByRole("button", { name: "Needs review", exact: true }).click();
      await page.locator(".knowledge-towns").waitFor();
    }
    const entries = view.locator(".knowledge-list > li");
    assert.deepEqual(await entries.locator(".v2-row-title").allTextContents(), [
      ...revisions.map((revision) => revision.title),
      town.city,
    ]);
    const townLocator = view.locator(".knowledge-town .knowledge-row-version");
    assert.equal(await townLocator.textContent(), town.source_locator);
    assert.ok((await townLocator.boundingBox())?.width, "town source locator stays visible on wide desktop");
    const tags = view.locator(".knowledge-list .v2-tag");
    assert.deepEqual(await tags.allTextContents(), [
      "Overdue · Dec 10, 2025",
      "Due today",
      "Dec 18",
      "Overdue · Dec 9",
    ]);
    assert.deepEqual(
      await tags.evaluateAll((nodes) =>
        nodes.map((node) => {
          const glyph = node.querySelector(".v2-status-glyph");
          return {
            status: node.getAttribute("data-status"),
            shape: glyph && getComputedStyle(glyph).clipPath.replace(/\b0px\b/g, "0%"),
          };
        }),
      ),
      [
        { status: "danger", shape: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)" },
        { status: "warn", shape: "polygon(50% 0%, 100% 100%, 0% 100%)" },
        { status: "warn", shape: "polygon(50% 0%, 100% 100%, 0% 100%)" },
        { status: "danger", shape: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)" },
      ],
    );
    const overdue = (await view.getByRole("button", { name: /^Example overdue review/ }).textContent()) ?? "";
    assert.match(overdue, /Vendors · Deal changes affected where this applies/);
    assert.equal(overdue.match(/Deal changes affected where this applies/g)?.length, 1);
    assert.doesNotMatch(overdue, /Review due/);
    assert.match(overdue, /Last checked Nov 2, 2026/);
    const today = (await view.getByRole("button", { name: /^Example review today/ }).textContent()) ?? "";
    assert.match(today, /Vendors · Expired/);
    const undated = (await view.getByRole("button", { name: /^Example review without a date/ }).textContent()) ?? "";
    assert.match(undated, /Vendors · Geography changed · New source[\s\S]*Never checked/);
    const townRow = entries.filter({ hasText: town.city });
    assert.equal(await townRow.getByRole("button").count(), 0);
    assert.equal(await townRow.locator("svg").count(), 0);
    assert.equal(await townRow.getByRole("link").getAttribute("href"), town.source_locator);
    assert.match((await townRow.textContent()) ?? "", /Geography changed/);
    assert.equal(await townRow.evaluate((node) => getComputedStyle(node.firstElementChild ?? node).cursor), "auto");
  }
});

test("Knowledge search keeps 0, 1 and 100 results next to the field at 390px", async (t) => {
  const { page, origin } = await openApp(t);
  const revisions = Array.from({ length: 100 }, (_, index) =>
    shelfRevision(2000 + index, `Example synthetic revision ${index.toString().padStart(3, "0")}`, "lender_term"),
  );
  await page.addInitScript(
    (revisions) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions })),
    revisions,
  );
  await page.goto(`${origin}/knowledge`);
  const field = page.getByRole("searchbox", { name: "Search revisions" });
  const output = page.locator(".knowledge-count");
  for (const [query, count] of [
    ["missing", "0 items"],
    ["001", "1 item"],
    ["synthetic", "100 items"],
  ] as const) {
    await field.fill(query);
    await page.getByText(count, { exact: true }).and(output).waitFor();
    const [search, results] = await Promise.all([field.boundingBox(), output.boundingBox()]);
    assert.ok(search && results);
    assert.ok(Math.abs(results.x - search.x - search.width - 8) <= 0.5);
    assert.ok(Math.abs(results.y + results.height / 2 - search.y - search.height / 2) <= 1);
    assert.ok(results.x + results.width <= 390);
  }
});

const shelfLibrary = [
  {
    ...shelfRevision(950, "Example equipment lender", "lender_term"),
    due_on: "2026-12-05",
    stale_reasons: ["review_due"],
  },
  {
    ...shelfRevision(954, "Example equipment lease terms", "lender_term"),
    due_on: "2026-12-02",
    stale_reasons: ["review_due"],
  },
  shelfRevision(951, "Example dental suite ratio", "rule_of_thumb", { group: "Healthcare", part: "Dental" }),
  shelfRevision(952, "Example imaging suite ratio", "rule_of_thumb", { group: "Healthcare", part: "Medical" }),
  shelfRevision(953, "Example metro vacancy note", "market_observation"),
];

for (const [width, theme] of [
  [390, "dark"],
  [1440, "light"],
] as const) {
  test(`Knowledge opens on shelves, steps into sections and back, and asks Doc inline at ${width}px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme, width);
    await page.clock.setFixedTime(new Date("2026-12-10T18:00:00Z"));
    await page.addInitScript(
      (revisions) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions })),
      shelfLibrary,
    );
    await page.goto(`${origin}/knowledge`);
    const tiles = page.locator(".knowledge-tiles [data-tile]");
    const rows = page.locator(".knowledge-group:not(.knowledge-due) .knowledge-list [data-revision]");
    const search = page.getByRole("searchbox", { name: "Search revisions" });
    const count = page.locator(".knowledge-count");
    const assertCountBesideSearch = async () => {
      assert.match((await count.textContent()) ?? "", /^\d+ items?$/);
      const [shown, input] = await Promise.all([count.boundingBox(), search.boundingBox()]);
      assert.ok(shown && input && shown.width > 20 && shown.height >= 12, `the count shows (${JSON.stringify(shown)})`);
      assert.ok(
        Math.abs(shown.y + shown.height / 2 - (input.y + input.height / 2)) <= 2,
        "the count shares the search row",
      );
      assert.ok(
        shown.x >= input.x + input.width && shown.x + shown.width <= width,
        "the count sits whole after the field",
      );
    };
    const names = () => tiles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tile")));
    await tiles.first().waitFor();
    // A server shelf wins; a revision without one sits on the shelf its kind belongs to.
    const [first, ...shelves] = await names();
    assert.equal(first, "All");
    assert.deepEqual(shelves.sort(), ["Deal analysis", "Healthcare", "Vendors"]);
    if (width === 1440) {
      const scope = await page.getByRole("group", { name: "Scope" }).boundingBox();
      const field = await search.boundingBox();
      assert.ok(scope && field && scope.height === 28 && field.height === 28, JSON.stringify({ scope, field }));
      const meta = tiles.locator(".knowledge-tile-meta");
      const overdue = meta.getByText("2 overdue", { exact: true });
      await overdue.waitFor();
      assert.equal(await overdue.getAttribute("data-status"), "danger");
      assert.equal(await overdue.locator(".v2-status-glyph").count(), 1);
      const positions = await meta.evaluateAll((nodes) =>
        nodes.map((node) => ({
          tile: node.closest(".knowledge-tile")?.getBoundingClientRect().top,
          meta: node.getBoundingClientRect().top,
        })),
      );
      const firstRow = positions.filter(({ tile }) => tile === positions[0]?.tile).map(({ meta }) => meta);
      assert.ok(firstRow.length > 1 && Math.max(...firstRow) - Math.min(...firstRow) <= 0.5);
    }
    assert.equal(await rows.count(), 0);
    const due = page.getByRole("region", { name: "Needs review 2" });
    await due.getByRole("button", { name: /^Example equipment lender/ }).waitFor();
    assert.deepEqual(await due.locator(".v2-row-title").allTextContents(), [
      "Example equipment lease terms",
      "Example equipment lender",
    ]);
    assert.deepEqual(await due.locator(".v2-tag").allTextContents(), ["Overdue · Dec 2", "Overdue · Dec 5"]);

    if (width === 390) {
      const [one, two, three] = await tiles.evaluateAll((nodes) =>
        nodes.map((node) => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })),
      );
      assert.ok(one && two && three && one.y === two.y && one.x < two.x && one.x === three.x && one.y < three.y);
      const dueHeading = await due.getByRole("heading", { name: "Needs review 2" }).boundingBox();
      const nav = await page.locator(".app-phone-navigation").boundingBox();
      assert.ok(
        dueHeading && nav && dueHeading.y + dueHeading.height <= nav.y,
        "Needs review clears the bottom navigation",
      );
      const overdue = await due.locator(".v2-tag").first().boundingBox();
      assert.ok(overdue && overdue.y + overdue.height <= nav.y, "the first overdue badge clears the bottom navigation");
      await assertCountBesideSearch();
      await page.getByRole("button", { name: "Needs review" }).click();
      await rows.first().waitFor();
      await assertCountBesideSearch();
      await page.getByRole("button", { name: "All", exact: true }).click();
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByLabel("Kind", { exact: true }).fill("lender_term");
      await page.getByRole("button", { name: "Apply filters", exact: true }).click();
      await rows.first().waitFor();
      await assertCountBesideSearch();
      await page.getByRole("button", { name: "Filter · 1", exact: true }).click();
      await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    }

    await page.getByRole("button", { name: /^Healthcare/ }).click();
    await page.getByRole("navigation", { name: "Knowledge shelves" }).waitFor();
    assert.deepEqual(await names(), ["Dental", "Medical"]);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-tile")), "Dental");
    await page.getByRole("button", { name: /^Dental/ }).click();
    await rows.first().waitFor();
    assert.deepEqual(await rows.locator(".v2-row-title").allTextContents(), ["Example dental suite ratio"]);
    const crumbs = page.getByRole("navigation", { name: "Knowledge shelves" });
    assert.equal(await crumbs.locator('[aria-current="page"]').textContent(), "Dental");
    await crumbs.getByRole("button", { name: "Healthcare", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-tile") === "Dental");
    await crumbs.getByRole("button", { name: "Shelves", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-tile") === "Healthcare");

    // A search reads the whole library as one list, and its field sits whole inside the screen.
    await search.fill("Example");
    await rows.nth(3).waitFor();
    await assertCountBesideSearch();
    assert.equal(await tiles.count(), 0);
    const field = await search.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right, inner: innerWidth, sideways: document.documentElement.scrollWidth };
    });
    assert.ok(field.left >= 0 && field.right <= field.inner, `the search field is whole (${JSON.stringify(field)})`);
    assert.ok(field.sideways <= field.inner, "the page does not scroll sideways");

    await rows.filter({ hasText: "Example metro vacancy note" }).click();
    const pane = page.locator(".knowledge-detail");
    await pane.getByRole("heading", { name: "Example metro vacancy note" }).waitFor();
    assert.equal(await pane.getByRole("button", { name: "Doc", exact: true }).count(), 0);
    assert.equal(await pane.getByRole("button", { name: "Details", exact: true }).count(), 0);
    await pane.getByRole("textbox", { name: "Ask Doc" }).fill("What changed since last quarter?");
    await pane.getByRole("button", { name: "Ask", exact: true }).click();
    await page.waitForURL(/\/doc-chats#/);
    const question = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("question");
    assert.equal(question, 'About "Example metro vacancy note · Version 1": What changed since last quarter?');
  });
}

test("shared coverage opens on demand and reports gaps on a phone", async (t) => {
  const { page, origin } = await openApp(t, "light", 320);
  await page.goto(`${origin}/knowledge`);
  await page.getByRole("button", { name: "Coverage", exact: true }).click();
  const coverage = page.getByRole("region", { name: "Shared coverage" });
  const search = page.getByRole("searchbox", { name: "Search revisions" });
  assert.equal(await search.count(), 0);
  assert.equal(await page.locator(".knowledge-count").count(), 0);
  await coverage.getByText("Deal workflow", { exact: true }).waitFor();
  await coverage.getByText("No live workflow", { exact: true }).first().waitFor();
  assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
  await page.getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await coverage.count(), 0);
  await search.waitFor();
  await page.locator(".knowledge-count").waitFor();
  assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
});

test("shared coverage retries the live read and disappears on sign-out", async (t) => {
  const { page, origin } = await openApp(t, "dark", 1280);
  let attempts = 0;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions: [] } }));
  await page.route("**/api/engine/knowledge/coverage", (route) => {
    attempts++;
    return route.fulfill({
      json:
        attempts === 1
          ? {}
          : {
              day: "2026-12-11",
              documents: 2,
              email_keys: 1,
              incomplete_email: ["Example email"],
              topics: [{ topic: "financing", label: "Financing", live: 0, expired: 1, reference: 2, unreviewed: 3 }],
              branches: [
                {
                  selector: "standard",
                  deal_kind: "lease",
                  version: 2,
                  steps: 6,
                  gates: 3,
                  no_instructions: ["Example introduction"],
                  missing_templates: [],
                },
              ],
            },
    });
  });
  await page.goto(`${origin}/knowledge?mode=live`);
  await page.getByRole("button", { name: "Coverage", exact: true }).click();
  const area = page.getByRole("region", { name: "Shared coverage" });
  await area.getByRole("button", { name: "Try again" }).click();
  await area.getByText("2 reference · 1 expired · 3 unreviewed").waitFor();
  await area.getByText("Steps without instructions", { exact: false }).click();
  await area.getByText("Example introduction").waitFor();
  assert.equal(attempts, 2);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("doctorcre-session-invalidated"));
  });
  await area.waitFor({ state: "detached" });
});

for (const width of [320, 390, 1440]) {
  test(`practice diagnostics opens on demand and fits a ${width}px touch viewport`, async (t) => {
    const { page, origin } = await openApp(t, "light", width, true);
    const deal = clientId(971);
    const proposal = clientId(972);
    const destination = `/deals?deal=${deal}&proposal=${proposal}`;
    let reads = 0;
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions: [] } }));
    await page.route("**/api/engine/knowledge/coverage", (route) => route.fulfill({ json: {} }));
    await page.route("**/api/engine/job-runs/practice-diagnostics", (route) => {
      reads++;
      return route.fulfill({
        json: {
          counts: {
            missing_links: 0,
            incomplete_deals: 0,
            conflicting_assignments: 1,
            proof_gaps: 0,
            pending_reviews: 1,
            duplicate_effects: 0,
            overridden: 1,
            decided: 2,
          },
          oldest_pending: {
            created_at: "2020-02-02T00:00:00.000Z",
            age_days: 2,
            label: "Example Deal",
            href: destination,
          },
          sources: {
            mail: { status: "unknown", last_success_at: null },
            calendar: { status: "behind", last_success_at: "2020-02-02T00:00:00.000Z" },
            calls: { status: "unknown", last_success_at: null },
          },
          repairs: [
            {
              kind: "assignment_conflict",
              key: proposal,
              label: "Example Deal · Confirm sample drawings",
              href: destination,
            },
          ],
        },
      });
    });
    await page.goto(`${origin}/knowledge?mode=live`);
    await page.getByRole("button", { name: "Coverage", exact: true }).click();
    const open = page.getByRole("button", { name: "Practice diagnostics", exact: true });
    await open.waitFor();
    assert.equal(reads, 0);
    assert.ok(await open.evaluate((node) => node.getBoundingClientRect().height >= 44));
    await open.click();
    const panel = page.getByRole("region", { name: "Practice diagnostics", exact: true });
    await expect(panel.getByRole("heading", { name: "Capture activity · 1 behind · 2 unknown" })).toBeVisible();
    await expect(panel.getByText("Behind", { exact: true })).toHaveCount(1);
    await expect(panel.getByText("Unknown", { exact: true })).toHaveCount(2);
    await expect(panel.locator('a[href*="#sourceHealth"]')).toHaveCount(0);
    await expect(panel.getByRole("link", { name: /Behind|Unknown/ })).toHaveCount(0);
    await expect(panel.getByText("50%", { exact: true })).toBeVisible();
    const repair = panel.getByRole("link", { name: /Confirm sample drawings/ });
    await expect(repair).toHaveCount(1);
    await expect(repair).toHaveAttribute("href", destination);
    assert.equal(reads, 1);
    assert.equal(await panel.locator("[style]").count(), 0);
    assert.ok(
      await panel.getByRole("link").evaluateAll(
        (links) =>
          matchMedia("(pointer: coarse)").matches &&
          links.every((link) => {
            const { height, width } = link.getBoundingClientRect();
            return height >= 44 && width >= 44;
          }),
      ),
    );
    assert.ok(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth));
    assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
    await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
    await panel.waitFor({ state: "detached" });
  });
}

test("clicking a visible row preserves scroll while an off-screen deep link snaps below sticky headers", async (t) => {
  const { page, origin } = await openApp(t, "dark", 1440);
  await page.setViewportSize({ width: 1440, height: 640 });
  const revisions = Array.from({ length: 18 }, (_, index) =>
    shelfRevision(950 + index, `Example revision ${String(index + 1).padStart(2, "0")}`, "procedure", {
      group: "Dental",
      part: "Utilities",
    }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions } }));
  await page.route(/\/api\/engine\/knowledge\/[^/]+\/\d+$/, (route) => {
    const id = route.request().url().split("/").at(-2);
    const revision = revisions.find((item) => item.item_id === id) ?? revisions[0];
    return route.fulfill({ json: { revision: { ...revision, latest_version: 1 } } });
  });

  await page.goto(`${origin}/knowledge?mode=live`);
  await page.locator(".knowledge-tile").first().click();
  await page.getByRole("button", { name: /Example revision 01/ }).waitFor();
  const scroller = page.locator(".knowledge-rows");
  const initialTop = await scroller.evaluate((node) => {
    node.scrollTop = 24;
    return node.scrollTop;
  });
  await page.getByRole("button", { name: /Example revision 02/ }).click();
  await page.locator(".knowledge-detail").getByRole("heading", { name: "Example revision 02" }).waitFor();
  assert.equal(await scroller.evaluate((node) => node.scrollTop), initialTop);

  const deepTarget = revisions[13];
  assert.ok(deepTarget);
  await page.addInitScript(() => {
    const postMessage = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = new Proxy(postMessage, {
      apply(target, port, args) {
        if (!document.querySelector(".knowledge-list > li")) return Reflect.apply(target, port, args);
        // Let the reveal scan see the committed rows before React's next task.
        MessagePort.prototype.postMessage = postMessage;
        requestAnimationFrame(() => Reflect.apply(target, port, args));
      },
    });
  });
  await page.goto(`${origin}/knowledge?mode=live&item=${deepTarget.item_id}&version=1`);
  await page.locator(".knowledge-detail").getByRole("heading", { name: deepTarget.title }).waitFor();
  await scroller.locator('[aria-current="true"]').waitFor();
  await animationsSettled(page);
  const snap = await scroller.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const crumbs = node.querySelector<HTMLElement>(".knowledge-crumbs");
    const heading = node.querySelector<HTMLElement>(".knowledge-group-heading");
    const stickyBottom = rect.top + (crumbs?.offsetHeight ?? 0) + (heading?.offsetHeight ?? 0);
    const current = node.querySelector<HTMLElement>('[aria-current="true"]');
    const currentRect = current?.getBoundingClientRect();
    const firstVisibleOffset = [...node.querySelectorAll<HTMLElement>(".knowledge-list > li")]
      .map((item) => item.getBoundingClientRect().top - stickyBottom)
      .filter((delta) => delta >= -1.5)
      .sort((a, b) => a - b)[0];
    return {
      scrollTop: node.scrollTop,
      currentTop: currentRect?.top ?? 0,
      currentBottom: currentRect?.bottom ?? 0,
      stickyBottom,
      scrollerBottom: rect.bottom,
      firstVisibleOffset: firstVisibleOffset ?? 99,
    };
  });
  assert.ok(snap.scrollTop > 0, `expected deep link to scroll (got ${snap.scrollTop})`);
  assert.ok(snap.currentTop >= snap.stickyBottom && snap.currentBottom <= snap.scrollerBottom);
  assert.ok(Math.abs(snap.firstVisibleOffset) <= 1.5, `expected whole-row snap, got ${snap.firstVisibleOffset}px`);
});

const sourceManifest = {
  manifest_on: "2026-12-14",
  files: [
    { locator: "Example seminar.m4a", access: "obtained", fingerprint: "e".repeat(64), units: [] },
    { locator: "Example workshop.pdf", access: "blocked", reason: "Example: access not granted" },
  ],
};
const rehearsedUnit = (child_key: string, lesson_class: "lesson" | "preference" | "rule", draft: boolean) => ({
  child_key,
  lesson_class,
  unit: lesson_class === "rule" ? "procedure" : "recording",
  title: `Example ${child_key}`,
  topic: "lease_terms",
  actions: ["Example first step", "Example second step"],
  applies_to: { deal_kind: "lease", practice_type: null, phase: "negotiation" },
  timing: lesson_class === "rule" ? "Example: before the counter" : null,
  exceptions: lesson_class === "rule" ? ["Example: renewals"] : [],
  citations: [{ locator: `Example seminar at 12:0${child_key.length % 10}`, observed_on: "2026-12-01" }],
  supersedes_item_ids: [],
  kind: { lesson: "lesson", preference: "rubric", rule: "procedure" }[lesson_class],
  notes: "",
  conflicts:
    lesson_class === "lesson"
      ? []
      : [{ item_id: clientId(981), version: 3, title: "Example local counter rule", kind: "company_rule" }],
  draft: draft ? { item_id: clientId(lesson_class === "rule" ? 982 : 983), version: 1 } : null,
});
const sourceRehearsal = (committed: boolean) => ({
  manifest_on: "2026-12-14",
  committed,
  files: [
    {
      locator: "Example seminar.m4a",
      outcome: "new",
      fingerprint: "e".repeat(64),
      prior_fingerprints: [],
      units: [
        rehearsedUnit("counter_rule", "rule", committed),
        rehearsedUnit("counter_preference", "preference", committed),
        rehearsedUnit("counter_lesson", "lesson", committed),
      ],
    },
    {
      locator: "Example call.m4a",
      outcome: "unchanged",
      fingerprint: "a".repeat(64),
      prior_fingerprints: [],
      units: [],
    },
    { locator: "Example workshop.pdf", outcome: "blocked", reason: "Example: access not granted", units: [] },
  ],
});

for (const width of [320, 390, 1280]) {
  test(`source changes rehearse a manifest, show conflicts and save drafts only at ${width}px`, async (t) => {
    const { page, origin } = await openApp(t, "light", width, width < 800);
    const saved: unknown[] = [];
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions: [] } }));
    await page.route("**/api/engine/knowledge/coverage", (route) => route.fulfill({ json: {} }));
    await page.route("**/api/engine/knowledge/manifest/rehearsal", (route) => {
      assert.deepEqual(route.request().postDataJSON(), sourceManifest);
      return route.fulfill({ json: sourceRehearsal(false) });
    });
    await page.route("**/api/engine/knowledge/manifest/drafts", (route) => {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: sourceRehearsal(true) });
    });
    await page.goto(`${origin}/knowledge?mode=live`);
    await page.getByRole("button", { name: "Coverage", exact: true }).click();
    await page.getByRole("button", { name: "Source changes", exact: true }).click();
    const area = page.getByRole("region", { name: "Source changes", exact: true });
    await area.locator("input[type=file]").setInputFiles({
      name: "manifest.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(sourceManifest)),
    });
    await area
      .getByRole("heading", {
        name: "Manifest dated Dec 14, 2026 · 1 new · 0 changed · 1 unchanged and skipped · 1 unresolved",
      })
      .waitFor();
    await expect(area.getByText("Blocked until obtained legitimately", { exact: true })).toBeVisible();
    await expect(area.getByText("Example call.m4a")).toHaveCount(0);
    await expect(area.getByText("Rule · from a procedure", { exact: true })).toBeVisible();
    await expect(area.getByText("Preference · from a recording", { exact: true })).toBeVisible();
    await expect(area.getByText("Lesson · from a recording", { exact: true })).toBeVisible();
    await expect(area.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveCount(2);
    await expect(area.getByText("Except: Example: renewals", { exact: true })).toBeVisible();
    await expect(area.getByText("Applies to: Lease · Negotiation", { exact: true }).first()).toBeVisible();
    const conflicts = area.getByRole("link", { name: "Example local counter rule · version 3" });
    await expect(conflicts).toHaveCount(2);
    await expect(conflicts.first()).toHaveAttribute("href", `/knowledge?item=${clientId(981)}&version=3`);
    const save = area.getByRole("button", { name: "Save new advice as drafts" });
    await animationsSettled(page);
    if (width < 800)
      for (const control of [save, area.getByRole("button", { name: "Check a manifest" }), conflicts.first()])
        assert.ok((await control.evaluate((node) => node.getBoundingClientRect().height)) >= 44);
    assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
    await save.click();
    await area
      .getByText("Saved 3 drafts. Nothing changes until a partner approves each exact version.", { exact: true })
      .waitFor();
    assert.equal(saved.length, 1);
    assert.partialDeepStrictEqual(saved[0], { manifest: sourceManifest });
    await expect(save).toHaveCount(0);
    if (process.env.KNOWLEDGE_SHOTS)
      await page.screenshot({ path: `${process.env.KNOWLEDGE_SHOTS}/sources-${width}.png`, fullPage: true });
    await expect(area.getByRole("link", { name: "Review draft version 1" }).first()).toHaveAttribute(
      "href",
      `/knowledge?item=${clientId(982)}&version=1`,
    );
  });
}

test("a replacement manifest that fails its check leaves nothing from the previous file to save", async (t) => {
  const { page, origin } = await openApp(t, "light", 1280, false);
  const saved: unknown[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => route.fulfill({ json: { revisions: [] } }));
  await page.route("**/api/engine/knowledge/coverage", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/engine/knowledge/manifest/rehearsal", (route) =>
    route.fulfill({ json: sourceRehearsal(false) }),
  );
  await page.route("**/api/engine/knowledge/manifest/drafts", (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: sourceRehearsal(true) });
  });
  await page.goto(`${origin}/knowledge?mode=live`);
  await page.getByRole("button", { name: "Coverage", exact: true }).click();
  await page.getByRole("button", { name: "Source changes", exact: true }).click();
  const area = page.getByRole("region", { name: "Source changes", exact: true });
  const picker = area.locator("input[type=file]");
  await picker.setInputFiles({
    name: "first.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(sourceManifest)),
  });
  const save = area.getByRole("button", { name: "Save new advice as drafts" });
  await save.waitFor();
  await picker.setInputFiles({ name: "second.json", mimeType: "application/json", buffer: Buffer.from("{ not json") });
  await area.getByText("This file is not a JSON manifest.", { exact: true }).waitFor();
  await expect(save).toHaveCount(0);
  await expect(area.getByRole("heading", { name: /^Manifest dated/ })).toHaveCount(0);
  assert.deepEqual(saved, []);
});
