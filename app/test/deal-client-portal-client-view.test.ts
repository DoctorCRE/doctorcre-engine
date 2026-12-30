import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const { window } = new JSDOM();
Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
// The Grid and List toggle listens on the page and checks what was clicked.
Object.defineProperty(globalThis, "Element", { configurable: true, value: window.Element });
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: window.HTMLElement });
const registered: string[] = [];
const registry = window.customElements;
Object.defineProperty(globalThis, "customElements", {
  configurable: true,
  value: {
    get: (name: string) => registry.get(name),
    define: (name: string, element: CustomElementConstructor) => {
      registered.push(name);
      registry.define(name, element);
    },
  },
});
const fetched: unknown[] = [];
const nodeFetch = globalThis.fetch;
globalThis.fetch = (...request: unknown[]) => {
  fetched.push(request);
  return new Promise<never>(() => {});
};
const { clientViewNodes, clientViewState } = await import("../src/ui/client-portal/client-view.ts");
const registeredByView = [...registered];
globalThis.fetch = nodeFetch;
const SUMMARY = "deal-client-portal-client-view";
const composeTab = () => import("../src/ui/deal-client-portal.ts");
type ClientViewState = Parameters<typeof clientViewNodes>[0];

const deal = "00000000-0000-4000-8000-0000000000d1";
const render = (view: ClientViewState) => {
  const host = window.document.createElement("div");
  host.append(...clientViewNodes(view));
  return host;
};
const headings = (host: HTMLElement) => [...host.querySelectorAll("h3")].map((heading) => heading.textContent);

const noDeliveryHistory = {
  invitedAt: "",
  lastEmailAt: "",
  lastEmailKind: "",
  lastEmailStatus: "",
  lastSignInAt: "",
  failedNotices: [],
};
const sharing: NonNullable<ClientViewState["sharing"]> = {
  portalUrl: "https://portal.example.test/deals/demo",
  contacts: [
    { party: "p1", name: "Demo Contact 1", enrolled: true, email: "e1", emails: [], ...noDeliveryHistory },
    { party: "p2", name: "Demo Contact 2", enrolled: false, email: "", emails: [], ...noDeliveryHistory },
  ],
  releases: [
    { id: "r1", kind: "critical_date", subject: "d1" },
    { id: "r2", kind: "document_version", subject: "00000000-0000-4000-8000-0000000000f1" },
    { id: "r3", kind: "client_copy", subject: "00000000-0000-4000-8000-0000000000f2" },
  ],
  shareable: [
    { kind: "critical_date", subject: "d1", label: "Lease signing", due: "2026-12-15" },
    {
      kind: "document_version",
      subject: "00000000-0000-4000-8000-0000000000f1",
      label: "Demo floor plan.pdf",
      due: "",
    },
    { kind: "client_copy", subject: "00000000-0000-4000-8000-0000000000f2", label: "Client copy", due: "2026-12-01" },
    { kind: "next_step", subject: "s1", label: "Private step", due: "" },
  ],
};
const full: ClientViewState = {
  deal,
  website: { deal, url: "https://website.example.test/demo-portal/" },
  sharing,
  requests: [
    {
      label: "Practice tax return",
      due: "2026-12-10",
      state: "needs_reupload",
      contact: "Demo Contact 1",
      upload: "00000000-0000-4000-8000-0000000000a1",
    },
  ],
  tours: [
    {
      day: "2026-12-12",
      stops: [{ address: "100 Demo Way", suite: "Suite 2", time: "09:00", note: "Use the east entrance." }],
    },
  ],
  messages: [{ author: "Demo Partner", broker: true, body: "Here is the plan." }],
};

test("Loading the summary view registers neither it nor the tab's own elements and fetches nothing", () => {
  for (const name of [SUMMARY, "deal-client-portal-slot", "deal-client-portal-access"])
    assert.ok(!registeredByView.includes(name), name);
  assert.deepEqual(fetched, []);
});

test("The Client portal tab registers the summary once and a connected summary starts loading", async () => {
  await composeTab();
  await composeTab();
  assert.equal(registered.filter((name) => name === SUMMARY).length, 1);
  const summary = window.document.createElement(SUMMARY);
  summary.dataset.deal = deal;
  window.document.body.append(summary);
  assert.equal(summary.querySelector('[role="status"]')?.textContent, "Loading shared items…");
  summary.remove();
});

test("The summary shows only shared material and names enrolled contacts", () => {
  const host = render(full);
  assert.deepEqual(headings(host), ["Website", "Shared with clients", "Documents we need", "Tours", "Messages"]);
  const text = host.textContent ?? "";
  assert.match(text, /Portal contacts · Demo Contact 1/);
  assert.doesNotMatch(text, /Demo Contact 2/);
  assert.match(text, /Date: Lease signing · 2026-12-15/);
  assert.doesNotMatch(text, /Private step/);
  assert.match(text, /Practice tax return/);
  assert.match(text, /For Demo Contact 1 · Due 2026-12-10 · Needs re-upload/);
  assert.match(text, /09:00 · 100 Demo Way · Suite 2/);
  assert.match(text, /Here is the plan\./);
  assert.match(text, /Demo PartnerHere is the plan\./);
});

test("The summary names a shared date plainly, never by its stored kind", () => {
  const shareable = [{ kind: "critical_date", subject: "d1", label: "other", due: "2029-03-31" }];
  const text = render({ ...full, sharing: { ...sharing, shareable } }).textContent ?? "";
  assert.match(text, /Date: Key date · 2029-03-31/);
  assert.doesNotMatch(text, /Date: other/);
});

test("The summary keeps the website clickable, opening it the way Manage does", () => {
  const site = render(full).querySelector("button[data-open-client-website]");
  assert.equal(site?.getAttribute("data-open-client-website"), deal);
  assert.equal(site?.getAttribute("data-open-client-website-url"), "https://website.example.test/demo-portal/");
  assert.equal(site?.hasAttribute("disabled"), false);
  assert.match(site?.textContent ?? "", /website\.example\.test\/demo-portal/);
});

test("The summary tells a failed read apart from an empty portal", () => {
  const empty = render({
    deal,
    website: null,
    sharing: { ...sharing, releases: [], contacts: [] },
    requests: [],
    tours: [],
    messages: [],
  });
  assert.match(
    empty.textContent ?? "",
    /No website yet\..*Nothing shared yet\..*No documents requested\..*No tours shared yet\..*No messages yet\./s,
  );
  assert.match(empty.textContent ?? "", /No one is in the portal yet\./);
  const failed = render({ deal, website: null, sharing: null, requests: null, tours: null, messages: null });
  const text = failed.textContent ?? "";
  assert.match(text, /Couldn’t load who sees the portal\./);
  assert.match(text, /Couldn’t load document requests\./);
  assert.match(text, /Couldn’t load tours\./);
  assert.match(text, /Couldn’t load messages\./);
  assert.doesNotMatch(text, /No messages yet/);
});

test("The summary keeps the client's links: the website, shared files and directions to each stop", () => {
  const host = render(full);
  assert.ok(host.querySelector("button[data-open-client-website]"));
  const file = [...host.querySelectorAll("a")].find((link) => link.textContent === "Demo floor plan.pdf");
  assert.equal(file?.getAttribute("href"), "/api/engine/documents/00000000-0000-4000-8000-0000000000f1");
  const hrefs = [...host.querySelectorAll("a")].map((link) => link.getAttribute("href"));
  assert.ok(hrefs.includes("https://www.google.com/maps/dir/?api=1&destination=100%20Demo%20Way"));
  assert.ok(hrefs.includes("https://maps.apple.com/?daddr=100%20Demo%20Way"));
});

test("The summary shows only each tour's released itinerary and names who each document request is for", () => {
  const stop = (address: string, time: string) => ({ property_id: "p", address, suite: null, time, note: null });
  const view = clientViewState(deal, "https://website.example.test/demo-portal", [
    sharing,
    {
      contacts: [],
      requests: [
        { label: "Demo lease", due_on: "2026-12-10", state: "requested", contact: "Demo Contact 2", uploads: [] },
      ],
    },
    {
      tours: [
        {
          planned_on: "2026-12-20",
          stops: [{ address: "999 Draft Street", planned_start_time: "08:00" }],
          revisions: [
            {
              plan_revision: 3,
              release_id: null,
              itinerary: { date: "2026-12-20", stops: [stop("999 Draft Street", "08:00")] },
            },
            {
              plan_revision: 2,
              release_id: "rel-2",
              itinerary: {
                date: "2026-12-18",
                stops: [{ ...stop("200 Released Road", "10:00"), note: "Use the east entrance." }],
              },
            },
            {
              plan_revision: 1,
              release_id: "rel-1",
              itinerary: { date: "2026-12-17", stops: [stop("100 Old Road", "09:00")] },
            },
          ],
        },
        { planned_on: "2026-12-22", stops: [{ address: "555 Unshared Lane" }], revisions: [] },
      ],
    },
    { messages: [] },
  ]);
  assert.deepEqual(view.tours, [
    {
      day: "2026-12-18",
      stops: [{ address: "200 Released Road", suite: "", time: "10:00", note: "Use the east entrance." }],
    },
  ]);
  const text = render(view).textContent ?? "";
  assert.doesNotMatch(text, /Draft Street|Old Road|Unshared Lane/);
  assert.match(text, /Demo lease/);
  assert.match(text, /For Demo Contact 2 · Due 2026-12-10/);
});

test("The summary offers the client copy and each request's upload for download, and each stop's meeting note", () => {
  const host = render(full);
  const href = (name: string) =>
    [...host.querySelectorAll("a")].find((link) => link.textContent === name)?.getAttribute("href");
  assert.equal(
    href("Client copy"),
    `/api/engine/deals/${deal}/playbook-snapshots/00000000-0000-4000-8000-0000000000f2`,
  );
  assert.equal(
    href("Download upload"),
    `/api/engine/deals/${deal}/client-portal/requests/00000000-0000-4000-8000-0000000000a1/file`,
  );
  assert.match(
    host.querySelector("#client-view-tours")?.closest("section")?.textContent ?? "",
    /Use the east entrance\./,
  );
});

test("The portal mounts a closed presentation builder with a secondary disclosure and a decorative chevron", async () => {
  const { clientPortalNodes } = await composeTab();
  const host = window.document.createElement("div");
  host.append(...clientPortalNodes(window.document, { deal, url: null, clientName: null }));
  window.document.body.append(host);
  try {
    const disclosure = host.querySelector<HTMLDetailsElement>("deal-presentation-draft details");
    const summary = disclosure?.querySelector("summary");
    assert.equal(disclosure?.open, false);
    assert.equal(summary?.textContent, "Build presentation");
    assert.ok(summary?.classList.contains("v2-btn--secondary"));
    assert.equal(summary?.querySelector("svg")?.getAttribute("aria-hidden"), "true");
  } finally {
    host.remove();
  }
});

test("The summary shows shared files as picture cards by default, with a List choice, and other items as rows", async () => {
  await composeTab();
  const host = render(full);
  const files = host.querySelector<HTMLElement>('[data-document-list="portal-shared"]');
  assert.equal(files?.dataset.documentView, "grid");
  assert.deepEqual(
    [...(files?.querySelectorAll("li") ?? [])].map((card) => [
      card.querySelector(".deal-doc-thumb")?.getAttribute("data-kind"),
      card.querySelector("h4")?.textContent,
    ]),
    [
      ["pdf", "Demo floor plan.pdf"],
      ["file", "Client copy"],
    ],
  );
  const toggle = host.querySelector("fieldset.deal-doc-views");
  assert.equal(toggle?.querySelector("legend")?.textContent, "Show documents as");
  assert.deepEqual(
    [...(toggle?.querySelectorAll("button") ?? [])].map((button) => [
      button.textContent,
      button.getAttribute("aria-pressed"),
    ]),
    [
      ["Grid", "true"],
      ["List", "false"],
    ],
  );
  window.document.body.append(host);
  toggle?.querySelector<HTMLButtonElement>('[data-document-view-choice="list"]')?.click();
  assert.equal(files?.dataset.documentView, "list");
  assert.equal(
    render(full).querySelector<HTMLElement>('[data-document-list="portal-shared"]')?.dataset.documentView,
    "list",
  );
  host.remove();
  assert.match(host.textContent ?? "", /Date: Lease signing · 2026-12-15/);
});
