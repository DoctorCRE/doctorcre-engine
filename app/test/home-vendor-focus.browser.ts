import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import type { Choice, FocusIntro, FocusMeeting, VendorFocusRead } from "../src/ui/home/vendor-focus.tsx";
import { chromium, returnToTab } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";
import { homeReminder, homeReminderDashboard } from "./fixtures/home-reminder.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-focus-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const person = (n: number) => ({
  id: id(n),
  contact_id: id(n + 100),
  name: "Copper Studio " + n + (n === 3 ? " Long Name ".repeat(12) : ""),
  contact_name: "Sample " + n,
});
const vendor = (n: number) => ({ href: "/vendors?record=" + id(n), label: person(n).name });
function meeting(n: number): FocusMeeting {
  return {
    target: { kind: "vendor_meeting", vendor_id: id(n), contact_id: id(n + 100), version: "a".repeat(64) },
    people: [person(n)],
    source_links: [vendor(n)],
    why: { want_to_meet: true, reason: "want_to_meet", relationship_level: 2, opportunity: false, last_contact: null },
    slot: { start: "2026-12-16T14:30:00Z", end: "2026-12-16T15:00:00Z", meal: "coffee" },
    other: { kind: "met", day: "2026-12-04" },
  };
}
function intro(n: number): FocusIntro {
  const client = n === 11;
  const peer = { id: id(n + 20), contact_id: id(n + 120) };
  const service = { slug: "lender", label: "Lender" };
  const market = { id: id(44), name: "Lantern" };
  return {
    target: {
      kind: "vendor_intro",
      vendor_id: id(n),
      contact_id: id(n + 100),
      version: "b".repeat(64),
      peer: client
        ? { ...peer, kind: "client", deal_id: id(77), todo: "financing_prework" }
        : { ...peer, kind: "vendor" },
    },
    people: [person(n), person(n + 20)],
    source_links: [vendor(n), client ? { href: "/deals?deal=" + id(77), label: "Test clinic" } : vendor(n + 20)],
    why: client
      ? { kind: "client", market, service, phase: "Research", need: "Financing pre-work" }
      : { kind: "vendor", services: [service, { slug: "title", label: "Title" }], territory: market, both_refer: true },
  };
}
const mailCard = (n: number, urgent: boolean) => ({
  ...step(n),
  task_category: urgent ? "Deals" : "Vendor Nurture",
  source_type: "email_proposal",
  kind_label: "Reply draft",
  primary_action: "Open",
  tile: "inbox",
  item_id: "reply_draft:" + id(n),
  card_id: "reply_draft:" + id(n),
  action_id: null,
  action_version: null,
  reply_draft_id: id(n),
  reply_draft_status: "pending",
  title: "Review sample reply " + n,
  merged_source_ids: [id(n), id(n + 1)],
  suggestions: [
    { id: id(n + 1), kind: "phase_move", activity_kind: "email", activity_id: id(91), routing_revision: "0" },
  ],
  ...(urgent && { urgent_mail_ids: [id(n), id(n + 1)] }),
});
const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const start = "Start Two for Tuesdays";
const wrap = "Wrap Two for Tuesdays";
const auto = "2026-12-15T15:00:00Z";
const afternoon = "2026-12-15T19:00:00Z";
const step = (n: number) => ({
  ...homeReminder,
  item_id: "next_action:" + id(n),
  card_id: "next_action:" + id(n),
  source_id: id(n),
  action_id: id(n),
  deal_id: null,
  open_url: null,
  merged_source_ids: [id(n)],
  title: "Follow up " + n,
  task_category: "Vendor Hunt",
  vendor_party_id: id(n),
  due_on: null,
});
async function open(
  t: TestContext,
  options: {
    width?: number;
    height?: number;
    actor?: string;
    now?: string;
    search?: string;
    readOnly?: boolean;
    empty?: boolean;
    outreach?: boolean;
    noMarketing?: boolean;
    missing?: Promise<void>;
    prior?: VendorFocusRead["disposition"];
  } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { width = 1440, height = 900, actor = "joe", now = auto, search = "" } = options;
  const p = await browser.newPage({ viewport: { width, height }, hasTouch: width === 390, reducedMotion: "reduce" });
  p.setDefaultTimeout(5000);
  await p.clock.setFixedTime(new Date(now));
  await p.addInitScript(() => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: "dark", walkthroughSeen: { joe: true, dell: true } }),
    );
    document.addEventListener(
      "click",
      (event) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null;
        if (link?.href.startsWith("mailto:")) {
          event.preventDefault();
          document.body.dataset.mail = link.href;
        }
      },
      true,
    );
  });
  function initialDisposition(): VendorFocusRead["disposition"] {
    return options.prior ?? null;
  }
  const mail: Record<string, unknown>[] = [];
  const choices: Choice[] = [];
  const reads: string[] = [];
  const marketing: string[] = [];
  const drops: unknown[] = [];
  const notes: string[] = [];
  const state = {
    now,
    meetings: options.empty ? [] : [1, 2, 3, 4],
    intros: options.empty ? [] : [11, 12, 13, 14],
    steps: options.empty ? [] : [50, 51, 52, 53, 54, 55],
    mail,
    choices,
    reads,
    marketing,
    drops,
    notes,
    batches: 0,
    held: false,
    failExit: false,
    failRead: false,
    failPosts: false,
    approvedPost: false,
    notice: false,
    marketingWrites: 0,
    failDashboard: false,
    unavailable: false,
    disposition: initialDisposition(),
    invited: 0,
    firstMeeting: meeting(1),
  };
  await p.route("**/auth/session", (r) =>
    r.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: actor }, csrf_token: "synthetic", read_only: options.readOnly },
    }),
  );
  await p.route(
    (u) => u.pathname === "/" && u.searchParams.has("mode"),
    async (r) => {
      const response = await r.fetch();
      await r.fulfill({
        response,
        body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
      });
    },
  );
  if (options.outreach)
    await p.route("**/api/engine/lead-management/outreach/daily-batch", (r) => {
      state.batches++;
      return r.fulfill({
        json: {
          schema_version: "lead-daily-outreach.v1",
          date: "2026-12-15",
          state: "ready",
          preview_fingerprint: "a".repeat(64),
          approved: 0,
          drafts: [
            {
              enrollment_id: id(301),
              profile_id: id(401),
              name: "Sage Example",
              vertical: "dental",
              city: "Sample City",
              sequence_name: "Dentistry",
              reason: "First office",
              touches: [1, 2, 3].map((step_order) => ({
                step_order,
                delay_days: (step_order - 1) * 7,
                subject: "Office plans",
                body: "Could we talk?",
              })),
            },
          ],
        },
      });
    });
  await p.route("**/api/engine/calendar/critical-dates", (r) =>
    r.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await p.route("**/api/engine/home/inbox?*", (r) =>
    r.fulfill(
      state.failDashboard
        ? { status: 503 }
        : {
            json: {
              ...homeReminderDashboard,
              home_mark_drop: true,
              home_proposal_drop: true,
              reminders: { count: state.steps.length, items: state.steps.map(step) },
              inbox: { count: state.mail.length, items: state.mail },
              doc_notes: { cleared: [], directions: [] },
              inquiry_count: options.empty ? 0 : 1,
            },
          },
    ),
  );
  await p.route("**/api/engine/home/cards/drop", (r) => {
    const body = r.request().postDataJSON();
    state.drops.push(body);
    state.mail = state.mail.filter((card) => card.item_id !== body.item_id);
    return r.fulfill({
      json: {
        ok: true,
        card_id: body.card_id,
        item_id: body.item_id,
        dropped: { draft_id: body.draft.id, proposal_ids: [id(81)] },
      },
    });
  });
  await p.route("**/mcp", (r) => {
    const call = r.request().postDataJSON();
    const { name, arguments: args } = call.params;
    const source_activity = { id: id(91), kind: "email", subject: "Sample plan" };
    const payload =
      name === "read-engine-home-draft"
        ? {
            draft_id: args.id,
            version: 1,
            status: "pending",
            managed_sender: { state: "ready", sender: "reply@example.test" },
            to: "sample@example.test",
            cc: "partner@example.test",
            subject: "Sample plan",
            body: "Check the plans.",
            attachments: [],
            source_activity,
            thread: [
              {
                activity_id: id(91),
                happened_at: auto,
                sender_name: "Sample",
                body: "Please review the plans. ".repeat(250),
                folded: null,
              },
            ],
          }
        : name === "read-engine-home-proposal"
          ? {
              proposal_id: args.id,
              kind: "phase_move",
              target_name: "Sample clinic",
              to_phase: "Legal",
              evidence: "A lease draft arrived.",
              source_activity,
              thread: [],
            }
          : { ok: true, items: [] };
    return r.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await p.route("**/api/engine/home/held-steps", (r) => r.fulfill({ json: { automatic_resolutions: [] } }));
  await p.route("**/api/engine/doc/deal-decisions", (r) => r.fulfill({ status: 404 }));
  await p.route("**/api/engine/lead-management/outreach/partner-cc", (r) =>
    r.fulfill({ json: { cc: "partner@example.test" } }),
  );
  await p.route("**/api/engine/doc/home-notes", (r) => {
    state.notes.push(r.request().postData() ?? "");
    if (state.notice) state.notice = false;
    else state.meetings.shift();
    return r.fulfill({ status: 202, json: { turn_id: id(91), conversation_id: id(92) } });
  });
  await p.route("**/api/engine/home/vendor-focus**", async (r) => {
    const request = r.request(),
      url = new URL(request.url()),
      params = url.searchParams;
    if (options.missing) {
      await options.missing;
      return r.fulfill({ status: 404 });
    }
    if (url.pathname.endsWith("/draft")) {
      if (state.held) return r.fulfill({ status: 409 });
      const target = JSON.parse(params.get("target") ?? "{}");
      if (target.vendor_id === id(1) && target.version !== state.firstMeeting.target.version)
        return r.fulfill({ status: 409 });
      const contacts = [target.contact_id, ...(target.peer ? [target.peer.contact_id] : [])];
      return r.fulfill({
        json: {
          to: contacts.map((contact_id, i) => ({
            contact_id,
            name: "Sample " + i,
            email: "person" + i + "@example.test",
          })),
          subject: state.firstMeeting.slot ? "Coffee & lunch" : "New invitation",
          body: state.firstMeeting.slot?.start.startsWith("2026-12-17")
            ? "Could I join you on Thursday?"
            : "Could I join you on Wednesday?",
        },
      });
    }
    if (request.method() === "POST") {
      const choice: Choice = request.postDataJSON();
      state.choices.push(choice);
      if (choice.action === "exit" || choice.action === "wrap") {
        state.disposition = choice.action;
        if (state.failExit) return r.abort();
      } else if (choice.action === "invited") state.invited = 1;
      else if (choice.action === "skip" && choice.target.kind === "vendor_meeting")
        state.meetings = state.meetings.filter((n) => id(n) !== choice.target.vendor_id);
      else if (choice.action === "not_fit" || choice.action === "introduced" || choice.action === "skip")
        state.intros = state.intros.filter((n) => id(n) !== choice.target.vendor_id);
      return r.fulfill({ json: { action: choice.action, day: choice.day } });
    }
    state.reads.push(url.search);
    if (state.failRead) return r.fulfill({ status: 503 });
    const page = (values: number[], key: string) => values.slice(params.has(key) ? 3 : 0, params.has(key) ? 6 : 3);
    const data: VendorFocusRead = {
      day: now.slice(0, 10),
      now: state.now,
      disposition: state.disposition,
      active: true,
      progress: { meetings: state.invited, intros: 4, follow_ups: 0 },
      quiet_excluded: [],
      directions: [],
      notifications: {
        meetings: state.notice
          ? [
              {
                turn_id: id(95),
                conversation_id: id(96),
                state: "question",
                note: "Use Thursday",
                text: "What time on Thursday?",
                source_href: vendor(1).href,
              },
            ]
          : [],
        intros: [],
      },
      meetings: state.unavailable
        ? { unavailable: true }
        : {
            items: page(state.meetings, "meetings_after").map((n) => (n === 1 ? state.firstMeeting : meeting(n))),
            next: state.meetings.length > 3 && !params.has("meetings_after") ? "more" : null,
          },
      intros: {
        items: page(state.intros, "intros_after").map(intro),
        next: state.intros.length > 3 && !params.has("intros_after") ? "more" : null,
      },
    };
    return r.fulfill({ json: params.get("entry") === "auto" && state.disposition ? { ...data, active: false } : data });
  });
  await p.route("**/api/engine/marketing/**", (r) => {
    const url = new URL(r.request().url());
    state.marketing.push(url.pathname);
    if (r.request().method() !== "GET") state.marketingWrites++;
    const name = url.pathname.split("/").at(-1);
    if (state.failPosts && name === "queue") return r.fulfill({ status: 503 });
    const posts = (options.noMarketing ? [] : [true, true, false]).map((can_review, i) => ({
      id: id(61 + i),
      can_review,
      owner: i === 0 ? "company" : "partner",
      status: i === 0 && state.approvedPost ? "scheduled" : "drafted",
      scheduled_at: auto,
      paused_at: null,
      visual_revisions:
        i === 1
          ? [
              {
                id: id(67),
                position: 1,
                document_id: id(68),
                note: "Try another crop",
                annotations: [],
                requested_at: auto,
                status: "open",
                replaced_document_id: null,
                resolved_at: null,
              },
            ]
          : [],
      approved_latest: i === 0 && state.approvedPost,
    }));
    const lesson = {
      item_id: id(70),
      version: 2,
      title: "Sample lesson",
      notes: null,
      private_to_user_id: null,
      status: "proposed",
    };
    return r.fulfill({
      json:
        name === "queue"
          ? { posts }
          : name === "brain"
            ? { pending: [] }
            : name === "week"
              ? { lessons: { revisions: options.noMarketing ? [] : [lesson] } }
              : { ads: [{ status: "draft" }], can_approve: !options.noMarketing },
    });
  });
  await p.goto(server.origin + "/?mode=live" + search);
  return { p, state };
}

test("Tuesday merges the full queue, expands once, keeps Mail review through capture and counts only a report", async (t) => {
  const { p, state } = await open(t);
  await button(p, "Draft meeting invite").click();
  assert.match(state.reads[0] ?? "", /entry=auto/);
  await p.getByText(/Other partner met on Dec 4/).waitFor();
  await p.getByText("Intros 4/3", { exact: true }).waitFor();
  await p.getByText(/partner@example.test/).waitFor();
  const list = p.locator(".home-move-list");
  assert.equal(await list.getByText(/^Follow up/).count(), 5);
  assert.equal(await list.getByText(/Copper Studio/).count(), 6);
  assert.equal(await list.getByRole("link", { name: /Inquiries/ }).count(), 1);
  await button(p, "+ More vendors").click();
  await list.getByText("Follow up 55").waitFor();
  await button(p, "+ More vendors").waitFor({ state: "hidden" });
  assert.equal(state.marketing.length, 4);
  const body = p.getByRole("textbox", { name: "Message" });
  await body.fill("Coffee at 8:30? & lunch");
  await button(p, "Open in Mail").click();
  await p.locator("body[data-mail]").waitFor();
  const mail = new URL((await p.locator("body").getAttribute("data-mail")) ?? "");
  assert.equal(mail.pathname, "person0@example.test");
  assert.equal(mail.searchParams.get("cc"), "partner@example.test");
  assert.equal(mail.searchParams.get("body"), "Coffee at 8:30? & lunch");
  state.meetings.shift();
  await returnToTab(p);
  await list.getByText("Copper Studio 1", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await body.inputValue(), "Coffee at 8:30? & lunch");
  await p.getByText(/Meetings 0\/3/).waitFor();
  assert.equal(state.choices.length, 0);
  await button(p, "I sent the invite").click();
  await p.getByText(/Meetings 1\/3/).waitFor();
  assert.deepEqual(
    state.choices.map((c) => ("target" in c ? c.target : null)),
    [meeting(1).target],
  );
  await p.reload();
  await p.getByText(/Meetings 1\/3/).waitFor();
});

test("both kinds of intro use one joint draft, recheck holds, and a note advances one suggestion", async (t) => {
  const { p, state } = await open(t, { actor: "dell" });
  await button(p, "Draft meeting invite").waitFor();
  await p.getByRole("textbox", { name: "Ask Doc" }).fill("Defer until Friday");
  await button(p, "Leave note & clear").click();
  await p.getByRole("heading", { name: /Copper Studio 2/ }).waitFor();
  assert.deepEqual(JSON.parse(state.notes[0] ?? "{}").target, meeting(1).target);
  for (const n of [11, 12]) {
    await button(p, new RegExp("^Copper Studio " + n + " ")).click();
    await p.getByText("Why this intro").waitFor();
    assert.equal(await p.locator(".home-focus a[href='" + intro(n).source_links[1]?.href + "']").count(), 1);
    await button(p, "Draft warm intro").click();
    await p.getByText("Both recipients will see each other's address").waitFor();
    state.held = n === 12;
    await p.locator("body").evaluate((el) => el.removeAttribute("data-mail"));
    await button(p, "Open in Mail").click();
    if (state.held) {
      await p.getByText(/Mail stayed closed/).waitFor();
      assert.equal(await p.locator("body").getAttribute("data-mail"), null);
      await button(p, "Not a fit").click();
    } else {
      await p.locator("body[data-mail]").waitFor();
      assert.match(
        (await p.locator("body").getAttribute("data-mail")) ?? "",
        /^mailto:person0@example.test,person1@example.test\?/,
      );
      await button(p, "I made the intro").click();
    }
  }
  await p.getByRole("heading", { name: /Copper Studio (2|13)/ }).waitFor();
  assert.deepEqual(
    state.choices.map((c) => c.action),
    ["introduced", "not_fit"],
  );
});

test("instant exit survives uncertain save and reload, manual restart, expiry and wrap", async (t) => {
  const { p, state } = await open(t);
  await button(p, "Start 2-hour timer").click();
  await p.reload();
  await button(p, "Stop timer").waitFor();
  state.now = "2026-12-15T17:01:00Z";
  await p.clock.setFixedTime(new Date(state.now));
  await returnToTab(p);
  await p.getByText("Time's up").waitFor();
  assert.equal(state.choices.length, 0);
  state.failExit = true;
  await button(p, /All Home/).click();
  await button(p, start).waitFor();
  await button(p, "Check outcome").waitFor();
  assert.equal(state.choices.length, 1);
  await p.reload();
  state.failExit = false;
  const retried = p.waitForResponse((r) => r.url().endsWith("vendor-focus") && r.request().method() === "POST");
  await button(p, "Check outcome").click();
  await retried;
  await button(p, "Check outcome").waitFor({ state: "hidden" });
  assert.deepEqual(state.choices[0], state.choices[1]);
  await button(p, start).click();
  await button(p, "Start 2-hour timer").waitFor();
  await button(p, wrap).click();
  await p.getByText(/Two for Tuesdays wrapped/).waitFor();
  await p.reload();
  await button(p, start).waitFor();
  assert.equal(await button(p, wrap).count(), 0);
});

test("manual Marketing alone, per-source recovery and no marketing writes", async (t) => {
  const { p, state } = await open(t, { now: "2026-12-15T13:00:00Z", empty: true });
  await button(p, start).waitFor();
  assert.deepEqual(state.reads, []);
  state.failPosts = true;
  state.unavailable = true;
  await button(p, start).click();
  await p
    .getByText(/Meetings unavailable/)
    .first()
    .waitFor();
  await p.getByText(/Posts unavailable/).waitFor();
  const list = p.locator(".home-move-list");
  await expect(list.getByText(/^Checking /)).toHaveCount(0);
  await expect(list.locator("a")).toHaveText(["Review guidance (1)", "Review ads (1)"]);
  state.failPosts = false;
  await p
    .getByText(/Posts unavailable/)
    .locator("..")
    .getByRole("button", { name: "Retry" })
    .click();
  await p.getByRole("link", { name: "Review posts (2)" }).waitFor();
  assert.equal(
    await p.getByRole("link", { name: "Review posts (2)" }).getAttribute("href"),
    "/marketing?post=" + id(61),
  );
  assert.equal(await p.getByRole("heading", { name: "Set meetings" }).count(), 0);
  state.approvedPost = true;
  await returnToTab(p);
  const held = p.getByRole("link", { name: /Review posts \(1\).*Image revision pending/ });
  assert.equal(await held.getAttribute("href"), "/marketing");
  assert.equal(state.marketingWrites, 0);
  assert.equal(state.choices.length, 0);
});
for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [1920, 1080],
  [390, 844],
] as const) {
  test("Tuesday fits all palettes at " + width, async (t) => {
    const { p } = await open(t, { width, height });
    const row = button(p, "Copper Studio 1");
    await row.waitFor();
    if (width === 390) await row.click();
    for (const [theme, assist] of [
      ["dark", "off"],
      ["light", "off"],
      ["dark", "on"],
    ] as const) {
      await p.evaluate(
        ([theme, colorAssist]) => Object.assign(document.documentElement.dataset, { theme, colorAssist }),
        [theme, assist],
      );
      await button(p, "Draft meeting invite").waitFor();

      assert.ok(
        await p.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            (innerWidth === 390 || document.documentElement.scrollHeight <= innerHeight + 1),
        ),
      );
      assert.ok(
        await button(p, "Draft meeting invite").evaluate(
          (el) => el.getBoundingClientRect().height >= (innerWidth === 390 ? 44 : 28),
        ),
      );
    }
    if (width === 390) {
      await p
        .getByRole("dialog")
        .getByRole("button", { name: /All Home/ })
        .waitFor();
      await button(p, "Back").click();
      assert.ok(await row.evaluate((el) => el === document.activeElement));
    } else {
      await row.press("Enter");
      await p.waitForFunction(() => document.activeElement?.matches(".v2-pane-title"));
    }
  });
}

test("live urgent mail counts a bundle once, preserves the selection and drops only vendor review members", async (t) => {
  const { p, state } = await open(t);
  await button(p, "Copper Studio 2").click();
  state.mail = [mailCard(80, false), mailCard(82, true)];
  await returnToTab(p);
  await button(p, /All Home.*1 urgent deal email/).waitFor();
  await p.getByRole("heading", { name: "Copper Studio 2" }).waitFor();
  await button(p, /Review sample reply 80/).click();
  const pane = p.getByRole("region", { name: "Selected move" });
  await pane.getByRole("button", { name: "Send reply", exact: true }).waitFor();
  await pane.getByRole("button", { name: "Drop card", exact: true }).click();
  await button(p, /Review sample reply 80/).waitFor({ state: "hidden" });
  assert.equal(state.drops.length, 1);
  assert.partialDeepStrictEqual(state.drops[0], { draft: { id: id(80), version: 1 }, proposals: [{ id: id(81) }] });
  assert.equal(state.choices.length, 0);
  await button(p, /All Home.*1 urgent deal email/).waitFor();
  state.failDashboard = true;
  await p.clock.setFixedTime(new Date("2026-12-15T15:01Z"));
  await returnToTab(p);
  await button(p, /All Home.*Unavailable/).waitFor();
});

test("direct links, Cover and read-only Home leave the private queue alone", async (t) => {
  for (const options of [{ search: "&card=next_action:" + id(50) }, { readOnly: true }, { search: "&cover=other" }]) {
    const { p, state } = await open(t, options);
    await p
      .locator("body")
      .getByText(/Follow up 50|Cover unavailable|covered|Covering|Back to my Home/i)
      .first()
      .waitFor();
    assert.equal(state.reads.length, 0);
    if (options.readOnly || options.search?.includes("cover")) assert.equal(await button(p, start).count(), 0);
    await p.close();
  }
});
test("a late Tuesday refusal leaves ordinary moves available and in place", async (t) => {
  for (const width of [390, 1440]) {
    const missing = Promise.withResolvers<void>();
    const { p } = await open(t, { width, missing: missing.promise });
    const move = button(p, /Follow up 50/).first();
    await p.getByText("Some Doc work status is unavailable.").waitFor();
    await p.getByText("Doc's handled updates are unavailable right now.").waitFor();
    const before = await move.boundingBox();
    assert.ok(before);
    missing.resolve();
    await p.getByText(/Two for Tuesdays unavailable/).waitFor();
    assert.equal((await move.boundingBox())?.y, before.y);
    await p.close();
  }
});
test("Start Two for Tuesdays appears only on a Central-time Tuesday", async (t) => {
  for (const [now, shown] of [
    ["2026-12-15T05:30:00Z", false],
    [afternoon, true],
  ] as const) {
    const { p } = await open(t, { now });
    await p.getByText("Doc's read", { exact: true }).waitFor();
    await button(p, /Follow up 50/)
      .first()
      .waitFor();
    assert.equal(await button(p, start).count(), Number(shown), now);
    await p.close();
  }
});
test("a Tuesday Start that failed offers no Retry after Central midnight", async (t) => {
  const { p, state } = await open(t, { now: "2026-12-16T05:58:00Z" });
  const error = p.locator(".vendor-error").filter({ hasText: "Two for Tuesdays unavailable" });
  state.failRead = true;
  await button(p, start).click();
  await error.getByRole("button", { name: "Retry" }).waitFor();
  state.failRead = false;
  state.now = "2026-12-16T06:01:00Z";
  await p.clock.setFixedTime(new Date(state.now));
  const refresh = p.waitForResponse((r) => r.url().includes("home/inbox?"));
  await returnToTab(p);
  await refresh;
  await error.waitFor({ state: "detached" });
  assert.equal(await button(p, start).count(), 0);
  assert.equal(state.reads.length, 1);
});
test("an open Tuesday session that fails to refresh keeps its Retry", async (t) => {
  const { p, state } = await open(t);
  await button(p, "Draft meeting invite").waitFor();
  state.failRead = true;
  await returnToTab(p);
  const retry = p
    .locator(".vendor-error")
    .filter({ hasText: "Two for Tuesdays unavailable" })
    .getByRole("button", { name: "Retry" });
  await retry.waitFor();
  state.failRead = false;
  const read = p.waitForResponse((r) => r.url().includes("home/vendor-focus?") && r.ok());
  await retry.click();
  await read;
  await retry.waitFor({ state: "detached" });
  await button(p, "Draft meeting invite").waitFor();
});
test("Start Two for Tuesdays shares the briefing row on desktop and phone", async (t) => {
  for (const width of [1440, 390]) {
    const { p } = await open(t, { width, now: afternoon });
    const launch = await button(p, start).boundingBox();
    const label = await p.getByText("Doc's read", { exact: true }).boundingBox();
    assert.ok(launch && label);
    assert.ok(launch.y <= label.y && launch.y + launch.height >= label.y + label.height);
    await p.close();
  }
});

test("manual entry retains the ordinary filter, selection and pending text", async (t) => {
  const { p } = await open(t, { now: afternoon });
  await button(p, /^Tasks/).click();
  await button(p, /Follow up 52/).click();
  await p.getByRole("textbox", { name: "Ask Doc" }).fill("Keep this note");
  await button(p, start).click();
  await button(p, /All Home/).click();
  await p.getByRole("heading", { name: "Follow up 52" }).waitFor();
  assert.equal(await button(p, /^Tasks/).getAttribute("aria-pressed"), "true");
  assert.equal(await p.getByRole("textbox", { name: "Ask Doc" }).inputValue(), "Keep this note");
});

test("a local invite edit survives the instant exit and manual restart", async (t) => {
  const { p } = await open(t);
  await button(p, "Draft meeting invite").click();
  const body = p.getByRole("textbox", { name: "Message" });
  await body.fill("Can we meet at nine?");
  await button(p, /All Home/).click();
  await button(p, start).click();
  assert.equal(await body.inputValue(), "Can we meet at nine?");
});
test("skip affects just one pair and a newer remote choice releases an idle Home", async (t) => {
  const { p, state } = await open(t);
  await button(p, /^Copper Studio 11 /).click();
  await button(p, "Skip for now").click();
  await button(p, /^Copper Studio 11 /).waitFor({ state: "hidden" });
  assert.partialDeepStrictEqual(state.choices, [{ action: "skip", target: intro(11).target }]);
  await button(p, /^Copper Studio 12 /).waitFor();
  state.disposition = "exit";
  await returnToTab(p);
  await button(p, start).waitFor();
  assert.equal(state.choices.length, 1);
});
test("an idle return inside Tuesday morning respects an unsent edit", async (t) => {
  const { p, state } = await open(t, { now: "2026-12-15T13:59:00Z" });
  await button(p, start).waitFor();
  const field = p.getByRole("textbox", { name: "Ask Doc" });
  await field.fill("Don’t interrupt");
  await field.blur();
  state.now = auto;
  await p.clock.setFixedTime(new Date(auto));
  const refresh = p.waitForResponse((r) => r.url().includes("home/inbox?"));
  await returnToTab(p);
  await refresh;
  assert.equal(await field.inputValue(), "Don’t interrupt");
  await field.clear();
  await field.blur();
  await button(p, "Draft meeting invite").waitFor();
});

test("Home shares one daily batch and one inquiry across switches", async (t) => {
  const { p, state } = await open(t, { outreach: true });
  await button(p, "Draft meeting invite").waitFor();
  await button(p, /Sage Example/).click();
  await p.getByText("Office plans", { exact: true }).waitFor();
  await button(p, /All Home/).click();
  await button(p, /Sage Example/).waitFor();
  assert.equal(state.batches, 1);
  assert.equal(await p.getByRole("link", { name: /Inquiries awaiting/ }).count(), 1);
});
test("empty sources leave a single wrap action without finishing", async (t) => {
  const { p, state } = await open(t, { empty: true, noMarketing: true });
  await p.getByText("No more work for today").waitFor();
  assert.equal(await p.locator(".home-group-heading:visible").count(), 0);
  assert.equal(await button(p, wrap).count(), 1);
  assert.equal(state.choices.length, 0);
});
test("a phone keyboard leaves Back, All Home, and the note controls in reach", async (t) => {
  const { p } = await open(t, { width: 390, height: 844 });
  await button(p, "Copper Studio 1").click();
  const sheet = p.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Ask Doc" }).fill("Use Thursday");
  await p.evaluate(() => {
    const v = window.visualViewport;
    if (v) {
      Object.defineProperty(v, "height", { value: 520 });
      v.dispatchEvent(new Event("resize"));
    }
  });
  for (const name of [/All Home/, /Back/, /Leave note & clear/]) {
    const bounds = await sheet.getByRole("button", { name }).boundingBox();
    assert.ok(
      bounds && bounds.y >= 0 && bounds.y + bounds.height <= 520 && bounds.height >= 44,
      JSON.stringify(bounds),
    );
  }
});
test("a docked Doc leaves the short desktop frame usable", async (t) => {
  const { p } = await open(t, { width: 1280, height: 640 });
  await button(p, "Draft meeting invite").waitFor();
  await p.keyboard.press("Alt+j");
  await p.locator("#docCompanion[open]").waitFor();
  assert.ok(
    await p.evaluate(
      () => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await button(p, wrap).waitFor();
});

test("a saved choice on another device allows a manual visit but stays in effect after reload", async (t) => {
  const { p, state } = await open(t, { prior: "exit" });
  await button(p, start).waitFor();
  await button(p, start).click();
  await button(p, "Draft meeting invite").waitFor();
  await p.reload();
  await button(p, start).waitFor();
  await button(p, /Follow up 50/)
    .first()
    .waitFor();
  assert.equal(state.choices.length, 0);
  assert.equal(await button(p, wrap).count(), 0);
});
test("an expansion arriving after exit cannot reopen the sprint", async (t) => {
  const { p } = await open(t);
  await button(p, "+ More vendors").waitFor();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  await p.route("**/home/vendor-focus?*after*", async (r) => {
    started.resolve();
    await release.promise;
    await r.fallback();
    settled.resolve();
  });
  await button(p, "+ More vendors").click();
  await started.promise;
  await button(p, /All Home/).click();
  await button(p, start).waitFor();
  release.resolve();
  await settled.promise;
  await button(p, start).waitFor();
  assert.equal(await button(p, wrap).count(), 0);
});
test("the same pair can be declined the Tuesday after a skip", async (t) => {
  for (const [now, action] of [
    [auto, "skip"],
    ["2026-12-22T19:00:00Z", "not_fit"],
  ] as const) {
    const { p, state } = await open(t, { now });
    if (action === "not_fit") await button(p, start).click();
    await button(p, /^Copper Studio 11 /).click();
    await button(p, action === "skip" ? "Skip for now" : "Not a fit").click();
    await button(p, /^Copper Studio 11 /).waitFor({ state: "hidden" });
    assert.partialDeepStrictEqual(state.choices, [{ day: now.slice(0, 10), action, target: intro(11).target }]);
    await p.close();
  }
});

test("a private clarification returns to its group even without a suggestion", async (t) => {
  const { p, state } = await open(t, { empty: true, noMarketing: true, now: afternoon });
  state.notice = true;
  await button(p, start).click();
  await p.getByText("What time on Thursday?").waitFor();
  assert.equal(await p.locator(".vendor-list").getByText("Doc has a question").count(), 1);
  await p.getByRole("textbox", { name: "Reply to Doc" }).fill("Try ten");
  await button(p, "Reply & clear").click();
  await p.getByText("No more work for today").waitFor();
  assert.partialDeepStrictEqual(JSON.parse(state.notes[0] ?? "{}"), {
    turn_id: id(95),
    conversation_id: id(96),
    action: "reply",
    question: "Try ten",
  });
});

test("an unanswered Wrap keeps the original choice until Check outcome resolves it", async (t) => {
  const { p, state } = await open(t);
  await button(p, wrap).waitFor();
  const first = p.waitForRequest((r) => r.url().endsWith("vendor-focus") && r.method() === "POST");
  await p.route("**/home/vendor-focus", (route) => route.abort(), { times: 1 });
  await button(p, wrap).click();
  await button(p, "Check outcome").waitFor();
  assert.ok(await button(p, start).isDisabled());
  await p.reload();
  await button(p, "Check outcome").waitFor();
  assert.ok(await button(p, start).isDisabled());
  await button(p, "Check outcome").click();
  await p.getByText(/Two for Tuesdays wrapped/).waitFor();
  assert.deepEqual(state.choices, [(await first).postDataJSON()]);
  assert.equal(state.disposition, "wrap");
  assert.ok(await button(p, start).isEnabled());
});

test("a refused Mail handoff lets the partner review changed facts and reuse typed edits", async (t) => {
  const { p, state } = await open(t);
  await button(p, "Draft meeting invite").click();
  const body = p.getByRole("textbox", { name: "Message" });
  await body.fill("Meet by the window?");
  state.held = true;
  await button(p, "Open in Mail").click();
  await p.getByText(/Mail stayed closed/).waitFor();
  assert.equal(await p.locator("body").getAttribute("data-mail"), null);
  state.unavailable = true;
  await button(p, "Review current facts").click();
  await p.getByText(/Current suggestion unavailable/).waitFor();
  assert.equal(await body.inputValue(), "Meet by the window?");
  state.unavailable = false;
  state.firstMeeting.target.version = "c".repeat(64);
  state.firstMeeting.slot = null;
  await button(p, "Review current facts").click();
  await p.getByText("Wednesday or Thursday for coffee or lunch?").waitFor();
  state.held = false;
  const request = p.waitForRequest("**/home/vendor-focus/draft?*");
  await button(p, "Draft meeting invite").click();
  assert.match((await request).url(), /c{64}/);
  assert.equal(await p.getByRole("textbox", { name: "Subject" }).inputValue(), "New invitation");
  assert.equal(await body.inputValue(), "Meet by the window?");
  await button(p, "Copper Studio 1").click();
  await button(p, "Draft meeting invite").click();
  assert.equal(await body.inputValue(), "Meet by the window?");
  await button(p, "Open in Mail").click();
  await p.locator("body[data-mail]").waitFor();
  assert.equal(
    new URL((await p.locator("body").getAttribute("data-mail")) ?? "").searchParams.get("body"),
    "Meet by the window?",
  );
});

test("Undo rewrite cannot put Wednesday back in Mail after the meeting moves to Thursday", async (t) => {
  const { p, state } = await open(t);
  await p.route("**/api/engine/doc/draft-rewrites", (r) =>
    r.fulfill({ status: 202, json: { id: r.request().postDataJSON().idempotency_key } }),
  );
  await p.route("**/api/engine/doc/draft-rewrites/*", (r) =>
    r.fulfill({ json: { state: "answered", subject: "Coffee together?", body: "Could I join you on Wednesday?" } }),
  );
  await button(p, "Draft meeting invite").click();
  await p.getByRole("textbox", { name: "Ask Doc to rewrite" }).fill("Change just the subject");
  await button(p, "Rewrite").click();
  const undo = button(p, "Undo rewrite");
  await undo.waitFor();
  state.firstMeeting.target.version = "c".repeat(64);
  state.firstMeeting.slot = { start: "2026-12-17T14:30:00Z", end: "2026-12-17T15:00:00Z", meal: "coffee" };
  await button(p, "Open in Mail").click();
  await p.getByText(/Mail stayed closed/).waitFor();
  await button(p, "Review current facts").click();
  await p.getByText(/Thursday.*coffee/).waitFor();
  await button(p, "Draft meeting invite").click();
  assert.equal(await p.getByRole("textbox", { name: "Subject" }).inputValue(), "Coffee together?");
  assert.equal(await p.getByRole("textbox", { name: "Message" }).inputValue(), "Could I join you on Thursday?");
  if (await undo.isVisible()) await undo.click();
  await button(p, "Open in Mail").click();
  await p.locator("body[data-mail]").waitFor();
  const mail = new URL((await p.locator("body").getAttribute("data-mail")) ?? "");
  assert.equal(mail.searchParams.get("body"), "Could I join you on Thursday?");
});

test("a phone reader can check the same unanswered Skip without leaving the sheet", async (t) => {
  const { p, state } = await open(t, { width: 390, height: 844 });
  await button(p, "Copper Studio 1").click();
  const first = p.waitForRequest((r) => r.url().endsWith("vendor-focus") && r.method() === "POST");
  await p.route("**/home/vendor-focus", (route) => route.abort(), { times: 1 });
  const sheet = p.getByRole("dialog");
  await sheet.getByRole("button", { name: "Skip for now" }).click();
  await sheet.getByRole("button", { name: "Check outcome" }).click();
  await p.getByRole("heading", { name: "Copper Studio 2" }).waitFor();
  assert.deepEqual(state.choices, [(await first).postDataJSON()]);
});

for (const kind of ["meeting", "intro"]) {
  test("Open in Mail is visible before scrolling a short desktop " + kind + " draft", async (t) => {
    const { p } = await open(t, { width: 1280, height: 640 });
    if (kind === "intro") await button(p, /^Copper Studio 11 /).click();
    await button(p, kind === "intro" ? "Draft warm intro" : "Draft meeting invite").click();
    const mail = button(p, "Open in Mail");
    await mail.waitFor();
    assert.ok(
      await mail.evaluate((el) => {
        const { left, width, top, bottom } = el.getBoundingClientRect();
        return [top + 1, bottom - 1].every((y) => el.contains(document.elementFromPoint(left + width / 2, y)));
      }),
    );
  });
}
