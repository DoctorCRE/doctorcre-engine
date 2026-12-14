import assert from "node:assert/strict";
import test from "node:test";
import axe from "axe-core";
import type { Locator, Page } from "playwright";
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

type Rect = { left: number; right: number; top: number; bottom: number };
/** Each chip's painted boxes, and whether the pointer at its time lands on it. */
function paintedChips(chips: Locator) {
  return chips.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = (element: Element | null): Rect => {
        const { left, right, top, bottom } = (element ?? node).getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const time = rect(node.querySelector("time"));
      const x = (time.left + time.right) / 2;
      const y = (time.top + time.bottom) / 2;
      return {
        title: node.querySelector("a")?.getAttribute("title") ?? "",
        chip: rect(node),
        link: rect(node.querySelector("a")),
        time,
        name: rect(node.querySelector("a > span:last-child")),
        border: Number.parseFloat(getComputedStyle(node).borderTopWidth),
        hit: document.elementFromPoint(x, y)?.closest("li") === node,
        size: Number.parseFloat(getComputedStyle(node).fontSize),
      };
    }),
  );
}
const apart = (a: Rect, b: Rect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

// A crowded day in Central time: two starts before 7 AM, two at 9 AM, 10:30 then 11, and 6:45 PM then a short 8 PM label.
const crowded = [
  { title: "Example early lender call", start: "2026-11-25T11:30:00Z", end: "2026-11-25T12:00:00Z" },
  { title: "Example breakfast walk", start: "2026-11-25T12:15:00Z", end: "2026-11-25T13:30:00Z" },
  { title: "Example Ortho budget A", start: "2026-11-25T15:00:00Z", end: "2026-11-25T15:30:00Z" },
  { title: "Example Ortho budget B", start: "2026-11-25T15:00:00Z", end: "2026-11-25T15:30:00Z" },
  { title: "Example Family Practice LOI review", start: "2026-11-25T16:30:00Z", end: "2026-11-25T17:00:00Z" },
  { title: "Example Dental Group lease markup", start: "2026-11-25T17:00:00Z", end: "2026-11-25T17:30:00Z" },
  { title: "Example late landlord call", start: "2026-11-26T00:45:00Z", end: "2026-11-26T01:15:00Z" },
  { title: "Gym", start: "2026-11-26T02:00:00Z", end: "2026-11-26T03:00:00Z" },
];

for (const theme of ["light", "dark"] as const)
  test(`A crowded Day Ribbon keeps every meeting visible, reachable and readable in ${theme}`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, undefined, { theme, meetings: crowded });
    const track = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule-track");
    const chips = track.locator("li.home-schedule-chip");
    await chips.nth(crowded.length - 1).waitFor();
    const box = await track.boundingBox();
    assert.ok(box, "the track is drawn");
    const axis = await track.locator(".home-schedule-hours > li").first().boundingBox();
    assert.ok(axis, "the axis is drawn");

    const painted = await paintedChips(chips);
    for (const [index, chip] of painted.entries()) {
      for (const other of painted.slice(index + 1))
        assert.ok(apart(chip.chip, other.chip), `${chip.title} and ${other.title} never cover each other`);
      assert.ok(chip.hit, `${chip.title} answers the pointer at its time`);
      assert.ok(
        chip.time.right <= chip.link.right + 0.5 && chip.time.right <= box.x + box.width,
        `${chip.title} shows its whole time`,
      );
      assert.ok(chip.chip.top >= box.y && chip.chip.bottom <= axis.y + 0.5, `${chip.title} stays above the axis`);
      assert.ok(chip.size >= 11, `${chip.title} keeps a readable label`);
    }
    assert.ok(
      painted.every(({ chip }) => chip.right <= box.x + box.width + 0.5),
      "every chip ends on the track",
    );

    const sixFortyFive = chips.nth(6);
    const notch = await sixFortyFive.evaluate((node) => {
      const chip = node.getBoundingClientRect();
      const after = getComputedStyle(node, "::after");
      const end = Number.parseFloat(after.insetInlineEnd) + Number.parseFloat(getComputedStyle(node).borderRightWidth);
      return chip.right - end - Number.parseFloat(after.width) / 2;
    });
    assert.ok(Math.abs((notch - box.x) / box.width - 11.75 / 12) < 0.003, `6:45 PM is marked at 6:45 PM: ${notch}`);
    for (const late of [sixFortyFive, chips.nth(7)]) {
      const edge = await late.boundingBox();
      assert.ok(
        edge &&
          Math.abs(edge.x + edge.width - (box.x + box.width)) < 1 &&
          Math.abs((edge.x - box.x) / box.width - 10.5 / 12) < 0.004,
        `${await late.locator("a").getAttribute("title")} fills its label room from 5:30 PM to the 7 PM edge`,
      );
    }

    await sixFortyFive.locator("a").focus();
    const focused = await sixFortyFive.evaluate((node) => {
      const time = node.querySelector("time")?.getBoundingClientRect();
      const chip = node.getBoundingClientRect();
      return time && { time: time.right, chip: chip.right, left: chip.left };
    });
    assert.ok(
      focused && focused.time <= focused.chip && focused.chip <= box.x + box.width + 0.5 && focused.left >= box.x,
      `a focused late chip keeps its time on the track: ${JSON.stringify(focused)}`,
    );
  });

for (const [now, next] of [
  ["2026-11-25T14:40:00Z", "9:00 AM"],
  ["2026-11-25T23:30:00Z", "6:45 PM"],
] as const)
  test(`At 1024 px the Next chip at ${next} shows its whole time and some of its title`, async (t) => {
    const page = await openHome(t, 1024, 900, [], [], dashboard, undefined, { meetings: crowded, now });
    const track = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule-track");
    const chips = track.locator("li.home-schedule-chip");
    await chips.nth(crowded.length - 1).waitFor();
    const box = await track.boundingBox();
    assert.ok(box, "the track is drawn");
    const painted = await paintedChips(chips);
    const [chip] = await paintedChips(track.locator("li.home-schedule-chip[data-next]"));
    assert.ok(chip?.title.startsWith(next), `${next} is Next: ${chip?.title}`);
    assert.ok(chip);
    assert.ok(
      chip.time.right <= chip.link.right + 0.5,
      `${next} keeps its time inside the chip: ${JSON.stringify(chip)}`,
    );
    assert.ok(chip.name.right - chip.name.left >= 12, `${next} shows some of its title: ${JSON.stringify(chip.name)}`);
    assert.ok(chip.hit, `${next} answers the pointer at its time`);
    assert.ok(
      chip.chip.left >= box.x - 0.5 && chip.chip.right <= box.x + box.width + 0.5,
      `${next} stays on the track`,
    );
    for (const other of painted)
      if (other.title !== chip.title) assert.ok(apart(chip.chip, other.chip), `${next} never covers ${other.title}`);
  });

test("Four back-to-back 15-minute meetings each keep a full, reachable line", async (t) => {
  const quarters = [0, 15, 30, 45].map((minute) => ({
    title: `Example check-in ${minute}`,
    start: new Date(Date.parse("2026-11-25T15:00:00Z") + minute * 60_000).toISOString(),
    end: new Date(Date.parse("2026-11-25T15:15:00Z") + minute * 60_000).toISOString(),
  }));
  const page = await openHome(t, 1440, 900, [], [], dashboard, undefined, { meetings: quarters });
  const track = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule-track");
  const chips = track.locator("li.home-schedule-chip");
  await chips.nth(3).waitFor();
  const axis = await track.locator(".home-schedule-hours > li").first().boundingBox();
  assert.ok(axis, "the axis is drawn");
  const painted = await paintedChips(chips);
  for (const [index, chip] of painted.entries()) {
    for (const other of painted.slice(index + 1))
      assert.ok(apart(chip.chip, other.chip), `${chip.title} and ${other.title} never cover each other`);
    assert.ok(
      chip.time.top >= chip.chip.top + chip.border - 0.5 && chip.time.bottom <= chip.chip.bottom - chip.border + 0.5,
      `${chip.title} paints its whole line: ${JSON.stringify(chip)}`,
    );
    assert.ok(chip.hit, `${chip.title} answers the pointer at its time`);
    assert.ok(chip.chip.bottom <= axis.y + 0.5, `${chip.title} stays above the axis`);
  }
});

test("Focusing a long late title at 1366 px keeps the chip and its time on the track", async (t) => {
  const title =
    "Confirm the updated site plan and review the next steps for the office relocation with the leasing team and project leads before the walkthrough";
  const late = crowded.map((meeting, index) => (index === 6 ? { ...meeting, title } : meeting));
  const page = await openHome(t, 1366, 900, [], [], dashboard, undefined, {
    meetings: late,
    now: "2026-11-25T23:30:00Z",
  });
  const track = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule-track");
  const chip = track.locator("li.home-schedule-chip[data-next]");
  await chip.waitFor();
  const box = await track.boundingBox();
  assert.ok(box, "the track is drawn");
  await chip.locator("a").focus();
  const [focused] = await paintedChips(chip);
  assert.ok(focused?.title.endsWith(title), `6:45 PM is Next: ${focused?.title}`);
  assert.ok(focused);
  assert.ok(
    focused.chip.left >= box.x - 0.5 &&
      focused.chip.right <= box.x + box.width + 0.5 &&
      focused.time.left >= box.x &&
      focused.time.right <= focused.link.right + 0.5,
    `the focused chip and its time stay on the track: ${JSON.stringify(focused)}`,
  );
});

test("A late meeting with a short label still covers its start on a wide screen", async (t) => {
  const short = [{ title: "Gym", start: "2026-11-25T23:40:00Z", end: "2026-11-25T23:50:00Z" }];
  const page = await openHome(t, 2560, 1440, [], [], dashboard, undefined, {
    meetings: short,
    now: "2026-11-26T00:30:00Z",
  });
  const track = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule-track");
  const chip = track.locator("li.home-schedule-chip");
  await chip.waitFor();
  const box = await track.boundingBox();
  const edge = await chip.boundingBox();
  assert.ok(box && edge && (edge.x - box.x) / box.width < 10.67 / 12, `5:40 PM lies inside its chip: ${edge?.x}`);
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
