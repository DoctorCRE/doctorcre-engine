import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { threadHtml } from "../src/ui/client-portal/messages.ts";
import { type SharingState, sharingContent } from "../src/ui/client-portal/sharing.ts";
import { clientPortalHtml, portalAccessBody } from "../src/ui/deal-client-portal.ts";

const contact = {
  party: "00000000-0000-4000-8000-0000000000c1",
  name: "Example Contact",
  enrolled: true,
  email: "00000000-0000-4000-8000-0000000000e1",
  emails: [{ id: "00000000-0000-4000-8000-0000000000e1", address: "contact@example.test" }],
  invitedAt: "",
  lastEmailAt: "",
  lastEmailKind: "",
  lastEmailStatus: "",
  lastSignInAt: "",
  failedNotices: [],
};
const waiting = {
  ...contact,
  party: "00000000-0000-4000-8000-0000000000c2",
  name: "Second <Contact>",
  enrolled: false,
  email: "",
};
const deal = "00000000-0000-4000-8000-0000000000d1";
const state: SharingState = {
  portalUrl: "https://client.example.test/deals/00000000-0000-4000-8000-0000000000d1",
  contacts: [contact, waiting],
  releases: [
    { id: "00000000-0000-4000-8000-0000000000f1", kind: "next_step", subject: "00000000-0000-4000-8000-0000000000a1" },
  ],
  shareable: [
    { kind: "next_step", subject: "00000000-0000-4000-8000-0000000000a1", label: "Pick tour dates", due: "2026-12-08" },
    { kind: "document_version", subject: "00000000-0000-4000-8000-0000000000a2", label: "Floor plan.pdf", due: "" },
    { kind: "property", subject: "00000000-0000-4000-8000-0000000000a3", label: "Example property", due: "" },
  ],
};

test("CP2's composition keeps every section and adds the portal access bar first", () => {
  const html = clientPortalHtml({ deal: "00000000-0000-4000-8000-0000000000d1", url: null, clientName: null });
  const sections = [
    "deal-client-portal-access",
    "No client website yet",
    "deal-client-portal-sharing",
    "deal-client-portal-messages",
  ];
  const at = sections.map((part) => html.indexOf(part));
  assert.ok(at.every((index) => index >= 0));
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
  );
});

test("WS-7 and PV-1 copy the portal link and view only as enrolled contacts", (t) => {
  const { window } = new JSDOM();
  t.after(() => window.close());
  const { document } = window;
  const html = portalAccessBody(document, state).outerHTML;
  assert.equal(
    portalAccessBody(document, state).querySelector("[data-copy-client-link]")?.getAttribute("data-copy-client-link"),
    state.portalUrl,
  );
  assert.equal(html.match(/data-view-as=/g)?.length, 1);
  assert.match(html, /View as Example Contact<span class="sr-only"> \(opens in a new tab\)/);
  const empty = portalAccessBody(document, { portalUrl: "javascript:alert(1)", contacts: [waiting] }).outerHTML;
  const named = portalAccessBody(document, { ...state, contacts: [{ ...contact, name: "<i>Example</i>" }] });
  assert.equal(named.querySelector("i"), null);
  assert.match(named.textContent ?? "", /View as <i>Example<\/i>/);
  assert.doesNotMatch(empty, /data-copy-client-link|data-view-as/);
  assert.match(empty, /Add a contact to the portal/);
});

test("the copy link names the enrolled sign-in email or tells the partner to add one", (t) => {
  const { window } = new JSDOM();
  t.after(() => window.close());
  const access = (contacts: SharingState["contacts"]) =>
    portalAccessBody(window.document, { ...state, contacts }).querySelector(".deal-client-portal-actions")
      ?.textContent ?? "";
  assert.match(access([waiting]), /Copy client linkAdd a client email before sharing/);
  assert.match(access([{ ...contact, email: "unavailable" }]), /Add a client email before sharing/);
  assert.match(access([contact, waiting]), /Copy client linkSign in with contact@example\.test/);
  assert.doesNotMatch(access([contact]), /Add a client email/);
});

test("SH-1 to SH-5 the sharing list starts private and names each action", (t) => {
  const { window } = new JSDOM();
  const previous = globalThis.document;
  globalThis.document = window.document;
  t.after(() => {
    globalThis.document = previous;
    window.close();
  });
  const payload = "<script data-fixture>synthetic</script><b>example</b>";
  const content = sharingContent(deal, { ...state, contacts: [contact, { ...waiting, name: payload }] });
  assert.match(content.textContent ?? "", /Nothing is shared until you share it\./);
  const add = content.querySelector("[data-enroll] button");
  assert.equal(add?.textContent, `Add ${payload} to the portal`);
  assert.equal(add?.childElementCount, 0);
  assert.equal(content.querySelector("script[data-fixture]"), null);
  assert.match(content.textContent ?? "", /Example Contact · In the portal as contact@example\.test/);
  assert.match(content.textContent ?? "", /Not signed in yet/);
  assert.equal(content.querySelector("[data-resend-invite]")?.textContent, "Resend invite");
  assert.equal(content.querySelector("[data-mail-delivery]"), null);
  assert.match(content.querySelector("[data-enroll] label:has(input)")?.textContent ?? "", /Email an invite/);
  assert.equal(
    content.querySelector("[data-stop]")?.closest("li")?.querySelector("span")?.textContent,
    "Next step: Pick tour dates · 2026-12-08 · Shared",
  );
  assert.equal(
    content.querySelector('[data-share-kind="document_version"]')?.closest("li")?.querySelector("span")?.textContent,
    "Document: Floor plan.pdf · Private",
  );
  const property = content.querySelector("[data-share-property]");
  assert.equal(property?.previousElementSibling?.textContent, "Property: Example property · Private");
  assert.equal(property?.querySelector("input[name=rentable_sq_ft]")?.getAttribute("min"), "1");
  assert.equal(property?.querySelector("button")?.textContent, "Share with client");
});

test("a shareable date reads by its plain name, never its stored kind", (t) => {
  const { window } = new JSDOM();
  const previous = globalThis.document;
  globalThis.document = window.document;
  t.after(() => {
    globalThis.document = previous;
    window.close();
  });
  const date = (subject: string, label: string) => ({ kind: "critical_date", subject, label, due: "2029-03-31" });
  const content = sharingContent(deal, {
    ...state,
    shareable: [
      date("00000000-0000-4000-8000-0000000000b1", "other"),
      date("00000000-0000-4000-8000-0000000000b2", "loi_expiry"),
    ],
  });
  assert.deepEqual(
    Array.from(content.querySelectorAll(".deal-client-portal-item-name"), (name) => name.textContent),
    ["Date: Key date", "Date: LOI expires"],
  );
});

test("MS-1 the client composer names who sees it and cannot send to no one", () => {
  const html = threadHtml({
    visibleTo: ["Example Contact", "Second Contact"],
    awaitingReply: [],
    messages: [
      { author: "Example Contact", broker: false, body: "Line one\n<i>two</i>", sentAt: "2026-12-01T14:00:00Z" },
      { author: "Example Partner", broker: true, body: "Reply", sentAt: "2026-12-01T14:00:00Z" },
    ],
  });
  assert.match(html, /Send client message/);
  assert.match(html, /Visible to: Example Contact, Second Contact/);
  assert.match(html, /Line one\n&lt;i&gt;two&lt;\/i&gt;/);
  assert.match(html, /<strong>Example Partner<\/strong> · Dec/);
  assert.match(html, /<strong>Example Contact<\/strong> · Client · Dec/);
  assert.doesNotMatch(html, /internal note/i);
  assert.doesNotMatch(html, /Needs a reply/);
  const nobody = threadHtml({ visibleTo: [], awaitingReply: [], messages: [] });
  assert.match(nobody, /type="submit" disabled>Send to client/);
});

test("S03 two contacts' differing replies both show and both need a reply", () => {
  const html = threadHtml({
    visibleTo: ["Example Contact", "Second <Contact>"],
    awaitingReply: ["Example Contact", "Second <Contact>"],
    messages: [
      { author: "Example Contact", broker: false, body: "Example yes", sentAt: "2026-12-01T14:00:00Z" },
      { author: "Second <Contact>", broker: false, body: "Example no", sentAt: "2026-12-01T14:05:00Z" },
    ],
  });
  assert.match(html, /Example yes[\s\S]*Example no/);
  assert.match(html, /Needs a reply: Example Contact, Second &lt;Contact&gt;/);
});

test("Manage links each shared file to its download, as the client's portal does", (t) => {
  const { window } = new JSDOM();
  const previous = globalThis.document;
  globalThis.document = window.document;
  t.after(() => {
    globalThis.document = previous;
    window.close();
  });
  const copy = "00000000-0000-4000-8000-0000000000a4";
  const content = sharingContent(deal, {
    ...state,
    releases: [
      ...state.releases,
      {
        id: "00000000-0000-4000-8000-0000000000f2",
        kind: "document_version",
        subject: "00000000-0000-4000-8000-0000000000a2",
      },
      { id: "00000000-0000-4000-8000-0000000000f3", kind: "client_copy", subject: copy },
    ],
    shareable: [...state.shareable, { kind: "client_copy", subject: copy, label: "Client copy", due: "2026-12-01" }],
  });
  const links = [...content.querySelectorAll("[data-shared] a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
  assert.deepEqual(links, [
    ["Document: Floor plan.pdf", "/api/engine/documents/00000000-0000-4000-8000-0000000000a2"],
    ["Client copy: Client copy · 2026-12-01", `/api/engine/deals/${deal}/playbook-snapshots/${copy}`],
  ]);
  assert.equal(
    content.querySelector("[data-stop]")?.closest("li")?.querySelector("span")?.textContent,
    "Next step: Pick tour dates · 2026-12-08 · Shared",
  );
});
