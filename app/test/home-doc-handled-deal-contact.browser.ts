import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { expect } from "@playwright/test";
import type { HandledDealContact, UndoHandled } from "../../shared/doc-handled.ts";
import { dashboard, id, useHomeSectionsArtifact } from "./home-sections-fixture.ts";

describe("test/home-doc-handled-deal-contact.browser.ts", () => {
  useHomeSectionsArtifact();

  const handledPath = "/api/engine/doc/handled";
  const contact = (number: number, fields: Partial<HandledDealContact>): HandledDealContact => ({
    effect: { kind: "deal_contact", id: id(number) },
    time: "2026-11-03T15:35:00Z",
    subject: "Created and linked Jane Roe as listing agent",
    destination: { deal_id: id(99), name: "Example Dental" },
    contact_name: "Jane Roe",
    role: "listing_agent",
    created: true,
    evidence_summary: "I am the listing agent for the property.",
    remains: [],
    source: { activity_id: id(number), href: `/doc-chats?email=${id(number)}` },
    reason: "deal_contact",
    state: "applied",
    ...fields,
  });

  test("Home handled explains each contact Doc linked and what an Undo leaves in place", async (t) => {
    const created = contact(80, {});
    const existing = contact(81, {
      subject: "Linked existing contact Sam Poe as attorney",
      contact_name: "Sam Poe",
      role: "attorney",
      created: false,
      evidence_summary: "I am the attorney for the seller.",
    });
    const { page, open } = await dashboard(t, 1440, "dark", "Pacific/Honolulu");
    await page.route("**/api/engine/doc/deal-decisions", (route) =>
      route.fulfill({ json: { decisions: [], withdrawn: [], handled: [] } }),
    );
    const items = [created, existing];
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
      if (input.effect.kind === "deal_contact" && input.effect.id === existing.effect.id) {
        existing.state = "changed";
        return route.fulfill({ status: 409, json: { error: "version_conflict" } });
      }
      created.state = "undone";
      created.remains = ["Jane Roe", "Example Realty"];
      return route.fulfill({ json: { effect: created.effect, state: "undone" } });
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: "Doc handled 2 updates today" }).click();

    const createdRow = page.getByRole("listitem").filter({ hasText: created.subject });
    await expect(createdRow.getByText("“I am the listing agent for the property.”")).toBeVisible();
    await expect(createdRow.getByText("Updated deal contacts ·", { exact: false })).toBeVisible();
    await expect(createdRow.getByRole("link", { name: "Open email" })).toHaveAttribute("href", created.source.href);
    await expect(createdRow.getByRole("link", { name: "Example Dental" })).toBeVisible();
    await createdRow.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(createdRow.getByText("Undone", { exact: true })).toBeVisible();
    await expect(createdRow.getByText("Jane Roe and Example Realty stayed in your contacts.")).toBeVisible();

    const existingRow = page.getByRole("listitem").filter({ hasText: existing.subject });
    await existingRow.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(existingRow.getByRole("alert")).toContainText("This update changed after Doc handled it.");
    await expect(existingRow.getByText("Changed", { exact: true })).toBeVisible();

    assert.deepEqual(
      writes.map(({ effect }) => effect),
      [created.effect, existing.effect],
    );
    assert.ok(reads.length > 0);
    assert.ok(reads.every((query) => query.get("deal_contacts") === "1"));
  });
});
