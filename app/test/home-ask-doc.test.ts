import assert from "node:assert/strict";
import test from "node:test";
import { askDocHref, askDocSuggestion } from "../src/ui/home/ask-doc.ts";

test("Ask Doc offers the next question a move calls for", () => {
  assert.equal(
    askDocSuggestion({ kind: "meeting", group: "Today", filter: "steps" }),
    "Summarize this meeting and draft the follow-up.",
  );
  assert.equal(
    askDocSuggestion({ kind: "date", group: "This week", filter: "dates" }),
    "What needs to happen before this date?",
  );
  assert.equal(
    askDocSuggestion({ kind: "item", group: "Waiting", filter: "email" }),
    "Draft a short nudge to follow up.",
  );
  assert.equal(askDocSuggestion({ kind: "item", group: "Today", filter: "email" }), "Draft a reply to this email.");
  assert.equal(
    askDocSuggestion({ kind: "item", group: "Overdue", filter: "steps" }),
    "Gather the details and draft the follow-up.",
  );
});

test("A move with no linked record opens a new chat carrying its title with the question", () => {
  const href = askDocHref("Check in on the demo suite", "Draft the follow-up.");
  assert.ok(href.startsWith("/doc-chats#"));
  assert.equal(
    new URLSearchParams(href.slice("/doc-chats#".length)).get("question"),
    "Check in on the demo suite\n\nDraft the follow-up.",
  );
});
