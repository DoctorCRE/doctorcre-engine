import assert from "node:assert/strict";
import test from "node:test";
import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";
import { displayCase, outreachPreview } from "./outreach-text.ts";

test("license-list capitals read in natural case and keep credentials, entities and states", () => {
  assert.equal(displayCase("AVERY EXAMPLE"), "Avery Example");
  assert.equal(displayCase("FORT WALTON BEACH"), "Fort Walton Beach");
  assert.equal(displayCase("PENSACOLA"), "Pensacola");
  assert.equal(displayCase("O'NEIL-EXAMPLE"), "O'Neil-Example");
  assert.equal(displayCase("BLAIR EXAMPLE APRN"), "Blair Example APRN");
  assert.equal(displayCase("CASEY EXAMPLE DDS PA"), "Casey Example DDS PA");
  assert.equal(displayCase("EXAMPLE DENTAL LLC"), "Example Dental LLC");
  assert.equal(displayCase("EXAMPLE CITY FL"), "Example City FL");
  assert.equal(displayCase("DEVON EXAMPLE MD"), "Devon Example MD");
});

test("mixed-case names and places stay as written", () => {
  for (const written of ["Amanda Example", "McExample", "DeExample", "Example DDS", "Panama City", "Avery EXAMPLE"])
    assert.equal(displayCase(written), written);
});

type Draft = LeadDailyOutreach["drafts"][number];
const draft = (patch: Partial<Draft>, subject: string, body: string): Draft => ({
  enrollment_id: "00000000-0000-4000-8000-000000000301",
  profile_id: "00000000-0000-4000-8000-000000000401",
  name: "AVERY EXAMPLE",
  vertical: "dental",
  city: "EXAMPLE BEACH",
  sequence_name: "Dental and Optometry Associates",
  reason: "Associate planning a first office",
  touches: [
    { step_order: 1, delay_days: 0, subject, body },
    { step_order: 2, delay_days: 7, subject: "Second", body: "Second note" },
  ],
  ...patch,
});

test("the Touch 1 preview drops markdown stars and the typed sign-off Outlook already adds", () => {
  const preview = outreachPreview(
    draft(
      {},
      "*Confidential* space in EXAMPLE BEACH",
      "AVERY,\n\n**Confidential**: a new suite in EXAMPLE BEACH suits AVERY's plans.\n\nBest regards,\nJoe Example",
    ),
  );
  assert.equal(preview.name, "Avery Example");
  assert.equal(preview.city, "Example Beach");
  assert.deepEqual(preview.touch, {
    subject: "Confidential space in Example Beach",
    body: "Avery,\n\nConfidential: a new suite in Example Beach suits Avery's plans.",
  });
});

test("the seeded Touch 1 footer loses its typed sign-off and keeps the opt-out line", () => {
  // The footer schema/next.sql appends to every seeded step: closing, partner name, then the opt-out line.
  const optOut = "If you prefer no further emails, reply and I will close the loop.";
  const preview = outreachPreview(
    draft({}, "EXAMPLE BEACH market", `AVERY,\n\nGood to connect with you.\n\nBest regards,\nJoe Example\n\n${optOut}`),
  );
  assert.equal(preview.touch?.body, `Avery,\n\nGood to connect with you.\n\n${optOut}`);
});

test("the preview keeps a mixed-case prospect's words, credentials and a closing that is not a sign-off", () => {
  const preview = outreachPreview(
    draft(
      { name: "Blair Example DDS", city: null },
      "ETL for Blair",
      "Blair,\n\nThe ETL is ready for DDS review.\n\nThanks for the call last week.",
    ),
  );
  assert.equal(preview.name, "Blair Example DDS");
  assert.equal(preview.city, null);
  assert.deepEqual(preview.touch, {
    subject: "ETL for Blair",
    body: "Blair,\n\nThe ETL is ready for DDS review.\n\nThanks for the call last week.",
  });
});

test("Touch 1 is the first step even when the Engine lists touches out of order", () => {
  const [first, second] = draft({}, "First", "First note").touches;
  assert.ok(first && second);
  assert.equal(outreachPreview(draft({ touches: [second, first] }, "", "")).touch?.subject, "First");
  assert.equal(outreachPreview(draft({ touches: [second] }, "", "")).touch, null);
});
