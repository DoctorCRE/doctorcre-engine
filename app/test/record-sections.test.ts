import assert from "node:assert/strict";
import test from "node:test";
import { contactEmailHref, contactPhoneLinks, recordSections } from "../src/ui/js/workspace-business-model.ts";

const contactStatus = (dataset: "vendors" | "clients", state: string) =>
  recordSections(dataset, { contact_state: state })
    .flatMap((section) => section.fields)
    .find((field) => field.key === "contact_state")?.text;

test("Contact status reads as the plain label for vendors and clients", () => {
  for (const dataset of ["vendors", "clients"] as const) {
    assert.equal(contactStatus(dataset, "paused"), "Paused");
    assert.equal(contactStatus(dataset, "do_not_contact"), "Do not contact");
  }
  assert.equal(contactStatus("clients", "active"), "Active");
});

test("A vendor's card shows Contact status only when it is not Active, and never Stage or Disposition", () => {
  const fields = recordSections("vendors", {
    contact_state: "active",
    recorded_stage: "warm",
    recorded_disposition: "parked",
  }).flatMap((section) => section.fields);
  assert.equal(fields.find((field) => field.key === "contact_state")?.known, false);
  assert.deepEqual(
    fields.filter((field) => ["recorded_stage", "recorded_disposition"].includes(field.key)),
    [],
  );
});

test("A client or vendor's owner reads as the partner's first name", () => {
  for (const dataset of ["vendors", "clients"] as const) {
    const owner = recordSections(dataset, { owner_label: "Avery Example" })
      .flatMap((section) => section.fields)
      .find((field) => field.key === "owner_label");
    assert.equal(owner?.text, "Avery");
  }
});

test("contactPhoneLinks normalizes dialable numbers and rejects malformed text", () => {
  assert.deepEqual(contactPhoneLinks("+1 (555) 010-2200"), {
    tel: "tel:+15550102200",
    sms: "sms:+15550102200",
  });
  assert.deepEqual(contactPhoneLinks("(555) 010-4400 x12"), {
    tel: "tel:5550104400;ext=12",
    sms: "sms:5550104400",
  });
  assert.deepEqual(contactPhoneLinks("555.010.4499"), {
    tel: "tel:5550104499",
    sms: "sms:5550104499",
  });
  for (const invalid of ["", "   ", "TBD", "N/A", "123", "ext 12", "javascript:alert(1)", "555-010-0100\nfoo", null]) {
    assert.equal(contactPhoneLinks(invalid), null, String(invalid));
  }
});

test("contactEmailHref accepts clean single addresses and rejects unsafe or malformed text", () => {
  assert.equal(contactEmailHref("client.desk@example.test"), "mailto:client.desk@example.test");
  assert.equal(contactEmailHref("  alpha+team@sub.example.test "), "mailto:alpha+team@sub.example.test");
  for (const invalid of [
    "",
    "not-an-email",
    "@example.test",
    "user@",
    "bad email@example.test",
    "one@example.test, two@example.test",
    "bad@example.test\nBcc:evil@example.test",
    "bad@example.test\n",
    "bad@example.test\u0007",
    "bad@example.test?subject=hi",
    "a@b@example.test",
    null,
  ]) {
    assert.equal(contactEmailHref(invalid), null, String(invalid));
  }
});
