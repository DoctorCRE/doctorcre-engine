import { expect } from "e2e";
import { isPhone, measure } from "./spatial.ts";
import { reproTest } from "./support.ts";

const test = reproTest();
const listPath = "/leads?tab=categories&mode=live";
const api = "/api/engine/lead-management";
const firstId = "00000000-0000-4000-8000-000000000171";
const secondId = "00000000-0000-4000-8000-000000000172";
const counts = { total: 5, email_ready: 2, verified_email: 1, walk_in: 3, in_sequence: 2, lease_24m: 2 };
const renewalCounts = { total: 2, email_ready: 1, verified_email: 0, walk_in: 1, in_sequence: 0, lease_24m: 2 };
const candidate = {
  id: firstId,
  name: "Example Juniper",
  practice_name: null,
  county: "Example",
  state: "FL",
  vertical: "dental",
  play_category: "lease_renewal",
  action_channel: "walk_in",
  email_status: "mx_ok",
  estimated_lease_on: "2027-08-01",
  do_not_contact: false,
};
const second = {
  ...candidate,
  id: secondId,
  name: "Example Alder",
  enrolled_by: { first_name: "Briar", status: "draft" },
};
const { email_status: _emailStatus, ...profileFields } = second;
const profilePath = `/leads/${secondId}?mode=live`;
const otherProspects = ["Oak", "Maple", "Ash", "Cedar", "Birch", "Spruce", "Pine", "Yew"].map((name, index) => ({
  ...candidate,
  id: `00000000-0000-4000-8000-00000000018${index}`,
  name: `Example ${name}`,
}));
const meta = { tags: ["regression"], requires: ["browser"], retries: 0 } as const;

test(
  "Renewal tile counts match the under-24-month scope and All Prospects includes other dates",
  meta,
  async ({ app, browser, screen }) => {
    let selection: Record<string, string> = {};
    await browser.route("**/api/engine/lead-management/**", async (route) => {
      const url = new URL(route.request.url);
      if (url.pathname === `${api}/categories`) {
        const scoped = url.searchParams.has("contract");
        return route.fulfill({
          json: {
            schema_version: scoped ? "lead-hub-categories.v2" : "lead-hub-categories.v1",
            categories: [{ play_category: "lease_renewal", ...counts }],
            associate_verticals: [],
            ...(scoped && { lease_renewal_24m: renewalCounts }),
          },
        });
      }
      if (url.pathname.startsWith(`${api}/candidates`)) {
        selection = route.request.postData ? JSON.parse(route.request.postData) : Object.fromEntries(url.searchParams);
        const later = { ...second, estimated_lease_on: "2030-02-01", name: "Example Later Renewal" };
        return route.fulfill({
          json: { candidates: selection.lease_window === "24m" ? [candidate] : [candidate, later], next_cursor: null },
        });
      }
      return route.abort();
    });

    await app.open(listPath);
    const renewals = screen.getByRole("button", /Lease Renewals/);
    await expect(renewals).toHaveText(/2\s*1 email-ready · 1 walk-in · 0 in sequence/);
    await expect(screen.getByRole("button", /All Prospects/)).toHaveText(
      /5\s*2 email-ready · 3 walk-in · 2 in sequence/,
    );
    await renewals.click();
    const juniper = screen.getByRole("link", "Example Juniper");
    await expect(juniper).toBeVisible();
    expect(await browser.locator(`table a[href="/leads/${firstId}?mode=live"]`).count()).toBe(1);
    if (await isPhone(browser)) {
      const target = await juniper.boundingBox();
      expect(target?.height).toBeGreaterThanOrEqual(44);
      const row = screen.getByRole("row").filter({ hasText: "Example Juniper" });
      await expect(row.getByRole("cell", /Example/)).toHaveCount(0);
      await expect(row.getByRole("cell", /Dental/)).toBeVisible();
    }
    expect(selection).toEqual({ play: "lease_renewal", lease_window: "24m" });
    await expect(browser.locator("time[datetime='2027-08-01']")).toHaveText("Aug 2027");
    await screen.getByLabel("Lease timing").selectOption({ label: "All dates" });
    await screen.getByRole("button", "Filter", { exact: true }).click();
    await expect(screen.getByRole("link", "Example Later Renewal")).toBeVisible();
    expect(selection).toEqual({ play: "lease_renewal" });
    await screen.getByRole("button", "Categories", { exact: true }).click();
    await screen.getByRole("button", /All Prospects/).click();
    await expect(screen.getByRole("link", "Example Later Renewal")).toBeVisible();
    expect(selection).toEqual({});
  },
);

test(
  "A filtered second page survives a visit and explicit or browser Back from a profile",
  meta,
  async ({ app, browser, screen }) => {
    const q = "Example private search";
    let selection: Record<string, string> = {};
    let visits = 0;
    await browser.route("**/api/engine/lead-management/**", async (route) => {
      const url = new URL(route.request.url);
      switch (url.pathname) {
        case `${api}/categories`: {
          const scoped = url.searchParams.has("contract");
          return route.fulfill({
            json: {
              schema_version: scoped ? "lead-hub-categories.v2" : "lead-hub-categories.v1",
              categories: [{ play_category: "lease_renewal", ...counts }],
              associate_verticals: [],
              ...(scoped && { lease_renewal_24m: renewalCounts }),
            },
          });
        }
        case `${api}/candidates`:
        case `${api}/candidates/search`: {
          selection = route.request.postData
            ? JSON.parse(route.request.postData)
            : Object.fromEntries(url.searchParams);
          return route.fulfill({
            json: {
              candidates: selection.cursor
                ? [...otherProspects.slice(0, 5), second, ...otherProspects.slice(5)]
                : [candidate],
              next_cursor: selection.cursor ? null : firstId,
            },
          });
        }
        case `${api}/walk-ins`:
          visits++;
          expect(JSON.parse(route.request.postData ?? "{}").candidate_id).toBe(secondId);
          return route.fulfill({ json: { id: firstId } });
        case `${api}/profile/${secondId}`:
          return route.fulfill({
            json: {
              ...profileFields,
              schema_version: "lead-profile.v2",
              candidate_id: secondId,
              party_id: null,
              city: null,
              license: null,
              npi: null,
              specialty: null,
              lease_estimate_source: null,
              emails: [],
              phones: [],
              address: null,
              do_not_contact: false,
              enrolled_by: null,
              provenance: { source: null, first_seen_at: null, signals: [], promotion: null },
              territory_radar: [],
              timeline: [],
            },
          });
      }
      return route.abort();
    });

    await app.open(listPath);
    await screen.getByRole("button", /All Prospects/).click();
    await screen.getByLabel("Search prospects").fill(q);
    await screen.getByRole("button", "Filter", { exact: true }).click();
    await screen.getByRole("button", "Next page").click();
    const alder = screen.getByRole("link", "Example Alder");
    await expect(alder).toBeVisible();
    if (await isPhone(browser)) await alder.tap();
    else await alder.click();
    await expect(browser).toHaveURL(profilePath);
    await expect(screen.getByRole("heading", "Example Alder")).toBeVisible();
    await screen.getByRole("link", /Back to (results|Categories)/i).click();
    await expect(browser).toHaveURL(listPath);
    await expect(alder).toBeFocused();

    await screen.getByLabel("County", { exact: true }).fill("Example County");
    await screen.getByLabel("Specialty", { exact: true }).selectOption({ label: "Dental" });
    await screen.getByLabel("Email check", { exact: true }).selectOption({ label: "Mail server OK" });
    await screen.getByLabel("Best way to reach", { exact: true }).selectOption({ label: "Walk-In Cold Call" });
    await screen.getByRole("button", "Filter", { exact: true }).click();
    await screen.getByRole("button", "Next page").click();
    await expect(screen.getByRole("link", "Example Alder")).toBeVisible();
    const expected = {
      q,
      county: "Example County",
      vertical: "dental",
      email_status: "mx_ok",
      action_channel: "walk_in",
      cursor: firstId,
    };
    expect(selection).toEqual(expected);
    const row = screen.getByRole("row").filter({ hasText: "Example Alder" });
    await expect(row.getByText("Draft by Briar")).toBeVisible();
    await expect(row.getByRole("cell", /Walk-In Cold Call/)).toBeVisible();
    if (await isPhone(browser)) {
      await expect(screen.getByText("Showing Search", { exact: false })).toContainText("Dental");
      await expect(row.getByRole("cell", /Dental/)).toHaveCount(0);
    }
    await row.getByRole("button", "Log a visit").click();
    await screen.getByRole("button", "Save visit", { exact: true }).click();
    await expect(screen.getByRole("link", "Example Alder")).toBeVisible();
    await expect(screen.getByRole("status").filter({ hasText: "Walk-in logged." })).toBeVisible();
    expect(visits).toBe(1);
    expect(selection).toEqual(expected);

    const position = await browser.evaluate((href) => {
      const link = document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
      if (!link) throw new Error("Expected the prospect link in the filtered results.");
      link.scrollIntoView({ block: "center" });
      link.focus({ preventScroll: true });
      return link.getBoundingClientRect().top;
    }, profilePath);
    await browser.keyboard.press("Enter");
    await expect(screen.getByRole("heading", "Example Alder")).toBeVisible();
    await browser.evaluate(() => {
      history.back();
      return null;
    });
    await expect(alder).toBeFocused();
    expect((await alder.boundingBox())?.y).toBe(position);
    await expect(screen.getByLabel("Search prospects")).toHaveValue(q);
    await expect(screen.getByLabel("County", { exact: true })).toHaveValue("Example County");
    expect(
      await browser.evaluate(
        (query) =>
          [
            location.href,
            JSON.stringify(history.state),
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
          ].some((value) => value.includes(query)),
        q,
      ),
    ).toBe(false);
    expect((await measure(browser, ".lead-management-table")).overflow).toBe(0);

    await screen.getByRole("button", "Clear filters").click();
    await expect(screen.getByRole("link", "Example Juniper")).toBeVisible();
    expect(selection).toEqual({});
  },
);
