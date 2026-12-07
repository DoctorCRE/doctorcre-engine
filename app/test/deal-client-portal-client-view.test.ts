import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const { window } = new JSDOM();
Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
const { clientViewNodes } = await import("../src/ui/client-portal/client-view.ts");
type ClientViewState = Parameters<typeof clientViewNodes>[0];

const deal = "00000000-0000-4000-8000-0000000000d1";
const render = (view: ClientViewState) => {
  const host = window.document.createElement("div");
  host.append(...clientViewNodes(view));
  return host;
};
const headings = (host: HTMLElement) => [...host.querySelectorAll("h3")].map((heading) => heading.textContent);

const sharing: NonNullable<ClientViewState["sharing"]> = {
  portalUrl: "https://portal.example.test/deals/demo",
  contacts: [
    { party: "p1", name: "Demo Contact 1", enrolled: true, email: "e1", emails: [] },
    { party: "p2", name: "Demo Contact 2", enrolled: false, email: "", emails: [] },
  ],
  releases: [{ id: "r1", kind: "critical_date", subject: "d1" }],
  shareable: [
    { kind: "critical_date", subject: "d1", label: "Lease signing", due: "2026-12-15" },
    { kind: "next_step", subject: "s1", label: "Private step", due: "" },
  ],
};
const full: ClientViewState = {
  website: { deal, url: "https://website.example.test/demo-portal/" },
  sharing,
  requests: [{ label: "Practice tax return", due: "2026-12-10", state: "needs_reupload" }],
  tours: [{ day: "2026-12-12", stops: [{ address: "100 Demo Way", time: "9:00 AM" }] }],
  messages: [{ author: "Demo Partner", broker: true, body: "Here is the plan." }],
};

test("Client view shows every section of the client's portal with only what was shared", () => {
  const host = render(full);
  assert.deepEqual(headings(host), ["Website", "Shared with you", "Documents we need", "Tours", "Messages"]);
  const text = host.textContent ?? "";
  assert.match(text, /Seen by Demo Contact 1/);
  assert.doesNotMatch(text, /Demo Contact 2/);
  assert.match(text, /Date: Lease signing · 2026-12-15/);
  assert.doesNotMatch(text, /Private step/);
  assert.match(text, /Practice tax return/);
  assert.match(text, /Due 2026-12-10 · Needs re-upload/);
  assert.match(text, /9:00 AM · 100 Demo Way/);
  assert.match(text, /Here is the plan\./);
});

test("Client view keeps the website clickable, opening it the way Portal view does", () => {
  const site = render(full).querySelector("button[data-open-client-website]");
  assert.equal(site?.getAttribute("data-open-client-website"), deal);
  assert.equal(site?.hasAttribute("disabled"), false);
  assert.match(site?.textContent ?? "", /website\.example\.test\/demo-portal/);
});

test("Client view tells a failed read apart from an empty portal", () => {
  const empty = render({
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
  const failed = render({ website: null, sharing: null, requests: null, tours: null, messages: null });
  const text = failed.textContent ?? "";
  assert.match(text, /Couldn’t load who sees the portal\./);
  assert.match(text, /Couldn’t load document requests\./);
  assert.match(text, /Couldn’t load tours\./);
  assert.match(text, /Couldn’t load messages\./);
  assert.doesNotMatch(text, /No messages yet/);
});
