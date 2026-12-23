import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LeadCallListItem } from "../../../../shared/leads.ts";
import { handleDoctorcreRequest } from "../../worker.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { queueCount } = await import("./dashboard-read.ts");
test.after(() => hook.deregister());

const lead: LeadCallListItem = {
  lead_id: "copied-example",
  party_id: "00000000-0000-4000-8000-000000000123",
  name: "Sample Contact",
  practice_name: "Sample Practice",
  stage: "qualified",
  market_name: "Sample Market",
  specialty: "Dentistry",
  city: "Harbor City",
  state: null,
  owner_slug: "dell",
  phone: "+12025550100",
  email: "sample@example.test",
  reason_summary: "A practice permit was filed nearby.",
  reason_kind: "territory_radar_signal",
  radar_signal: { title: "Sample permit", source_url: "https://records.example.test/permit" },
  href: "/leads?view=calls&lead=copied-example",
};

test("All and Leads each include the Call list once", () => {
  assert.equal(queueCount([], "leads", 2, 10), 12);
  assert.equal(queueCount([], "all", 2, 10), 12);
  assert.equal(queueCount([], "tasks", 2, 10), 0);
});

test("the ranked list renders links, reasons and read-only opener controls", async () => {
  const { default: DailyCallList } = await import("./daily-call-list.tsx");
  const render = (item: LeadCallListItem, readOnly = false) =>
    renderToStaticMarkup(createElement(DailyCallList, { items: [item], readOnly, live: true }));
  const html = render(lead);
  assert.match(html, /class="v2-count">1<\/span>/);
  assert.match(html, /href="\/leads\?view=calls&amp;lead=copied-example">Sample Contact<\/a>/);
  assert.match(html, /Qualified · Sample Market · Sample Practice/);
  assert.match(html, /<b>Why now<\/b> A practice permit was filed nearby\./);
  assert.match(html, /href="tel:\+12025550100"/);
  assert.match(html, /href="mailto:sample@example.test"/);
  assert.match(html, /href="https:\/\/records\.example\.test\/permit"/);
  assert.match(html, /href="\/leads\?view=calls">Open Call list<\/a>/);
  assert.doesNotMatch(html, /disabled/);
  assert.match(render(lead, true), /<button[^>]* disabled=""[^>]*>Draft opener<\/button>/);
  for (const source_url of [
    "http://records.example.test/permit",
    "https://example@records.example.test/permit",
    "https://@records.example.test/permit",
  ]) {
    assert.doesNotMatch(
      render({ ...lead, radar_signal: { title: "Sample permit", source_url } }),
      /records\.example\.test/,
    );
  }
});

test("the opener starts an immediate live Doc turn for the canonical lead", async () => {
  const { callListOpenerLaunch } = await import("./daily-call-list.tsx");
  assert.deepEqual(callListOpenerLaunch(lead, true), {
    href: `/doc-chats?lead=${lead.party_id}&mode=live`,
    label: "Sample Contact",
    question: [
      "Draft a brief call opener and a short first email for Sample Contact · Sample Practice (Qualified · Dentistry · Harbor City).",
      "Why now: A practice permit was filed nearby.",
      "Territory Radar source: Sample permit · https://records.example.test/permit",
      "Use the recorded evidence and flag any uncertainty.",
    ].join("\n"),
    send: true,
  });
  assert.equal(callListOpenerLaunch(lead, false).href, `/doc-chats?lead=${lead.party_id}`);
});

test("the Call list proxy forwards the signed-in read and refuses writes at the App", async () => {
  const path = "/api/engine/leads/call-list";
  const cookie = "__Host-doctorcre_session=synthetic-read-only";
  const forwarded: Request[] = [];
  const env = {
    APP_ENV: "fixture",
    PARTNER_APP: {
      fetch: async (request: Request) => {
        forwarded.push(request);
        return Response.json({ schema_version: "lead-call-list.v1", items: [lead] });
      },
    },
  };
  const open = (method: string) =>
    handleDoctorcreRequest(new Request(`https://app.example.test${path}`, { method, headers: { cookie } }), env);
  const response = await open("GET");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { schema_version: "lead-call-list.v1", items: [lead] });
  assert.equal(forwarded[0]?.headers.get("cookie"), cookie);
  assert.equal(new URL(forwarded[0]?.url ?? "about:blank").pathname, path);
  assert.equal((await open("POST")).status, 405);
  assert.equal(forwarded.length, 1);
});
