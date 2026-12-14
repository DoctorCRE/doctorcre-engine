import assert from "node:assert/strict";
import test from "node:test";
import axe from "axe-core";
import type { Page } from "playwright";
import { card, dashboard, group, openHome, prepareHomeColumnsArtifact } from "./home-columns-fixture.ts";
import { stepItemProgressFixture } from "./step-item-progress-fixture.ts";

prepareHomeColumnsArtifact();

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Central times 8:00, 10:30, 2:00 and a long 3:30 tour whose short label is narrower than its span; the clock reads 10:00 AM.
const meetings = [
  { title: "Example Medical Plaza site walk prep", start: "2026-11-25T14:00:00Z", end: "2026-11-25T14:45:00Z" },
  { title: "Example Family Practice LOI review", start: "2026-11-25T16:30:00Z", end: "2026-11-25T17:15:00Z" },
  { title: "Example Dental Group lease markup", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" },
  { title: "Site tour", start: "2026-11-25T21:30:00Z", end: "2026-11-26T00:30:00Z" },
];
const sevenAm = Date.parse("2026-11-25T13:00:00Z");
const share = (at: string) => (Date.parse(at) - sevenAm) / (12 * 3_600_000);

/** WCAG contrast between a mark's fill and the first painted background behind it. */
function contrastBehind(page: Page, selector: string) {
  return page.evaluate((selector) => {
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const mark = document.querySelector(selector);
    if (!mark) throw Error(`Missing ${selector}`);
    let ground = mark.parentElement;
    while (ground && (channels(getComputedStyle(ground).backgroundColor)[3] ?? 1) === 0) ground = ground.parentElement;
    if (!ground) throw Error(`Nothing painted behind ${selector}`);
    const [r = 0, g = 0, b = 0, a = 1] = channels(getComputedStyle(mark).backgroundColor);
    const base = channels(getComputedStyle(ground).backgroundColor);
    const over = [r, g, b].map((value, index) => value * a + (base[index] ?? 0) * (1 - a));
    const luminance = (rgb: number[]) => {
      const [lr = 0, lg = 0, lb = 0] = rgb.map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const [hi, lo] = [luminance(over), luminance(base)].sort((x, y) => y - x);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  }, selector);
}

for (const theme of ["light", "dark"] as const)
  test(`The Day Ribbon lays today out on a 7 AM to 7 PM scale in ${theme}`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, undefined, { theme, meetings });
    const ribbon = page.getByRole("region", { name: "Day Ribbon" });
    const track = ribbon.locator(".home-schedule-track");
    const box = await track.boundingBox();
    assert.ok(box && box.width > 480, `the track spans the ribbon: ${JSON.stringify(box)}`);
    const at = async (left: number) => (left - box.x) / box.width;

    const ticks = track.locator(".home-schedule-hours > li");
    assert.equal(await ticks.count(), 13, "one tick per hour from 7 AM through 7 PM");
    for (let hour = 0; hour <= 12; hour++) {
      const tick = await ticks.nth(hour).boundingBox();
      assert.ok(tick && Math.abs((await at(tick.x)) - hour / 12) < 0.005, `tick ${hour + 7}:00 at ${tick?.x}`);
    }
    const labels = track.locator(".home-schedule-hours span");
    assert.deepEqual(await labels.allTextContents(), ["7a", "9a", "11a", "1p", "3p", "5p", "7p"]);
    for (const label of await labels.all()) {
      const edge = await label.boundingBox();
      assert.ok(
        edge && edge.x >= box.x - 1 && edge.x + edge.width <= box.x + box.width + 1 && edge.height > 0,
        `${await label.textContent()} stays on the track`,
      );
    }

    const chips = track.locator("li.home-schedule-chip");
    await chips.nth(3).waitFor();
    assert.equal(
      await chips.evaluateAll((nodes) => new Set(nodes.map((node) => node.getBoundingClientRect().top)).size),
      1,
      "the meetings share one lane",
    );
    for (const [index, meeting] of meetings.entries()) {
      const chip = chips.nth(index);
      const edge = await chip.boundingBox();
      assert.ok(edge, meeting.title);
      assert.ok(Math.abs((await at(edge.x)) - share(meeting.start)) < 0.003, `${meeting.title} starts at its time`);
      const length: number = (share(meeting.end) - share(meeting.start)) * box.width;
      assert.ok(edge.width >= length - 1, `${meeting.title} covers its ${length}px duration, not ${edge.width}px`);
      assert.match((await chip.locator("a").getAttribute("title")) ?? "", new RegExp(meeting.title));
    }

    const now = await track.locator(".home-schedule-now").boundingBox();
    assert.ok(now, "today's ribbon draws the current time");
    assert.ok(Math.abs((await at(now.x + now.width / 2)) - 0.25) < 0.005, `10:00 AM marks a quarter in: ${now.x}`);
    assert.ok(
      (await contrastBehind(page, ".home-schedule-now")) >= 3,
      "the current-time mark stands out from the ribbon",
    );

    await page.addScriptTag({ content: axe.source });
    const violations = await ribbon.evaluate(async (element) => {
      const run: unknown = Reflect.get(Reflect.get(window, "axe") ?? {}, "run");
      if (typeof run !== "function") throw Error("Missing axe");
      const { violations }: { violations: { nodes: { target: unknown }[] }[] } = await run(element, {
        runOnly: ["color-contrast"],
      });
      return violations.flatMap(({ nodes }) => nodes.map(({ target }) => target));
    });
    assert.deepEqual(violations, []);
    assert.ok(
      await ribbon.evaluate(
        (node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().height === 48,
      ),
    );
  });

test("Tomorrow's ribbon places meetings on the same scale, all-day ones before it, without a current-time mark", async (t) => {
  const tomorrow = meetings.map((meeting) => ({
    ...meeting,
    start: meeting.start.replace("2026-11-25", "2026-11-26"),
    end: meeting.end.replace("2026-11-26", "2026-11-27").replace("2026-11-25", "2026-11-26"),
  }));
  const conference = {
    title: "Example dental conference",
    start: "2026-11-26T06:00:00Z",
    end: "2026-11-27T06:00:00Z",
    all_day: true,
  };
  const page = await openHome(t, 1440, 900, [], [], dashboard, undefined, {
    meetings: [...tomorrow, conference],
    agenda: { agenda_day: "tomorrow", agenda_date: "2026-11-26" },
  });
  const schedule = page.getByRole("region", { name: "Tomorrow's Schedule" });
  const track = schedule.locator(".home-schedule-track");
  const chips = track.locator("li.home-schedule-chip");
  await chips.nth(3).waitFor();
  assert.equal(await chips.count(), 4);
  assert.deepEqual(
    await schedule.getByRole("list", { name: "All day and tours" }).getByRole("listitem").allTextContents(),
    ["All dayExample dental conference"],
  );
  const box = await track.boundingBox();
  const second = await chips.nth(1).boundingBox();
  assert.ok(box && second && Math.abs((second.x - box.x) / box.width - 3.5 / 12) < 0.003, "10:30 AM sits 3.5 hours in");
  assert.equal(await track.locator(".home-schedule-now").count(), 0);
});

const stepTitle = "Prepare the sample packet";

test("Home lists a step's items as toggles, never checkboxes, and still saves each one", async (t) => {
  const progress = stepItemProgressFixture(id(179));
  const home = () => ({
    ...dashboard,
    reminders: group([
      card(179, stepTitle, { ...progress.read(), due_on: "2026-11-25", action_version: progress.version }),
    ]),
  });
  const page = await openHome(t, 1440, 900, [], [], home(), undefined, {
    configure: async (page) => {
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ json: home() }),
      );
      await page.route(`**${progress.path}*/progress`, async (route) => {
        const item = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
        const response = progress.save(item, route.request().postDataJSON());
        await route.fulfill({ status: response.status, json: await response.json() });
      });
    },
  });
  const pane = page.locator(".home-focus-host");
  await pane.getByText("0 of 3 done", { exact: true }).waitFor();
  assert.equal(await page.locator('.home-focus input[type="checkbox"], .home-focus [role="checkbox"]').count(), 0);
  const items = pane.getByRole("button", { name: "Send the sample plan", exact: true });
  assert.equal(await items.count(), 2);
  assert.equal(await items.first().getAttribute("aria-pressed"), "false");
  await items.first().click();
  await pane.getByText("1 of 3 done", { exact: true }).waitFor();
  assert.equal(await items.first().getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    progress.writes.map(({ item, body }) => [item, body.completed]),
    [[progress.firstId, true]],
  );
  await items.first().click();
  await pane.getByText("0 of 3 done", { exact: true }).waitFor();
  assert.equal(await items.first().getAttribute("aria-pressed"), "false");
});

const quiet = {
  subject_type: "lead",
  subject_id: id(3),
  party_id: id(4),
  name: "Demo Coastal Ortho",
  contact: {
    name: "Demo Coastal Ortho",
    kind: "company",
    email: "office@example.test",
    vertical: null,
    company: null,
    location: "Tampa, FL",
  },
  owner: "joe",
  last_contact_on: "2026-09-14",
  last_contact_kind: "call",
  last_contact_summary: "Talked through a second location",
  days_overdue: 155,
  due_on: "2026-06-23",
  open_url: `/leads?lead=${id(3)}`,
};

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const)
  test(`A follow-up and a reach-out fit the detail pane at ${width}x${height} without scrolling`, async (t) => {
    const home = { ...dashboard, quiet_follow_ups: [quiet] };
    const page = await openHome(t, width, height, [], [], home);
    const moves = page.getByRole("region", { name: "Your Moves" });
    const focus = page.locator(".home-focus");
    const fits = () => focus.evaluate((node) => node.scrollHeight <= node.clientHeight);
    const inView = async (name: string) => {
      const target = await page.locator(".home-focus").getByRole("button", { name, exact: true }).boundingBox();
      assert.ok(target && target.y >= 0 && target.y + target.height <= height, `${name} shows at ${target?.y}`);
    };

    await moves.getByRole("button", { name: /Follow up on the old sample/ }).click({ position: { x: 8, y: 8 } });
    await page.locator(".home-doc-take").waitFor();
    assert.ok(await fits(), "the follow-up needs no scrolling");
    for (const name of ["Mark done", "Snooze", "Drop"]) await inView(name);

    await moves.getByRole("button", { name: /Demo Coastal Ortho/ }).click({ position: { x: 8, y: 8 } });
    await page.locator(".home-outreach").waitFor();
    assert.ok(await fits(), "the reach-out needs no scrolling");
    const send = await focus.getByRole("link", { name: "Open in Mail" }).boundingBox();
    assert.ok(send && send.y + send.height <= height, `Open in Mail shows at ${send?.y}`);
  });
