import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import { nextLiveTick } from "../live-channel.ts";
import type { Undo } from "./home-inbox-helpers.ts";
import type { Command, Cover, ItemResult } from "./inbox.tsx";
import type { QueueMove } from "./move-queue.ts";

const uiSource = new URL("../", import.meta.url).href;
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
  coveredNames,
  coveredSummary,
  coverFailure,
  homeCardCue,
  inboxRefusal,
  isWaitingCard,
  liveReads,
  moveShortcut,
  noteAuthority,
  queryKey,
  savedLabel,
  savedMessage,
  undoable,
} = await import("./home-inbox-helpers.ts");
const { keepWordsWhole } = await import("./home-covered-review.tsx");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
test.after(() => hook.deregister());

const card = parseEngineDashboardCard(homeReminder, {});

test("noteAuthority describes the affected record and omits notes for vendor focus, watches and quiet vendors", () => {
  const move = {
    kind: "item",
    item: card,
    id: card.item_id,
    title: card.title,
    record: null,
    category: "Task",
    status: undefined,
    filter: "tasks",
    group: "Today",
    due: card.due_on,
  } satisfies QueueMove;
  const decision = {
    ...move,
    kind: "decision",
    record: "Example record",
    work: {
      record: "Example record",
      nudges: [],
      decision: {
        key: "decision",
        digest: "sample-digest",
        kind: "inbound",
        deal_id: "sample-deal",
        deal_name: "Example deal",
        source: { kind: "email", activity_id: "sample-activity" },
        basis_hash: null,
        reason: "Review the sample",
        comparisons: [],
        evidence: [],
        effects: [],
        covered: [],
        questions: [],
      },
    },
  } satisfies QueueMove;
  const anchor = { item_id: card.item_id, base_version: card.base_version };
  const quiet = {
    kind: "quiet",
    subject_type: "vendor",
    subject_id: "sample-vendor",
    party_id: "sample-party",
    due_on: "2026-11-05",
    last_contact_on: null,
  } satisfies HomeDocNoteTarget;

  assert.equal(
    noteAuthority({ kind: "vendor_meeting", vendor_id: "vendor", contact_id: "contact", version: "1" }, move),
    undefined,
  );
  assert.equal(
    noteAuthority({ kind: "step", ...anchor }, null),
    "Doc can update this step. Sending still needs approval.",
  );
  assert.equal(
    noteAuthority({ kind: "decision", key: "decision", digest: "sample-digest" }, decision),
    "Doc can save an explicit note to Example deal. Sending still needs approval.",
  );
  assert.equal(
    noteAuthority({ kind: "update", ...anchor }, move),
    "Doc can save an explicit note to Example Dental. Sending still needs approval.",
  );
  assert.equal(noteAuthority({ kind: "watch", id: "sample-watch", version: 1 }, move), undefined);
  assert.equal(noteAuthority(quiet, move), undefined);
});

const covers = (...names: (string | null)[]): Cover[] =>
  names.map((record_name, index) => ({
    record_name,
    item_id: `next_action:step-${index}`,
    action_id: `step-${index}`,
    base_version: "1",
    action_version: 1,
  }));

test("covered names and summaries count the reminders and spell out the named records", () => {
  assert.equal(coveredNames(covers("A")), null);
  assert.equal(coveredNames(covers("A", "B")), "A and B");
  assert.equal(coveredNames(covers("A", "B", "C", "A")), "A, B and C");
  assert.equal(coveredNames(covers("A", "B", "C", "D")), "A, B and 2 more");
  assert.equal(coveredNames(covers("A", null, "B", null)), "A, B and 2 more");
  assert.equal(coveredNames(covers(null, null)), null);
  assert.equal(coveredSummary(covers("A", "A")), "Covers 2 reminders");
  assert.equal(coveredSummary(covers("A", "B", "C")), "Covers 3 reminders · A, B, C");
  assert.equal(coveredSummary(covers("A", "B", "C", "D")), "Covers 4 reminders · A, B, C, D");
  assert.equal(coveredSummary(covers("A", null)), "Covers 2 reminders · A and 1 more");
});

test("covered save failures distinguish named, unnamed and wholly failed saves", () => {
  const entries = covers("A", "B", null);
  const results = (successes: boolean[]): ItemResult[] =>
    entries.map(({ item_id }, index) =>
      successes[index] ? { item_id, ok: true, item: null } : { item_id, ok: false, error: "sample failure" },
    );
  assert.equal(coverFailure(entries, results([true, false, true])), "Saved 2 of 3. Not saved: B.");
  assert.equal(coverFailure(entries, results([true, true, false])), "Saved 2 of 3. 1 wasn't saved.");
  assert.equal(coverFailure(entries, results([true, false, false])), "Saved 1 of 3. 2 weren't saved.");
  assert.equal(coverFailure(entries, results([false, false, false])), "None of the 3 reminders were saved.");
});

test("save labels describe the action and confirmations name one card or count several", () => {
  const until = "2026-12-15T02:00:00Z";
  const args = { idempotency_key: "sample-key", items: [card] };
  const covered = { action: "cover", covers: covers("A", "B"), args } as const;
  const requests: [Command, string][] = [
    [{ ...covered, change: "snooze", until }, "Snoozed until Mon, Dec 14"],
    [{ ...covered, change: "complete" }, "Marked done"],
    [{ action: "snooze", engine_marks: true, args: { ...args, until } }, "Snoozed until Mon, Dec 14"],
    [{ action: "unsnooze", engine_marks: true, args }, "Back in your inbox"],
  ];
  for (const [request, label] of requests) assert.equal(savedLabel(request), label);
  assert.equal(savedMessage("Marked done", [card]), "Marked done: Confirm the sample showing.");
  assert.equal(savedMessage("Marked done", [card, { ...card, item_id: "another-card" }]), "Marked done: 2 cards.");
});

test("Undo for a mark requires the saved state and version, while a vanished completion can still be undone", () => {
  const mark = {
    item_id: card.item_id,
    base_version: card.base_version,
    disposition: null,
    snoozed_until: null,
  } as const;
  const reopen = { items: [card], mark } satisfies Undo;
  const complete = { ...reopen, mark: { ...mark, completion: true } } satisfies Undo;
  const done = { ...card, source_state: "done" } as const;

  assert.equal(undoable({ items: [card], action: "reopen" }, []), true);
  assert.equal(undoable(reopen, [card]), true);
  assert.equal(undoable(reopen, [{ ...card, base_version: "2" }]), false);
  assert.equal(undoable(reopen, [{ ...card, source_state: "working" }]), false);
  assert.equal(undoable(reopen, [done]), false);
  assert.equal(undoable(complete, [done]), true);
  assert.equal(undoable(complete, [card]), false);
  assert.equal(undoable(complete, []), true);
  assert.equal(undoable(reopen, []), false);
});

test("Home cues distinguish failed work, reviewable drafts and waiting cards", () => {
  assert.equal(homeCardCue({ ...card, source_state: "failed" }), "Didn't go through");
  assert.equal(homeCardCue({ ...card, kind_label: "Reply draft" }), "Draft ready");
  assert.equal(homeCardCue(card), null);
  for (const section of ["held", "snoozed", "working"] as const) {
    assert.equal(isWaitingCard({ ...card, section }), true);
  }
  assert.equal(isWaitingCard(card), false);
  const draft = { ...card, section: "working", reply_draft_id: "sample-draft", review_required: true } as const;
  assert.equal(isWaitingCard(draft), false);
});

test("inbox refusals explain the mapped codes and give a retry option for unknown results", () => {
  const refusals = {
    version_conflict: "This card changed on the server. Dismiss and refresh before another action.",
    invalid_completion: "This completion can no longer be undone. Refresh to review the task.",
    action_not_found: "This task is no longer available. Refresh to review current work.",
    action_not_open: "This task is no longer open. Refresh to review its current state.",
    partner_required: "Sign in as a verified partner before changing this task.",
    human_only_verb_requires_verified_partner: "Sign in as a verified partner before changing this task.",
    unattended_runner_authority_not_admitted: "Sign in as a verified partner before changing this task.",
    invalid_action_id: "This task could not be identified safely. Refresh before another action.",
    invalid_base_version: "This task could not be identified safely. Refresh before another action.",
    key_reuse: "This request does not match its original attempt. Dismiss and refresh before another action.",
  };
  for (const [code, text] of Object.entries(refusals)) assert.equal(inboxRefusal(code), text, code);
  for (const code of ["unknown", undefined]) {
    assert.equal(
      inboxRefusal(code),
      "The server did not confirm this change. Retry the same request or dismiss and refresh.",
    );
  }
});

test("hyphenated words stay within a span while other words remain plain text", () => {
  const title = "Send the follow-up and a one-page summary";
  const html = renderToStaticMarkup(createElement("div", null, keepWordsWhole(title)));
  assert.equal(
    html,
    '<div>Send the <span class="home-whole-word">follow-up</span> and a <span class="home-whole-word">one-page</span> summary</div>',
  );
  assert.equal(
    renderToStaticMarkup(createElement("div", null, keepWordsWhole("Send a summary"))),
    "<div>Send a summary</div>",
  );
});

const filters = { queryKey, exact: true, type: "active" } as const;

test("refresh reads again after an in-flight read that predates the notice, then stops", async (t) => {
  const cache = new QueryClient();
  let finishFirst: (() => void) | undefined;
  const first = new Promise<string>((resolve) => {
    finishFirst = () => resolve("before notice");
  });
  const queryFn = t.mock.fn(async () => "after notice");
  queryFn.mock.mockImplementationOnce(() => first);
  const observer = new QueryObserver(cache, { queryKey, queryFn });
  const unsubscribe = observer.subscribe(() => {});
  const reads = liveReads(cache);
  t.after(() => {
    reads.stop();
    unsubscribe();
    cache.clear();
  });

  const heardAt = nextLiveTick();
  assert.equal(reads.shows(filters, heardAt), false);
  const refresh = reads.refresh(filters, heardAt);
  assert.ok(finishFirst);
  finishFirst();
  await refresh;

  assert.equal(queryFn.mock.callCount(), 2);
  assert.equal(cache.getQueryData(queryKey), "after notice");
  assert.equal(reads.shows(filters, heardAt), true);
  await reads.refresh(filters, heardAt);
  assert.equal(queryFn.mock.callCount(), 2);
});

test("refresh stops when a new read fails to show the notice", async (t) => {
  const cache = new QueryClient();
  cache.setQueryData(queryKey, "old");
  const queryFn = t.mock.fn(async () => {
    throw Error("sample read failure");
  });
  const observer = new QueryObserver(cache, { queryKey, queryFn, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  const reads = liveReads(cache);
  t.after(() => {
    reads.stop();
    unsubscribe();
    cache.clear();
  });

  const heardAt = nextLiveTick();
  await reads.refresh(filters, heardAt);
  assert.equal(queryFn.mock.callCount(), 1);
  assert.equal(cache.getQueryData(queryKey), "old");
  assert.equal(reads.shows(filters, heardAt), false);
});

test("Home shortcuts focus the filter and act only on an available button in the active row", async (t) => {
  const dom = new JSDOM("<div id='root'></div>");
  for (const key of ["window", "document", "HTMLElement", "Element"] as const) {
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
    t.after(() => Reflect.deleteProperty(globalThis, key));
  }
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  t.after(() => Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT"));
  const { createRoot } = await import("react-dom/client");
  const host = document.getElementById("root");
  assert.ok(host);
  const root = createRoot(host);
  const primaryClick = t.mock.fn();
  const snoozeClick = t.mock.fn();
  await act(() =>
    root.render(
      createElement(
        "section",
        { onKeyDown: moveShortcut },
        createElement("button", { type: "button", "data-shortcut-filter": true }, "Filter"),
        createElement("button", { type: "button", className: "home-move-row", "aria-pressed": true }, "Selected row"),
        createElement("button", { type: "button", className: "home-move-row", "aria-pressed": false }, "Another row"),
        createElement("textarea"),
        createElement(
          "div",
          { className: "home-focus-host" },
          createElement("button", { type: "button", "data-pane-primary": true, onClick: primaryClick }, "Primary"),
          createElement("button", { type: "button", "data-home-snooze": true, onClick: snoozeClick }, "Snooze"),
        ),
      ),
    ),
  );

  const [filter, selected, other, primary, snooze] = host.querySelectorAll("button");
  const editor = host.querySelector("textarea");
  const pane = host.querySelector(".home-focus-host");
  assert.ok(filter && selected && other && primary && snooze && editor && pane);
  function press(target: HTMLElement, key: string, options: KeyboardEventInit = {}, prevented = false) {
    target.focus();
    const event = new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    if (prevented) event.preventDefault();
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  try {
    for (const button of [primary, snooze]) {
      const rect = new dom.window.DOMRect(0, 0, 40, 30);
      t.mock.method(button, "getClientRects", () => Object.assign([rect], { item: () => rect }));
    }
    assert.equal(press(other, "F"), true);
    assert.equal(document.activeElement, filter);
    assert.equal(press(selected, "e"), true);
    assert.equal(press(selected, "s"), true);

    assert.equal(press(other, "e"), false);
    assert.equal(press(editor, "f"), false);
    assert.equal(document.activeElement, editor);
    assert.equal(press(selected, "e", { ctrlKey: true }), false);
    assert.equal(press(selected, "e", {}, true), true);
    primary.disabled = true;
    assert.equal(press(selected, "e"), false);
    pane.setAttribute("inert", "");
    assert.equal(press(selected, "s"), false);
    assert.equal(primaryClick.mock.callCount(), 1);
    assert.equal(snoozeClick.mock.callCount(), 1);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
  }
});
