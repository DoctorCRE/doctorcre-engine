import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LeadCallListItem } from "../../../../shared/leads.ts";
import { recordInsightExamples } from "../../../../shared/record-insight.ts";
import { handleDoctorcreRequest } from "../../worker.ts";
import type { DeskRow } from "./dashboard-read.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { callListBeyondMoves, queueCount } = await import("./dashboard-read.ts");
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
  const list = Array.from({ length: 10 }, (_, n) => ({ ...lead, lead_id: `lead-${n}`, party_id: `party-${n}` }));
  assert.equal(queueCount([], "leads", 2, list), 12);
  assert.equal(queueCount([], "all", 2, list), 12);
  assert.equal(queueCount([], "tasks", 2, list), 0);
});

test("All counts a lead already in Your Moves once while Leads keeps the whole Call list", () => {
  const quiet = (subject_id: string, party_id: string, subject_type: "lead" | "vendor" = "lead") =>
    ({
      id: `quiet:${subject_type}:${subject_id}`,
      kind: "move",
      move: {
        id: `quiet:${subject_type}:${subject_id}`,
        kind: "quiet",
        quiet: {
          subject_type,
          subject_id,
          party_id,
          name: "Sample Contact",
          owner: null,
          last_contact_on: null,
          last_contact_kind: null,
          last_contact_summary: null,
          days_overdue: 3,
          due_on: "2026-12-01",
          open_url: "/leads",
        },
        title: "Reconnect",
        record: "Sample Contact",
        category: "Lead follow-up",
        status: undefined,
        filter: "tasks",
        group: "Today",
        due: "2026-12-01",
      },
    }) satisfies DeskRow;
  const other = { ...lead, lead_id: "other-lead", party_id: "00000000-0000-4000-8000-000000000456" };
  const list = [lead, other];
  const byParty = [quiet("unrelated-lead", lead.party_id)];
  const byLead = [quiet(lead.lead_id, "00000000-0000-4000-8000-000000000789")];
  const vendor = [quiet("vendor-1", lead.party_id, "vendor")];
  assert.deepEqual(callListBeyondMoves(byParty, list), [other]);
  assert.deepEqual(callListBeyondMoves(byLead, list), [other]);
  assert.deepEqual(callListBeyondMoves(vendor, list), list);
  assert.equal(queueCount(byParty, "all", 0, list), 2);
  assert.equal(queueCount(byParty, "leads", 0, list), 2);
  assert.equal(queueCount(vendor, "all", 0, list), 3);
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
    "https://records.example.test/go/tracking-canary",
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

  const dueWithRadar = callListOpenerLaunch(
    {
      ...lead,
      reason_kind: "overdue_next_step",
      reason_summary: "Next step due 2026-12-28",
      radar_signal: null,
      insight: recordInsightExamples.local_context,
    },
    true,
  );
  assert.ok(dueWithRadar.question.includes("Why now: Next step due 2026-12-28\n"), dueWithRadar.question);
  assert.doesNotMatch(
    dueWithRadar.question,
    /Local context|00000000-0000-4000-8000-000000000005|permits\.example\.test|Would this area fit|Example permit registry/i,
  );

  const warmReply = callListOpenerLaunch(
    {
      ...lead,
      reason_kind: "quiet_active_lead",
      reason_summary: "No recorded touch in 20 days",
      radar_signal: null,
      insight: recordInsightExamples.warm_reply,
    },
    true,
  );
  assert.ok(warmReply.question.includes("Why now: No recorded touch in 20 days\n"), warmReply.question);

  const inquiryLed = callListOpenerLaunch(
    {
      ...lead,
      reason_kind: "new_inquiry",
      reason_summary: "Unseen inquiry: Lease timeline audit",
      radar_signal: null,
      insight: recordInsightExamples.inquiry,
    },
    true,
  );
  assert.ok(inquiryLed.question.includes("Why now: Unseen inquiry: Lease timeline audit\n"), inquiryLed.question);
  assert.ok(inquiryLed.question.includes(recordInsightExamples.inquiry.opener_prompt), inquiryLed.question);

  const radarTitle = "Dental permit filed https://go.example.test/go/abc1234";
  const local = recordInsightExamples.local_context;
  const radarInsight = { ...local, evidence: { ...local.evidence, radar_item_title: radarTitle } };
  const radarLed = callListOpenerLaunch(
    {
      ...lead,
      reason_kind: "territory_radar_signal",
      reason_summary: `Territory Radar (medical): ${radarTitle}`,
      radar_signal: null,
      insight: radarInsight,
    },
    true,
  );
  for (const expected of [
    `Why now: ${local.headline} · ${local.event_date}\n`,
    local.headline,
    local.event_date,
    local.source_id,
    local.link_reason,
    local.opener_prompt,
    local.evidence.source_url,
  ]) {
    assert.ok(radarLed.question.includes(expected), `${expected}\n---\n${radarLed.question}`);
  }
  assert.doesNotMatch(
    radarLed.question,
    /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)/i,
    radarLed.question,
  );
  assert.ok(!radarLed.question.includes(radarTitle), radarLed.question);
  assert.ok(!radarLed.question.includes(local.evidence.source_label), radarLed.question);

  const { opener_prompt: _omitted, ...radarWithoutOpener } = radarInsight;
  const ineligibleRadar = callListOpenerLaunch(
    {
      ...lead,
      reason_kind: "territory_radar_signal",
      reason_summary: `Territory Radar (medical): ${radarTitle}`,
      radar_signal: null,
      insight: radarWithoutOpener,
    },
    true,
  );
  assert.doesNotMatch(
    ineligibleRadar.question,
    /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)|Local context/i,
    ineligibleRadar.question,
  );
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
