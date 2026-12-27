import assert from "node:assert/strict";
import test from "node:test";
import { homeSection, portalNavigation } from "../src/portal/home.ts";
import { messagesSection } from "../src/portal/messages.ts";

const deal = "00000000-0000-4000-8000-0000000000d1";
const other = "00000000-0000-4000-8000-0000000000d2";
const viewer = (
  preview = false,
  deals: { id: string; name: string; partner_first_name?: string | null }[] = [
    { id: deal, name: "New clinic", partner_first_name: "Joe" },
  ],
) => ({
  name: "Example Contact",
  preview,
  app_origin: preview ? "https://app.example.test" : null,
  deals,
});

test("SH-6 the deal home leads with one next step and its 44 px action", () => {
  const html = homeSection({
    viewer: viewer(),
    deal: { id: deal, name: "New clinic" },
    next_step: { what: "Pick <two> tour dates", due_on: "2026-12-08", owner: "Example Broker" },
    phase_label: "Touring",
    dates: [{ label: "loi_expiry", due_on: "2026-12-15" }],
    updated_at: "2026-12-01T18:00:00Z",
    unread: 2,
  });
  const order = ["Your next step", "Where things stand", "Upcoming dates"].map((heading) => html.indexOf(heading));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.match(html, /Pick &lt;two&gt; tour dates/);
  assert.match(html, /Due Tuesday, Dec 8/);
  assert.match(html, /class="portal-primary" href="\/deals\/[^"]+\/messages">Message Joe/);
  assert.match(html, /LOI expires<.*>Tuesday, Dec 15/);
  assert.match(html, /Updated Tuesday, Dec 1/);
  assert.match(html, /Messages<.*\s+<span class="portal-badge">2 new/);
  assert.doesNotMatch(html, /Partner Preview/);
  assert.doesNotMatch(html, /Your deals/, "one deal shows no switcher");
});

test("an empty deal home shows the selected deal partner or neutral copy", () => {
  for (const [partner, waiting, progress] of [
    ["Joe", "Waiting on Joe", "Joe will share progress here."],
    ["Dell", "Waiting on Dell", "Dell will share progress here."],
    [null, "Waiting on an update", "Progress will be shared here."],
  ] as const) {
    const current = { id: deal, name: "New clinic", partner_first_name: partner };
    const html = homeSection({
      viewer: viewer(false, [{ id: other, name: "Second clinic", partner_first_name: "Joe" }, current]),
      deal: current,
      next_step: null,
      phase_label: null,
    });
    assert.ok(html.includes(waiting));
    assert.ok(html.includes(progress));
    assert.doesNotMatch(html, /Updated|Upcoming dates|portal-primary|broker/i);
  }
});

test("SH-6 several deals show a named switcher", () => {
  const deals = [
    { id: deal, name: "New clinic · North market" },
    { id: other, name: "Second clinic" },
  ];
  const data = { viewer: viewer(false, deals) };
  const html = homeSection(data);
  assert.ok(html.indexOf("<h1>Your deals</h1>") < html.indexOf("<nav"));
  assert.equal(portalNavigation(data.viewer), "");
  assert.match(portalNavigation(data.viewer, deal), /aria-current="page">New clinic/);
  assert.match(html, /<nav class="portal-deal-switcher" aria-label="Your deals">/);
  assert.match(html, /href="\/deals\/[^"]+">New clinic · North market/);
  assert.match(homeSection({ viewer: viewer(false, []) }), /Waiting on an update/);
});

test("PV-4 a preview shows the banner and keeps every link inside the preview", () => {
  const page = {
    viewer: viewer(true),
    deal: { id: deal, name: "New clinic" },
    next_step: { what: "Pick tour dates", due_on: null, owner: null },
    dates: [],
    unread: 0,
  };
  const html = portalNavigation(page.viewer, deal) + homeSection(page);
  assert.match(html, /Partner Preview · Viewing as Example Contact/);
  assert.match(html, /href="https:\/\/app\.example\.test\/deals\?deal=[^"]+&amp;tab=client-portal">Back to the App/);
  assert.match(html, /href="\/preview\/deals\/[^"]+\/messages"/);
  assert.doesNotMatch(html, /href="\/deals\//);
});

test("MS-2 and MS-7 the thread keeps line breaks, escapes markup and marks new replies", () => {
  const html = messagesSection({
    viewer: viewer(),
    deal: { id: deal, name: "New clinic" },
    last_seen_at: "2026-12-01T12:00:00Z",
    messages: [
      {
        author: "Example Contact",
        author_kind: "client",
        body: "First line\n<b>second</b>",
        sent_at: "2026-12-01T13:00:00Z",
      },
      { author: "Example Broker", author_kind: "broker", body: "Reply", sent_at: "2026-12-01T14:00:00Z" },
      { author: "Example Broker", author_kind: "broker", body: "Older", sent_at: "2026-12-01T11:00:00Z" },
    ],
    composer: { csrf: "a".repeat(64), idempotency_key: other },
  });
  assert.match(html, /First line<br>&lt;b&gt;second&lt;\/b&gt;/);
  assert.doesNotMatch(html, / · (Broker|Client)/);
  assert.match(html, /<strong>Example Broker<\/strong> · <strong>New<\/strong>/);
  assert.equal(html.match(/<strong>New<\/strong>/g)?.length, 1, "only the broker's unseen reply is new");
  assert.match(html, /<form action="\/deals\/[^"]+\/messages" method="post" data-portal-message>/);
  assert.match(html, /<label for="portal-message-body">Message Joe<\/label>/);
  assert.match(html, /name="idempotency_key" value="[^"]+"/);
  assert.match(html, /name="csrf" value="a{64}"/);
});

test("PV-4 a preview thread has no composer", () => {
  const html = messagesSection({
    viewer: viewer(true),
    deal: { id: deal, name: "New clinic" },
    messages: [],
    composer: null,
  });
  assert.match(html, /Preview is read only/);
  assert.match(html, /<strong>Message Joe<\/strong>/);
  assert.doesNotMatch(html, /<form|<textarea/);
});

test("an unassigned deal uses a neutral message label", () => {
  const html = messagesSection({
    viewer: viewer(false, [{ id: deal, name: "New clinic", partner_first_name: null }]),
    deal: { id: deal, name: "New clinic" },
    composer: { csrf: "a".repeat(64), idempotency_key: other },
  });
  assert.match(html, /<label for="portal-message-body">Send a message<\/label>/);
});

test("the dashboard links to each shared section with the contact's own counts and next tour", () => {
  const data = {
    viewer: { ...viewer(true), deals: [{ id: deal, name: "Example clinic", has_website: true }] },
    deal: { id: deal, name: "Example clinic" },
    overview: { requested: 1, documents: 3, properties: 5, tours: 2, next_tour: "2026-12-08" },
    unread: 2,
  };
  const home = homeSection(data);
  for (const section of ["documents", "properties", "tours", "messages", "website"])
    assert.ok(home.includes(`href="/preview/deals/${deal}/${section}"`), section);
  assert.match(home, /1 requested/);
  assert.match(home, /3 shared/);
  assert.match(home, /5 properties/);
  assert.match(home, /Tuesday, Dec 8/);
  assert.match(home, /2 new/);
  assert.doesNotMatch(homeSection({ ...data, viewer: viewer() }), /\/website"/);
});

test("the thread shows the same unread count in preview without a composer", () => {
  for (const preview of [true, false]) {
    const html = messagesSection({
      viewer: viewer(preview),
      deal: { id: deal, name: "New clinic" },
      unread: 1,
      last_seen_at: preview ? null : "2026-12-01T12:00:00Z",
      messages: [{ author: "Example Broker", author_kind: "broker", body: "Reply", sent_at: "2026-12-01T14:00:00Z" }],
      composer: preview ? null : { csrf: "a".repeat(64), idempotency_key: other },
    });
    assert.match(html, /1 new/);
    assert.match(html, /<strong>New<\/strong>/);
    assert.equal(html.includes("<textarea"), !preview);
  }
});
