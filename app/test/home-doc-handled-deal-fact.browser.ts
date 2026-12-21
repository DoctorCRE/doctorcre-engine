import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { expect } from "@playwright/test";
import type { HandledDealFact, UndoHandled } from "../../shared/doc-handled.ts";
import { dashboard, id, useHomeSectionsArtifact } from "./home-sections-fixture.ts";

describe("test/home-doc-handled-deal-fact.browser.ts", () => {
  useHomeSectionsArtifact();

  const handledPath = "/api/engine/doc/handled";
  const fact = (number: number, fields: Partial<HandledDealFact>): HandledDealFact => ({
    effect: { kind: "deal_fact", id: id(number) },
    time: "2026-11-03T15:35:00Z",
    subject: "Set deal kind to Lease",
    destination: { deal_id: id(99), name: "Example Dental" },
    field_name: "kind",
    display_value: "Lease",
    evidence_summary: "The client email asks for a lease.",
    source: { activity_id: id(number), href: `/doc-chats?email=${id(number)}` },
    reason: "deal_fact",
    state: "applied",
    ...fields,
  });

  test("Home handled shows Doc's filled deal facts with Undo and reports a partner's later change", async (t) => {
    const kind = fact(80, {});
    const market = fact(81, {
      subject: "Set market to Example Market",
      field_name: "market_id",
      display_value: "Example Market",
      source: { activity_id: null, href: `/deals?deal=${id(99)}` },
    });
    const { page, open } = await dashboard(t, 1440, "dark", "Pacific/Honolulu");
    await page.route("**/api/engine/doc/deal-decisions", (route) =>
      route.fulfill({ json: { decisions: [], withdrawn: [], handled: [] } }),
    );
    const items = [kind, market];
    const reads: URLSearchParams[] = [];
    await page.route(
      (url) => url.pathname === handledPath,
      (route) => {
        reads.push(new URL(route.request().url()).searchParams);
        return route.fulfill({
          json: { day: "2026-11-03", count: items.filter((row) => row.state === "applied").length, items },
        });
      },
    );
    const writes: UndoHandled[] = [];
    await page.route(`**${handledPath}/undo`, (route) => {
      const input: UndoHandled = route.request().postDataJSON();
      writes.push(input);
      if (input.effect.kind === "deal_fact" && input.effect.id === market.effect.id) {
        market.state = "changed";
        return route.fulfill({ status: 409, json: { error: "version_conflict" } });
      }
      kind.state = "undone";
      return route.fulfill({ json: { effect: kind.effect, state: "undone" } });
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: "Doc handled 2 updates today" }).click();

    const kindRow = page.getByRole("listitem").filter({ hasText: kind.subject });
    await expect(kindRow.getByText("Filled deal fact", { exact: false })).toBeVisible();
    await expect(kindRow.getByRole("link", { name: "Open email" })).toHaveAttribute("href", kind.source.href);
    await expect(kindRow.getByRole("link", { name: "Example Dental" })).toBeVisible();
    await kindRow.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(kindRow.getByText("Undone", { exact: true })).toBeVisible();

    const marketRow = page.getByRole("listitem").filter({ hasText: market.subject });
    await expect(marketRow.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", market.source.href);
    await marketRow.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(marketRow.getByRole("alert")).toContainText("This update changed after Doc handled it.");
    await expect(marketRow.getByText("Changed", { exact: true })).toBeVisible();
    await expect(marketRow.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);

    assert.deepEqual(
      writes.map(({ effect }) => effect),
      [kind.effect, market.effect],
    );
    assert.ok(reads.length > 0);
    assert.ok(reads.every((query) => query.get("deal_facts") === "1"));
  });
});
