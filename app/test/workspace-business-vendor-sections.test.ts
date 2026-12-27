import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { type Child, dom } from "../src/ui/dom.ts";
import {
  conversationsHtml,
  partnershipHtml,
  type VendorSectionRecord,
  type VendorSectionsContext,
  type VendorThread,
  vendorClientNeedsHtml,
  vendorContactsHtml,
  vendorEmailThreadHtml,
  vendorOutreachHtml,
} from "../src/ui/js/workspace-business-vendor-sections.ts";
import { required } from "./test-values.ts";

const vendor = { id: "10000000-0000-4000-8000-000000000000", name: "Sample Lending (V-SUP-001)" };
const chatId = "20000000-0000-4000-8000-000000000000";
const filedId = "30000000-0000-4000-8000-000000000000";
const emailId = "40000000-0000-4000-8000-000000000000";
const callId = "50000000-0000-4000-8000-000000000000";
const when = "2026-10-04T16:00:00Z";

function setup(view: VendorSectionsContext["view"] = { record: {} }) {
  const { window } = new JSDOM("", { url: "https://app.example.test/vendors?owner=joe" });
  const { document } = window;
  const { el } = dom(document);
  const context = {
    el,
    window,
    view,
    vendorLiveQuery: false,
    openingOutreach: null,
  } satisfies VendorSectionsContext;
  const render = (child: Child) => el("div", null, child);
  return { context, render };
}

const contents = (node: ParentNode, selector: string) =>
  [...node.querySelectorAll(selector)].map((item) => item.textContent);
const hrefs = (node: ParentNode, selector: string) =>
  [...node.querySelectorAll(selector)].map((item) => item.getAttribute("href"));

test("contacts show company names once and keep email, phone, mobile and office separate", () => {
  const { context, render } = setup();
  const node = render(
    vendorContactsHtml(context, {
      ...vendor,
      people: [
        {
          company: { name: "Sample Lending" },
          contact: {
            id: "contact-1",
            name: "Sample Contact (V-SUP-002)",
            email: "contact@example.test",
            phone: "(202) 555-0101 x42",
            cell: "+1 202 555 0102",
          },
          office: {
            street_address: "1 Example Way",
            city: "Sample City",
            state: "TX",
            source: "Company directory",
            observed_at: when,
            expires_on: "2027-01-01",
          },
        },
        {
          company: { name: "Sample Affiliate" },
          contact: { id: "contact-2", name: "Second Contact" },
        },
      ],
    }),
  );
  assert.equal(node.querySelector("section")?.getAttribute("aria-label"), "Vendor contacts");
  assert.deepEqual(contents(node, "h4"), ["Sample Contact", "Second Contact"]);
  assert.deepEqual(contents(node, ".note-summary"), ["Sample Affiliate"]);
  assert.deepEqual(contents(node, "dt"), ["Email", "Phone", "Mobile", "Office"]);
  assert.deepEqual(hrefs(node, ".contact-email"), ["mailto:contact@example.test"]);
  assert.deepEqual(hrefs(node, ".contact-call"), ["tel:2025550101;ext=42", "tel:+12025550102"]);
  assert.deepEqual(hrefs(node, ".contact-sms"), ["sms:2025550101", "sms:+12025550102"]);
  assert.deepEqual(contents(node, "dd"), [
    "contact@example.test",
    "(202) 555-0101 x42Text",
    "(202) 555-0102Text",
    "1 Example Way, Sample City, TX",
  ]);
  assert.deepEqual(contents(node, ".observed"), ["Company directory · Oct 4, 2026, 11:00 AM · Expires 2027-01-01"]);
});

test("an empty contact list adds no markup", () => {
  const { context } = setup();
  assert.equal(vendorContactsHtml(context, { ...vendor, people: [] }), "");
});

test("outreach renders a hold with or without a reason and omits an absent action", () => {
  const { context, render } = setup();
  assert.equal(vendorOutreachHtml(context, vendor, undefined), "");
  assert.equal(
    render(vendorOutreachHtml(context, vendor, { kind: "blocked", reason: "Waiting for approval" })).innerHTML,
    '<div class="vendor-outreach"><p>Do not contact: Waiting for approval</p></div>',
  );
  assert.equal(
    render(vendorOutreachHtml(context, vendor, { kind: "blocked", reason: null })).textContent,
    "Do not contact",
  );
});

test("adding an email shows one button or a disclosure of eligible contacts", () => {
  const { context, render } = setup();
  const first = { contact: { id: "contact-1", name: "Sample Contact (V-SUP-002)" } };
  const withEmail = { contact: { id: "contact-2", name: "Has Email", email: "other@example.test" } };
  const second = { contact: { id: "contact-3", name: "Second Contact" } };
  const single = render(vendorOutreachHtml(context, { ...vendor, people: [first, withEmail] }, { kind: "add_email" }));
  assert.equal(single.querySelector("p")?.textContent, "No email on file");
  assert.equal(single.querySelector("details"), null);
  assert.equal(
    single.querySelector("button")?.outerHTML,
    '<button type="button" class="action secondary-action" data-add-vendor-email="contact-1">Add email</button>',
  );
  const multiple = render(
    vendorOutreachHtml(context, { ...vendor, people: [first, withEmail, second] }, { kind: "add_email" }),
  );
  assert.deepEqual(contents(multiple, 'details[data-details-key="add-email"] > summary'), ["Add email"]);
  assert.deepEqual(contents(multiple, "details button"), ["Sample Contact", "Second Contact"]);
  assert.deepEqual(
    [...multiple.querySelectorAll("details button")].map((button) => button.getAttribute("data-add-vendor-email")),
    ["contact-1", "contact-3"],
  );

  const person = { ...vendor, party_kind: "person", party_id: "person-1" };
  const fallback = render(vendorOutreachHtml(context, person, { kind: "add_email" }));
  assert.equal(fallback.querySelector("button")?.dataset.addVendorEmail, "person-1");
});

test("draft email is disabled only while opening outreach for this vendor", () => {
  const { context, render } = setup();
  const action = { kind: "launch", vendorId: vendor.id } as const;
  const button = (openingOutreach: VendorSectionsContext["openingOutreach"]) =>
    required(render(vendorOutreachHtml({ ...context, openingOutreach }, vendor, action)).querySelector("button"));
  assert.equal(button(null).textContent, "Draft email");
  assert.equal(button(null).dataset.launchVendorEmail, "");
  assert.equal(button(null).disabled, false);
  assert.equal(button({ recordId: "other-vendor" }).disabled, false);
  assert.equal(button({ recordId: vendor.id }).disabled, true);
});

test("a reopened draft shows its state and completion day and carries the live query", () => {
  const { context, render } = setup();
  const working = render(
    vendorOutreachHtml(context, vendor, { kind: "reopen", state: "working", chatId, completedAt: null }),
  );
  assert.deepEqual(hrefs(working, "a"), [`/doc-chats?chat=${chatId}`]);
  assert.equal(working.textContent, "Draft email · Working");
  const done = render(
    vendorOutreachHtml({ ...context, vendorLiveQuery: true }, vendor, {
      kind: "reopen",
      state: "done",
      chatId,
      completedAt: when,
    }),
  );
  assert.deepEqual(hrefs(done, "a"), [`/doc-chats?chat=${chatId}&mode=live`]);
  assert.equal(done.textContent, "Draft email · Done Oct 4, 2026");
});

const message = {
  id: filedId,
  sender: null,
  occurredAt: when,
  body: "Current message",
  summary: null,
  folded: "  Earlier message  ",
  sendOutcome: null,
};
const thread = { subject: "Sample subject", messages: [message] };

test("filed email distinguishes loading, failed and empty mailbox responses", () => {
  const { context, render } = setup();
  const status = (answer: VendorThread | undefined) =>
    render(vendorEmailThreadHtml(context, answer)).querySelector('[role="status"]')?.textContent;
  assert.equal(status(undefined), "Loading the conversation…");
  assert.equal(status(null), "This email couldn't be loaded.");
  assert.equal(status({ subject: "Empty", messages: [] }), "This email's text isn't in your mailbox.");
});

test("filed email shows readable messages and folds earlier text", () => {
  const { context, render } = setup();
  const node = render(
    vendorEmailThreadHtml(context, {
      ...thread,
      messages: [...thread.messages, { ...message, id: emailId, body: "", folded: "  " }],
    }),
  );
  assert.equal(node.firstElementChild?.textContent, "Sample subject");
  assert.deepEqual(contents(node, "article > p"), [
    "From an unknown sender · Oct 4, 2026, 11:00 AM",
    "Current message",
  ]);
  assert.equal(node.querySelector("time")?.dateTime, when);
  assert.equal(node.querySelector("details")?.open, false);
  assert.deepEqual(contents(node, "summary"), ["Earlier text"]);
  assert.deepEqual(contents(node, "details p"), ["Earlier message"]);
});

test("conversations expand the filed thread and sort recent entries with links only for filed emails", () => {
  const { context, render } = setup({ filedEmail: filedId, record: { emailThread: thread } });
  const relationship = {
    recent_entries: [
      { id: "legacy-email", kind: "email", summary: "Copied email" },
      { id: emailId, kind: "email_in", when: "2026-10-03T16:00:00Z", summary: "Email summary", detail: "Email detail" },
      { id: filedId, kind: "email_out", when, summary: "Filed summary" },
      { id: callId, kind: "call", when, summary: "Call summary\nSecond line", detail: "Call detail" },
    ],
  };
  const node = render(conversationsHtml(context, { ...vendor, relationship }));
  const entries = [...node.querySelectorAll<HTMLElement>("[data-vendor-entry]")];
  assert.deepEqual(
    entries.map((entry) => entry.dataset.vendorEntry),
    [filedId, callId, emailId, "legacy-email"],
  );
  assert.deepEqual(contents(node, "[data-vendor-thread] > p"), ["Sample subject"]);
  assert.deepEqual(hrefs(node, "a"), [`/vendors?owner=joe&email=${emailId}`]);
  assert.deepEqual(contents(node, ".note-summary"), ["Call summary", "Email summary", "Copied email"]);
  assert.deepEqual(contents(node, `[data-details-key="entry-${callId}"] p`), [
    "Call summary\nSecond line",
    "Call detail",
  ]);
  assert.deepEqual(contents(node, `[data-details-key="entry-${emailId}"] p`), ["Email summary", "Email detail"]);
  assert.equal(
    node.querySelector(`[data-details-key="entry-${filedId}"] > summary`)?.textContent?.startsWith("Filed summary "),
    true,
  );
  assert.equal(conversationsHtml(setup().context, vendor), "");
});

test("partnership hides zero and absent metrics and shows the rounded win rate", () => {
  const { context, render } = setup();
  const node = render(
    partnershipHtml(context, {
      ...vendor,
      relationship: { deals_referred: 0, deals_worked: 3, win_rate: 2 / 3, won: 2, lost: 1, last_contacted_at: null },
    }),
  );
  assert.deepEqual(contents(node, ".relationship-metric > span"), ["Deals worked", "Win rate · 2 won / 3 resolved"]);
  assert.deepEqual(contents(node, ".relationship-metric > strong"), ["3", "67%"]);
  assert.equal(
    render(partnershipHtml(context, { ...vendor, relationship: { deals_referred: 0, win_rate: null } })).innerHTML,
    "",
  );
});

test("partnership shows a short offers summary, the full offer and a plain list of loan programs", () => {
  const { context, render } = setup();
  const offers = "Acquisition loans\nFixed and floating options";
  const node = render(partnershipHtml(context, { ...vendor, offers, loan_programs: ["Bridge", "Permanent"] }));
  assert.deepEqual(contents(node, "h3"), ["Services & products", "Loan programs"]);
  assert.deepEqual(contents(node, ".note-summary"), ["Acquisition loans"]);
  assert.deepEqual(contents(node, 'details[data-details-key="offers"] p'), [offers]);
  assert.deepEqual(contents(node, "li"), ["Bridge", "Permanent"]);
  assert.equal(node.querySelector(".loan-programs"), null);
});

test("sourced loan programs display deal counts, formatted terms, dates and source links", () => {
  const { context, render } = setup();
  const baseTerm = { item_id: "item/1", version: 2, sources: [] };
  const record: VendorSectionRecord = {
    ...vendor,
    loan_programs: ["Legacy program"],
    loan_program_details: {
      deals_chosen: 3,
      deals_closed: 2,
      programs: [
        {
          loan_program: "Bridge",
          terms: [
            {
              ...baseTerm,
              title: "Loan size",
              unit: "usd",
              amount: "125000.5",
              upper_amount: 250000,
              effective_on: "2026-10-01",
              last_checked_on: "2026-10-02",
              expires_on: "2026-10-03",
              sources: [
                { locator: "https://example.test/rate-sheet", observed_on: "2026-10-02" },
                { document_id: "doc/1" },
                { locator: "Filed call note" },
              ],
            },
            { ...baseTerm, title: "Loan to value", unit: "fraction", amount: 0.625 },
            { ...baseTerm, title: "Loan term", unit: "whole_months", amount: 24 },
          ],
        },
        { loan_program: "Permanent", terms: [] },
      ],
    },
  };
  const node = render(partnershipHtml(context, record));
  assert.deepEqual(contents(node, ".loan-programs > p"), ["3 deals chosen · 2 closed"]);
  assert.deepEqual(contents(node, 'details[data-details-key="program:Bridge"] > summary'), ["Bridge"]);
  assert.deepEqual(contents(node, ".loan-programs details > ul > li > p"), [
    "$125,000.5–$250,000",
    "Effective Oct 1, 2026 · Checked Oct 2, 2026 · Expires Oct 3, 2026",
    "62.5%",
    "24 whole months",
  ]);
  assert.deepEqual(contents(node, '[aria-label="Sources"] li'), [
    "https://example.test/rate-sheet · Oct 2, 2026",
    "Filed document",
    "Filed call note",
  ]);
  assert.deepEqual(hrefs(node, '[aria-label="Sources"] a'), [
    "https://example.test/rate-sheet",
    "/api/engine/documents/doc%2F1",
  ]);
  assert.equal(
    node.querySelector(".loan-programs details > ul > li > a")?.getAttribute("href"),
    "/knowledge?item=item%2F1&version=2&edit=1",
  );
  assert.deepEqual(contents(node, 'details[data-details-key="program:Permanent"] p'), ["No sourced terms yet."]);
  assert.equal(node.textContent?.includes("Legacy program"), false);
});

test("networking separates confirmed introductions from suggestions", () => {
  const { context, render } = setup();
  const person = { from_name: "Sample Contact", note: "Intro note", occurred_at: when };
  const node = render(
    partnershipHtml(context, {
      ...vendor,
      relationship: {
        introductions: [
          { ...person, id: "one", kind: "intro", to_name: "First Recipient" },
          { ...person, id: "two", kind: "can_introduce", to_name: "Second Recipient" },
        ],
      },
    }),
  );
  const [made, suggested] = node.querySelectorAll(".network-grid > div");
  assert.equal(made?.querySelector("h4")?.textContent, "Introductions made");
  assert.equal(made?.querySelector("li")?.textContent?.startsWith("Sample Contact → First Recipient"), true);
  assert.equal(made?.querySelector(".observed"), null);
  assert.equal(suggested?.querySelector("h4")?.textContent, "Suggested introductions");
  assert.equal(suggested?.querySelector("li")?.textContent?.startsWith("Sample Contact → Second Recipient"), true);
  assert.equal(suggested?.querySelector(".observed")?.textContent, "Suggested · not yet made");
  assert.deepEqual(contents(node, 'details[data-details-key="intro-one"] p'), ["Intro note"]);
});

test("approved client needs show the deal, client, description and source fields", () => {
  const { context, render } = setup();
  assert.equal(vendorClientNeedsHtml(context, { ...vendor, client_needs: [] }), "");
  const node = render(
    vendorClientNeedsHtml(context, {
      ...vendor,
      client_needs: [
        {
          deal_name: "Sample Acquisition",
          client_name: "Sample Clinic",
          description: "Working capital",
          applicability: "Facility purchase",
          source_ref: "Approved brief",
          source_revision: "3",
        },
      ],
    }),
  );
  assert.deepEqual(contents(node, "h3, h4, li > p"), [
    "Approved client needs",
    "Sample Acquisition",
    "Sample Clinic",
    "Working capital",
  ]);
  assert.deepEqual(contents(node, "dt, dd"), [
    "Why it matches",
    "Facility purchase",
    "Source",
    "Approved brief",
    "Source version",
    "3",
  ]);
});

test("vendor history expands each real thread once with sender, direction and local time", () => {
  const { context, render } = setup();
  const latest = {
    id: filedId,
    kind: "email",
    when,
    summary: "Re: Sample subject",
    detail: null,
    sender: "Example Partner",
    direction: "Sent",
    open_ids: [filedId],
  } as const;
  const first = {
    ...latest,
    id: emailId,
    when: "2026-10-03T16:00:00Z",
    sender: "Example Sender",
    direction: "Received",
    open_ids: [emailId],
  } as const;
  const unrelated = { ...first, id: callId, open_ids: [callId] } as const;
  const record = {
    ...vendor,
    conversation_history: { groups: [{ entries: [latest, first] }, { entries: [unrelated] }], next_page: null },
  } satisfies VendorSectionRecord;
  const node = render(conversationsHtml(context, record));
  assert.equal(node.querySelectorAll("details").length, 2);
  assert.match(node.querySelector("summary")?.textContent ?? "", /2 messages/);
  assert.match(node.textContent, /Sent · Example Partner · Oct 4, 2026, 11:00 AM/);
  assert.match(node.textContent, /Received · Example Sender · Oct 3, 2026, 11:00 AM/);
  assert.deepEqual(
    hrefs(node, "a"),
    [filedId, emailId, callId].map((id) => `/vendors?owner=joe&email=${id}`),
  );
});

test("loading older conversations keeps the open thread visible and retries the same page after a failed read", async () => {
  const { context, render } = setup();
  const entry = {
    id: filedId,
    when,
    kind: "email",
    summary: "Newer exchange",
    detail: null,
    sender: "Example Sender",
    direction: "Received",
    open_ids: [filedId],
  } as const;
  const paths: string[] = [];
  const fetchRead = async (path: string) => {
    paths.push(path);
    if (paths.length === 1) return new Response(null, { status: 503 });
    return Response.json({
      record: {
        conversation_history: {
          groups: [{ entries: [{ ...entry, id: emailId, summary: "Older exchange", open_ids: [emailId] }] }],
          next_page: null,
        },
      },
    });
  };
  const node = render(
    conversationsHtml(
      { ...context, fetchRead },
      {
        ...vendor,
        conversation_history: { groups: [{ entries: [entry] }], next_page: 2 },
      },
    ),
  );
  const more = required(node.querySelector("button"));
  const notice = required(node.querySelector('[role="status"]'));
  const visible = required(node.querySelector("details"));
  visible.open = true;
  const load = async () => {
    const changed = Promise.withResolvers<void>();
    const observer = new context.window.MutationObserver(() => {
      if (notice.textContent) changed.resolve();
    });
    observer.observe(notice, { childList: true });
    more.click();
    await changed.promise;
    observer.disconnect();
  };
  await load();
  assert.match(notice.textContent ?? "", /Try again/);
  assert.equal(node.querySelectorAll("summary").length, 1);
  await load();
  assert.equal(paths.length, 2);
  assert.equal(paths[0], paths[1]);
  assert.match(paths[1] ?? "", /history_page=2/);
  assert.equal(node.querySelectorAll("summary").length, 2);
  assert.equal(visible.open, true);
  assert.equal(node.querySelector("button"), null);
});
