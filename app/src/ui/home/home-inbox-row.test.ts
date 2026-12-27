/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentProps, createElement, isValidElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import { createDraftEdits } from "./draft-edits.ts";
import type { InboxRowPorts } from "./home-inbox-row.tsx";
import type { InboxItem } from "./inbox.tsx";
import type { ReviewCard } from "./review-card.tsx";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { renderInboxRow, taskButtons } = await import("./home-inbox-row.tsx");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
test.after(() => hook.deregister());

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "location", "HTMLElement"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
test.after(() => dom.window.close());

const step = parseEngineDashboardCard(homeReminder, {});
assert.ok(step.source_type === "next_action");
const waiting = {
  ...step,
  section: "snoozed",
  disposition: "snoozed",
  snoozed_until: "2026-11-06T15:00:00Z",
} satisfies InboxItem;

function ports(overrides: Partial<InboxRowPorts> = {}): InboxRowPorts {
  return {
    home: true,
    redesigned: true,
    openingLocked: false,
    online: true,
    busy: false,
    editingReview: false,
    snoozeOpener: { current: null },
    openSnooze() {},
    submitDrop() {},
    setDropping() {},
    items: [step],
    reviewing: null,
    itemId: undefined,
    today: "2026-11-05",
    pending: false,
    hasActor: true,
    readOnly: false,
    finishedElsewhere: false,
    savingReview: false,
    gesture: { current: null },
    docLinkRequest: undefined,
    drafts: createDraftEdits(),
    act() {},
    finish() {},
    async changeStepItem() {},
    openCard() {},
    openEvidence() {},
    async undoAutomatic() {},
    checkingAutomaticUndo: () => false,
    review: {
      client: undefined,
      revision: 0,
      decisionCoverage: false,
      covering: false,
      sender: null,
      canDeclineFiling: false,
      objectivesFor: () => ({ objectives: [], selected: undefined, delivery: null }),
      triage: {
        canSave: () => true,
        filingDismiss: { current: null },
        filingReady() {},
        sender() {},
        filed() {},
        refresh() {},
        async openDraft() {},
        async readback() {
          return null;
        },
        display() {},
      },
      directionFor: () => undefined,
      unsavedDraft: () => undefined,
      select() {},
      position: () => undefined,
      close() {},
      clear() {},
      finished: () => null,
      blockSwitching() {},
      busy() {},
      confirmed() {},
      askUpdated() {},
    },
    ...overrides,
  };
}

function mount(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient();
  query.setQueryData(["home-drop-reasons", "next_step"], []);
  t.after(() => {
    act(() => root.unmount());
    query.clear();
    host.remove();
  });
  return {
    host,
    query,
    show(node: ReactNode) {
      act(() =>
        root.render(createElement(QueryClientProvider, { client: query }, createElement(MemoryRouter, null, node))),
      );
    },
    get<T extends HTMLElement>(selector: string) {
      const element = host.querySelector<T>(selector);
      assert.ok(element, selector);
      return element;
    },
    button(label: string) {
      const button = [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
      assert.ok(button, label);
      return button;
    },
  };
}

test("task buttons preserve the quick action opener and use each mode's drop behavior", (t) => {
  const view = mount(t);
  const openSnooze = t.mock.fn();
  const submitDrop = t.mock.fn();
  const setDropping = t.mock.fn();
  const row = ports({ openSnooze, submitDrop, setDropping });
  const show = (overrides: Partial<InboxRowPorts>) => {
    const { snoozeButton, dropButton } = taskButtons(step, { ...row, ...overrides });
    view.show(
      createElement(
        "div",
        null,
        createElement("button", { type: "button", className: "home-move-row" }, "Open move"),
        createElement("div", { className: "home-quick-actions" }, snoozeButton, dropButton),
      ),
    );
  };

  show({});
  const snooze = view.button("Snooze");
  assert.equal(snooze.className, "v2-btn v2-btn--secondary");
  assert.ok(snooze.hasAttribute("data-home-snooze"));
  snooze.click();
  assert.deepEqual(openSnooze.mock.calls[0]?.arguments, [[step]]);
  assert.equal(row.snoozeOpener.current, view.button("Open move"));
  view.button("Drop").click();
  assert.deepEqual(submitDrop.mock.calls[0]?.arguments, [
    step,
    "",
    { kind: "step", id: step.action_id, version: step.action_version },
  ]);
  assert.equal(setDropping.mock.callCount(), 0);

  show({ online: false });
  assert.equal(view.button("Snooze").disabled, true);
  assert.equal(view.button("Drop").disabled, true);
  show({ home: false, redesigned: false });
  assert.equal(view.button("Snooze").hasAttribute("data-home-snooze"), false);
  view.button("Drop").click();
  assert.deepEqual(setDropping.mock.calls[0]?.arguments, [{ item: step, opener: view.button("Open move") }]);
});

test("pane actions wake waiting cards and hide writes on a read-only or finished card", (t) => {
  const view = mount(t);
  const actOn = t.mock.fn();
  const row = ports({ act: actOn });
  view.show(renderInboxRow(waiting, row, { actionsOnly: true }));
  const wake = view.button("Wake");
  assert.equal(wake.className, "v2-btn v2-btn--secondary");
  assert.equal(view.host.querySelectorAll("button").length, 1);
  wake.click();
  assert.deepEqual(actOn.mock.calls[0]?.arguments, ["unsnooze", [waiting]]);

  for (const overrides of [{ readOnly: true }, { finishedElsewhere: true }]) {
    view.show(renderInboxRow(waiting, { ...row, ...overrides }, { actionsOnly: true }));
    assert.equal(view.host.innerHTML, "");
  }
  view.show(renderInboxRow(waiting, { ...row, openingLocked: true }, { actionsOnly: true }));
  assert.equal(view.button("Wake").disabled, true);
});

test("pane actions save steps and tour feedback through their own operations and submit a drop reason", (t) => {
  const view = mount(t);
  const finish = t.mock.fn();
  const actOn = t.mock.fn();
  const submitDrop = t.mock.fn();
  const openSnooze = t.mock.fn();
  const row = ports({ finish, act: actOn, submitDrop, openSnooze });
  view.show(renderInboxRow(step, row, { actionsOnly: true }));
  const done = view.button("Mark done");
  assert.ok(done.hasAttribute("data-pane-primary"));
  done.click();
  assert.deepEqual(finish.mock.calls[0]?.arguments, [step, "complete"]);
  view.button("Snooze").click();
  assert.deepEqual(openSnooze.mock.calls[0]?.arguments, [[step]]);
  assert.equal(row.snoozeOpener.current, view.button("Snooze"));
  assert.ok(view.host.querySelector("form.home-drop-actions"));
  view.button("Already handled").click();
  assert.deepEqual(submitDrop.mock.calls[0]?.arguments, [step, "Already handled", undefined, undefined]);

  const id = "44444444-4444-4444-8444-444444444444";
  const tour = parseEngineDashboardCard(
    {
      ...homeReminder,
      item_id: `tour_feedback:${id}`,
      card_id: `tour_feedback:${id}`,
      source_id: id,
      source_type: "tour_feedback",
      kind_label: "Tour feedback",
      action_id: null,
      action_version: null,
    },
    { home_mark_drop: true },
  );
  view.show(renderInboxRow(tour, row, { actionsOnly: true }));
  view.button("Mark done").click();
  assert.deepEqual(actOn.mock.calls[0]?.arguments, ["done", [tour]]);
  assert.equal(finish.mock.callCount(), 1);
  assert.equal(view.host.querySelector("form.home-drop-actions"), null);
});

type ReviewProps = ComponentProps<typeof ReviewCard<InboxItem>>;

function reviewElement(item: InboxItem, row: InboxRowPorts) {
  const wrapper = renderInboxRow(item, row, { renderReviewOnly: true });
  assert.ok(isValidElement<{ children: [ReactNode, ReactNode] }>(wrapper));
  const element = wrapper.props.children[1];
  assert.ok(isValidElement<ReviewProps>(element));
  return element;
}

test("review-only uses the saved review key, current version, triage, and save ports", async (t) => {
  const id = "33333333-3333-4333-8333-333333333333";
  const draft = parseEngineDashboardCard(
    {
      ...homeReminder,
      item_id: `reply_draft:${id}`,
      card_id: "sample-review",
      source_id: id,
      source_type: "email_proposal",
      kind_label: "Reply draft",
      action_id: null,
      action_version: null,
      deal_id: null,
      reply_draft_id: id,
      reply_draft_status: "pending",
    },
    {},
  );
  const row = ports({ reviewing: draft, items: [{ ...draft, base_version: "new-version" }] });
  const close = t.mock.fn();
  const finished = t.mock.fn(() => null);
  const confirmed = t.mock.fn();
  const client: NonNullable<InboxRowPorts["review"]["client"]> = {
    current: async (item) => item,
    load: async () => ({ kind: "suggestions", operations: [], proposals: [] }),
    checkFilingReason: async () => {
      throw new Error("Unexpected filing read");
    },
    run: async () => ({ item: null }),
  };
  row.review = { ...row.review, client, revision: 7, close, finished, confirmed };
  const element = reviewElement(draft, row);
  assert.equal(element.key, `sample-review:${id}:7`);
  assert.equal(element.props.item, draft);
  assert.equal(element.props.liveVersion, "new-version");
  assert.equal(element.props.client, client);
  assert.equal(element.props.embedded, true);
  assert.ok(element.props.triage?.canSave());
  element.props.close();
  element.props.finished?.();
  await element.props.confirmed?.(draft);
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(finished.mock.calls[0]?.arguments, [draft]);
  assert.deepEqual(confirmed.mock.calls[0]?.arguments, [draft]);

  const legacy = { ...row, redesigned: false };
  assert.equal(reviewElement(draft, legacy).key, "sample-review");
  assert.equal(
    reviewElement(draft, { ...legacy, review: { ...legacy.review, decisionCoverage: true } }).key,
    `sample-review:${id}`,
  );
  const readOnly = reviewElement(draft, { ...row, readOnly: true }).props;
  assert.equal(readOnly.readOnly, true);
  assert.equal(readOnly.allowScheduleActions, false);
});

test("review-only renders the partner ask in place of standard review children", (t) => {
  const view = mount(t);
  const ask = {
    id: "sample",
    author_id: "partner-a",
    recipient_id: "partner-b",
    first_read_at: null,
    target: null,
    proposalHref: "/deals?deal=sample",
  };
  const item = { ...step, item_id: "partner_ask:sample", partnerAsk: ask, repeatMark: "Standard review copy" };
  view.query.setQueryData(["partner-ask", item.item_id], { item, ask, author: "Dell" });
  view.query.setQueryDefaults(["partner-ask"], { staleTime: Infinity });
  view.show(renderInboxRow(item, ports({ reviewing: item }), { renderReviewOnly: true }));
  assert.equal(view.get(".home-partner-ask a").getAttribute("href"), ask.proposalHref);
  assert.doesNotMatch(view.host.textContent ?? "", /Standard review copy/);
  assert.equal(view.host.querySelector("article"), null);
});

test("review-only shows the call summary and preserves automatic resolution undo", (t) => {
  const view = mount(t);
  const undoAutomatic = t.mock.fn(async () => {});
  const happened_at = "2026-11-02T16:15:00.000Z";
  const item = {
    ...step,
    source_type: "capture_post_call_action",
    open_url: "/calls?session=sample",
    source_activity: {
      kind: "call",
      happened_at,
      contact: "Sample Contact",
      summary: "Tour confirmed.",
      quote: "Bring the plan.",
    },
    automaticResolution: { next_step_id: "sample-step", change_id: 3 },
  } satisfies InboxItem & { source_activity: unknown };
  const row = ports({ reviewing: item, undoAutomatic });
  view.show(renderInboxRow(item, row, { renderReviewOnly: true }));
  assert.equal(view.get(".home-call-summary h3").textContent, "Call summary");
  assert.equal(view.get(".home-call-meta time").getAttribute("datetime"), happened_at);
  assert.equal(view.get(".home-call-meta a").getAttribute("href"), `/deals?deal=${step.deal_id}`);
  assert.equal(view.get(".home-call-summary blockquote").textContent, "Bring the plan.");
  view.button("Undo").click();
  assert.deepEqual(undoAutomatic.mock.calls[0]?.arguments, [item]);

  view.show(
    renderInboxRow(
      item,
      { ...row, checkingAutomaticUndo: () => true },
      {
        renderReviewOnly: true,
        detailFacts: [{ label: "Evidence", value: "They said: Bring the plan." }],
      },
    ),
  );
  assert.equal(view.host.querySelector("blockquote"), null);
  assert.equal(view.button("Check outcome").disabled, false);
  view.show(renderInboxRow(item, { ...row, savingReview: true }, { renderReviewOnly: true }));
  assert.equal(view.button("Saving…").disabled, true);
});

test("full rows keep Home shortcuts, Inbox record links, and button actions", (t) => {
  const view = mount(t);
  const openCard = t.mock.fn();
  const finish = t.mock.fn();
  const item = { ...step, card_id: "sample-group", title: "Confirm the follow-up" };
  const row = ports({ redesigned: false, openCard, finish, itemId: item.item_id });
  const home = renderInboxRow(item, row);
  assert.ok(isValidElement(home));
  assert.equal(home.key, "sample-group");
  view.show(home);
  const article = view.get("article");
  const link = view.get<HTMLAnchorElement>("h3 a");
  assert.equal(article.className, "inbox-row inbox-row-explained");
  assert.equal(article.dataset.inboxRow, item.item_id);
  assert.equal(article.dataset.current, "true");
  assert.equal(article.getAttribute("aria-labelledby"), `home-title-${item.item_id} home-reason-${item.item_id}`);
  assert.ok(article.hasAttribute("data-shortcut-card"));
  assert.ok(link.hasAttribute("data-shortcut-open"));
  assert.equal(link.getAttribute("aria-current"), "true");
  assert.equal(link.getAttribute("aria-expanded"), "false");
  assert.equal(link.getAttribute("href"), `/inbox/card/${encodeURIComponent(item.item_id)}`);
  assert.equal(view.get(".home-whole-word").textContent, "follow-up");
  link.click();
  assert.deepEqual(openCard.mock.calls[0]?.arguments, [item, link]);
  view.button("Mark done").click();
  assert.deepEqual(finish.mock.calls[0]?.arguments, [item, "complete"]);

  view.show(renderInboxRow(item, { ...row, home: false }));
  assert.equal(view.get("article"), article);
  assert.equal(article.getAttribute("aria-labelledby"), null);
  assert.equal(article.hasAttribute("data-shortcut-card"), false);
  assert.equal(view.get("h3 a").getAttribute("href"), step.open_url);
  assert.equal(view.get("h3 a").getAttribute("aria-expanded"), null);
  assert.match(view.get(".inbox-context").textContent ?? "", /Task · Example Dental/);
  view.button("Mark done").click();
  assert.deepEqual(finish.mock.calls[1]?.arguments, [item, "complete"]);
});

test("a row Doc is working on says so by name", (t) => {
  const view = mount(t);
  const { presentation, ...bare } = step;
  view.show(renderInboxRow({ ...bare, source_state: "working" }, ports()));
  assert.match(view.host.textContent ?? "", /Doc is working\./);
});

function touch(target: HTMLElement, type: "touchstart" | "touchend", clientX: number, clientY: number) {
  const event = new dom.window.Event(type, { bubbles: true });
  Object.defineProperty(event, type === "touchstart" ? "touches" : "changedTouches", { value: [{ clientX, clientY }] });
  target.dispatchEvent(event);
}

test("full rows keep the focused title as the snooze opener and handle both swipe directions", (t) => {
  const view = mount(t);
  const openSnooze = t.mock.fn();
  const actOn = t.mock.fn();
  const row = ports({ openSnooze, act: actOn });
  view.show(renderInboxRow(step, row));
  const article = view.get("article");
  const title = view.get("h3 a");
  assert.equal(article.dataset.rowOpens, "true");
  title.focus();
  view.button("Snooze").click();
  assert.equal(row.snoozeOpener.current, title);
  touch(article, "touchstart", 170, 10);
  touch(article, "touchend", 60, 60);
  touch(article, "touchstart", 170, 10);
  touch(article, "touchend", 90, 10);
  assert.equal(openSnooze.mock.callCount(), 1);
  touch(article, "touchstart", 170, 10);
  touch(article, "touchend", 70, 12);
  assert.deepEqual(openSnooze.mock.calls[1]?.arguments, [[step]]);
  assert.equal(row.snoozeOpener.current, title);
  assert.equal(row.gesture.current, null);

  view.show(renderInboxRow(waiting, row));
  touch(article, "touchstart", 35, 10);
  touch(article, "touchend", 140, 10);
  assert.deepEqual(actOn.mock.calls[0]?.arguments, ["unsnooze", [waiting]]);
  view.show(renderInboxRow(waiting, { ...row, busy: true }));
  touch(article, "touchstart", 35, 10);
  touch(article, "touchend", 140, 10);
  assert.equal(actOn.mock.callCount(), 1);
});
