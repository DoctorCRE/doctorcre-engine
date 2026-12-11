/// <reference types="node" />
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act } from "react";
import type {
  LeadCampaigns,
  LeadHubCategories,
  LeadProfile,
  LeadSops,
} from "../../../../shared/lead-management-wire.ts";
import { FixtureHtmlRewriter } from "../../../test/fixtures/worker-html.ts";
import worker from "../../worker.js";
import { createLeadClient } from "./client.ts";
import type { mountLeadHub } from "./hub.tsx";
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
  // The test compiles the same entry that app/scripts/ui-bundle.mjs registers.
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

const counts = { total: 2, email_ready: 1, verified_email: 1, walk_in: 0, in_sequence: 0, lease_24m: 0 };
const categories: LeadHubCategories = {
  schema_version: "lead-hub-categories.v1",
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
      corridor: "Example Corridor",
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
    return Response.json(handle(path.slice("/api/engine/lead-management".length), init));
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

test("Leads defaults to Board and keeps the workspace DOM and all five tab links", async (t) => {
  const view = await hub(t, "mode=live", () => assert.fail("Board skips Lead Management reads"));
  assert.ok(view.document.getElementById("leadBoard"));
  assert.ok(view.document.getElementById("leadDetail"));
  assert.ok(view.document.getElementById("leadFilter"));
  const tabs = Array.from(view.document.querySelectorAll("#leadManagementTabs a"));
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ["Categories", "Board", "Campaigns", "SOPs", "Sources"],
  );
  assert.equal(view.document.querySelector("#leadManagementTabs [aria-current]")?.textContent, "Board");
});

test("Categories drills into Associate Doctors and loads Dental prospects in the correct scope", async (t) => {
  const view = await hub(t, "mode=live&tab=categories", (path) => {
    if (path === "/categories") return categories;
    assert.equal(path, "/candidates?play=associate&vertical=dental");
    return {
      candidates: [
        {
          id: candidateId,
          name: "Example Prospect",
          practice_name: "Example Practice",
          county: "Example",
          state: "FL",
          vertical: "dental",
          action_channel: "email",
          email_status: "verified",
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
    /Example Prospect.*Verified.*Claim.*Enroll.*Log Walk-In.*Decline/,
  );
  const profileLink = view.document.querySelector("table a");
  assert.equal(profileLink?.getAttribute("href"), `/leads/${candidateId}?mode=live`);
});

test("profile shows source and verification evidence and logs a visit into the timeline", async (t) => {
  const view = browser(t, `/leads/${candidateId}?mode=live`, '<main id="host"></main>');
  const host = view.document.getElementById("host");
  assert.ok(host);
  let visit: LeadProfile["timeline"][number] | undefined;
  const client = fixtureClient((path, init) => {
    if (path === `/profile/${candidateId}`)
      return visit ? { ...profile, timeline: [visit, ...profile.timeline] } : profile;
    assert.equal(path, "/walk-ins");
    const fields: unknown = JSON.parse(String(init.body));
    assert.ok(fields && typeof fields === "object" && "visited_at" in fields && typeof fields.visited_at === "string");
    assert.deepEqual(fields, {
      candidate_id: candidateId,
      visited_at: fields.visited_at,
      staff_contact_name: null,
      outcome: "spoke_staff",
      notes: null,
      next_visit_on: null,
      promote: false,
    });
    visit = {
      id: sequenceId,
      kind: "walk_in",
      owner_user_id: ownerId,
      visited_at: timestamp,
      happened_at: timestamp,
      staff_contact_name: null,
      outcome: "spoke_staff",
      notes: null,
      next_visit_on: null,
    };
    return { id: sequenceId };
  });
  const root = await act(async () => mountProfile(host, view.window.location, client));
  view.cleanups.push(() => root.unmount());
  assert.match(
    host.textContent,
    /CoStar lease-event estimate.*Verified.*Example medical office expansion.*Example lease inquiry/,
  );
  await view.click("Log Walk-In");
  await view.click("Save visit");
  assert.match(host.textContent, /Walk-in · Spoke with staff/);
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

test("campaign outreach stays a draft until approval and can be paused", async (t) => {
  const control: NonNullable<LeadCampaigns["control"]> = {
    owner_user_id: ownerId,
    daily_cap: 5,
    paused: false,
    allow_mx_only: false,
    pause_reason: null,
    updated_at: timestamp,
  };
  const writes: string[] = [];
  const view = await hub(t, `mode=live&tab=campaigns&candidate=${candidateId}`, (path, init) => {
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
            steps: [],
          },
        ],
      };
    if (path === "/campaigns/enroll") {
      assert.deepEqual(JSON.parse(String(init.body)), {
        sequence_id: sequenceId,
        candidate_ids: [candidateId],
        allow_mx_only: true,
      });
      return {
        batch_id: batchId,
        previews: [
          {
            recipient_email: "prospect@example.test",
            step_order: 1,
            subject: "Example subject",
            body: "Hello, Example.",
          },
        ],
        excluded: [],
      };
    }
    assert.equal(path, "/campaigns/approve-batch");
    assert.deepEqual(JSON.parse(String(init.body)), { batch_id: batchId, allow_mx_only: true });
    return { approved: 1, sends_queued: 1 };
  });
  await view.click("Preview batch");
  assert.match(view.document.body.textContent, /Hello, Example\./);
  assert.deepEqual(writes, ["/outreach/control", "/campaigns/enroll"]);
  await view.click("Approve Batch");
  await view.click("Pause All Outbound");
  assert.deepEqual(writes, ["/outreach/control", "/campaigns/enroll", "/campaigns/approve-batch", "/outreach/control"]);
  assert.match(view.document.body.textContent, /Outbound paused/);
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

test("Sources exposes live health and sends CoStar CSV as text", async (t) => {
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

  const view = await hub(t, "mode=live&tab=sources", (path) => {
    assert.equal(path, "/sources");
    return {
      sources: [
        {
          id: "nppes-weekly",
          name: "NPPES",
          enabled: true,
          last_status: "ok",
          last_ok_at: timestamp,
          items_last_run: 1,
        },
        {
          id: "pecos-quarterly",
          name: "PECOS",
          enabled: false,
          last_status: null,
          last_ok_at: null,
          items_last_run: null,
        },
      ],
      runs: [{ id: ownerId, source_id: "nppes-weekly", finished_at: timestamp, ...receipt }],
      email_checks: { verified: 1 },
    };
  });
  assert.match(view.document.body.textContent, /Weekly NPPES.*PECOSUpcoming.*Email verification.*Recent run receipts/s);
});
