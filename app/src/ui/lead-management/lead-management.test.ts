/// <reference types="node" />
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type {
  LeadCampaignRosters,
  LeadCampaignRostersV2,
  LeadCampaignScorecard,
  LeadCampaigns,
  LeadHubCategoriesV2,
  LeadProfile,
  LeadProfileV2,
  LeadSops,
} from "../../../../shared/lead-management-wire.ts";
import { FixtureHtmlRewriter } from "../../../test/fixtures/worker-html.ts";
import worker from "../../worker.ts";
import { createLeadClient, createOpportunityClient } from "./client.ts";
import type { mountLeadHub } from "./hub.tsx";
import type { OutcomesView } from "./outcomes-view.tsx";
import type { mountLeadProfile } from "./profile-entry.tsx";

async function entry<Screen>(name: string): Promise<Screen> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(name, import.meta.url))],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const bundle = result.outputFiles[0];
  assert.ok(bundle);
  const built = { exports: {} };
  new Function("require", "module", "exports", bundle.text)(createRequire(import.meta.url), built, built.exports);
  // The test compiles the same entry that app/scripts/ui-bundle.ts registers.
  return built.exports as Screen;
}

const { mountLeadHub: mountHub } = await entry<{ mountLeadHub: typeof mountLeadHub }>("./hub.tsx");
const { mountLeadProfile: mountProfile } = await entry<{ mountLeadProfile: typeof mountLeadProfile }>(
  "./profile-entry.tsx",
);
const timestamp = "2026-12-11T15:00:00Z";
const candidateId = "00000000-0000-4000-8000-000000000001";
const sequenceId = "00000000-0000-4000-8000-000000000002";
const batchId = "00000000-0000-4000-8000-000000000003";
const ownerId = "00000000-0000-4000-8000-000000000004";
const previewFingerprint = "a".repeat(64);

const counts = { total: 2, email_ready: 1, verified_email: 1, walk_in: 0, in_sequence: 0, lease_24m: 0 };
const categories: LeadHubCategoriesV2 = {
  schema_version: "lead-hub-categories.v2",
  lease_renewal_24m: counts,
  categories: [{ play_category: "associate", ...counts }],
  associate_verticals: [{ vertical: "dental", ...counts }],
};
const profile: LeadProfile = {
  schema_version: "lead-profile.v1",
  id: candidateId,
  candidate_id: candidateId,
  party_id: null,
  name: "Example Prospect",
  practice_name: "Example Practice",
  play_category: "lease_renewal",
  vertical: "dental",
  county: "Example",
  city: "Example City",
  state: "FL",
  license: null,
  npi: null,
  specialty: null,
  estimated_lease_on: "2027-08-01",
  lease_estimate_source: "CoStar lease-event estimate, month precision",
  action_channel: "walk_in",
  emails: [{ email: "prospect@example.test", status: "verified" }],
  phones: [],
  address: null,
  do_not_contact: false,
  provenance: {
    source: "costar-lease-csv",
    first_seen_at: timestamp,
    promotion: null,
    signals: [],
  },
  territory_radar: [
    {
      id: ownerId,
      title: "Example medical office expansion",
      summary: "Planning application filed.",
      source_url: "https://example.test/planning",
      corridor: "mobile",
      detected_at: timestamp,
    },
  ],
  timeline: [
    {
      id: batchId,
      kind: "activity",
      activity_kind: "note",
      summary: "Example lease inquiry",
      happened_at: timestamp,
    },
  ],
};

const importedPartyId = "00000000-0000-9000-0000-000000000901";
const importedCandidateId = "00000000-0000-9000-0000-000000000903";
const importedActivity = {
  id: "00000000-0000-9000-0000-000000000902",
  kind: "activity",
  activity_kind: "note",
  summary: "Example imported note",
  happened_at: timestamp,
} satisfies LeadProfileV2["timeline"][number];
const importedProfile = {
  ...profile,
  schema_version: "lead-profile.v2",
  id: importedPartyId,
  candidate_id: null,
  party_id: importedPartyId,
  name: "Example Imported Lead",
  enrolled_by: null,
  timeline: [importedActivity],
} satisfies LeadProfileV2;

const sops: LeadSops = {
  schema_version: "lead-sops.v1",
  sops: [
    {
      id: "inbound_speed_to_lead",
      title: "5-Minute Inbound Speed-to-Lead",
      entry_step_id: "in-hours",
      steps: [
        {
          kind: "decision",
          id: "in-hours",
          question: "Is it business hours for the prospect?",
          choices: [
            { label: "Yes, call now", next_step_id: "call" },
            { label: "After hours", next_step_id: "later" },
          ],
        },
        {
          kind: "instruction",
          id: "call",
          title: "Call the inbound prospect",
          instructions: ["Use the number submitted with the inquiry."],
          script: "Thanks for asking about your lease options.",
          next_step_id: null,
        },
        {
          kind: "instruction",
          id: "later",
          title: "Schedule a callback",
          instructions: ["Wait for local business hours."],
          script: null,
          next_step_id: null,
        },
      ],
    },
  ],
};

type Handle = (path: string, init: RequestInit) => unknown;
const leadsHtml = await readFile(new URL("../../../leads.html", import.meta.url), "utf8");

function browser(t: TestContext, path: string, html = leadsHtml) {
  const dom = new JSDOM(html, { url: `http://localhost${path}` });
  const { window } = dom;
  const globals = { window, document: window.document, FormData: window.FormData, IS_REACT_ACT_ENVIRONMENT: true };
  const prior = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const cleanups: (() => void)[] = [];
  t.after(async () => {
    await act(() => {
      for (const dispose of cleanups) dispose();
    });
    window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const document = window.document;
  function click(text: string) {
    const button = Array.from(document.querySelectorAll("button")).find(
      (node) => node.querySelector("strong")?.textContent === text || node.textContent === text,
    );
    assert.ok(button, `Found button ${text}`);
    return act(() => button.click());
  }
  return { window, document, click, cleanups };
}

function fixtureClient(handle: Handle) {
  return createLeadClient(async (path, init) => {
    assert.ok(path.startsWith("/api/engine/lead-management"));
    const result = handle(path.slice("/api/engine/lead-management".length), init);
    return result instanceof Response ? result : Response.json(result);
  });
}

async function hub(t: TestContext, search: string, handle: Handle) {
  const view = browser(t, `/leads?${search}`);
  const host = view.document.getElementById("leadManagement");
  const tabsHost = view.document.getElementById("leadManagementTabs");
  assert.ok(host && tabsHost);
  const dispose = await act(async () =>
    mountHub({ host, tabsHost, location: view.window.location, client: fixtureClient(handle) }),
  );
  view.cleanups.push(dispose);
  return view;
}

test("Leads defaults to Pipeline and keeps the workspace DOM and all five tab links", async (t) => {
  const view = await hub(t, "mode=live", () => assert.fail("Pipeline skips Lead Management reads"));
  assert.ok(view.document.getElementById("leadBoard"));
  assert.ok(view.document.getElementById("leadDetail"));
  assert.ok(view.document.getElementById("leadFilter"));
  const tabsHost = view.document.getElementById("leadManagementTabs");
  assert.equal(tabsHost?.getAttribute("data-phone-slot"), "tabs");
  assert.ok(tabsHost?.closest('[data-layout-slot="title"]'));
  const nav = view.document.querySelector('#leadManagementTabs nav[aria-label="Lead pages"]');
  assert.ok(nav);
  const tabs = Array.from(nav.querySelectorAll("a"));
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ["Categories", "Pipeline", "Campaigns", "SOPs", "Sources"],
  );
  assert.ok(
    tabs.every(
      (tab) =>
        tab.classList.contains("v2-tab") &&
        !tab.classList.contains("v2-segment") &&
        !tab.classList.contains("is-selected"),
    ),
  );
  assert.equal(nav.querySelector('[aria-current="page"]')?.textContent, "Pipeline");
});

test("Categories drills into Associate Doctors and loads Dental prospects in the correct scope", async (t) => {
  const view = await hub(t, "mode=live&tab=categories", (path, init) => {
    if (path === "/categories?contract=lead-hub-categories.v2") return categories;
    assert.equal(path, "/candidates?play=associate&vertical=dental");
    assert.equal(init.method, undefined);
    return {
      candidates: [
        {
          id: importedCandidateId,
          name: "Example Prospect",
          practice_name: "Example Practice",
          county: "Example",
          state: "FL",
          vertical: "dental",
          play_category: "associate",
          estimated_lease_on: null,
          action_channel: "email",
          email_status: "verified",
          enrolled_by: { first_name: "Alder", status: "draft" },
          do_not_contact: false,
        },
      ],
      next_cursor: null,
    };
  });
  assert.equal(view.document.getElementById("leadBoard"), null);
  assert.match(view.document.body.textContent, /Relocating Doctors/);
  await view.click("Associate Doctors");
  assert.match(view.document.body.textContent, /Podiatry/);
  await view.click("Dental");
  assert.match(
    view.document.querySelector("table")?.textContent ?? "",
    /Example Prospect.*Verified.*Claim.*Enroll.*Log a visit.*Decline/,
  );
  const profileLink = view.document.querySelector("table a");
  assert.equal(profileLink?.getAttribute("href"), `/leads/${importedCandidateId}?mode=live`);
  assert.equal(view.document.querySelector(".lead-management-enrollment")?.textContent, "Draft by Alder");
});

test("prospect rows keep unknown restrictions distinct from a confirmed hold and clearance", async (t) => {
  const rows = [
    { name: "Example Unknown" },
    { name: "Example Held", do_not_contact: true },
    { name: "Example Cleared", do_not_contact: false },
  ];
  const view = await hub(t, "mode=live&tab=categories", (path) => {
    if (path === "/categories?contract=lead-hub-categories.v2") return categories;
    assert.equal(path, "/candidates?play=associate&vertical=dental");
    return {
      candidates: rows.map((row, index) => ({
        id: `00000000-0000-4000-8000-00000000002${index}`,
        practice_name: null,
        county: null,
        state: null,
        play_category: "associate",
        vertical: "dental",
        estimated_lease_on: null,
        action_channel: "email",
        email_status: "verified",
        ...row,
      })),
      next_cursor: null,
    };
  });
  await view.click("Associate Doctors");
  await view.click("Dental");
  const tableRows = Array.from(view.document.querySelectorAll("tbody tr"));
  const row = (name: string) => tableRows.find((entry) => entry.textContent.includes(name))?.textContent ?? "";
  assert.match(row("Example Unknown"), /Contact restriction unknown/);
  assert.doesNotMatch(row("Example Unknown"), /Enroll|Log a visit/);
  assert.match(row("Example Held"), /Do not contact/);
  assert.doesNotMatch(row("Example Held"), /Claim|Enroll|Log a visit/);
  assert.match(row("Example Cleared"), /Claim.*Enroll.*Log a visit/);
});

test("profile shows source and verification evidence and logs a visit into the timeline", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  let visit: LeadProfile["timeline"][number] | undefined;
  let firstSave: unknown;
  const client = fixtureClient((path, init) => {
    if (path === `/profile/${candidateId}?contract=lead-profile.v2&conversion=1&stage_fields=1`)
      return {
        ...profile,
        schema_version: "lead-profile.v2",
        enrolled_by: { first_name: "Alder", status: "active" },
        timeline: visit ? [visit, ...profile.timeline] : profile.timeline,
      } satisfies LeadProfileV2;
    assert.equal(path, "/walk-ins");
    const fields: unknown = JSON.parse(String(init.body));
    assert.ok(fields && typeof fields === "object" && "visited_at" in fields && typeof fields.visited_at === "string");
    assert.ok("id" in fields && typeof fields.id === "string");
    assert.deepEqual(fields, {
      candidate_id: candidateId,
      id: fields.id,
      welcomed: true,
      visited_at: fields.visited_at,
      staff_contact_name: null,
      outcome: "spoke_staff",
      notes: null,
      next_visit_on: "2030-04-23",
      promote: false,
    });
    if (firstSave) {
      assert.deepEqual(fields, firstSave);
      return { id: sequenceId };
    }
    firstSave = fields;
    visit = {
      id: sequenceId,
      kind: "walk_in",
      owner_user_id: ownerId,
      visited_at: timestamp,
      happened_at: timestamp,
      staff_contact_name: null,
      outcome: "spoke_staff",
      notes: null,
      next_visit_on: "2030-04-23",
    };
    return new Response(null, { status: 503 });
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  assert.equal(host.querySelector("header .lead-management-enrollment")?.textContent, "Enrolled by Alder");
  assert.match(
    host.textContent,
    /CoStar lease-event estimate.*Verified.*Example medical office expansion.*Example lease inquiry/,
  );
  assert.doesNotMatch(host.textContent, /Convert to deal/);
  assert.ok(!Array.from(host.querySelectorAll("a")).some((node) => node.textContent === "Enroll"));
  assert.match(host.textContent, /Where it came from.*Added Dec 11/);
  assert.match(host.textContent, /Best way to reach/);
  assert.match(host.textContent, /Do not contact/);
  assert.match(host.textContent, /Aug 2027/);
  assert.match(host.textContent, /Mobile · Dec 11/);
  assert.doesNotMatch(host.textContent, /No corroborating|costar-lease-csv|First seen/);
  await view.click("Log a visit");
  assert.equal(host.querySelector('[name="next-visit"]'), null);
  const consent = host.querySelector<HTMLSelectElement>('[name="welcomed"]');
  assert.ok(consent);
  await act(() => {
    consent.value = "yes";
    consent.dispatchEvent(new view.window.Event("change", { bubbles: true }));
  });
  const nextVisit = host.querySelector<HTMLInputElement>('[name="next-visit"]');
  assert.ok(nextVisit);
  nextVisit.value = "2030-04-23";
  await view.click("Save visit");
  assert.match(host.textContent, /temporarily unavailable/);
  await view.click("Save visit");
  assert.match(host.textContent, /Spoke with staff.*Walk-in.*Follow-up draft 2030-04-23/);
});

test("Profile accepts leads with no hold and the preceding Engine response", async () => {
  const v2 = { ...profile, schema_version: "lead-profile.v2" };
  await Promise.all(
    [profile, v2, { ...v2, enrolled_by: null }].map(async (fixture) => {
      const client = fixtureClient((path) => {
        assert.equal(path, `/profile/${candidateId}?contract=lead-profile.v2&conversion=1&stage_fields=1`);
        return fixture;
      });
      const result = await client.profile(candidateId, new AbortController().signal);
      assert.equal(result.name, profile.name);
      assert.equal(result.enrolled_by, null);
    }),
  );
});

test("worked profile responses accept imported IDs and reject malformed IDs", async () => {
  const read = (fields: Partial<LeadProfileV2>) =>
    fixtureClient(() => ({ ...importedProfile, ...fields })).profile(importedPartyId, new AbortController().signal);
  assert.partialDeepStrictEqual(await read({}), {
    id: importedPartyId,
    party_id: importedPartyId,
    timeline: importedProfile.timeline,
  });
  const malformed = "not-a-uuid";
  await assert.rejects(read({ id: malformed }), { name: "ZodError" });
  await assert.rejects(read({ party_id: malformed }), { name: "ZodError" });
  await assert.rejects(read({ timeline: [{ ...importedActivity, id: malformed }] }), { name: "ZodError" });
});

test("the worked profile page opens an imported lead and shows its activity", async (t) => {
  const view = browser(t, `/leads/${importedPartyId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const client = fixtureClient((path) => {
    assert.equal(path, `/profile/${importedPartyId}?contract=lead-profile.v2&conversion=1&stage_fields=1`);
    return importedProfile;
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  assert.match(host.textContent, /Example Imported Lead.*Example imported note/);
});

test("worked profiles accept optional stage fields and reject invalid stage data", async () => {
  const fields = { stage: "engaged", owner: "example-partner", base_version: 42 };
  const v2 = { ...profile, party_id: ownerId, schema_version: "lead-profile.v2" };
  const read = (fields: object) =>
    createLeadClient(async (path) => {
      assert.equal(new URL(path, "https://example.test").searchParams.get("stage_fields"), "1");
      return Response.json({ ...v2, ...fields });
    }).profile(candidateId, new AbortController().signal);
  assert.partialDeepStrictEqual(await read(fields), fields);
  const empty = { stage: null, owner: null, base_version: null };
  assert.partialDeepStrictEqual(await read(empty), empty);
  await assert.rejects(read({ ...fields, stage: "future_stage" }));
  await assert.rejects(read({ ...fields, base_version: "42" }));
});

test("the worked profile changes stage, retries the same attempt, undoes and refreshes on a conflict", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  let stage = "new";
  let version = 12;
  const writes: Array<{ idempotency_key: string; stage: string; base_version: number }> = [];
  const client = createLeadClient(async (path, init) => {
    if (path === "/auth/session") return Response.json({ actor: { slug: "example-partner" } });
    if (init.method !== "POST") {
      return Response.json({
        ...profile,
        schema_version: "lead-profile.v2",
        party_id: ownerId,
        stage,
        base_version: version,
      });
    }
    assert.equal(path, `/api/engine/leads/${ownerId}/changes`);
    const body = JSON.parse(String(init.body));
    assert.equal(body.action, "stage");
    assert.equal(body.expected_actor, "example-partner");
    assert.equal(body.reason, undefined);
    writes.push(body);
    if (writes.length === 1) {
      stage = body.stage;
      version++;
      return Response.json({}, { status: 503 });
    }
    if (writes.length === 2) {
      assert.deepEqual(body, writes[0]);
    } else {
      if (body.base_version !== version) return Response.json({ error: "version_conflict" }, { status: 409 });
      stage = body.stage;
      version++;
    }
    return Response.json({ ok: true, lead_id: ownerId });
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  const tags = () => host.querySelector("header .lead-management-actions")?.textContent;
  assert.match(tags() ?? "", /Worked leadNew/);
  async function choose(target: string) {
    await view.click("Change stage");
    const select = view.document.querySelector<HTMLSelectElement>('select[name="stage"]');
    assert.ok(select);
    assert.equal(select.querySelector(`option[value="${stage}"]`), null);
    await act(() => {
      select.value = target;
      select.dispatchEvent(new view.window.Event("change", { bubbles: true }));
    });
  }
  await choose("qualified");
  await view.click("Save stage");
  assert.match(host.textContent, /temporarily unavailable/);
  await view.click("Save stage");
  assert.match(tags() ?? "", /Worked leadQualified/);
  assert.match(host.textContent, /Stage changed to Qualified/);
  await view.click("Undo");
  assert.match(tags() ?? "", /Worked leadNew/);
  assert.match(host.textContent, /Stage restored to New/);
  assert.notEqual(writes[2]?.idempotency_key, writes[0]?.idempotency_key);
  assert.partialDeepStrictEqual(writes[2], { stage: "new", base_version: 13 });

  await choose("opportunity");
  stage = "engaged";
  version++;
  await view.click("Save stage");
  assert.match(host.textContent, /Review the latest stage/);
  assert.match(tags() ?? "", /Worked leadEngaged/);
  assert.ok(!Array.from(host.querySelectorAll("button")).some(({ textContent }) => textContent === "Undo"));
  await choose("opportunity");
  await view.click("Save stage");
  assert.match(tags() ?? "", /Worked leadOpportunity/);
  assert.notEqual(writes[4]?.idempotency_key, writes[3]?.idempotency_key);
  assert.partialDeepStrictEqual(writes[4], { base_version: 15 });
});

test("the worked profile requires a trimmed reason only when archiving", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const writes: Array<{ stage: string; reason?: string }> = [];
  const client = createLeadClient(async (path, init) => {
    if (path === "/auth/session") return Response.json({ actor: { slug: "example-partner" } });
    if (init.method !== "POST") {
      return Response.json({
        ...profile,
        schema_version: "lead-profile.v2",
        party_id: ownerId,
        stage: writes.at(-1)?.stage ?? "new",
        base_version: 12 + writes.length,
      });
    }
    assert.equal(path, `/api/engine/leads/${ownerId}/changes`);
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true, lead_id: ownerId });
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());

  const reasonField = () => host.querySelector<HTMLInputElement>('input[name="reason"]');
  const choose = async (target: string) => {
    const select = host.querySelector<HTMLSelectElement>('select[name="stage"]');
    assert.ok(select);
    await act(() => {
      select.value = target;
      select.dispatchEvent(new view.window.Event("change", { bubbles: true }));
    });
  };

  await view.click("Change stage");
  await choose("archived");
  const reason = reasonField();
  assert.ok(reason?.required);
  reason.value = "   ";
  await view.click("Save stage");
  assert.equal(writes.length, 0, "Whitespace-only reason does not submit");
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /reason for archiving/i);

  reason.value = "Draft archive reason";
  await choose("qualified");
  assert.ok(!reasonField(), "Qualified hides the archive reason field");
  assert.ok(!host.querySelector('[role="alert"]'));
  await view.click("Save stage");
  assert.equal(writes[0]?.stage, "qualified");
  assert.ok(!Object.hasOwn(writes[0], "reason"));

  await view.click("Change stage");
  await choose("archived");
  const reopenedReason = reasonField();
  assert.ok(reopenedReason?.required);
  assert.equal(reopenedReason.value, "");
  reopenedReason.value = "  Practice moved out of market  ";
  await view.click("Save stage");
  assert.partialDeepStrictEqual(writes[1], { stage: "archived", reason: "Practice moved out of market" });
});

test("quick notes refresh Touch history and keep the same key on retry for a held worked lead", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const writes: unknown[] = [];
  const note = "Example follow-up for the practice";
  const client = createLeadClient(async (path, init) => {
    if (init.method === "POST") {
      assert.equal(path, "/api/engine/activities");
      const body = JSON.parse(String(init.body));
      assert.partialDeepStrictEqual(body, { kind: "note", about: [{ party_id: ownerId }], summary: note });
      assert.match(body.idempotency_key, /^[\da-f-]{36}$/);
      writes.push(body);
      if (writes.length === 1) return Response.json({}, { status: 503 });
      return Response.json({ activity_id: batchId }, { status: 201 });
    }
    return Response.json({
      ...profile,
      schema_version: "lead-profile.v2",
      party_id: ownerId,
      do_not_contact: true,
      stage: "new",
      base_version: 12,
      timeline:
        writes.length === 2
          ? [{ kind: "activity", id: batchId, happened_at: timestamp, activity_kind: "note", summary: note }]
          : [],
    });
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  assert.doesNotMatch(host.textContent, /Change stage/);
  await view.click("Add note");
  await view.click("Cancel");
  assert.equal(writes.length, 0);
  assert.equal(host.querySelector('textarea[name="note"]'), null);
  await view.click("Add note");
  const input = host.querySelector<HTMLTextAreaElement>('textarea[name="note"]');
  assert.ok(input);
  input.value = `  ${note}  `;
  await view.click("Save note");
  assert.match(host.textContent, /temporarily unavailable/);
  await view.click("Save note");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.match(host.textContent, /Touch history.*Example follow-up for the practice/);
});

test("profile contact links use safe destinations and preserve malformed contact text", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const client = fixtureClient(() => ({
    ...profile,
    emails: [
      "lead+demo@example.test",
      "lead?tag%40@example.test",
      "bad @example.test",
      "bad@example.test\n",
      "missing-domain@",
      "lead@extra@example.test",
    ].map((email) => ({
      email,
      status: "unverified",
    })),
    phones: ["+1 (202) 555-0101", "202.555.0102", "202-555-0103 ext. 8", "counter only"],
  }));
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  const links = Array.from(host.querySelectorAll('a[href^="mailto:"], a[href^="tel:"], a[href^="sms:"]'));
  assert.deepEqual(
    links.map((link) => [link.textContent, link.getAttribute("href")]),
    [
      ["lead+demo@example.test", "mailto:lead%2Bdemo@example.test"],
      ["lead?tag%40@example.test", "mailto:lead%3Ftag%2540@example.test"],
      ["+1 (202) 555-0101", "tel:+12025550101"],
      ["Text", "sms:+12025550101"],
      ["202.555.0102", "tel:2025550102"],
      ["Text", "sms:2025550102"],
    ],
  );
  assert.match(host.textContent, /bad @example\.test.*bad@example\.test\n.*lead@extra@example\.test/s);
  assert.match(host.textContent, /202-555-0103 ext\. 8.*counter only/s);
  assert.doesNotMatch(host.textContent, /Change stage|Add note/);
});

test("SOP decisions reveal the next step and allow backtracking", async (t) => {
  const view = await hub(t, "mode=live&tab=sops", (path) => {
    assert.equal(path, "/sops");
    return sops;
  });
  assert.match(view.document.body.textContent, /Is it business hours/);
  await view.click("Yes, call now");
  assert.match(view.document.body.textContent, /Thanks for asking about your lease options/);
  await view.click("Back a step");
  await view.click("After hours");
  assert.match(view.document.body.textContent, /Wait for local business hours/);
});

async function verifyCampaignPreview(t: TestContext, recipient: "candidate" | "party") {
  const control: NonNullable<LeadCampaigns["control"]> = {
    owner_user_id: ownerId,
    daily_cap: 10,
    paused: false,
    allow_mx_only: false,
    pause_reason: null,
    updated_at: timestamp,
  };
  const writes: string[] = [];
  const selections: unknown[] = [];
  const totals = { enrolled: 6, sent: 6, replied: 1, positive: 1, bounced: 1, promoted: 1, deals_opened: 1 };
  const id = recipient === "candidate" ? importedCandidateId : importedPartyId;
  const view = await hub(t, `mode=live&tab=campaigns&${recipient}=${id}`, (path, init) => {
    if (init.method === "POST") writes.push(path);
    if (path === "/outreach/control") {
      if (init.method === "POST") {
        const settings: unknown = JSON.parse(String(init.body));
        if (settings && typeof settings === "object") {
          if ("paused" in settings && typeof settings.paused === "boolean") control.paused = settings.paused;
          if ("allow_mx_only" in settings && typeof settings.allow_mx_only === "boolean")
            control.allow_mx_only = settings.allow_mx_only;
        }
      }
      return { control };
    }
    if (path === "/outreach/queue")
      return {
        schema_version: "lead-campaigns.v1",
        queue: [],
        counts: { sent: 0, replied: 0, bounced: 0, auto_stopped: 0 },
      };
    if (path === "/sequences")
      return {
        sequences: [
          {
            id: sequenceId,
            slug: "example",
            name: "Example sequence",
            play_category: "associate",
            vertical: "dental",
            description: "",
            active: true,
            updated_at: timestamp,
            steps: [
              {
                id: ownerId,
                step_order: 1,
                delay_days: 0,
                subject_template: "Hello",
                body_template: "Example",
                offer_label: "Example",
              },
            ],
          },
        ],
      };
    if (path === "/sources")
      return {
        sources: [],
        runs: [],
        email_checks: {},
        verifier: { provider: "millionverifier", paid: true, last_checked_at: timestamp },
      };
    if (path === "/campaigns/scorecard?include=attribution")
      return {
        schema_version: "lead-campaign-scorecard.v1",
        generated_at: timestamp,
        sequences: [
          {
            sequence_id: sequenceId,
            slug: "example",
            name: "Example sequence",
            totals,
            touches: [
              { ...totals, step_order: 2, enrolled: 0, sent: 0, bounced: 0 },
              { ...totals, step_order: 1, replied: 0, positive: 0, promoted: 0, deals_opened: 0 },
            ],
          },
        ],
        by_play: [{ ...totals, play_category: "associate" }],
        by_vertical: [{ ...totals, vertical: "dental" }],
        by_county: [{ ...totals, county: "Escambia" }],
      } satisfies LeadCampaignScorecard;
    if (path === "/campaigns/enroll") {
      selections.push(JSON.parse(String(init.body)));
      const statuses = selections.length === 1 ? ["verified"] : ["verified", "mx_ok", "unverified"];
      return {
        batch_id: batchId,
        preview_fingerprint: previewFingerprint,
        previews: statuses.map((status, index) => ({
          recipient_email: `prospect${index}@example.test`,
          step_order: 1,
          delay_days: 0,
          subject: "Example subject",
          body: "Hello, Example.",
          email_status: status,
          checked_by: status === "verified" ? "millionverifier" : status === "mx_ok" ? "local-mx" : null,
        })),
        excluded: [{ candidate_id: ownerId, reason: "held_by_partner", first_name: "Briar" }],
      };
    }
    assert.equal(path, "/campaigns/approve-batch");
    assert.deepEqual(JSON.parse(String(init.body)), {
      batch_id: batchId,
      allow_mx_only: true,
      preview_fingerprint: previewFingerprint,
    });
    return { approved: 1, sends_queued: 1 };
  });
  assert.equal(view.document.querySelector("fieldset:has(textarea) details summary")?.textContent, "Insert a field");
  assert.match(view.document.body.textContent, /Paid check: MillionVerifier/);
  const tables = Array.from(view.document.querySelectorAll<HTMLTableElement>(".lead-management-results table"));
  assert.deepEqual(
    tables.map((table) => table.caption?.textContent),
    ["Example sequence", "By campaign type", "By practice type", "By County"],
  );
  const [sequenceTable, playTable, verticalTable, countyTable] = tables;
  assert.ok(sequenceTable && playTable && verticalTable && countyTable);
  assert.doesNotMatch(sequenceTable.textContent ?? "", /Positive/);
  assert.match(view.document.body.textContent, /include opt-outs/);
  assert.deepEqual(
    Array.from(sequenceTable.querySelectorAll("tbody tr"), (row) =>
      Array.from(row.children, (cell) => cell.lastChild?.textContent),
    ),
    [
      ["Touch 1", "6", "0", "1", "0", "0"],
      ["Touch 2", "0", "1", "0", "1", "1"],
      ["Touch 3", "0", "0", "0", "0", "0"],
    ],
  );
  assert.equal(playTable.querySelector("tbody th")?.textContent, "Associate Doctors");
  assert.equal(verticalTable.querySelector("tbody th")?.textContent, "Dental");
  assert.equal(countyTable.querySelector("tbody th")?.textContent, "Escambia");
  const mxCheckbox = () => view.document.querySelector<HTMLInputElement>('input[name="allow_mx_only"]');
  const mxOnly = mxCheckbox();
  assert.ok(mxOnly);
  assert.equal(mxOnly.labels?.[0]?.textContent?.trim(), "Include emails we couldn't confirm");
  assert.equal(mxOnly.checked, false);
  await view.click("Preview batch");
  assert.match(view.document.body.textContent, /Verified email only/);
  await view.click("Back to selection");
  const strictMxOnly = mxCheckbox();
  assert.ok(strictMxOnly);
  await act(() => strictMxOnly.click());
  await view.click("Preview batch");
  assert.match(view.document.body.textContent, /Hello, Example\./);
  assert.deepEqual(
    Array.from(view.document.querySelectorAll(".lead-management-preview summary .v2-tag"), (tag) => tag.textContent),
    ["Verified (paid)", "Mail server OK", "Unverified"],
  );
  assert.match(view.document.body.textContent, /Held by Briar/);
  assert.deepEqual(
    selections,
    [false, true].map((allow_mx_only) => ({ sequence_id: sequenceId, [`${recipient}_ids`]: [id], allow_mx_only })),
  );
  assert.deepEqual(writes, ["/campaigns/enroll", "/campaigns/enroll"]);
  await view.click("Approve Batch");
  await view.click("Pause all emails");
  assert.deepEqual(writes, ["/campaigns/enroll", "/campaigns/enroll", "/campaigns/approve-batch", "/outreach/control"]);
  assert.match(view.document.body.textContent, /Outbound paused/);
  await view.click("Start another batch");
  assert.equal(mxCheckbox()?.checked, false);
  control.allow_mx_only = true;
  await view.click("Refresh campaigns");
  assert.equal(mxCheckbox()?.checked, true);
}

for (const recipient of ["candidate", "party"] as const) {
  test(`campaign outreach for an imported ${recipient} stays a draft until approval and can be paused`, (t) =>
    verifyCampaignPreview(t, recipient));
}

test("campaign selection preserves the audience and a stale approval requires a new preview", async (t) => {
  const sequences: LeadCampaigns["sequences"] = [
    { id: sequenceId, slug: "dental-opto-associates", name: "Dental and Optometry Associates" },
    { id: ownerId, slug: "medical-aprn-associates", name: "Medical and APRN Associates" },
  ].map((item) => ({
    ...item,
    play_category: "associate",
    vertical: null,
    description: "",
    active: true,
    updated_at: timestamp,
    steps: [],
  }));
  const selections: unknown[] = [];
  const approvals: unknown[] = [];
  const nextFingerprint = "b".repeat(64);
  const view = await hub(t, "mode=live&tab=campaigns", (path, init) => {
    switch (path) {
      case "/outreach/control":
        assert.equal(init.method, undefined);
        return {
          control: {
            owner_user_id: ownerId,
            daily_cap: 15,
            paused: false,
            allow_mx_only: true,
            pause_reason: null,
            updated_at: timestamp,
          },
        };
      case "/outreach/queue":
        return { queue: [], counts: { sent: 0, replied: 0, bounced: 0, auto_stopped: 0 } };
      case "/sequences":
        return { sequences };
      case "/campaigns/enroll":
        selections.push(JSON.parse(String(init.body)));
        return {
          batch_id: batchId,
          sender: "Example Partner",
          preview_fingerprint: selections.length === 1 ? previewFingerprint : nextFingerprint,
          previews: [1, 2].map((step) => ({
            recipient_email: "prospect@example.test",
            step_order: step,
            delay_days: step === 1 ? 0 : 7,
            subject: "Example subject",
            body: selections.length === 1 ? "Original note" : "Revised note",
            email_status: "verified",
          })),
          excluded: [],
        };
      case "/campaigns/approve-batch":
        approvals.push(JSON.parse(String(init.body)));
        return approvals.length === 1
          ? Response.json({ error: "batch_preview_changed" }, { status: 409 })
          : { approved: 1, sends_queued: 2 };
      default:
        return Response.json({}, { status: 404 });
    }
  });
  const checkedSpecialties = () =>
    Array.from(
      view.document.querySelectorAll<HTMLInputElement>('input[name="verticals"]:checked'),
      (input) => input.value,
    );
  const field = (name: string) => {
    const input = view.document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    assert.ok(input);
    return input;
  };
  assert.deepEqual(checkedSpecialties(), ["dental", "optometry"]);
  const picker = view.document.querySelector<HTMLSelectElement>(".lead-management-form form select");
  assert.ok(picker);
  await act(() => {
    picker.value = ownerId;
    picker.dispatchEvent(new view.window.Event("change", { bubbles: true }));
  });
  assert.deepEqual(checkedSpecialties(), ["medical", "aprn"]);
  const aprn = view.document.querySelector<HTMLInputElement>('input[value="aprn"]');
  assert.ok(aprn);
  await act(() => aprn.click());
  assert.equal(field("allow_mx_only").checked, true);
  const counties = field("counties");
  await act(() => {
    Object.getOwnPropertyDescriptor(view.window.HTMLInputElement.prototype, "value")?.set?.call(
      counties,
      "Example County",
    );
    counties.dispatchEvent(new view.window.Event("input", { bubbles: true }));
  });
  await view.click("Preview batch");
  assert.match(
    view.document.body.textContent,
    /Medical and APRN Associates.*Associate Doctors.*Medical.*Example County/s,
  );
  assert.match(view.document.body.textContent, /1 recipient.*2 personalized messages.*0 excluded/);
  assert.match(view.document.body.textContent, /From Example Partner/);
  assert.match(view.document.body.textContent, /Includes emails we couldn't confirm/);
  assert.match(view.document.body.textContent, /7 days after Touch 1/);
  await view.click("Refresh campaigns");
  await view.click("Approve Batch");
  assert.match(view.document.body.textContent, /Preview the batch again/);
  await view.click("Back to selection");
  assert.deepEqual(checkedSpecialties(), ["medical"]);
  assert.equal(field("counties").value, "Example County");
  assert.equal(field("allow_mx_only").checked, true);
  await view.click("Preview batch");
  assert.match(view.document.body.textContent, /Revised note/);
  await view.click("Approve Batch");
  assert.match(view.document.body.textContent, /1 enrolled.*2 sends scheduled/);
  const selection = {
    sequence_id: ownerId,
    play: "associate",
    verticals: ["medical"],
    counties: ["Example County"],
    allow_mx_only: true,
  };
  assert.deepEqual(selections, [selection, selection]);
  assert.deepEqual(
    approvals,
    [previewFingerprint, nextFingerprint].map((fingerprint) => ({
      batch_id: batchId,
      preview_fingerprint: fingerprint,
      allow_mx_only: true,
    })),
  );
});

test("the App worker gates and serves a concrete lead profile URL", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("the binding handles authentication"));
  Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });
  t.after(() => Reflect.deleteProperty(globalThis, "HTMLRewriter"));
  const headers = { "content-type": "text/html" };
  const env = {
    GIT_SHA: "1".repeat(40),
    APP_ENV: "test",
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    PARTNER_APP: { fetch: async () => new Response("admitted") },
    ASSETS: {
      fetch: async (request: Request) =>
        new Response(await readFile(new URL(`../../..${new URL(request.url).pathname}`, import.meta.url), "utf8"), {
          headers,
        }),
    },
  };
  const response = await worker.fetch(new Request(`https://app.doctorcre.com/leads/${candidateId}`), env);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /id="leadProfile"/);
});

test("CoStar sends CSV as text and reads the import counts", async () => {
  const receipt = { items_new: 1, items_updated: 0, signals_added: 1 };
  const client = fixtureClient((path, init) => {
    assert.equal(path, "/imports/costar");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("content-type"), "text/csv");
    assert.equal(init.body, "name,lease_expiration\nExample Practice,08/2027");
    return receipt;
  });
  const csv = new File(["name,lease_expiration\nExample Practice,08/2027"], "example.csv", { type: "text/csv" });
  assert.deepEqual(await client.importCoStar(csv), receipt);
});

test("Sources shows capture cadence and verifier mode and reports Florida import results", async (t) => {
  const fileText = "name\tlicense\nExample Practice\tEXAMPLE";
  let verifier: object = { provider: "local-mx", paid: false, last_checked_at: timestamp };
  const lastStatus = new Map([
    ["nppes-weekly", "failed"],
    ["sunbiz-fl-daily", "returned_nothing"],
  ]);
  const uploads = [
    Response.json({ error: "invalid_csv" }, { status: 400 }),
    new Response(null, { status: 413 }),
    Response.json({ read: 8, kept: 3, skipped: 5, runs: [] }),
  ];
  const status = [
    ["nppes-weekly", "Weekly NPPES", "Weekly"],
    ["costar-lease-csv", "CoStar Lease CSV", "Drop-in"],
    ["pecos-quarterly", "Medicare Enrollment", "Quarterly"],
    ["sunbiz-fl-daily", "Sunbiz Formations", "Daily"],
    ["fl-doh-licensure", "Florida Licensure", "Drop-in"],
    ["practice-website", "Practice Website Check", "Daily"],
    ["territory-radar", "Territory Radar", ""],
    ["disabled", "Example source", ""],
  ] as const;
  const view = await hub(t, "mode=live&tab=sources", (path, init) => {
    if (path === "/imports/fl-doh") {
      assert.equal(init.method, "POST");
      assert.equal(new Headers(init.headers).get("content-type"), "text/plain");
      assert.equal(init.body, fileText);
      const response = uploads.shift();
      assert.ok(response);
      return response;
    }
    assert.equal(path, "/sources");
    return {
      sources: status.map(([id, name]) => ({
        id,
        name,
        enabled: id !== "disabled",
        last_status: lastStatus.get(id) ?? "ok",
        last_ok_at: timestamp,
        items_last_run: 1,
      })),
      runs: [],
      email_checks: { verified: 1 },
      verifier,
    };
  });
  const health = Array.from(view.document.querySelectorAll("section"), (section) => section.textContent);
  const labels = new Map([
    ["disabled", "Off"],
    ["nppes-weekly", "Last run failed"],
    ["sunbiz-fl-daily", "Returned nothing"],
  ]);
  for (const [id, name, cadence] of status)
    assert.ok(
      health.some((text) => text.includes(`${name}${cadence}${labels.get(id) ?? "Up to date"}`)),
      `Found ${name} health`,
    );
  assert.match(view.document.body.textContent, /Email not confirmedLast check .*CT/);
  assert.equal(view.document.querySelector("time")?.getAttribute("datetime"), timestamp);
  const dropZone = view.document.querySelector('[aria-label="Import Florida licensure file"]')?.closest("label");
  assert.ok(dropZone);
  const event = view.document.createEvent("Event");
  event.initEvent("drop", true, true);
  Object.defineProperty(event, "dataTransfer", { value: { files: [new File([fileText], "sample.tsv")] } });
  await act(() => dropZone.dispatchEvent(event));
  await view.click("Import licensure file");
  assert.match(view.document.body.textContent, /This file could not be read/);
  await view.click("Import licensure file");
  assert.match(view.document.body.textContent, /This file exceeds 8 MB/);
  verifier = { provider: "millionverifier", paid: true, last_checked_at: timestamp };
  await view.click("Import licensure file");
  assert.match(view.document.body.textContent, /8 read · 3 kept · 5 skipped/);
  assert.match(view.document.body.textContent, /Paid check: MillionVerifier/);
  verifier = { provider: "future_provider", paid: true, last_checked_at: timestamp };
  await view.click("Refresh source health");
  assert.match(view.document.body.textContent, /Email check provider unavailable/);
  assert.doesNotMatch(view.document.body.textContent, /future_provider/);
});

test("the profile opens a qualified conversion without claiming or writing", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const client = fixtureClient((path, init) => {
    assert.equal(path, `/profile/${candidateId}?contract=lead-profile.v2&conversion=1&stage_fields=1`);
    assert.notEqual(init.method, "POST");
    return {
      ...profile,
      party_id: ownerId,
      schema_version: "lead-profile.v2",
      can_convert: true,
      enrolled_by: null,
    } satisfies LeadProfileV2;
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  assert.doesNotMatch(host.textContent, /Change stage/);
  assert.match(host.textContent, /Add note/);
  assert.equal(
    host.querySelector('.lead-management-actions a[href*="convert=1"]')?.getAttribute("href"),
    `/deals?prospect=${ownerId}&convert=1`,
  );
});

test("touch history distinguishes queued outreach from email received and keeps original wording", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T18:00:00Z") });
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const subject = "Re: 100 Example Ave - LOI terms";
  const summary = "Email from Casey Example: Fwd: Tour availability";
  const client = fixtureClient(() => ({
    ...profile,
    address: "100 Example Avenue, Demo City",
    timeline: [
      { kind: "outreach_send", id: sequenceId, status: "queued", subject, happened_at: timestamp },
      { kind: "activity", id: batchId, activity_kind: "email", summary, happened_at: "2026-12-11T05:59:00Z" },
    ],
  }));
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  const items = [...host.querySelectorAll(".lead-management-list li:has(time[datetime])")];
  assert.deepEqual(
    items.map((item) => item.querySelector("strong")?.textContent),
    ["LOI terms queued yesterday", "Tour availability from Casey Example on Thursday"],
  );
  for (const [index, original] of [subject, summary].entries()) {
    const details = items[index]?.querySelector("details");
    assert.ok(details);
    assert.ok(details.textContent.includes(original));
    assert.ok(details.querySelector("time")?.dateTime);
  }
});

test("office visit planning keeps the Calendar day and sends only verified hours", async (t) => {
  const day = "2030-04-23";
  const office = {
    id: candidateId,
    name: "Example Office",
    address: "1 Example Lane",
    corridor: "Example City",
    follow_up: true,
  };
  const requests: unknown[] = [];
  const view = await hub(t, `mode=live&tab=sops&walk-ins=${day}`, (path, init) => {
    if (path === "/sops") return sops;
    assert.equal(path, "/walk-ins/plan");
    const body = JSON.parse(String(init.body));
    requests.push(body);
    return {
      offices: [office],
      research: [],
      more: false,
      checklist: ["Bring the lease timing checklist."],
      questions: ["Who handles the lease?"],
      routes:
        requests.length === 1
          ? []
          : [
              {
                corridor: office.corridor,
                opens: "09:00",
                closes: "11:00",
                stops: [{ ...office, opens: "09:00", closes: "11:00" }],
              },
            ],
    };
  });
  function input(name: string) {
    const field = view.document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    assert.ok(field);
    return field;
  }
  assert.equal(input("day").value, day);
  await view.click("Find offices");
  assert.match(view.document.body.textContent, /Follow-up draft/);
  input("opens").value = "09:00";
  input("closes").value = "11:00";
  await view.click("Plan route");
  assert.deepEqual(requests, [
    { day, q: "", hours: [] },
    { day, q: "", hours: [{ candidate_id: candidateId, opens: "09:00", closes: "11:00" }] },
  ]);
  assert.match(
    view.document.body.textContent,
    /Example City.*09:00.*11:00.*1 Example Lane.*Bring the lease timing checklist.*Who handles the lease/s,
  );
});

test("Campaigns leads with each campaign's roster and exact touch and keeps manual enrollment folded", async (t) => {
  const person = (
    n: number,
    name: string,
    patch: Partial<LeadCampaignRosters["sequences"][number]["people"][number]>,
  ) => ({
    enrollment_id: `00000000-0000-4000-8000-00000000050${n}`,
    profile_id: `00000000-0000-4000-8000-00000000060${n}`,
    name,
    partner: "Joe",
    status: "active" as const,
    last_sent: null,
    next_send: null,
    stopped_at: null,
    ...patch,
  });
  const rosters: LeadCampaignRosters = {
    schema_version: "lead-campaign-rosters.v1",
    sequences: [
      {
        sequence_id: sequenceId,
        name: "Example sequence",
        enrolled: 5,
        counts: {
          active: 1,
          replied: 1,
          completed: 0,
          stopped: 1,
          touches: [
            { step_order: 1, count: 1 },
            { step_order: 2, count: 0 },
            { step_order: 3, count: 0 },
          ],
        },
        people: [
          person(1, "Avery Example", {
            last_sent: { step_order: 1, at: "2026-12-14T15:10:00Z" },
            next_send: { step_order: 2, at: "2026-12-21T15:40:00Z" },
          }),
          person(2, "Blair Example", { status: "replied", stopped_at: "2026-12-15T18:00:00Z" }),
          person(3, "Casey Example", { status: "stopped", stopped_at: "2026-12-16T18:00:00Z" }),
        ],
      },
    ],
  };
  const page = (offset: number) =>
    `/campaigns/rosters?sequence_id=${sequenceId}&offset=${offset}&contract=lead-campaign-rosters.v2`;
  const later = new Map([
    [page(3), person(4, "Devon Example", { status: "completed" })],
    [page(4), person(5, "Emery Example", { status: "completed" })],
  ]);
  const view = await hub(t, "mode=live&tab=campaigns", (path) => {
    if (path === "/campaigns/rosters?contract=lead-campaign-rosters.v2") return rosters;
    const next = later.get(path);
    if (next) return { ...rosters, sequences: rosters.sequences.map((sequence) => ({ ...sequence, people: [next] })) };
    if (path === "/outreach/control")
      return {
        control: {
          owner_user_id: ownerId,
          daily_cap: 5,
          paused: false,
          allow_mx_only: true,
          pause_reason: null,
          updated_at: timestamp,
        },
      };
    if (path === "/outreach/queue") return { queue: [], counts: { sent: 0, replied: 0, bounced: 0, auto_stopped: 0 } };
    if (path === "/sequences") return { sequences: [] };
    return new Response(null, { status: 404 });
  });
  const roster = view.document.querySelector("section[aria-label='Example sequence']");
  assert.ok(roster);
  assert.deepEqual(
    Array.from(roster.querySelectorAll(".lead-management-metrics div"), (metric) => metric.textContent),
    ["Active1", "Touch 11", "Touch 20", "Touch 30", "Replied1", "Completed0", "Stopped1"],
  );
  assert.equal(roster.querySelector("summary")?.textContent, "Enrolled people (5)");
  const showMore = async (label: string) => {
    const more = roster.querySelector("details button");
    assert.equal(more?.textContent, label);
    await act(async () => {
      more?.dispatchEvent(new view.window.MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
  };
  assert.deepEqual(
    Array.from(roster.querySelectorAll("li"), (row) => [
      row.querySelector("a")?.getAttribute("href"),
      row.querySelector("small")?.textContent,
    ]),
    [
      [
        "/leads/00000000-0000-4000-8000-000000000601?mode=live",
        "Touch 1 sent · Dec 14 · Touch 2 scheduled · Dec 21 · Joe",
      ],
      ["/leads/00000000-0000-4000-8000-000000000602?mode=live", "Replied · Dec 15 · Joe"],
      ["/leads/00000000-0000-4000-8000-000000000603?mode=live", "Stopped · Dec 16 · Joe"],
    ],
  );
  await showMore("Show 2 more");
  await showMore("Show 1 more");
  assert.deepEqual(
    Array.from(roster.querySelectorAll("li a"), (link) => link.textContent),
    ["Avery Example", "Blair Example", "Casey Example", "Devon Example", "Emery Example"],
  );
  assert.equal(roster.querySelector("details button"), null);
  const headings = Array.from(view.document.querySelectorAll("h3, summary"), (node) => node.textContent);
  assert.ok(headings.indexOf("Who is in each campaign") < headings.indexOf("Enroll a batch by hand"));
  const manual = view.document.querySelector<HTMLDetailsElement>("details.lead-management-manual");
  assert.equal(manual?.open, false);
});

test("Campaigns shows held follow-up reasons in today's queue and campaign rosters", async (t) => {
  const holdReason = "Held: follow-ups wait until they can be sent as a reply in the original conversation";
  const rostersV2: LeadCampaignRostersV2 = {
    schema_version: "lead-campaign-rosters.v2",
    sequences: [
      {
        sequence_id: sequenceId,
        name: "Example sequence",
        enrolled: 2,
        counts: {
          active: 2,
          replied: 0,
          completed: 0,
          stopped: 0,
          touches: [
            { step_order: 1, count: 2 },
            { step_order: 2, count: 0 },
          ],
        },
        people: [
          {
            enrollment_id: "00000000-0000-4000-8000-000000000511",
            profile_id: "00000000-0000-4000-8000-000000000611",
            name: "Avery Held",
            partner: "Joe",
            status: "active",
            last_sent: { step_order: 1, at: "2026-12-15T15:10:00Z" },
            next_send: { step_order: 2, at: "2026-12-22T15:40:00Z", hold_reason: holdReason },
            stopped_at: null,
          },
          {
            enrollment_id: "00000000-0000-4000-8000-000000000512",
            profile_id: "00000000-0000-4000-8000-000000000612",
            name: "Blair Ready",
            partner: "Joe",
            status: "active",
            last_sent: null,
            next_send: { step_order: 1, at: "2026-12-22T16:10:00Z", hold_reason: null },
            stopped_at: null,
          },
        ],
      },
    ],
  };
  const view = await hub(t, "mode=live&tab=campaigns", (path) => {
    if (path === "/campaigns/rosters?contract=lead-campaign-rosters.v2") return rostersV2;
    if (path === "/outreach/control")
      return {
        control: {
          owner_user_id: ownerId,
          daily_cap: 5,
          paused: false,
          allow_mx_only: true,
          pause_reason: null,
          updated_at: timestamp,
        },
      };
    if (path === "/outreach/queue")
      return {
        queue: [
          {
            id: "00000000-0000-4000-8000-000000000711",
            enrollment_id: "00000000-0000-4000-8000-000000000511",
            step_order: 2,
            owner_user_id: ownerId,
            recipient_email: "avery@example.test",
            subject: "Example follow-up",
            scheduled_for: "2026-12-22T15:40:00Z",
            status: "queued",
            hold_reason: holdReason,
          },
          {
            id: "00000000-0000-4000-8000-000000000712",
            enrollment_id: "00000000-0000-4000-8000-000000000512",
            step_order: 1,
            owner_user_id: ownerId,
            recipient_email: "blair@example.test",
            subject: "Example intro",
            scheduled_for: "2026-12-22T16:10:00Z",
            status: "queued",
            hold_reason: null,
          },
        ],
        counts: { sent: 0, replied: 0, bounced: 0, auto_stopped: 0 },
      };
    if (path === "/sequences") return { sequences: [] };
    return new Response(null, { status: 404 });
  });
  const queueSection = Array.from(view.document.querySelectorAll("section")).find(
    (section) => section.querySelector(":scope > h3")?.textContent === "Going out today",
  );
  assert.ok(queueSection);
  const queueItems = Array.from(queueSection.querySelectorAll(".lead-management-list li"), (li) => ({
    subject: li.querySelector("strong")?.textContent,
    hold: li.querySelector(".lead-management-muted")?.textContent ?? null,
  }));
  assert.deepEqual(queueItems, [
    { subject: "Example follow-up", hold: holdReason },
    { subject: "Example intro", hold: null },
  ]);
  const roster = view.document.querySelector("section[aria-label='Example sequence']");
  assert.ok(roster);
  assert.deepEqual(
    Array.from(roster.querySelectorAll("li"), (row) => ({
      name: row.querySelector("a")?.textContent,
      stage: row.querySelector("small")?.textContent,
      hold: row.querySelector(".lead-management-muted")?.textContent ?? null,
    })),
    [
      {
        name: "Avery Held",
        stage: "Touch 1 sent · Dec 15 · Touch 2 held · Dec 22 · Joe",
        hold: holdReason,
      },
      {
        name: "Blair Ready",
        stage: "Touch 1 scheduled · Dec 22 · Joe",
        hold: null,
      },
    ],
  );
});

function styledButton(host: ParentNode, label: string, variant: "primary" | "secondary") {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
  assert.ok(button, `Found button ${label}`);
  assert.ok(button.matches(`.v2-btn.v2-btn--${variant}`), `${label} has ${variant} button styling`);
  return button;
}

test("opportunity profile shows a held practice's evidence and internal actions", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`);
  const host = view.document.createElement("div");
  view.document.body.append(host);
  const worked = { ...profile, party_id: candidateId, do_not_contact: true, name: "Bayou Family Eye Care" };
  const client = createLeadClient(async (path) => {
    if (path.startsWith("/api/engine/lead-management/profile/")) return Response.json(worked);
    assert.equal(path, `/api/engine/opportunities/profile/${candidateId}`);
    return Response.json({
      practice: {
        id: candidateId,
        name: worked.name,
        href: `/leads/${candidateId}`,
        city: "Crestview",
        county: null,
        specialty: "Optometry",
        timing: { band: "possible", window: null, evidence: [] },
        contact: "do_not_contact",
        changes: [],
        review: null,
        suggestion: null,
        research: ["Decision window"],
      },
      warm_paths: [],
      referral_gaps: [],
      brief: { name: worked.name, why_now: "Review enrollment", support: [], unknowns: [], next_step: "Research only" },
    });
  });
  const mounted = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => mounted.unmount());
  const details = host.querySelector<HTMLDetailsElement>(".lead-opportunity");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  assert.match(details.textContent, /Possible timing.*Do not contact.*Brief me.*Refresh research/);
  styledButton(details, "Brief me", "primary");
  styledButton(details, "Refresh research", "secondary");
  styledButton(details, "Remind me later", "secondary");
  assert.match(details.textContent, /Missing: .*Do not contact yet\./);
  assert.doesNotMatch(details.textContent, /Compare outreach|Save draft/);
});

test("a cleared reservoir prospect can open Opportunity for internal research", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`);
  const host = view.document.createElement("div");
  view.document.body.append(host);
  const client = createLeadClient(async (path) => {
    if (path.startsWith("/api/engine/lead-management/profile/")) return Response.json(profile);
    assert.equal(path, `/api/engine/opportunities/profile/${candidateId}`);
    return Response.json(opportunityFixture("research_only", "research"));
  });
  const mounted = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => mounted.unmount());
  const details = host.querySelector<HTMLDetailsElement>(".lead-opportunity");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  assert.match(details.textContent, /Brief me.*Refresh research/);
  assert.match(details.textContent, /Missing: .*Do not contact yet\./);
  assert.doesNotMatch(details.textContent, /Compare outreach/);
});

test("a research contact stays in internal review without a separate outreach restriction", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`);
  const host = view.document.createElement("div");
  view.document.body.append(host);
  const client = createLeadClient(async (path) => {
    if (path.startsWith("/api/engine/lead-management/profile/"))
      return Response.json({ ...profile, party_id: candidateId });
    assert.equal(path, `/api/engine/opportunities/profile/${candidateId}`);
    return Response.json(opportunityFixture(null, "research"));
  });
  const mounted = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => mounted.unmount());
  const details = host.querySelector<HTMLDetailsElement>(".lead-opportunity");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  assert.match(details.textContent, /Brief me.*Refresh research/);
  assert.match(details.textContent, /Missing: .*Do not contact yet\./);
  assert.doesNotMatch(details.textContent, /Compare outreach/);
});

function opportunityFixture(outreach_restriction: string | null, contact: "research" | "reachable") {
  return {
    practice: {
      id: candidateId,
      name: profile.name,
      href: `/leads/${candidateId}`,
      city: profile.city,
      county: profile.county,
      specialty: "Dental",
      timing: { band: "possible", window: null, evidence: [] },
      contact,
      changes: [],
      review: null,
      suggestion: null,
      research: ["Confirm decision timing"],
    },
    outreach_restriction,
    warm_paths: [],
    referral_gaps: [],
    brief: {
      name: profile.name,
      why_now: "Review the lease estimate",
      support: [],
      unknowns: [],
      next_step: "Confirm timing",
    },
  };
}

test("saving a consultation keeps the next offer editable and shows the saved wording separately", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`);
  const host = view.document.createElement("div");
  view.document.body.append(host);
  let saved: { subject: string; body: string } | null = null;
  const client = createLeadClient(async (path, init) => {
    if (path.startsWith("/api/engine/lead-management/profile/"))
      return Response.json({ ...profile, party_id: candidateId });
    if (path.endsWith(`/profile/${candidateId}`)) return Response.json(opportunityFixture(null, "reachable"));
    if (init?.method === "POST") {
      assert.ok(path.endsWith("/comparison"));
      const { subject, body } = JSON.parse(String(init.body));
      saved = { subject, body };
      return Response.json({ revision: 1, requires_human_send: true });
    }
    const name = new URL(path, "https://example.test").searchParams.get("deliverable");
    return Response.json({
      revision: saved ? 1 : null,
      draft: saved,
      sha256: previewFingerprint,
      consultation: { subject: "Consultation invitation", body: "Would you like to talk?" },
      offer: { subject: name, body: `Would ${name} help?` },
      preview: { name, rows: [], calculation: null },
    });
  });
  const mounted = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => mounted.unmount());
  const details = host.querySelector<HTMLDetailsElement>(".lead-opportunity");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  const compare = styledButton(details, "Compare outreach", "secondary");
  await act(async () => compare.click());
  const invitation = details.querySelector<HTMLFormElement>(".lead-opportunity-options form");
  assert.ok(invitation);
  styledButton(invitation, "Save draft", "primary");
  styledButton(details, "File to lead", "secondary");
  assert.ok(invitation.querySelector('input.v2-field[name="subject"]'));
  assert.ok(invitation.querySelector('textarea.v2-field[name="body"]'));
  await act(async () => {
    invitation.dispatchEvent(new view.window.Event("submit", { bubbles: true, cancelable: true }));
  });
  assert.deepEqual(saved, { subject: "Consultation invitation", body: "Would you like to talk?" });
  const select = details.querySelector("select");
  assert.ok(select);
  assert.ok(select.classList.contains("v2-field"));
  await act(async () => {
    select.value = "Lease timeline audit";
    select.dispatchEvent(new view.window.Event("change", { bubbles: true }));
  });
  const subjects = [...details.querySelectorAll<HTMLInputElement>('.lead-opportunity-options input[name="subject"]')];
  assert.deepEqual(
    subjects.map(({ value }) => value),
    ["Consultation invitation", "Lease timeline audit"],
  );
  assert.match(details.textContent, /Saved human-send draft.*Consultation invitation/);
});

test("qualification choices distinguish same-day calls and open the selected conversation", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const descriptions = ["Our lease ends next fall.", "Routine check-in with no real estate plans."];
  const calls = [sequenceId, batchId].map((id, index) => ({
    id,
    kind: "qualification",
    on: "2026-11-20",
    label: "Filed call",
    activity_revision: String(index),
    detail: descriptions[index],
    href: `/leads/${candidateId}?activity=${id}`,
  }));
  const client = createLeadClient(async (path) => {
    if (path.startsWith("/api/engine/lead-management/profile/"))
      return Response.json({ ...profile, party_id: candidateId });
    assert.equal(path, `/api/engine/opportunities/profile/${candidateId}`);
    return Response.json({
      practice: {
        id: candidateId,
        name: profile.name,
        href: `/leads/${candidateId}`,
        city: null,
        county: null,
        specialty: null,
        timing: { band: "unknown", window: null, evidence: [] },
        contact: "reachable",
        changes: [],
        review: null,
        suggestion: null,
        research: [],
      },
      warm_paths: [],
      referral_gaps: [],
      review_sources: calls,
      brief: { name: profile.name, why_now: "Review timing", support: [], unknowns: [], next_step: "Review the call" },
    });
  });
  const mounted = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => mounted.unmount());
  const details = host.querySelector<HTMLDetailsElement>(".lead-opportunity");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  const select = details.querySelector("select:has(option[value=''])");
  assert.ok(select instanceof view.window.HTMLSelectElement);
  assert.ok(select.classList.contains("v2-field"));
  assert.deepEqual(
    [...select.options].slice(1).map(({ text }) => text),
    descriptions.map((description) => `Filed call · 2026-11-20 · ${description}`),
  );
  const checkSource = async (index: number) => {
    const source = calls[index];
    assert.ok(source);
    const { id, href, detail } = source;
    await act(async () => {
      select.value = id;
      select.dispatchEvent(new view.window.Event("change", { bubbles: true }));
    });
    const link = details.querySelector(`form a[href="${href}"]`);
    assert.match(link?.parentElement?.textContent ?? "", new RegExp(detail ?? ""));
    assert.ok(details.querySelector('textarea.v2-field[name="reason"]'));
    styledButton(details, "Qualify conversation", "primary");
  };
  await checkSource(0);
  await checkSource(1);
});

test("outcomes dates and lesson actions use the shared controls", async (t) => {
  const view = browser(t, "/leads?view=campaigns", '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  const { OutcomesView: Outcomes } = await entry<{ OutcomesView: typeof OutcomesView }>("./outcomes-view.tsx");
  const period = { from: "2026-11-01", through: "2026-11-30" };
  const draftHref = `/knowledge?draft=${sequenceId}`;
  const client = createOpportunityClient(async (path, init) => {
    const { pathname, searchParams } = new URL(path, "https://example.test");
    if (pathname === `/api/engine/opportunities/outcomes/${candidateId}/lesson`) {
      if (init?.method === "POST") {
        const { from, through } = JSON.parse(String(init.body));
        assert.deepEqual({ from, through }, period);
        return Response.json({ href: draftHref });
      }
      assert.deepEqual(Object.fromEntries(searchParams), period);
      return Response.json({ revision: { title: "Example lesson", notes: "Review the original deal." } });
    }
    assert.equal(pathname, "/api/engine/opportunities/outcomes");
    const from = searchParams.get("from");
    const through = searchParams.get("through");
    const items =
      from === period.from && through === period.through
        ? [
            {
              id: candidateId,
              kind: "won",
              on: "2026-11-20",
              name: "Example deal",
              href: `/deals?deal=${candidateId}`,
              cents: 0,
              origins: [
                {
                  id: batchId,
                  on: "2026-11-02",
                  href: `/leads/${candidateId}`,
                  label: "Example referral",
                  channel: null,
                  introducer: null,
                  offer: null,
                  timing: null,
                },
              ],
            },
            {
              id: batchId,
              kind: "won",
              on: "2026-11-17",
              name: "Unknown example",
              href: `/deals?deal=${batchId}`,
              cents: 0,
              origins: [],
            },
            {
              id: ownerId,
              kind: "won",
              on: "2026-11-20",
              name: "Example deal with recorded sources",
              href: `/deals?deal=${ownerId}`,
              cents: 0,
              origins: [],
              recorded_sources: [
                { label: "Inbound", detail: null },
                { label: "Referral", detail: "Example introduction" },
              ],
            },
          ]
        : [];
    return Response.json({
      from,
      through,
      counts: { response: 0, qualified: 0, signed: 0, won: items.length, lost: 0, collected: 0 },
      received_cents: 0,
      items,
      trial: {
        deliverable: { delivered: 0, replies: 0 },
        consultation: { delivered: 0, replies: 0 },
        unknown_replies: 0,
      },
    });
  });
  const root = createRoot(host);
  view.cleanups.push(() => root.unmount());
  await act(async () => root.render(createElement(Outcomes, { client })));
  const details = host.querySelector("details");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new view.window.Event("toggle", { bubbles: true }));
  });
  const from = details.querySelector<HTMLInputElement>('input.v2-field[name="from"][type="date"]');
  const through = details.querySelector<HTMLInputElement>('input.v2-field[name="through"][type="date"]');
  assert.ok(from && through);
  from.value = period.from;
  through.value = period.through;
  await act(async () => styledButton(details, "Apply dates", "primary").click());
  const dated = details.querySelector(`ul a[href="/deals?deal=${candidateId}"]`)?.closest("li");
  assert.ok(dated);
  assert.match(dated.textContent ?? "", /Example referral · Timing unknown · Offer unknown · Channel unknown/);
  const recorded = details.querySelector(`ul a[href="/deals?deal=${ownerId}"]`)?.closest("li");
  assert.ok(recorded);
  assert.match(recorded.textContent ?? "", /Recorded source: Inbound, Referral \(Example introduction\)/);
  assert.doesNotMatch(recorded.textContent ?? "", /Draft a lesson/);
  assert.equal(details.querySelectorAll("li").length, 3);
  assert.match(details.textContent, /Unknown example · Won · Nov 17 · Source unknown/);
  assert.doesNotMatch(details.textContent, /Missing data|Arm unknown|2026-11-20/);
  await act(async () => styledButton(dated, "Draft a lesson", "secondary").click());
  await act(async () => styledButton(details, "Save Knowledge draft", "primary").click());
  assert.equal(details.querySelector(`a[href="${draftHref}"]`)?.textContent, "Open Knowledge draft");

  const { items } = await client.outcomes(period.from, period.through, new AbortController().signal);
  assert.deepEqual(
    items.map(({ recorded_sources }) => recorded_sources),
    [
      [],
      [],
      [
        { label: "Inbound", detail: null },
        { label: "Referral", detail: "Example introduction" },
      ],
    ],
  );
});

test("prospect browsing uses GET /candidates, writable search uses POST, read-only search uses GET, and 403 distinguishes read-only", async () => {
  const calls: { path: string; method: string | undefined; body: unknown }[] = [];
  const emptyPage = { candidates: [], next_cursor: null };
  let readOnlyMode = false;
  const client = createLeadClient(
    async (path, init) => {
      assert.ok(path.startsWith("/api/engine/lead-management"));
      const sub = path.slice("/api/engine/lead-management".length);
      calls.push({
        path: sub,
        method: init.method,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (sub.endsWith("/promote")) return Response.json({ error: "read_only_session" }, { status: 403 });
      if (sub.endsWith("/decline")) return Response.json({ error: "forbidden" }, { status: 403 });
      return Response.json(emptyPage);
    },
    { readOnly: () => readOnlyMode },
  );

  const signal = new AbortController().signal;
  await client.candidates({}, signal);
  await client.candidates({ play: "lease_renewal", lease_window: "24m", county: "Escambia" }, signal);
  await client.candidates({ q: "Example Dental", play: "associate" }, signal);

  readOnlyMode = true;
  await client.candidates({ q: "Example Dental", play: "associate" }, signal);

  assert.deepEqual(calls, [
    { path: "/candidates", method: undefined, body: undefined },
    { path: "/candidates?play=lease_renewal&lease_window=24m&county=Escambia", method: undefined, body: undefined },
    {
      path: "/candidates/search",
      method: "POST",
      body: { q: "Example Dental", play: "associate" },
    },
    { path: "/candidates?q=Example+Dental&play=associate", method: undefined, body: undefined },
  ]);

  await assert.rejects(client.claim(candidateId), { message: "Changes are not saved in read-only view." });
  await assert.rejects(client.decline(candidateId, "Not a fit"), { message: "Sign in again to continue." });
});
