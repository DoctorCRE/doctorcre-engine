import assert from "node:assert/strict";
import test from "node:test";
import axe from "axe-core";
import type { Page } from "playwright";
import { card, dashboard, group, openHome, prepareHomeColumnsArtifact } from "./home-columns-fixture.ts";
import { stepItemProgressFixture } from "./step-item-progress-fixture.ts";

prepareHomeColumnsArtifact();

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Central times 8:00, 10:30, 2:00 and a long 3:30 tour; the clock reads 10:00 AM.
const meetings = [
  { title: "Example Medical Plaza site walk prep", start: "2026-11-25T14:00:00Z", end: "2026-11-25T14:45:00Z" },
  { title: "Example Family Practice LOI review", start: "2026-11-25T16:30:00Z", end: "2026-11-25T17:15:00Z" },
  { title: "Example Dental Group lease markup", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" },
  { title: "Site tour", start: "2026-11-25T21:30:00Z", end: "2026-11-26T00:30:00Z" },
];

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

type Rect = { left: number; right: number; top: number; bottom: number };
const apart = (a: Rect, b: Rect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
const within = (inner: Rect, outer: Rect) =>
  inner.left >= outer.left - 0.5 &&
  inner.right <= outer.right + 0.5 &&
  inner.top >= outer.top - 0.5 &&
  inner.bottom <= outer.bottom + 0.5;

/** The Day Ribbon's scale, its time bars and its meeting chips as painted. */
async function paintedRibbon(page: Page) {
  const schedule = page.getByRole("region", { name: "Day Ribbon" }).locator(".home-schedule");
  await schedule.locator(".home-schedule-track").waitFor();
  return schedule.evaluate((node) => {
    const rect = (element: Element | null | undefined): Rect => {
      if (!element) throw Error("Missing element");
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const answers = (element: Element, box: Rect) =>
      document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)?.closest("a") === element;
    const bars = [...node.querySelectorAll(".home-schedule-bars > a")].map((bar) => ({
      title: bar.getAttribute("title") ?? "",
      box: rect(bar),
      hit: answers(bar, rect(bar)),
      early: bar.hasAttribute("data-early"),
      late: bar.hasAttribute("data-late"),
      next: bar.getAttribute("data-mark") === "next",
      fill: getComputedStyle(bar).backgroundColor,
      arrow: getComputedStyle(bar).clipPath !== "none",
    }));
    const chips = [...node.querySelectorAll(".home-schedule-chips > li")].map((chip) => {
      const link = chip.querySelector("a");
      if (!link) throw Error("Missing chip link");
      const time = rect(chip.querySelector("time"));
      const name = rect(chip.querySelector("a > span:last-child"));
      return {
        title: link.getAttribute("title") ?? "",
        text: chip.textContent ?? "",
        next: chip.hasAttribute("data-next"),
        box: rect(chip),
        link: rect(link),
        time,
        name,
        hit: answers(link, time) && answers(link, name),
        size: Number.parseFloat(getComputedStyle(chip).fontSize),
      };
    });
    return {
      track: rect(node.querySelector(".home-schedule-track")),
      axis: rect(node.querySelector(".home-schedule-hours > li")),
      strip: node.querySelector(".home-schedule-chips") && rect(node.querySelector(".home-schedule-chips")),
      bars,
      chips,
    };
  });
}
type Painted = Awaited<ReturnType<typeof paintedRibbon>>;
const share = (painted: Painted, x: number) => (x - painted.track.left) / (painted.track.right - painted.track.left);

/** Every bar and chip is apart from the others, answers the pointer and shows its whole time and some title. */
function assertReadable({ track, axis, strip, bars, chips }: Painted) {
  for (const [index, bar] of bars.entries()) {
    for (const other of bars.slice(index + 1))
      assert.ok(apart(bar.box, other.box), `the ${bar.title} and ${other.title} bars never cover each other`);
    assert.ok(bar.hit, `the ${bar.title} bar answers the pointer`);
    assert.ok(within(bar.box, track) && bar.box.bottom <= axis.top, `the ${bar.title} bar sits on the scale`);
  }
  assert.ok(strip, "the meetings list under the scale");
  assert.ok(strip.top >= track.bottom, "the meetings list sits below the scale");
  for (const [index, chip] of chips.entries()) {
    for (const other of chips.slice(index + 1))
      assert.ok(apart(chip.box, other.box), `${chip.title} and ${other.title} never cover each other`);
    assert.ok(within(chip.box, strip), `${chip.title} stays in the list: ${JSON.stringify(chip.box)}`);
    assert.ok(within(chip.time, chip.link), `${chip.title} shows its whole time`);
    assert.ok(chip.name.right - chip.name.left >= 12, `${chip.title} shows some of its title`);
    assert.ok(chip.name.right <= chip.link.right + 0.5, `${chip.title} ends its title inside the chip`);
    assert.ok(chip.hit, `${chip.title} answers the pointer on its time and title`);
    assert.ok(chip.size >= 11, `${chip.title} keeps a readable label`);
  }
}

/** Axe's color-contrast violations inside the Day Ribbon. */
async function contrastViolations(page: Page) {
  await page.addScriptTag({ content: axe.source });
  return page.getByRole("region", { name: "Day Ribbon" }).evaluate(async (element) => {
    const run: unknown = Reflect.get(Reflect.get(window, "axe") ?? {}, "run");
    if (typeof run !== "function") throw Error("Missing axe");
    const { violations }: { violations: { nodes: { target: unknown }[] }[] } = await run(element, {
      runOnly: ["color-contrast"],
    });
    return violations.flatMap(({ nodes }) => nodes.map(({ target }) => target));
  });
}

const conference = {
  title: "Example dental conference",
  start: "2026-11-25T06:00:00Z",
  end: "2026-11-26T06:00:00Z",
  all_day: true,
};
const sevenAm = Date.parse("2026-11-25T13:00:00Z");
const dayShare = (at: string) => (Date.parse(at) - sevenAm) / (12 * 3_600_000);

for (const theme of ["light", "dark"] as const)
  test(`The Day Ribbon draws today's meetings as bars on a 7 AM to 7 PM scale and lists them below in ${theme}`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, { theme, meetings });
    const ribbon = page.getByRole("region", { name: "Day Ribbon" });
    const track = ribbon.locator(".home-schedule-track");
    await ribbon.locator(".home-schedule-chips > li").nth(3).waitFor();
    const [ribbonBox, scheduleBox, calendarBox] = await Promise.all([
      ribbon.boundingBox(),
      ribbon.getByRole("region", { name: "Today's Schedule" }).boundingBox(),
      ribbon.getByRole("link", { name: "Open Calendar for today's schedule" }).boundingBox(),
    ]);
    assert.ok(ribbonBox && scheduleBox && calendarBox);
    assert.equal(scheduleBox.width, ribbonBox.width);
    assert.ok(ribbonBox.x + ribbonBox.width - calendarBox.x - calendarBox.width <= 12);
    const painted = await paintedRibbon(page);
    const width = painted.track.right - painted.track.left;
    assert.ok(width > 480, `the scale spans the ribbon: ${width}`);
    assert.equal(painted.track.bottom - painted.track.top, 29, "the scale keeps to its one lane over the list");

    const ticks = track.locator(".home-schedule-hours > li");
    assert.equal(await ticks.count(), 13, "one tick per hour from 7 AM through 7 PM");
    for (let hour = 0; hour <= 12; hour++) {
      const tick = await ticks.nth(hour).boundingBox();
      assert.ok(tick && Math.abs(share(painted, tick.x) - hour / 12) < 0.005, `tick ${hour + 7}:00 at ${tick?.x}`);
    }
    const labels = track.locator(".home-schedule-hours span");
    assert.deepEqual(await labels.allTextContents(), ["7a", "9a", "11a", "1p", "3p", "5p", "7p"]);
    for (const label of await labels.all()) {
      const edge = await label.boundingBox();
      assert.ok(
        edge && edge.x >= painted.track.left - 1 && edge.x + edge.width <= painted.track.right + 1,
        `${await label.textContent()} stays on the scale`,
      );
    }

    assert.equal(painted.bars.length, meetings.length);
    for (const [index, meeting] of meetings.entries()) {
      const bar = painted.bars[index];
      assert.ok(bar, meeting.title);
      assert.ok(
        Math.abs(share(painted, bar.box.left) - dayShare(meeting.start)) < 0.003,
        `${meeting.title} starts on time`,
      );
      assert.ok(
        Math.abs(share(painted, bar.box.right + 1) - dayShare(meeting.end)) < 0.003,
        `${meeting.title} ends on time`,
      );
      assert.match(bar.title, new RegExp(meeting.title));
    }
    assert.deepEqual(
      painted.chips.map(({ text }) => text),
      [
        "8:00 AMExample Medical Plaza site walk prep",
        "Next10:30 AMExample Family Practice LOI review",
        "2:00 PMExample Dental Group lease markup",
        "3:30 PMSite tour",
      ],
    );
    assert.deepEqual(
      painted.bars.map(({ next }) => next),
      [false, true, false, false],
      "the Next meeting's bar is marked too",
    );
    assert.notEqual(painted.bars[1]?.fill, painted.bars[2]?.fill, "the Next bar stands apart from the others");
    assertReadable(painted);

    const now = await track.locator(".home-schedule-now").boundingBox();
    assert.ok(now, "today's ribbon draws the current time");
    assert.ok(Math.abs(share(painted, now.x + now.width / 2) - 0.25) < 0.005, `10:00 AM marks a quarter in: ${now.x}`);
    for (const mark of [
      ".home-schedule-now",
      '.home-schedule-bars > a[data-mark="next"]',
      ".home-schedule-bars > a:not([data-mark])",
    ])
      assert.ok((await contrastBehind(page, mark)) >= 3, `${mark} stands out from the ribbon`);
    assert.deepEqual(await contrastViolations(page), []);
    assert.ok(await ribbon.evaluate((node) => node.scrollWidth <= node.clientWidth));

    await ribbon.locator(".home-schedule-chips a").first().focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest(".home-schedule-bars")),
      null,
      "the keyboard stops at each meeting's chip, not its bar",
    );
  });

for (const theme of ["light", "dark"] as const)
  test(`A day with no meetings keeps the 48px Day Ribbon with no bars or list in ${theme}`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, { theme, meetings: [] });
    const ribbon = page.getByRole("region", { name: "Day Ribbon" });
    await ribbon.getByText("Nothing scheduled today.").waitFor();
    assert.equal(await ribbon.evaluate((node) => node.getBoundingClientRect().height), 48);
    assert.equal(await ribbon.locator(".home-schedule-bars > a, .home-schedule-chips").count(), 0);
    const scale = await ribbon.locator(".home-schedule-track").boundingBox();
    assert.equal(scale?.height, 47, "the scale fills the ribbon above its rule");
  });

test("Tomorrow's ribbon places meetings on the same scale, all-day ones before it, without a current-time mark", async (t) => {
  const tomorrow = meetings.map((meeting) => ({
    ...meeting,
    start: meeting.start.replace("2026-11-25", "2026-11-26"),
    end: meeting.end.replace("2026-11-26", "2026-11-27").replace("2026-11-25", "2026-11-26"),
  }));
  const page = await openHome(t, 1440, 900, [], [], dashboard, {
    meetings: [...tomorrow, { ...conference, start: "2026-11-26T06:00:00Z", end: "2026-11-27T06:00:00Z" }],
    agenda: { agenda_day: "tomorrow", agenda_date: "2026-11-26" },
  });
  const schedule = page.getByRole("region", { name: "Tomorrow's Schedule" });
  await schedule.locator(".home-schedule-chips > li").nth(3).waitFor();
  const painted = await paintedRibbon(page);
  assert.equal(painted.bars.length, 4);
  assert.equal(painted.chips.length, 4);
  assert.deepEqual(
    await schedule.getByRole("list", { name: "All day and tours" }).getByRole("listitem").allTextContents(),
    ["All dayExample dental conference"],
  );
  const second = painted.bars[1];
  assert.ok(second && Math.abs(share(painted, second.box.left) - 3.5 / 12) < 0.003, "10:30 AM sits 3.5 hours in");
  assert.equal(await schedule.locator(".home-schedule-now").count(), 0);
});

// A crowded day in Central time: two starts before 7 AM, two at 9 AM, 10:30 then 11, and 6:45 PM then 8 PM.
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
  test(`A crowded Day Ribbon keeps every meeting's bar and chip apart, reachable and readable in ${theme}`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, { theme, meetings: crowded });
    await page
      .locator(".home-schedule-chips > li")
      .nth(crowded.length - 1)
      .waitFor();
    const painted = await paintedRibbon(page);
    assert.equal(painted.bars.length, crowded.length);
    assert.equal(painted.chips.length, crowded.length);
    assertReadable(painted);

    const [early, walk, nineA, nineB, , , late, gym] = painted.bars;
    assert.ok(early && walk && nineA && nineB && late && gym);
    for (const bar of [early, walk])
      assert.ok(bar.early && Math.abs(bar.box.left - painted.track.left) < 0.5, `${bar.title} marks 7 AM`);
    assert.ok(Math.abs(nineA.box.left - nineB.box.left) < 0.5, "both 9 AM bars start at 9 AM");
    assert.ok(
      Math.abs(share(painted, late.box.left) - 11.75 / 12) < 0.003,
      `6:45 PM is drawn at 6:45 PM: ${late.box.left}`,
    );
    assert.deepEqual(
      painted.bars.map(({ arrow }) => arrow),
      painted.bars.map(({ early: before, late: after }) => before || after),
      "only a meeting past either end of the scale gets an arrow end",
    );
    for (const bar of [late, gym])
      assert.ok(bar.late && Math.abs(bar.box.right + 1 - painted.track.right) < 0.5, `${bar.title} runs to 7 PM`);
    assert.deepEqual(await contrastViolations(page), []);
  });

const quarterHours = (starts: string[]) =>
  starts.map((start, index) => ({
    title: `Example check-in ${index + 1}`,
    start,
    end: new Date(Date.parse(start) + 15 * 60_000).toISOString(),
  }));

test("Four back-to-back 15-minute meetings each keep a bar and a full chip", async (t) => {
  const quarters = quarterHours(["15:00", "15:15", "15:30", "15:45"].map((time) => `2026-11-25T${time}:00Z`));
  const page = await openHome(t, 1440, 900, [], [], dashboard, { meetings: quarters });
  await page.locator(".home-schedule-chips > li").nth(3).waitFor();
  const painted = await paintedRibbon(page);
  assert.equal(new Set(painted.bars.map(({ box }) => box.top)).size, 1, "back-to-back quarters share one lane");
  for (const [index, bar] of painted.bars.slice(1).entries())
    assert.ok(bar.box.left - (painted.bars[index]?.box.right ?? 0) >= 0.5, `${bar.title} keeps air before it`);
  assertReadable(painted);
  assert.deepEqual(
    painted.chips.map(({ text }) => text),
    [
      "9:00 AMExample check-in 1",
      "9:15 AMExample check-in 2",
      "9:30 AMExample check-in 3",
      "9:45 AMExample check-in 4",
    ],
  );
});

const changeover = quarterHours(
  ["21:30", "22:00", "23:30", "00:45"].map((time, index) => `2026-11-${index < 3 ? 25 : 26}T${time}:00Z`),
);
for (const [now, next] of [
  ["2026-11-25T23:29:00Z", "5:30 PM"],
  ["2026-11-25T23:30:00Z", "6:45 PM"],
] as const)
  test(`Across the changeover to ${next} as Next, every late-afternoon meeting stays readable and reachable`, async (t) => {
    const page = await openHome(t, 1440, 900, [], [], dashboard, { meetings: changeover, now });
    await page.locator(".home-schedule-chips > li").nth(3).waitFor();
    const painted = await paintedRibbon(page);
    assertReadable(painted);
    assert.deepEqual(
      painted.chips.map((chip) => chip.next && chip.text.startsWith(`Next${next}`)),
      changeover.map((_, index) => index === (next === "5:30 PM" ? 2 : 3)),
    );
    assert.ok(painted.chips[1]?.text.startsWith("4:00 PM"), "the 4 PM meeting keeps its chip");
  });

const workday = [
  conference,
  { title: "Example Ortho budget review", start: "2026-11-25T15:00:00Z", end: "2026-11-25T15:30:00Z" },
  { title: "Example lunch with the landlord", start: "2026-11-25T18:00:00Z", end: "2026-11-25T19:00:00Z" },
  { title: "Example late landlord call", start: "2026-11-26T00:45:00Z", end: "2026-11-26T01:15:00Z" },
];
for (const [now, next] of [
  ["2026-11-25T14:40:00Z", "9:00 AM"],
  ["2026-11-25T23:30:00Z", "6:45 PM"],
] as const)
  test(`At 1024 px beside an all-day meeting, the ${next} Next chip and the rest show their whole times and titles`, async (t) => {
    const page = await openHome(t, 1024, 900, [], [], dashboard, { meetings: workday, now });
    const ribbon = page.getByRole("region", { name: "Day Ribbon" });
    await ribbon.locator(".home-schedule-chips > li").nth(2).waitFor();
    const painted = await paintedRibbon(page);
    assert.ok(painted.track.right - painted.track.left >= 160, "the scale keeps its width beside the all-day meeting");
    assertReadable(painted);
    assert.ok(painted.chips.find(({ next: isNext }) => isNext)?.text.startsWith(`Next${next}`), `${next} is Next`);
    assert.ok(await ribbon.evaluate((node) => node.scrollWidth <= node.clientWidth), "nothing runs past the ribbon");
  });

test("Focusing a long late title at 1366 px keeps its chip and time in the list", async (t) => {
  const title =
    "Confirm the updated site plan and review the next steps for the office relocation with the leasing team and project leads before the walkthrough";
  const late = crowded.map((meeting, index) => (index === 6 ? { ...meeting, title } : meeting));
  const page = await openHome(t, 1366, 900, [], [], dashboard, {
    meetings: late,
    now: "2026-11-25T23:30:00Z",
  });
  const chip = page.locator(".home-schedule-chips > li[data-next]");
  await chip.locator("a").focus();
  const painted = await paintedRibbon(page);
  const focused = painted.chips.find(({ next }) => next);
  assert.ok(focused?.title.endsWith(title), `6:45 PM is Next: ${focused?.title}`);
  assertReadable(painted);
  assert.ok(
    await chip
      .locator("a")
      .evaluate((node) => node === document.activeElement && getComputedStyle(node).outlineStyle !== "none"),
    "the focused chip shows its focus ring",
  );
});

for (const width of [320, 390] as const)
  for (const theme of ["light", "dark"] as const)
    test(`A ${width} px phone shows the Next meeting whole and readable in ${theme}`, async (t) => {
      const page = await openHome(t, width, 844, [], [], dashboard, { theme, meetings: crowded });
      const next = page.locator(".home-day-ribbon .home-next-meeting");
      await next.locator("time").waitFor();
      assert.equal(await next.locator("time").textContent(), "10:30 AM");
      const fits = await next.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const time = node.querySelector("time")?.getBoundingClientRect();
        return Boolean(time && time.left >= box.left && time.right <= box.right) && box.right <= window.innerWidth;
      });
      assert.ok(fits, "the Next strip keeps its time inside the screen");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(await contrastViolations(page), []);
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
  const page = await openHome(t, 1440, 900, [], [], home(), {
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
    await focus.getByRole("heading", { name: /Follow up on the old sample/ }).waitFor();
    assert.ok(await fits(), "the follow-up needs no scrolling");
    for (const name of ["Mark done", "Snooze", "Drop card"]) await inView(name);

    await moves.getByRole("button", { name: /Demo Coastal Ortho/ }).click({ position: { x: 8, y: 8 } });
    await page.locator(".home-outreach").waitFor();
    assert.ok(await fits(), "the reach-out needs no scrolling");
    const send = await focus.getByRole("link", { name: "Open in Mail" }).boundingBox();
    assert.ok(send && send.y + send.height <= height, `Open in Mail shows at ${send?.y}`);
  });

test("Home's Territory Radar link opens the current Central week's paper across the Sunday night to Monday rollover", async (t) => {
  for (const [today, now, week, label] of [
    ["2026-11-29", "2026-11-30T05:30:00Z", "2026-11-23", "Week of Nov 23"],
    ["2026-11-30", "2026-11-30T06:30:00Z", "2026-11-30", "Week of Nov 30"],
  ] as const) {
    const page = await openHome(t, 1366, 900, undefined, undefined, undefined, {
      now,
      configure: async (page) => {
        await page.route("**/api/engine/home/today", (route) =>
          route.fulfill({
            json: {
              ok: true,
              schema_version: "home-today.v1",
              today,
              viewer: null,
              meetings: { state: "ready", items: [] },
            },
          }),
        );
      },
    });
    const link = page.locator(".home-radar-link");
    assert.equal(await link.getAttribute("href"), `/territory-radar?week=${week}`, today);
    assert.match((await link.textContent()) ?? "", new RegExp(label));
  }
});
