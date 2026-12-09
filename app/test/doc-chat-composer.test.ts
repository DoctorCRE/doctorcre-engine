import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askedQuestions,
  prefillQuestionFromHash,
  type QuestionRecall,
  recallQuestion,
  withQuote,
} from "../src/ui/doc-chat-composer.ts";
import { askDocHref, signalFromItem } from "../src/ui/territory-radar/model.ts";

const questions = askedQuestions([
  "Which example deals are open?",
  "Which example deals are open?",
  "Summarize the LOI.",
]);
const box = (value: string, caret = value.length, end = caret) => ({ value, selectionStart: caret, selectionEnd: end });

test("Repeated questions collapse so each step recalls a different one", () => {
  assert.deepEqual(questions, ["Which example deals are open?", "Summarize the LOI."]);
});

test("ArrowUp steps back through every question and ArrowDown returns to the unsent draft", () => {
  let recall: QuestionRecall = null;
  const first = recallQuestion("ArrowUp", box(""), questions, recall);
  assert.deepEqual(first, { recall: { index: 1, draft: "" }, text: "Summarize the LOI." });
  recall = first?.recall ?? null;
  const second = recallQuestion("ArrowUp", box("Summarize the LOI.", 0), questions, recall);
  assert.equal(second?.text, "Which example deals are open?");
  recall = second?.recall ?? null;
  assert.equal(recallQuestion("ArrowUp", box("Which example deals are open?", 0), questions, recall), null);
  const back = recallQuestion("ArrowDown", box("Which example deals are open?"), questions, recall);
  assert.equal(back?.text, "Summarize the LOI.");
  recall = back?.recall ?? null;
  assert.deepEqual(recallQuestion("ArrowDown", box("Summarize the LOI."), questions, recall), {
    recall: null,
    text: "",
  });
});

test("A draft is recalled from its start and restored after the newest question", () => {
  assert.equal(recallQuestion("ArrowUp", box("Half typed"), questions, null), null);
  const step = recallQuestion("ArrowUp", box("Half typed", 0), questions, null);
  assert.deepEqual(step?.recall, { index: 1, draft: "Half typed" });
  assert.deepEqual(recallQuestion("ArrowDown", box("Summarize the LOI."), questions, step?.recall ?? null), {
    recall: null,
    text: "Half typed",
  });
});

test("Arrows move between lines of a recalled question before stepping again", () => {
  const recall = { index: 1, draft: "" };
  assert.equal(recallQuestion("ArrowUp", box("First line\nSecond line"), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box("First line\nSecond line", 2), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box("Summarize", 0, 4), questions, recall), null);
  assert.equal(recallQuestion("ArrowDown", box(""), questions, null), null);
  assert.equal(recallQuestion("ArrowUp", box(""), [], null), null);
});

test("A quoted selection leads the question and keeps what was typed", () => {
  assert.equal(
    withQuote("", "  Rent rises 3% a year.\n\nTerm is ten years. "),
    "> Rent rises 3% a year.\n>\n> Term is ten years.\n\n",
  );
  assert.equal(
    withQuote("What does this mean?", "Rent rises 3% a year."),
    "> Rent rises 3% a year.\n\nWhat does this mean?",
  );
});

test("prefillQuestionFromHash reads Territory Radar #question handoffs without invoice/email query context", () => {
  const signal = signalFromItem({
    id: "00000000-0000-4000-8000-00000000a001",
    story_key: "a".repeat(64),
    source_id: "escambia-drc",
    corridor: "pensacola",
    market_id: null,
    jurisdiction: "Escambia County",
    category: "medical",
    stage: "hearing_scheduled",
    previous_stage: "filed",
    stage_changed_at: "2026-12-05T15:00:00Z",
    signal_tier: 1,
    confidence: "official",
    relevance: 90,
    title: "Westside Outpatient Surgery Center site plan review",
    summary: "Synthetic development review agenda entry.",
    location_text: "Synthetic Parkway corridor",
    source_url: "https://example.test/agenda/101",
    source_name: "Escambia Development Review Committee",
    published_at: "2026-12-04T18:00:00Z",
    detected_at: "2026-12-06T02:00:00Z",
    my_state: null,
  });
  const href = askDocHref(signal);
  const url = new URL(href, "https://app.example.invalid");
  assert.equal(url.pathname, "/doc-chats");
  assert.equal(url.search, "");

  const prefilled = prefillQuestionFromHash(url.hash, {
    chatId: null,
    hasInvoiceOrEmail: false,
    hasInitialContext: false,
  });
  assert.ok(prefilled);
  assert.match(prefilled, /Westside Outpatient Surgery Center site plan review/);
  assert.match(prefilled, /Pensacola · Escambia/);

  assert.equal(
    prefillQuestionFromHash("#question=Follow+up+on+this+invoice", {
      chatId: null,
      hasInvoiceOrEmail: true,
      hasInitialContext: true,
    }),
    "Follow up on this invoice",
  );
  assert.equal(
    prefillQuestionFromHash("#question=", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash("#question=%20%20", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash("#home=catch-up", { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash(url.hash, { chatId: "chat-1", hasInvoiceOrEmail: false, hasInitialContext: false }),
    null,
  );
  assert.equal(
    prefillQuestionFromHash(url.hash, { chatId: null, hasInvoiceOrEmail: false, hasInitialContext: true }),
    null,
  );
});
