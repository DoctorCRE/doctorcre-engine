import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HomeDocNotice } from "../../shared/home.ts";
import type { EngineDraftReview, Suggestion } from "../src/ui/home/engine-review.ts";
import type { CardReview, ReviewItem } from "../src/ui/home/inbox.tsx";

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const {
  HomeDocNoticeBody,
  keepSuggestionOwners,
  replyEmail,
  reviewDealId,
  reviewDispositionLabel,
  ReviewEvidence,
  ReviewSource,
  suggestionActionLabel,
  SuggestionDates,
  SuggestionHeading,
} = await import("../src/ui/home/review-card-source.tsx");
hook.deregister();

const owner: NonNullable<Suggestion["owner"]> = {
  defaultId: "joe",
  options: [
    { id: "joe", label: "Joe" },
    { id: "dell", label: "Dell" },
  ],
};
const proposal: Suggestion = {
  id: "proposal-1",
  kind: "next_step",
  label: "Next step",
  target: "Sample deal",
  reason: null,
  emailLead: false,
  senderAddress: null,
  source: null,
  what: "Check the renewal date",
  dueOn: "2026-09-08",
  editable: true,
  completion: false,
  canAccept: true,
  filingChoices: undefined,
  filingEmailId: null,
  emailId: null,
  sourceDate: null,
  sourceEmail: undefined,
  thread: null,
};
const engineDraft: EngineDraftReview = {
  kind: "reply_draft",
  operations: [],
  reference: { kind: "reply_draft", item_id: "reply-1", source_version: "1", operations: [] },
  subject: "Sample reply",
  body: "Thanks for the update.",
  recipients: null,
  sendUnavailableReason: null,
  thread: { subject: null, messages: [] },
  sourceActivityId: null,
};
const item: ReviewItem = { item_id: "review-1", title: "Sample review", engine_marks: true };

test("refresh restores only an omitted owner on a matching editable suggestion", () => {
  const previous: CardReview = {
    kind: "suggestions",
    operations: [],
    proposals: [proposal, { ...proposal, id: "locked" }, { ...proposal, id: "assigned" }].map((entry) => ({
      ...entry,
      owner,
    })),
  };
  const locked = { ...proposal, id: "locked", editable: false };
  const assigned = { ...proposal, id: "assigned", owner: { ...owner, defaultId: "dell" } };
  const added = { ...proposal, id: "new" };
  const refreshed: CardReview = { ...previous, proposals: [proposal, locked, assigned, added] };

  assert.deepEqual(keepSuggestionOwners(previous, refreshed), {
    ...refreshed,
    proposals: [{ ...proposal, owner }, locked, assigned, added],
  });
});

test("refresh can use an Engine draft with no proposals as either review", () => {
  const refreshed: CardReview = { kind: "suggestions", operations: [], proposals: [proposal] };
  assert.deepEqual(keepSuggestionOwners(engineDraft, refreshed), refreshed);
  assert.deepEqual(keepSuggestionOwners(refreshed, engineDraft), engineDraft);
});

test("reply email matches the requested suggestion and requires an email activity ID", () => {
  const withSources = {
    ...item,
    suggestions: [
      { id: "other", activity_kind: "email", activity_id: "email-1" },
      { id: proposal.id, activity_kind: "email", activity_id: "email-2" },
      { id: "call", activity_kind: "call", activity_id: "call-1" },
      { id: "invalid", activity_kind: "email", activity_id: 3 },
    ],
  };
  assert.equal(replyEmail(withSources, proposal.id), "email-2");
  assert.equal(replyEmail(withSources, "call"), null);
  assert.equal(replyEmail(withSources, "invalid"), null);
  assert.equal(replyEmail(withSources, "absent"), null);
  assert.equal(replyEmail(item, proposal.id), null);
});

test("review deal prefers the explicit ID and falls back to a valid deal link", () => {
  const linked = { ...item, open_url: "/deals?deal=AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" };
  const explicit = { ...linked, deal_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
  const invalid = { ...item, open_url: "/deals?deal=invalid" };
  const otherPage = { ...linked, open_url: linked.open_url.replace("/deals", "/leads") };
  assert.equal(reviewDealId(explicit), explicit.deal_id);
  assert.equal(reviewDealId(linked), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(reviewDealId(invalid), null);
  assert.equal(reviewDealId(otherPage), null);
});

test("suggestion actions use completion, placement, and due date wording", () => {
  const completion = { ...proposal, completion: true };
  assert.equal(suggestionActionLabel("accept", completion, true, true), "Yes, it’s done");
  assert.equal(suggestionActionLabel("dismiss", completion, true, false), "Keep open");
  assert.equal(suggestionActionLabel("dismiss", completion, false, false), "Not yet");
  assert.equal(suggestionActionLabel("accept", proposal, false, true), "Accept for today");
  assert.equal(suggestionActionLabel("accept", proposal, false, false), "Accept");
  assert.equal(suggestionActionLabel("dismiss", proposal, true, false), "Skip suggestion");
  assert.equal(suggestionActionLabel("dismiss", proposal, false, false), "Drop");
});

test("review dispositions distinguish drafts and suggestions", () => {
  assert.equal(reviewDispositionLabel("done", true), "Sent");
  assert.equal(reviewDispositionLabel("done", false), "Suggestion accepted.");
  assert.equal(reviewDispositionLabel("dropped", true), "Draft dropped.");
  assert.equal(reviewDispositionLabel("dropped", false), "Suggestion dropped.");
  assert.equal(reviewDispositionLabel("replaced", true), "Draft replaced.");
  assert.equal(reviewDispositionLabel("replaced", false), "Suggestion replaced.");
});

test("review evidence displays the latest email and each proposal's labeled evidence", () => {
  const occurredAt = "2026-09-04T01:00:00Z";
  const withEvidence: Suggestion = {
    ...proposal,
    source: { from: "From this note", excerpt: "The term ends soon.", occurredAt },
    reason: "Confirm the date in the lease.",
  };
  const review: EngineDraftReview = {
    ...engineDraft,
    thread: {
      subject: "Renewal timing",
      messages: [
        {
          id: "email-2",
          sender: "Sample sender",
          occurredAt,
          body: "Can you confirm the renewal date?",
          summary: null,
          folded: null,
          sendOutcome: null,
        },
      ],
    },
    proposals: [withEvidence],
  };
  const markup = JSDOM.fragment(renderToStaticMarkup(createElement(ReviewEvidence, { review })));
  const email = markup.querySelector('section[aria-label="Email thread"]');
  assert.equal(email?.querySelector("p")?.textContent, "Renewal timing");
  assert.equal(email?.querySelector("article p")?.textContent, "Can you confirm the renewal date?");
  const evidence = markup.querySelector('section[aria-label="Next step"]');
  assert.equal(evidence?.querySelector("h4")?.textContent, "Next step · Sample deal");
  assert.equal(evidence?.querySelector("time")?.textContent, "Thu, Sep 3, 2026");
  assert.deepEqual(
    Array.from(evidence?.querySelectorAll("blockquote") ?? [], (quote) => quote.textContent),
    ["The term ends soon.", "Confirm the date in the lease."],
  );
});

test("suggestion heading uses edited text and owner in compact view and dates collapsed steps", () => {
  const props = {
    proposal: {
      ...proposal,
      owner,
      member: { raw: {}, id: "member-1", emailId: "email-2", subject: "Renewal timing", group: null },
    },
    compact: true,
    collapsed: true,
    edited: { what: "Check the notice date", owner: "dell", dueOn: "2026-09-09" },
    overdue: false,
  };
  function headings(overrides: Partial<typeof props>) {
    const markup = JSDOM.fragment(renderToStaticMarkup(createElement(SuggestionHeading, { ...props, ...overrides })));
    return Array.from(markup.querySelectorAll("h4"), (heading) => heading.textContent);
  }
  assert.deepEqual(headings({}), ["Check the notice date · Dell · Sep 9"]);
  assert.deepEqual(headings({ overdue: true }), ["Check the notice date · Dell"]);
  assert.deepEqual(headings({ compact: false, collapsed: false }), ["Renewal timing", "Next step · Sample deal"]);
});

test("suggestion dates show source time in Central time and always show due date and today", () => {
  const due = "2026-09-08";
  const today = "2026-09-09";
  function dates(instant: string | null) {
    const markup = JSDOM.fragment(renderToStaticMarkup(createElement(SuggestionDates, { instant, due, today })));
    return Array.from(markup.querySelectorAll("time"), (time) => [time.dateTime, time.textContent]);
  }
  const instant = "2026-09-04T01:00:00Z";
  assert.deepEqual(dates(instant), [
    [instant, "Sep 3"],
    [due, "Sep 8"],
    [today, "Sep 9"],
  ]);
  assert.deepEqual(dates(null), [
    [due, "Sep 8"],
    [today, "Sep 9"],
  ]);
});

test("Doc notice links to the current card only when it changed and has a source link", () => {
  const notice: HomeDocNotice = {
    conversation_id: "chat-1",
    turn_id: "turn-1",
    state: "changed",
    note: "Check the notice date.",
    text: "The next step changed.",
    source_href: "/?card=sample",
  };
  function render(value: HomeDocNotice) {
    return JSDOM.fragment(renderToStaticMarkup(createElement(HomeDocNoticeBody, { notice: value })));
  }
  const changed = render(notice);
  assert.equal(changed.querySelector('[aria-label="Your note"] p')?.textContent, notice.note);
  assert.equal(changed.querySelector(".home-note-notice > p")?.textContent, notice.text);
  assert.equal(changed.querySelector("a")?.textContent, "Review current card");
  assert.equal(changed.querySelector("a")?.getAttribute("href"), notice.source_href);
  assert.equal(render({ ...notice, source_href: null }).querySelector("a"), null);
  for (const state of ["question", "failed", "waiting", "refused"] satisfies HomeDocNotice["state"][]) {
    assert.equal(render({ ...notice, state }).querySelector("a"), null);
  }
});

test("review source shows unavailable for an empty thread or missing original email", () => {
  const { thread, sourceActivityId, ...legacyDraft } = engineDraft;
  const unavailable = "<p>The original email is unavailable.</p>";
  assert.equal(renderToStaticMarkup(createElement(ReviewSource, { review: engineDraft })), unavailable);
  assert.equal(renderToStaticMarkup(createElement(ReviewSource, { review: legacyDraft })), unavailable);
  assert.equal(renderToStaticMarkup(createElement(ReviewSource, { review: null })), "");
});
