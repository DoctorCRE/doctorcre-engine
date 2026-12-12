import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dealInvoiceSection, dealPeople, invoiceStarted, mountDealSkills } from "../src/ui/deal-overview-side.ts";

const { document } = new JSDOM().window;
const dealInvoiceHtml = (invoice: unknown, dateWords: (day: string) => string) =>
  dealInvoiceSection(document, invoice, dateWords)?.outerHTML ?? "";

const words = (day: string) => day;
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("before the trigger, Invoice says when it goes out and shows no amounts", () => {
  const html = dealInvoiceHtml({ trigger: "lease_signed", triggered_on: null, payments: [] }, words);
  assert.equal(text(html), "Invoice Goes out when the lease is signed Triggered Not yet Sent Not yet Paid Not yet");
  assert.doesNotMatch(html, /\$/);
});

test("once every payment is in, Invoice is one paid line on the last payment's day", () => {
  const invoice = {
    trigger: "purchase_closed" as const,
    triggered_on: "2026-10-01",
    payments: [
      { sent_on: "2026-10-02", paid_on: "2026-11-28" },
      { sent_on: "2026-10-02", paid_on: "2026-11-03" },
    ],
  };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Invoice paid on 2026-11-28");
});

test("a deal read without an invoice shows no Invoice tile", () => {
  assert.equal(dealInvoiceHtml(undefined, words), "");
});

test("same-day payments show each date once", () => {
  const sameDay = { sent_on: "2026-11-02", paid_on: "2026-11-20" };
  const invoice = { trigger: "lease_signed" as const, triggered_on: "2026-11-01", payments: [sameDay, sameDay] };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Invoice paid on 2026-11-20");
  const sent = {
    ...invoice,
    payments: [
      { ...sameDay, paid_on: null },
      { ...sameDay, paid_on: null },
    ],
  };
  assert.equal(text(dealInvoiceHtml(sent, words)), "Invoice Triggered 2026-11-01 Sent 2026-11-02 Paid Not yet");
});

test("a partly paid deal shows its paid day under Paid, not the paid line", () => {
  const invoice = {
    trigger: "lease_signed" as const,
    triggered_on: "2026-10-01",
    payments: [
      { sent_on: "2026-10-02", paid_on: "2026-10-30" },
      { sent_on: "2026-10-02", paid_on: null },
    ],
  };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Triggered 2026-10-01 Sent 2026-10-02 Paid 2026-10-30");
});

test("a deal of no known type names no trigger and still shows the marks", () => {
  const html = dealInvoiceHtml({ trigger: null, triggered_on: null, payments: [] }, words);
  assert.equal(text(html), "Invoice Triggered Not yet Sent Not yet Paid Not yet");
});

test("Deal contacts lists every party by role in the owner's order, never the partners", () => {
  const parties = [
    { role: "listing_agent", name: "Lee Listing", party_id: "p5" },
    { role: "referring_agent", name: "Rae Referrer", party_id: "p4" },
    { role: "support", name: "Dell", party_id: "p6", actor: "dell" },
    { role: "landlord_rep", name: "Avery Broker", party_id: "p3" },
    { role: "attorney", name: "Example Law", party_id: "p2" },
    { role: "client_contact", name: "Dr. Example", party_id: "p1" },
    { role: "attorney", name: "Example Law", party_id: "p2" },
  ];
  assert.deepEqual(dealPeople({ client_id: "c1", client_name: "Example Clinic" }, parties), [
    { name: "Example Clinic", role: "Client", href: "/clients?record=c1", phone: null, email: null },
    { name: "Dr. Example", role: "Client contact", href: "/relationships?node=party:p1", phone: null, email: null },
    { name: "Avery Broker", role: "Landlord's broker", href: "/vendors?record=p3", phone: null, email: null },
    { name: "Example Law", role: "Attorney", href: "/vendors?record=p2", phone: null, email: null },
    { name: "Rae Referrer", role: "Referring agent", href: "/relationships?node=party:p4", phone: null, email: null },
    { name: "Lee Listing", role: "Listing side", href: "/relationships?node=party:p5", phone: null, email: null },
  ]);
});

test("a person with no party id on the read stays plain text", () => {
  assert.deepEqual(dealPeople({}, [{ role: "referring_agent", name: "Rae Referrer" }]), [
    { name: "Rae Referrer", role: "Referring agent", href: "", phone: null, email: null },
  ]);
});

test("Deal contacts keeps both links for distinct parties with the same name and role", () => {
  const parties = ["sample-one", "sample-two"].map((party_id) => ({
    party_id,
    name: "Sample Contact",
    role: "client_contact",
  }));
  assert.deepEqual(
    dealPeople({}, parties).map(({ href }) => href),
    parties.map(({ party_id }) => `/relationships?node=party:${party_id}`),
  );
});

test("an invoice counts as started once triggered or holding an installment, not while it only waits", () => {
  assert.equal(invoiceStarted(undefined), false);
  assert.equal(invoiceStarted({ trigger: "lease_signed", triggered_on: null, payments: [] }), false);
  assert.equal(invoiceStarted({ trigger: "lease_signed", triggered_on: "2026-11-01", payments: [] }), true);
  assert.equal(
    invoiceStarted({ trigger: null, triggered_on: null, payments: [{ sent_on: null, paid_on: null }] }),
    true,
  );
});

test("the client portal button opens Ask Doc on the deal with the request typed, and never starts a chat", async () => {
  const deal = "00000000-0000-4000-8000-00000000d150";
  const dom = new JSDOM("", { url: `https://app.test/deals?deal=${deal}` });
  const { window } = dom;
  const globals = {
    window,
    document: window.document,
    location: window.location,
    localStorage: window.localStorage,
    Element: window.Element,
    AbortController: window.AbortController,
    AbortSignal: window.AbortSignal,
  };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const name of Object.keys(globals)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  const requests: { path: string; method: string }[] = [];
  const request = async (path: string, init: RequestInit) => {
    requests.push({ path, method: init.method ?? "GET" });
    return new Response(null, { status: 404 });
  };
  try {
    const overview = window.document.body.appendChild(window.document.createElement("div"));
    const skills = mountDealSkills([overview], deal, () => false, request);
    await skills.refresh();
    const links = [...overview.querySelectorAll("a")];
    assert.deepEqual(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
      [
        [
          "Build client portal",
          `/doc-chats?deal=${deal}&skill=client_website#question=Build+the+client+portal+website+for+this+deal.`,
        ],
      ],
    );
    window.document.addEventListener("click", (event) => event.preventDefault());
    const key = `doctorcre:doc-question:v1:${JSON.stringify(["joe", deal])}`;
    window.localStorage.setItem(key, "My unsent draft");
    links[0]?.click();
    assert.equal(window.localStorage.getItem(key), "My unsent draft");
    assert.equal(requests.length, 1);
    assert.ok(
      requests.every(({ method }) => method === "GET"),
      "a click starts no Doc chat",
    );
    skills.dispose();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    window.close();
  }
});
