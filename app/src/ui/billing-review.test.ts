/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { InvoiceTracker } from "../../../shared/invoices.ts";
import { renderBillingReview } from "./record-contracts.ts";

function sample(): InvoiceTracker {
  return {
    schema_version: "invoice-tracker.v1",
    actor: "alex",
    observed_at: "2020-04-02T12:00:00Z",
    entries: [
      {
        deal_id: "d",
        name: "Example",
        owner: "alex",
        phase: "closed",
        lane: null,
        outcome: "won",
        closed_on: "2020-03-01",
        invoiced_on: "2020-03-02",
        commission_id: "i",
        gross_amount: "125.23",
        status: "invoiced",
        base_version: 1,
        commission_invoiced_on: "2020-03-02",
        received_on: null,
        due_on: null,
        as_of: "2020-04-02",
      },
    ],
    billing_review: {
      earned: [
        {
          name: "<b>Example</b>",
          deal_id: "d",
          unbilled: "200.50",
          trigger: "lease_signed",
          triggered_on: "2020-03-01",
        },
      ],
      receipts: [
        {
          name: "Example",
          copies: 2,
          status: "candidate",
          payment_id: "i",
          amount: "125.23",
          email_date: "2020-04-01",
        },
        { name: "Other", copies: 1, status: "unmatched", payment_id: null, amount: "42.00", email_date: "2020-04-01" },
      ],
    },
  };
}
const host = () => new JSDOM().window.document.createElement("details");
test("billing review labels evidence separately, with links to review only", () => {
  const el = host();
  renderBillingReview(el, sample());
  assert.equal(el.hidden, false);
  assert.match(el.textContent, /Awaiting billing/);
  assert.match(el.textContent, /\$200.50/);
  assert.match(el.textContent, /Possible receipts/);
  assert.match(el.textContent, /2 messages/);
  assert.match(el.textContent, /Needs review/);
  assert.match(el.textContent, /Other/);
  assert.equal(el.querySelector("b,button,form"), null);
  assert.deepEqual(
    Array.from(el.querySelectorAll("a"), (a) => a.getAttribute("href")),
    ["/deals?deal=d", "/invoices?invoice=i"],
  );
  renderBillingReview(el, null);
  assert.equal(el.hidden, true);
  assert.equal(el.textContent, "");
});
test("a stale amount or malformed review cannot offer an invoice match", () => {
  const el = host();
  const data = sample();
  const [entry] = data.entries;
  assert.ok(entry);
  entry.gross_amount = "125.24";
  renderBillingReview(el, data);
  assert.equal(el.querySelector("a[href^='/invoices']"), null);
  entry.gross_amount = "125.23";
  entry.commission_invoiced_on = "2020-04-02";
  renderBillingReview(el, data);
  assert.equal(el.querySelector("a[href^='/invoices']"), null);
  renderBillingReview(el, { ...data, billing_review: { earned: [], receipts: [] } });
  assert.equal(el.hidden, true);
  renderBillingReview(el, { ...data, billing_review: JSON.parse('{"earned":[{}],"receipts":["bad"]}') });
  assert.equal(el.hidden, true);
});

test("invoice email review links candidates and recorded invoices and explains unmatched emails", () => {
  const el = host();
  const data = sample();
  const proof = { invoice_id: "example-email", sender: "billing@example.test", email_date: "2020-04-01" };
  const invoice_emails = [
    {
      ...proof,
      invoice_id: "recorded-example-email",
      deal_name: "Example Relocation",
      client_name: null,
      property_address: null,
      status: "recorded",
      deal_id: "recorded-example-deal",
      payment_id: null,
    },
    {
      ...proof,
      deal_name: "<b>Example Expansion</b>",
      client_name: "Example Dental",
      property_address: "100 Example Ave",
      status: "candidate",
      deal_id: "example/deal",
      payment_id: "example-installment",
    },
    {
      ...proof,
      invoice_id: "another-example-email",
      deal_name: "Example Renewal",
      client_name: null,
      property_address: null,
      status: "unmatched",
      deal_id: null,
      payment_id: null,
    },
  ] as const;
  const snapshot = { ...data, billing_review: { earned: [], receipts: [], invoice_emails: [...invoice_emails] } };
  renderBillingReview(el, snapshot);
  assert.equal(el.hidden, false);
  assert.match(el.querySelector("summary")?.textContent ?? "", /Your billing review \(3\)/);
  assert.equal(el.querySelector("h3")?.textContent, "Invoice emails to review");
  assert.deepEqual(
    Array.from(el.querySelectorAll("li"), (row) => [row.textContent, row.querySelector("a")?.getAttribute("href")]),
    [
      ["Example Relocation · Email dated 2020-04-01 · Invoice already recorded", "/deals?deal=recorded-example-deal"],
      [
        "<b>Example Expansion</b> · Example Dental · 100 Example Ave · Email dated 2020-04-01 · Check the invoice email",
        "/deals?deal=example%2Fdeal",
      ],
      ["Example Renewal · Email dated 2020-04-01 · No single matching installment", undefined],
    ],
  );
  assert.equal(el.querySelector("b,button,form"), null);

  renderBillingReview(el, { ...snapshot, billing_review: { earned: [], receipts: [], invoice_emails: [] } });
  assert.equal(el.hidden, true);
  assert.equal(el.textContent, "");
});
