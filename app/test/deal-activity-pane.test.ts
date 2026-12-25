import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { clearance, createDealActivityPane } from "../src/ui/js/deal-activity-pane.ts";
import type { SuggestionRow } from "../src/ui/js/deal-suggestions.ts";
import { filedSendOutcome } from "../src/ui/send-outcome.ts";
import { required } from "./test-values.ts";

const email = "mail-1";
const emailKey = `emails:${email}`;
const noteKey = "notes:note-1";
const happenedAt = "2026-11-17T21:00:00Z";
const messages = [
  {
    id: email,
    sender: "Pat Example",
    occurredAt: happenedAt,
    sent: "Tue, Nov 17, 3:00 PM",
    body: "The plan is ready.\n\nPlease check the entry.",
    folded: "Is the plan ready?",
    paragraphs: ["The plan is ready.", "Please check the entry."],
    earlier: ["Is the plan ready?"],
    sendOutcome: {
      outcome: "confirmed_sent" as const,
      draft_id: "draft-1",
      version: 1,
      attempt_id: "attempt-1",
      email_activity_id: email,
      failure_reason: null,
      retry_eligible: false,
    },
  },
];

type Detail = { deal: { id: string }; email_follow_ups: SuggestionRow[] };
type Ports = Parameters<typeof createDealActivityPane<Detail>>[0];

function fixture({
  suggestions = [],
  reply = async () => Response.json(true),
}: {
  suggestions?: SuggestionRow[];
  reply?: () => Promise<Response>;
} = {}) {
  const { document } = new JSDOM(
    '<main id="panelBody"><dialog id="dealActivityDialog"><div class="dialog-body"><div id="workspace-activity"></div></div></dialog></main>',
  ).window;
  const { el } = dom(document);
  const panelBody = required(document.getElementById("panelBody"));
  const host = required(document.getElementById("workspace-activity"));
  const detail: Detail = { deal: { id: "deal-1" }, email_follow_ups: suggestions };
  let current = detail;
  let attributionDisposals = 0;
  let quoteDisposals = 0;
  const paths: string[] = [];
  const quotes: Parameters<Ports["mountActivityEmailQuote"]>[1][] = [];
  const pane = createDealActivityPane<Detail>({
    document,
    getPanelBody: () => panelBody,
    getActivityDialog: () => required(document.getElementById("dealActivityDialog")),
    getPanelDeal: () => current.deal.id,
    getPanelDetail: () => current,
    getNoteDraft: () => "",
    canNote: () => true,
    isReadOnly: () => false,
    planTours: () => false,
    escapeSelector: (value) => value.replaceAll(":", "\\:"),
    activityPorts: {
      businessDay: () => "2026-11-17",
      compareInstants: (left, right) => left.localeCompare(right),
      escapeText: String,
      emailSubject: String,
      calendarDay: () => null,
      changeText: () => "",
      dateCaption: String,
      importedHistoryEntries: () => [],
      timelineActor: String,
      sourceTime: String,
      noteText: String,
    },
    foldEmailBody: (body) => ({ text: body }),
    renderDealActivity: (_document, _detail, { open = null, emailNodes, filter = "all" }) => {
      const chips = el("div", { class: "chip-bar" });
      Object.defineProperty(chips, "checkVisibility", { value: () => open !== noteKey });
      const row = (key: string) =>
        el("button", {
          class: "activity-open",
          "data-activity-open": key,
          "aria-current": open === key ? "true" : null,
        });
      const element = el(
        "div",
        { "data-detail-read": "activity" },
        chips,
        el("div", { class: "activity-list" }, row(emailKey), row(noteKey)),
        open
          ? el(
              "article",
              { class: "activity-pane" },
              el("h3", { id: "activityPaneTitle", tabindex: -1 }, "Example activity"),
              el("button", { "data-attribution-id": "" }, "Show deal attribution"),
              open === emailKey ? required(emailNodes)(email) : null,
            )
          : null,
      );
      return { element, open, filter };
    },
    showActivityFilter: (_root, filter) => filter,
    openActivityFind: () => () => {},
    suggestionHtml: (row) => el("li", null, row.title),
    emailConversation: (hasText) => (hasText === true ? messages : []),
    filedSendOutcome,
    fetchRead: async () => new Response(null, { status: 404 }),
    sessionFetch: (path) => {
      paths.push(path);
      return reply();
    },
    mountDealSharedNote: () => {},
    mountActivityAttribution: () => ({
      dispose() {
        attributionDisposals++;
      },
    }),
    mountActivityEmailQuote: (_root, source) => {
      quotes.push(source);
      return {
        dispose() {
          quoteDisposals++;
        },
      };
    },
  });
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => required(host.querySelector<T>(selector));
  function render() {
    host.replaceChildren(pane.activityPanel(current, false));
  }
  pane.reset(emailKey);
  render();
  return {
    pane,
    detail,
    document,
    find,
    render,
    paths,
    quotes,
    disposals: () => [attributionDisposals, quoteDisposals],
    changeDeal: () => {
      current = { ...detail, deal: { id: "deal-2" } };
      render();
    },
  };
}

test("clearance leaves eight pixels inside both edges of the scroll frame", () => {
  assert.equal(clearance({ top: 12, bottom: 80 }, 10, 100), -6);
  assert.equal(clearance({ top: 20, bottom: 97 }, 10, 100), 5);
  assert.equal(clearance({ top: 18, bottom: 92 }, 10, 100), 0);
});

test("the thread shows loading before and during a read", async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const { pane, detail, find, render, paths } = fixture({ reply: () => promise });
  assert.equal(find("[data-activity-thread] [role=status]").textContent, "Loading the conversation…");
  const loading = pane.loadActivityThread(detail);
  render();
  await pane.loadActivityThread(detail);
  assert.equal(paths.length, 1);
  assert.equal(find("[data-activity-thread] [role=status]").textContent, "Loading the conversation…");
  resolve(Response.json(true));
  await loading;
});

test("a failed thread shows Retry and a retry can load the conversation", async () => {
  let reads = 0;
  const { pane, detail, find, quotes } = fixture({
    reply: async () => (++reads === 1 ? new Response(null, { status: 503 }) : Response.json(true)),
  });
  await pane.loadActivityThread(detail);
  assert.equal(find("[data-activity-thread] [role=status]").textContent, "The conversation couldn't be loaded.");
  assert.equal(find("button[data-activity-retry]").textContent, "Retry");
  assert.equal(quotes.length, 0);
  await pane.loadActivityThread(detail);
  assert.equal(reads, 2);
  assert.equal(quotes.length, 1);
  assert.equal(find("[data-activity-thread]").querySelector("[data-activity-retry]"), null);
  assert.equal(find(".activity-message-body p").textContent, "The plan is ready.");
});

test("an empty thread explains the mailbox is missing the text", async () => {
  const { pane, detail, find, quotes } = fixture({ reply: async () => Response.json(false) });
  await pane.loadActivityThread(detail);
  assert.equal(find("[data-activity-thread]").textContent, "This email's text isn't in your mailbox.");
  assert.equal(quotes.length, 0);
});

test("a filed thread renders its sender, timestamp, delivery, paragraphs and folded text toggle", async () => {
  const { pane, detail, document, find } = fixture();
  await pane.loadActivityThread(detail);
  assert.match(find(".deal-suggestion-from").textContent ?? "", /^From Pat Example · Tue, Nov 17/);
  assert.equal(find("time").getAttribute("datetime"), happenedAt);
  assert.equal(find('[data-outcome="confirmed_sent"]').textContent, "Confirmed sent");
  assert.deepEqual(
    [...find(".activity-message-body").children].map((node) => node.textContent),
    ["The plan is ready.", "Please check the entry."],
  );
  assert.equal(find(".activity-earlier").hidden, true);
  assert.equal(find("[data-activity-full]").getAttribute("aria-expanded"), "false");
  assert.equal(find("[data-activity-full]").textContent, "Show the full emails");
  pane.toggleFullEmails(detail);
  assert.equal(find(".activity-earlier").hidden, false);
  assert.equal(find(".activity-earlier p").textContent, "Is the plan ready?");
  assert.equal(find("[data-activity-full]").getAttribute("aria-expanded"), "true");
  assert.equal(find("[data-activity-full]").textContent, "Hide the full emails");
  assert.equal(document.activeElement, find("[data-activity-full]"));
});

test("filed email suggestions include matching follow-ups and omit filing again", () => {
  const { find } = fixture({
    suggestions: [
      { proposal_id: "1", kind: "file_to_deal", title: "File again", email: { activity_id: email } },
      { proposal_id: "2", kind: "next_step", title: "Check the plan", email: { activity_id: email } },
      { proposal_id: "3", kind: "next_step", title: "Review a different email", email: { activity_id: "mail-2" } },
    ],
  });
  assert.deepEqual(
    [...find(".activity-suggestions").children].map((node) => node.textContent),
    ["Check the plan"],
  );
});

test("the resolved thread is cached and mounts quotes on the current pane", async () => {
  const { pane, detail, find, paths, quotes, render } = fixture();
  await pane.loadActivityThread(detail);
  render();
  await pane.loadActivityThread(detail);
  assert.deepEqual(paths, ["/api/engine/deals/deal-1/emails/mail-1"]);
  assert.deepEqual(
    quotes.map(({ dealId, emailId, subject, messages }) => [dealId, emailId, subject, messages[0]?.id]),
    [
      ["deal-1", email, "Example activity", email],
      ["deal-1", email, "Example activity", email],
    ],
  );
  assert.ok(find(".activity-message"));
});

test("a response for the previous deal cannot replace the new deal's thread with the same email key", async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const { pane, detail, find, changeDeal, quotes } = fixture({ reply: () => promise });
  const loading = pane.loadActivityThread(detail);
  changeDeal();
  resolve(Response.json(true));
  await loading;
  assert.equal(find("[data-activity-thread]").textContent, "Loading the conversation…");
  assert.equal(quotes.length, 0);
});

test("switching Activity items restores list and chip scroll, disposes panes, and moves focus", async () => {
  const { pane, detail, document, find, disposals } = fixture();
  await pane.loadActivityThread(detail);
  pane.mountActivityPane(detail);
  pane.toggleFullEmails(detail);
  assert.equal(find(".activity-earlier").hidden, false);
  find(".activity-list").scrollTop = 140;
  find(".chip-bar").scrollLeft = 85;

  pane.showActivityItem(noteKey);
  assert.equal(document.activeElement, find("#activityPaneTitle"));
  assert.deepEqual(disposals(), [1, 2]);
  assert.equal(find(".activity-list").scrollTop, 140);
  pane.showActivityItem(null);
  assert.equal(document.activeElement, find(`[data-activity-open="${noteKey}"]`));
  assert.equal(find(".activity-list").scrollTop, 140);
  assert.equal(find(".chip-bar").scrollLeft, 85);

  pane.showActivityItem(emailKey);
  assert.equal(document.activeElement, find("#activityPaneTitle"));
  assert.equal(find(".activity-earlier").hidden, true);
  assert.equal(find("[data-activity-full]").getAttribute("aria-expanded"), "false");
});
