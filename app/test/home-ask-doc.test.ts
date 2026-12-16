import assert from "node:assert/strict";
import test from "node:test";
import { askDocQuestion, askDocSuggestion, askDocSuggestionLabel, objectiveDocScope } from "../src/ui/home/ask-doc.ts";
import { homeNoteBody, submitHomeNote } from "../src/ui/home/home-doc-note.ts";

test("Ask Doc offers the next question a move calls for", () => {
  assert.equal(
    askDocSuggestion({ kind: "meeting", filter: "tasks" }),
    "Summarize this meeting and draft the follow-up.",
  );
  assert.equal(askDocSuggestion({ kind: "date", filter: "tasks" }), "What needs to happen before this date?");
  assert.equal(
    askDocSuggestion({ kind: "item", status: "hold", filter: "email" }),
    "Draft a short nudge to follow up.",
  );
  assert.equal(askDocSuggestion({ kind: "item", filter: "email" }), "Draft a reply to this email.");
  assert.equal(askDocSuggestion({ kind: "item", filter: "tasks" }), "Gather the details and draft the follow-up.");
  assert.equal(askDocSuggestion({ kind: "quiet", filter: "tasks" }), "Want me to check in with an email?");
  assert.equal(askDocSuggestionLabel({ kind: "prep", filter: "tasks" }), "Insert meeting prep question");
  assert.equal(askDocSuggestionLabel({ kind: "meeting", filter: "tasks" }), "Insert meeting summary question");
  assert.equal(askDocSuggestionLabel({ kind: "date", filter: "tasks" }), "Insert checklist question");
  assert.equal(askDocSuggestionLabel({ kind: "quiet", filter: "tasks" }), "Insert check-in question");
  assert.equal(askDocSuggestionLabel({ kind: "item", status: "hold", filter: "email" }), "Insert nudge question");
  assert.equal(askDocSuggestionLabel({ kind: "item", filter: "email" }), "Insert reply question");
  assert.equal(askDocSuggestionLabel({ kind: "item", filter: "tasks" }), "Insert follow-up question");
});

test("Ask Doc uses the active filing or reply instead of its enclosing record", () => {
  const filing = {
    kind: "filing",
    id: "proposal",
    emailId: "second-message",
    category: "filing",
    label: "Second email",
    activityId: "second-message",
    revision: "2",
    vendorOnly: false,
  } as const;
  assert.deepEqual(objectiveDocScope(filing), {
    kind: "email",
    id: "second-message",
    workflow: "email_filing",
    proposal_id: "proposal",
  });
  assert.deepEqual(
    objectiveDocScope({ kind: "draft", id: "saved-draft", version: 4, label: "Draft", category: "reply_draft" }),
    { kind: "reply_draft", id: "saved-draft", version: 4 },
  );
});

test("An unsupported record sends the explicit title and question without record scope", () => {
  assert.equal(
    askDocQuestion("Check in on the demo suite", "Draft the follow-up.", undefined),
    "Check in on the demo suite\n\nDraft the follow-up.",
  );
  assert.equal(
    askDocQuestion("Check in on the demo suite", "Draft the follow-up.", { kind: "deal", id: "deal" }),
    "Draft the follow-up.",
  );
});

test("Home notes check the same request after a lost response and require a 202 receipt", async () => {
  const conversation_id = "00000000-0000-4000-8000-000000000001";
  const turn_id = "00000000-0000-4000-8000-000000000002";
  const body = homeNoteBody({ action: "retry", conversation_id, turn_id });
  const replies = [
    Response.json({ conversation_id, turn_id }),
    Response.json({ conversation_id, turn_id }, { status: 202 }),
  ];
  const sent: (BodyInit | null | undefined)[] = [];
  const request = async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/engine/doc/home-notes");
    assert.equal(init.method, "POST");
    sent.push(init.body);
    const reply = replies.shift();
    if (!reply) throw Error("Missing test reply");
    return reply;
  };
  assert.deepEqual(await submitHomeNote(request, body), { state: "unknown" });
  assert.deepEqual(await submitHomeNote(request, body), { state: "accepted", receipt: { conversation_id, turn_id } });
  assert.deepEqual(sent, [body, body]);
});
