import assert from "node:assert/strict";
import test from "node:test";
import { threadHtml } from "../src/ui/client-portal/messages.ts";
import { type SharingState, sharingHtml } from "../src/ui/client-portal/sharing.ts";
import { clientPortalHtml, portalAccessBody } from "../src/ui/deal-client-portal.ts";

const contact = {
  party: "00000000-0000-4000-8000-0000000000c1",
  name: "Example Contact",
  enrolled: true,
  email: "00000000-0000-4000-8000-0000000000e1",
  emails: [{ id: "00000000-0000-4000-8000-0000000000e1", address: "contact@example.test" }],
};
const waiting = {
  ...contact,
  party: "00000000-0000-4000-8000-0000000000c2",
  name: "Second <Contact>",
  enrolled: false,
  email: "",
};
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

test("WS-7 and PV-1 copy the portal link and view only as enrolled contacts", () => {
  const html = portalAccessBody(state);
  assert.match(html, /data-copy-client-link="https:\/\/client\.example\.test\/deals\/[^"]+">Copy client link/);
  assert.equal(html.match(/data-view-as=/g)?.length, 1);
  assert.match(html, /View as Example Contact<span class="sr-only"> \(opens in a new tab\)/);
  const empty = portalAccessBody({ portalUrl: "javascript:alert(1)", contacts: [waiting] });
  assert.doesNotMatch(empty, /data-copy-client-link|data-view-as/);
  assert.match(empty, /Add a contact to the portal/);
});

test("SH-1 to SH-5 the sharing list starts private and names each action", () => {
  const html = sharingHtml(state);
  assert.match(html, /Example Contact · In the portal as contact@example\.test/);
  assert.match(html, /Add Second &lt;Contact&gt; to the portal/);
  assert.match(html, /Email an invite/);
  assert.match(html, /Next step: Pick tour dates · 2026-12-08 · Shared[\s\S]*Stop sharing/);
  assert.match(html, /Document: Floor plan\.pdf · Private[\s\S]*data-share-kind="document_version"/);
  assert.match(html, /Property: Example property · Private[\s\S]*name="rentable_sq_ft"[\s\S]*Share with client/);
});

test("MS-1 the client composer names who sees it and cannot send to no one", () => {
  const html = threadHtml({
    visibleTo: ["Example Contact", "Second Contact"],
    messages: [
      { author: "Example Contact", broker: false, body: "Line one\n<i>two</i>", sentAt: "2026-12-01T14:00:00Z" },
    ],
  });
  assert.match(html, /Send client message/);
  assert.match(html, /Visible to: Example Contact, Second Contact/);
  assert.match(html, /Line one\n&lt;i&gt;two&lt;\/i&gt;/);
  assert.doesNotMatch(html, /internal note/i);
  const nobody = threadHtml({ visibleTo: [], messages: [] });
  assert.match(nobody, /type="submit" disabled>Send to client/);
});
