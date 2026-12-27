import assert from "node:assert/strict";
import test from "node:test";
import {
  clientNoteText,
  clientStatusWord,
  recordedCode,
  recordedValue,
  recordSections,
  shortNote,
  type VendorConversationEntry,
  vendorConversationContains,
  vendorNote,
} from "../src/ui/js/workspace-business-detail-model.ts";

test("recorded values distinguish missing facts from zero, false, and lists", () => {
  for (const value of [null, undefined, "  ", []]) {
    assert.deepEqual(recordedValue(value), { known: false, text: "Not recorded" });
  }
  assert.deepEqual(recordedValue(false), { known: true, text: "No" });
  assert.deepEqual(recordedValue(true), { known: true, text: "Yes" });
  assert.deepEqual(recordedValue(0), { known: true, text: "0" });
  assert.deepEqual(recordedValue("  First  "), { known: true, text: "First" });
  assert.deepEqual(recordedValue(["First", "Second"]), { known: true, text: "First, Second" });
});

test("recorded codes show their label when resolved and retain unknown codes", () => {
  assert.deepEqual(recordedCode("survey", "Surveyor"), {
    known: true,
    resolved: true,
    text: "Surveyor",
    code: "survey",
  });
  assert.deepEqual(recordedCode("retired", ""), {
    known: true,
    resolved: false,
    text: "retired",
    code: "retired",
  });
  assert.deepEqual(recordedCode(null, "Surveyor"), {
    known: false,
    resolved: false,
    text: "Not recorded",
    code: null,
  });
});

test("client statuses use the directory labels", () => {
  assert.equal(clientStatusWord(null), null);
  assert.equal(clientStatusWord("active_deal"), "Open deal");
  assert.equal(clientStatusWord("past_client"), "Past client");
  assert.equal(clientStatusWord("no_deal_yet"), "No deal yet");
  assert.equal(clientStatusWord("legacy_status"), "No deal yet");
});

test("vendor notes keep conversation text and drop calendar and mailbox recovery details", () => {
  const note = [
    "Discussed the site (V-SUP-000) — recovered from Avery Example's CARR calendar history",
    "Calendar event May 2, 2024",
    "Follow up next week (recovered from the 2024-05-03 mailbox sweep)",
  ].join("\n");
  assert.equal(vendorNote(note), "Discussed the site\nFollow up next week");
  assert.equal(vendorNote("Discussed the site — recovered from the calendar backfill"), "Discussed the site");
  assert.equal(vendorNote("Recovered from CARR calendar history"), "");
  assert.equal(vendorNote(null), "");
});

test("short notes show at most 140 characters from the first line", () => {
  assert.equal(shortNote("First line\nSecond line"), "First line");
  assert.equal(shortNote(`${"a".repeat(140)}b\nSecond line`), "a".repeat(140));
  assert.equal(shortNote(null), "");
});

const conversation: VendorConversationEntry = {
  id: "synthetic-call",
  kind: "call",
  summary: "Discussed the site\nFollow up next week",
  detail: "Send the site plan",
  when: "2024-05-02T15:00:00Z",
};

test("vendor conversation matching accepts the same ID and rejects a different kind or time", () => {
  const summary = "Discussed the site";
  assert.equal(vendorConversationContains([conversation], { id: conversation.id, kind: "email" }), true);
  assert.equal(vendorConversationContains([conversation], { kind: "email", summary }), false);
  assert.equal(vendorConversationContains([conversation], { when: "2024-05-02T16:00:00Z", summary }), false);
  assert.equal(vendorConversationContains([conversation], { when: "2024-05-02T10:00:00-05:00", summary }), true);
});

test("vendor conversation matching deduplicates displayed summaries and details", () => {
  assert.equal(vendorConversationContains([conversation], { summary: "Discussed   the site (V-SUP-000)" }), true);
  assert.equal(vendorConversationContains([conversation], { detail: "Send  the site plan" }), true);
  assert.equal(
    vendorConversationContains([conversation], { summary: "Discussed the site", detail: "Schedule a visit" }),
    false,
  );
  assert.equal(vendorConversationContains([conversation], {}), false);
});

test("client notes keep ordinary parentheses and remove file paths", () => {
  assert.equal(
    clientNoteText("  Sent the plan (first draft) (example/notes/site plan.PDF)  "),
    "Sent the plan (first draft)",
  );
  assert.equal(clientNoteText(null), "");
});

test("client detail sections render stage, phones, source, and owner", () => {
  const sections = recordSections("clients", {
    recorded_status: "past_client",
    practice_stage: "second_location",
    phone: "+1 202.555.0142 x12",
    cell: "4155550143",
    acquisition_source: "  NATIONAL_ACCOUNT  ",
    acquisition_detail: "Existing active Salesforce opportunity imported; original acquisition source unavailable.",
    owner_label: "  avery Example  ",
  });
  assert.deepEqual(
    sections.map(({ title }) => title),
    ["Status and type", "Who they are", "Where", "Contact", "How it started", "About this record"],
  );
  const fields = Object.fromEntries(sections.flatMap(({ fields }) => fields.map(({ key, text }) => [key, text])));
  assert.equal(fields.recorded_status, "Past client");
  assert.equal(fields.practice_stage, "Second location");
  assert.equal(fields.phone, "(202) 555-0142 x12");
  assert.equal(fields.cell, "(415) 555-0143");
  assert.equal(fields.acquisition_source, "National account or corporate lead");
  assert.equal(fields.acquisition_detail, "Not recorded");
  assert.equal(fields.owner_label, "Avery");
  const legacySource = recordSections("clients", { acquisition_source: "old_system" })
    .flatMap(({ fields }) => fields)
    .find(({ key }) => key === "acquisition_source");
  assert.equal(legacySource?.text, "Not recorded");
  assert.equal(
    recordSections("clients", {})
      .flatMap(({ fields }) => fields)
      .some(({ key }) => key === "practice_stage"),
    false,
  );
});

test("vendor detail sections use vendor fields and suppress active contact status", () => {
  const sections = recordSections("vendors", {
    recorded_category: "survey",
    recorded_category_label: "Surveyor",
    contact_state: "active",
    phone: "202.555.0142",
    owner_label: "avery Example",
  });
  assert.deepEqual(
    sections.map(({ title }) => title),
    ["Category", "Who they are", "Contact", "Working together", "Notes", "Where", "About this record"],
  );
  const fields = sections.flatMap(({ fields }) => fields);
  assert.deepEqual(
    fields.find(({ key }) => key === "recorded_category"),
    {
      key: "recorded_category",
      label: "Category",
      text: "Surveyor",
      known: true,
      resolved: true,
      code: "survey",
    },
  );
  assert.equal(fields.find(({ key }) => key === "contact_state")?.known, false);
  assert.equal(fields.find(({ key }) => key === "phone")?.text, "202.555.0142");
  assert.equal(fields.find(({ key }) => key === "owner_label")?.text, "Avery");
});
