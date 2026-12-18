import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { WeeklyPrepared } from "../../shared/weekly-call-wire.ts";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import type { PartnerSlug, WeeklyCallSnapshot } from "../src/ui/weekly-call/client.ts";
import { animationsSettled, chromium, componentDocument } from "./browser-harness.ts";

const CALL_ID = "11111111-1111-4111-8111-111111111101";
const DEAL_JOE = "22222222-2222-4222-8222-222222222201";
const DEAL_DELL = "22222222-2222-4222-8222-222222222202";
const DEAL_QUIET = "22222222-2222-4222-8222-222222222203";
const DEAL_PARKED = "22222222-2222-4222-8222-222222222204";
const INPUT_REC = "33333333-3333-4333-8333-333333333301";
const INPUT_LATE = "33333333-3333-4333-8333-333333333302";
const EXCERPT_AMBIG = "44444444-4444-4444-8444-444444444401";
const EXCERPT_SPLIT = "44444444-4444-4444-8444-444444444402";
const EXCERPT_FILED = "44444444-4444-4444-8444-444444444403";
const EXCERPT_SPLIT_A = "44444444-4444-4444-8444-444444444404";
const EXCERPT_SPLIT_B = "44444444-4444-4444-8444-444444444405";
const NOTE_1 = "55555555-5555-4555-8555-555555555501";
const NOTE_DELL = "55555555-5555-4555-8555-555555555502";
const NOTE_SAVED = "55555555-5555-4555-8555-555555555503";
const UPDATE_JOE = "66666666-6666-4666-8666-666666666601";
const UPDATE_DELL = "66666666-6666-4666-8666-666666666602";
const TURN_JOE = "77777777-7777-4777-8777-777777777701";
const TURN_DELL = "77777777-7777-4777-8777-777777777702";
const CHAT = "77777777-7777-4777-8777-777777777799";
const FACT_JOE = "99999999-9999-4999-8999-999999999901";
const FACT_DELL = "99999999-9999-4999-8999-999999999902";
const DIGEST = "b".repeat(64);
const WEEK_OF = "2026-12-14";

// The Engine's wire read of a fixture state; the client maps it back to its view.
function wire(view: WeeklyCallSnapshot) {
  const statuses = new Map(view.coverage.map((row) => [row.deal_id, row.status]));
  return {
    viewer: view.viewer,
    call: view.call,
    roster: view.roster.map(({ unavailable_reason: _, latest_note: __, ...deal }) => deal),
    inputs: view.inputs.map(({ processing_state, label: _, failure_reason, ...input }) => ({
      ...input,
      progress: processing_state,
      failure: failure_reason,
    })),
    excerpts: view.excerpts.map(
      ({ paragraph: _, speaker: __, evidence: ___, note_activity_id: ____, ...excerpt }) => excerpt,
    ),
    coverage: view.coverage.map(({ deal_id, discussed, owner_preparation }) => ({
      deal_id,
      status: statuses.get(deal_id) === "held" ? "unavailable" : statuses.get(deal_id),
      discussed,
      preparation: owner_preparation && {
        candidate_facts: [],
        copies: owner_preparation.copies.map(
          ({ update_id, audience, role, recipient_name, address, turn_id, conversation_id, state, revision }) => ({
            update_id,
            audience,
            role,
            recipient_name,
            address,
            turn_id,
            conversation_id,
            state,
            revision,
          }),
        ),
      },
    })),
  };
}

// The page needs the workspace, its client and a draft store from one module.
const workspaceEntry = "src/ui/weekly-call/workspace-fixture";
const workspaceBundle = await uiBundle(async (path) => {
  if (path === `${workspaceEntry}.tsx`) throw Error(`Missing generated module input ${path}`);
  if (path === `${workspaceEntry}.ts`)
    return `export { mountWeeklyCallWorkspace } from "./workspace.tsx";
export { createWeeklyCallClient } from "./client.ts";
export { createMemoryDraftStore } from "./selection.ts";`;
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}, workspaceEntry);

const cssPaths = ["css/tokens.css", "css/primitives.css", "css/system.css", "css/pipeline.css", "css/weekly-call.css"];
const cssFiles = new Map(
  await Promise.all(
    cssPaths.map(async (path) => [path, await readFile(new URL(`../${path}`, import.meta.url))] as const),
  ),
);

function buildSnapshot(viewer: PartnerSlug = "joe"): WeeklyCallSnapshot {
  return {
    viewer,
    call: {
      id: CALL_ID,
      week_of: WEEK_OF,
      opened_by: "joe",
      started_at: "2026-12-14T15:00:00Z",
      ended_at: null,
      window_start: null,
      revision: 1,
      prepared_revision: null,
    },
    roster: [
      {
        id: DEAL_JOE,
        name: "Demo Northside Clinic",
        owner: "joe",
        phase: "negotiation",
        scope: "local",
        account_name: null,
        active: true,
        unavailable_reason: null,
        next_step: "Send counter proposal",
        due_on: "2026-12-18",
        latest_note: {
          id: NOTE_1,
          by: "joe",
          at: "2026-12-14T15:05:00Z",
          text: "Waiting on landlord redline.",
        },
        notes: [
          {
            id: NOTE_1,
            by: "joe",
            at: "2026-12-14T15:05:00Z",
            text: "Waiting on landlord redline.",
          },
        ],
        evidence_revision: 1,
      },
      {
        id: DEAL_DELL,
        name: "Demo Oakridge Dental",
        owner: "dell",
        phase: "due_diligence",
        scope: "national_account",
        account_name: "Demo Heartland Group",
        active: true,
        unavailable_reason: null,
        next_step: "Confirm site access with contractor",
        due_on: "2026-12-19",
        latest_note: null,
        notes: [],
        evidence_revision: 1,
      },
      {
        id: DEAL_QUIET,
        name: "Demo Cedar Ridge Medical",
        owner: "joe",
        phase: "site_selection",
        scope: "local",
        account_name: null,
        active: true,
        unavailable_reason: null,
        next_step: "Review market survey",
        due_on: "2026-12-22",
        latest_note: null,
        notes: [],
        evidence_revision: 1,
      },
      {
        id: DEAL_PARKED,
        name: "Demo Riverbend Ortho",
        owner: "dell",
        phase: "closing",
        scope: "local",
        account_name: null,
        active: false,
        unavailable_reason: "Parked",
        next_step: null,
        due_on: null,
        latest_note: null,
        notes: [],
        evidence_revision: 1,
      },
    ],
    inputs: [
      {
        id: INPUT_REC,
        source_kind: "recording",
        status: "sealed",
        processing_state: "ready",
        consented_by: "joe",
        expires_at: "2026-12-21T15:00:00Z",
        label: "Monday call audio",
        failure_reason: null,
      },
    ],
    excerpts: [
      {
        id: EXCERPT_AMBIG,
        input_id: INPUT_REC,
        start_offset: 0,
        end_offset: 66,
        start_ms: 14_000,
        end_ms: 28_000,
        paragraph: 1,
        speaker: "Joe",
        text: "Tenant wants the counter sent by Friday before the holiday break.",
        status: "unassigned",
        proposed_deal_id: null,
        evidence: "Matches two active deals in negotiation and due diligence.",
        deal_id: null,
        decided_by: null,
        note_activity_id: null,
        revision: 1,
      },
      {
        id: EXCERPT_SPLIT,
        input_id: INPUT_REC,
        start_offset: 70,
        end_offset: 170,
        start_ms: 30_000,
        end_ms: 48_000,
        paragraph: 2,
        speaker: null,
        text: "Northside Clinic tour confirmed for Tuesday. Oakridge Dental contractor starts site walk Thursday.",
        status: "unassigned",
        proposed_deal_id: null,
        evidence: "Paragraph mentions two deals.",
        deal_id: null,
        decided_by: null,
        note_activity_id: null,
        revision: 1,
      },
      {
        id: EXCERPT_FILED,
        input_id: INPUT_REC,
        start_offset: 180,
        end_offset: 235,
        start_ms: 52_000,
        end_ms: 63_000,
        paragraph: 3,
        speaker: "Dell",
        text: "General contractor requested lockbox code for Friday.",
        status: "filed",
        proposed_deal_id: DEAL_JOE,
        evidence: "Confirmed earlier.",
        deal_id: DEAL_JOE,
        decided_by: "joe",
        note_activity_id: NOTE_1,
        revision: 2,
      },
    ],
    coverage: [
      {
        deal_id: DEAL_JOE,
        owner: "joe",
        shared_evidence_count: 2,
        shared_sources: [
          { kind: "offer", label: "Counter round 2", at: "2026-12-13T17:00:00Z", status: "current" },
          { kind: "next_step", label: "Send counter proposal", at: "2026-12-14T14:00:00Z", status: "current" },
        ],
        discussed: true,
        gap: null,
        status: "pending",
        owner_preparation: {
          owner: "joe",
          candidate_facts: [
            {
              id: FACT_JOE,
              summary: "Joe private fact: landlord counter received on Demo Northside Clinic",
              audience: "client",
              source_kind: "offer",
              source_id: DEAL_JOE,
              source_revision: "rev-2",
              confirmed: true,
            },
          ],
          copies: [],
        },
      },
      {
        deal_id: DEAL_DELL,
        owner: "dell",
        shared_evidence_count: 1,
        shared_sources: [
          { kind: "tour_plan", label: "Site walk scheduled", at: "2026-12-13T19:00:00Z", status: "current" },
        ],
        discussed: true,
        gap: null,
        status: "pending",
        owner_preparation: {
          owner: "dell",
          candidate_facts: [
            {
              id: FACT_DELL,
              summary: "Dell private fact: contractor access confirmed on Demo Oakridge Dental",
              audience: "vendor",
              source_kind: "tour_plan",
              source_id: DEAL_DELL,
              source_revision: "rev-1",
              confirmed: true,
            },
          ],
          copies: [],
        },
      },
      {
        deal_id: DEAL_QUIET,
        owner: "joe",
        shared_evidence_count: 0,
        shared_sources: [],
        discussed: false,
        gap: "No verified change",
        status: "quiet",
        owner_preparation: {
          owner: "joe",
          candidate_facts: [],
          copies: [],
        },
      },
    ],
  };
}

function makeLongRosterSnapshot(): WeeklyCallSnapshot {
  const base = buildSnapshot("joe");
  const phases = ["research", "site_selection", "negotiation", "legal", "due_diligence", "closing"] as const;
  const extraDeals = Array.from({ length: 30 }, (_, index) => {
    const num = index + 10;
    const hex = String(num).padStart(2, "0");
    return {
      id: `22222222-2222-4222-8222-2222222200${hex}`,
      name: `Demo Corridor Practice ${num}`,
      owner: index % 2 === 0 ? ("joe" as const) : ("dell" as const),
      phase: phases[index % phases.length] ?? "research",
      scope: index % 3 === 0 ? ("national_account" as const) : ("local" as const),
      account_name: index % 3 === 0 ? "Demo Heartland Group" : null,
      active: true,
      unavailable_reason: null,
      next_step: `Confirm milestone ${num}`,
      due_on: "2026-12-20",
      latest_note: null,
      notes: [],
      evidence_revision: 1,
    };
  });
  return {
    ...base,
    roster: [...base.roster, ...extraDeals],
    coverage: [
      ...base.coverage,
      ...extraDeals.map((deal) => ({
        deal_id: deal.id,
        owner: deal.owner,
        shared_evidence_count: 0,
        shared_sources: [],
        discussed: false,
        gap: "No verified change",
        status: "quiet" as const,
        owner_preparation: deal.owner === "joe" ? { owner: "joe" as const, candidate_facts: [], copies: [] } : null,
      })),
    ],
  };
}

async function mountFixture(
  t: TestContext,
  {
    viewport = { width: 1440, height: 900 },
    initialState = buildSnapshot("joe"),
    viewer = "joe",
  }: {
    viewport?: { width: number; height: number };
    initialState?: WeeklyCallSnapshot;
    viewer?: PartnerSlug;
  } = {},
) {
  let state = structuredClone(initialState);
  let activeViewer: PartnerSlug = viewer;
  const requests: { method: string; url: string; body: unknown }[] = [];

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.route("**/css/*.css{,?v=*}", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const body = cssFiles.get(path);
    if (!body) return route.abort();
    await route.fulfill({ body, contentType: "text/css" });
  });

  await page.route("**/js/weekly-workspace.bundle.js{,?v=*}", async (route) => {
    await route.fulfill({ body: workspaceBundle, contentType: "text/javascript" });
  });

  await componentDocument(page, "http://localhost:43211", {
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Weekly call fixture</title>
  ${cssPaths.map((path) => `<link rel="stylesheet" href="/${path}">`).join("")}
</head>
<body class="monday-review-page">
  <main id="host" style="max-width:1120px;margin:0 auto;padding:16px;"></main>
</body>
</html>`,
    dispose: (currentPage) =>
      currentPage.evaluate(() => {
        const harness = Reflect.get(window, "weeklyHarness");
        if (
          typeof harness === "object" &&
          harness !== null &&
          "unmount" in harness &&
          typeof harness.unmount === "function"
        ) {
          harness.unmount();
        }
      }),
  });

  await page.route("**/api/engine/weekly-calls**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const body: unknown = method === "POST" ? req.postDataJSON() : null;
    requests.push({ method, url: url.pathname + url.search, body });

    if (method === "GET") {
      return route.fulfill({ json: wire({ ...state, viewer: activeViewer }) });
    }

    if (url.pathname.endsWith("/notes") && typeof body === "object" && body !== null) {
      const dealId = Reflect.get(body, "deal_id");
      const text = Reflect.get(body, "text");
      const rev = Reflect.get(body, "revision");
      if (typeof dealId !== "string" || typeof text !== "string" || typeof rev !== "number") {
        return route.fulfill({ status: 400, json: { error: "bad_request" } });
      }
      if (rev !== state.roster.find((row) => row.id === dealId)?.evidence_revision) {
        return route.fulfill({ status: 409, json: { error: "version_conflict", rule: "weekly_call_deal_revision" } });
      }
      const note = { id: NOTE_SAVED, by: activeViewer, at: "2026-12-14T15:20:00Z", text };
      // Like the Engine, a note moves only its deal's evidence revision, never the call's.
      state = {
        ...state,
        roster: state.roster.map((row) =>
          row.id === dealId
            ? { ...row, latest_note: note, notes: [...row.notes, note], evidence_revision: row.evidence_revision + 1 }
            : row,
        ),
      };
      return route.fulfill({ json: { ...state, viewer: activeViewer } });
    }

    if (url.pathname.endsWith("/end")) {
      state = {
        ...state,
        call: {
          ...state.call,
          ended_at: "2026-12-14T15:45:00Z",
          window_start: "2026-12-07T15:45:00Z",
          revision: state.call.revision + 1,
        },
      };
      return route.fulfill({ json: { ...state, viewer: activeViewer } });
    }

    if (
      url.pathname.includes("/excerpts/") &&
      url.pathname.endsWith("/decision") &&
      typeof body === "object" &&
      body !== null
    ) {
      const excerptId = url.pathname.split("/").at(-2) ?? "";
      const decision = Reflect.get(body, "decision");
      const cmdDealId = Reflect.get(body, "deal_id");
      const cmdAt = Reflect.get(body, "at");
      if (decision === "confirm" && typeof cmdDealId === "string") {
        state = {
          ...state,
          call: { ...state.call, revision: state.call.revision + 1 },
          excerpts: state.excerpts.map((item) =>
            item.id === excerptId
              ? {
                  ...item,
                  status: "filed",
                  deal_id: cmdDealId,
                  decided_by: activeViewer,
                  note_activity_id: NOTE_SAVED,
                  revision: item.revision + 1,
                }
              : item,
          ),
        };
      } else if (decision === "correct" && typeof cmdDealId === "string") {
        state = {
          ...state,
          call: { ...state.call, revision: state.call.revision + 1 },
          excerpts: state.excerpts.map((item) =>
            item.id === excerptId
              ? { ...item, status: "filed", deal_id: cmdDealId, decided_by: activeViewer, revision: item.revision + 1 }
              : item,
          ),
        };
      } else if (decision === "split" && typeof cmdAt === "number") {
        const target = state.excerpts.find((item) => item.id === excerptId);
        if (target) {
          const splitIndex = Math.max(1, Math.min(target.text.length - 1, cmdAt - target.start_offset));
          const first = {
            ...target,
            id: EXCERPT_SPLIT_A,
            end_offset: target.start_offset + splitIndex,
            text: target.text.slice(0, splitIndex).trim(),
            status: "proposed" as const,
            proposed_deal_id: DEAL_JOE,
            revision: 1,
          };
          const second = {
            ...target,
            id: EXCERPT_SPLIT_B,
            start_offset: target.start_offset + splitIndex,
            text: target.text.slice(splitIndex).trim(),
            status: "proposed" as const,
            proposed_deal_id: DEAL_DELL,
            revision: 1,
          };
          state = {
            ...state,
            call: { ...state.call, revision: state.call.revision + 1 },
            excerpts: state.excerpts.flatMap((item) => (item.id === excerptId ? [first, second] : [item])),
          };
        }
      } else if (decision === "exclude") {
        state = {
          ...state,
          call: { ...state.call, revision: state.call.revision + 1 },
          excerpts: state.excerpts.map((item) =>
            item.id === excerptId
              ? { ...item, status: "excluded", decided_by: activeViewer, revision: item.revision + 1 }
              : item,
          ),
        };
      }
      return route.fulfill({ json: { ...state, viewer: activeViewer } });
    }

    if (url.pathname.endsWith("/prepare")) {
      const nextRev = state.call.revision + 1;
      state = {
        ...state,
        call: { ...state.call, revision: nextRev, prepared_revision: nextRev },
        coverage: state.coverage.map((row) => {
          if (row.deal_id === DEAL_JOE) {
            return {
              ...row,
              status: "ready",
              owner_preparation: {
                owner: "joe",
                candidate_facts: row.owner_preparation?.candidate_facts ?? [],
                copies: [
                  {
                    update_id: UPDATE_JOE,
                    deal_id: DEAL_JOE,
                    owner: "joe",
                    audience: "client",
                    role: "client",
                    recipient_name: "Alex Rivera",
                    address: "demo-client@example.test",
                    turn_id: TURN_JOE,
                    conversation_id: CHAT,
                    work_id: null,
                    draft_version: 1,
                    state: "review",
                    reason: null,
                    basis_digest: DIGEST,
                    revision: 1,
                  },
                ],
              },
            };
          }
          if (row.deal_id === DEAL_DELL) {
            return {
              ...row,
              status: "ready",
              owner_preparation: {
                owner: "dell",
                candidate_facts: row.owner_preparation?.candidate_facts ?? [],
                copies: [
                  {
                    update_id: UPDATE_DELL,
                    deal_id: DEAL_DELL,
                    owner: "dell",
                    audience: "vendor",
                    role: "contractor",
                    recipient_name: "Morgan Chen",
                    address: "demo-contractor@example.test",
                    turn_id: TURN_DELL,
                    conversation_id: CHAT,
                    work_id: null,
                    draft_version: 1,
                    state: "review",
                    reason: null,
                    basis_digest: DIGEST,
                    revision: 1,
                  },
                ],
              },
            };
          }
          return row;
        }),
      };
      // Like the Engine, Prepare answers with opaque copy references; the screen rereads the call.
      const own =
        activeViewer === "joe"
          ? { deal: DEAL_JOE, update: UPDATE_JOE, turn: TURN_JOE }
          : { deal: DEAL_DELL, update: UPDATE_DELL, turn: TURN_DELL };
      const prepared: WeeklyPrepared = {
        call_id: state.call.id,
        revision: nextRev,
        preparation: [
          {
            deal_id: own.deal,
            copies: [
              { update_id: own.update, contact_id: own.update, revision: 1, turn_id: own.turn, state: "current" },
            ],
          },
        ],
      };
      return route.fulfill({ json: prepared });
    }

    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });

  await page.evaluate(
    async ({ weekOf, initialViewer, dealJoe, dealDell }) => {
      const mod: unknown = await import(String("/js/weekly-workspace.bundle.js"));
      if (
        typeof mod !== "object" ||
        mod === null ||
        !("createWeeklyCallClient" in mod) ||
        typeof mod.createWeeklyCallClient !== "function" ||
        !("createMemoryDraftStore" in mod) ||
        typeof mod.createMemoryDraftStore !== "function" ||
        !("mountWeeklyCallWorkspace" in mod) ||
        typeof mod.mountWeeklyCallWorkspace !== "function"
      ) {
        throw new Error("Invalid workspace bundle");
      }
      const host = document.getElementById("host");
      if (!host) throw new Error("Missing host");
      const client: unknown = mod.createWeeklyCallClient((path: string, init?: RequestInit) => fetch(path, init));
      const store: unknown = mod.createMemoryDraftStore();
      const focusSignals: { dealId: string | null; field: string | null }[] = [];
      let lateImports = 0;
      let currentViewer: "joe" | "dell" = initialViewer;
      let currentPeers: { partner: string; dealId: string | null; field: string | null }[] = [
        { partner: initialViewer === "joe" ? "dell" : "joe", dealId: dealDell, field: "note" },
      ];

      const reviewedMarks = new Map([[dealJoe, { by: "dell", at: "2026-12-14T14:00:00Z" }]]);

      const propsWithSlots = {
        weekOf,
        viewer: currentViewer,
        client,
        draftStore: store,
        presenceSlot: {
          peers: currentPeers,
          connected: true,
          onFocusChange(dealId: string | null, field: string | null) {
            focusSignals.push({ dealId, field });
          },
        },
        recordingSlot: {
          state: "recording",
          recordedBy: "joe",
          renderControls: ({
            phase,
            disabled,
            onInputChanged,
          }: {
            phase: string;
            disabled: boolean;
            onInputChanged: () => void;
          }) => {
            Object.assign(window, {
              triggerLateImport: () => {
                lateImports += 1;
                onInputChanged();
              },
              lastRecordingPhase: phase,
              lastRecordingDisabled: disabled,
            });
            return phase === "review" || phase === "prepared"
              ? "Import recording or transcript (open after call)"
              : "Recording screen and audio · Mic & call levels active";
          },
        },
        emailSlot: {
          renderCopy: ({
            copy,
            viewer: slotViewer,
          }: {
            copy: { recipient_name: string; address: string; turn_id: string | null };
            viewer: string;
          }) =>
            `Injected SavedEmail for ${slotViewer}: ${copy.recipient_name} <${copy.address}> (${copy.turn_id ?? "pending"})`,
        },
        mondayBridge: {
          reviewedMarks,
        },
      };

      const mountWorkspace = mod.mountWeeklyCallWorkspace;
      let mounted: unknown = mountWorkspace(host, propsWithSlots);

      const callMounted = (method: "update" | "notifyLive" | "unmount", ...args: unknown[]) => {
        if (typeof mounted !== "object" || mounted === null) return;
        const fn: unknown = Reflect.get(mounted, method);
        if (typeof fn === "function") fn.apply(mounted, args);
      };

      Object.assign(window, {
        weeklyHarness: {
          focusSignals,
          reviewedMarks,
          getLateImports: () => lateImports,
          unmount: () => callMounted("unmount"),
          remount: () => {
            callMounted("unmount");
            mounted = mountWorkspace(host, {
              ...propsWithSlots,
              viewer: currentViewer,
              presenceSlot: { ...propsWithSlots.presenceSlot, peers: currentPeers },
            });
          },
          switchViewer: (nextViewer: "joe" | "dell") => {
            currentViewer = nextViewer;
            currentPeers = [{ partner: nextViewer === "joe" ? "dell" : "joe", dealId: dealJoe, field: "row" }];
            callMounted("update", {
              viewer: currentViewer,
              presenceSlot: { ...propsWithSlots.presenceSlot, peers: currentPeers },
            });
            callMounted("notifyLive", { topic: "weekly_call" });
          },
          notifyLive: (topic: string) => callMounted("notifyLive", { topic }),
          setPeers: (peers: { partner: string; dealId: string | null; field: string | null }[]) => {
            currentPeers = peers;
            callMounted("update", { presenceSlot: { ...propsWithSlots.presenceSlot, peers: currentPeers } });
          },
        },
      });
    },
    { weekOf: WEEK_OF, initialViewer: viewer, dealJoe: DEAL_JOE, dealDell: DEAL_DELL },
  );

  return {
    page,
    requests,
    setState(updater: (current: WeeklyCallSnapshot) => WeeklyCallSnapshot) {
      state = updater(state);
    },
    setViewer(next: PartnerSlug) {
      activeViewer = next;
    },
  };
}

test("walk deals with Monday row IDs, preserve review marks, survive navigation, and resolve live note conflict", async (t) => {
  const f = await mountFixture(t);
  const { page } = f;

  await page.getByRole("heading", { name: "Weekly call" }).waitFor();
  await page.locator(`#deal-${DEAL_JOE}`).waitFor();
  assert.equal(await page.locator(`#deal-${DEAL_JOE} a[href="/deals?deal=${DEAL_JOE}"]`).count(), 1);
  await page.locator(`[data-reviewed-mark="${DEAL_JOE}"]`).getByText("Reviewed by Dell").waitFor();

  // Walk with Next deal and Previous deal: existing Monday reviewed mark stays untouched.
  await page.getByRole("button", { name: "Next deal" }).click();
  assert.equal(await page.locator(`#deal-${DEAL_DELL}`).getAttribute("data-selected"), "true");
  await page.getByRole("button", { name: "Previous deal" }).click();
  assert.equal(await page.locator(`#deal-${DEAL_JOE}`).getAttribute("data-selected"), "true");
  assert.equal(await page.locator(`[data-reviewed-mark="${DEAL_JOE}"]`).textContent(), "Reviewed by Dell");
  assert.equal(
    f.requests.some((req) => req.url.includes("weekly-reviews")),
    false,
  );

  // Type an unsaved note: raw text NEVER crosses presence focus callback.
  const secretDraft = "Unsaved Joe draft about parking allocation";
  const noteInput = page.locator(`[data-note-input="${DEAL_JOE}"]`);
  await noteInput.fill(secretDraft);

  const signals = await page.evaluate(() => {
    const h: unknown = Reflect.get(window, "weeklyHarness");
    if (typeof h === "object" && h !== null && "focusSignals" in h) return h.focusSignals;
    return [];
  });
  assert.equal(JSON.stringify(signals).includes(secretDraft), false);

  // Navigate away and back (unmount + remount with same draft store): unsaved draft restores.
  await page.evaluate(() => {
    const h: unknown = Reflect.get(window, "weeklyHarness");
    if (typeof h === "object" && h !== null && "remount" in h && typeof h.remount === "function") h.remount();
  });
  await page.locator(`[data-note-input="${DEAL_JOE}"]`).waitFor();
  assert.equal(await page.locator(`[data-note-input="${DEAL_JOE}"]`).inputValue(), secretDraft);

  // Dell commits a live shared note on the same deal mid-edit.
  f.setState((current) => ({
    ...current,
    roster: current.roster.map((row) =>
      row.id === DEAL_JOE
        ? {
            ...row,
            evidence_revision: row.evidence_revision + 1,
            notes: [
              ...row.notes,
              {
                id: NOTE_DELL,
                by: "dell",
                at: "2026-12-14T15:12:00Z",
                text: "Dell note: landlord offered 4 spaces per 1,000 SF.",
              },
            ],
          }
        : row,
    ),
  }));
  await page.evaluate(() => {
    const h: unknown = Reflect.get(window, "weeklyHarness");
    if (typeof h === "object" && h !== null && "notifyLive" in h && typeof h.notifyLive === "function") {
      h.notifyLive("weekly_call");
    }
  });

  // Conflict panel preserves both notes side-by-side and blocks blind overwrite.
  const conflict = page.getByRole("region", { name: "Note conflict on Demo Northside Clinic" });
  await conflict.waitFor();
  await conflict.getByText(secretDraft).waitFor();
  await conflict.getByText("Dell note: landlord offered 4 spaces per 1,000 SF.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Save note" }).isDisabled(), true);

  // Recover by combining both notes and saving cleanly on the new revision.
  await conflict.getByRole("button", { name: "Combine both" }).click();
  assert.equal(await conflict.count(), 0);
  await page.getByRole("button", { name: "Save note" }).click();
  await page
    .locator(`[data-latest-note="${DEAL_JOE}"]`)
    .getByText(/Unsaved Joe draft/)
    .waitFor();
});

test("end call, import after ending, resolve ambiguous excerpts, correct wrong deal, and enforce owner isolation", async (t) => {
  const f = await mountFixture(t);
  const { page } = f;

  await page.getByRole("heading", { name: "Weekly call" }).waitFor();

  // End live call -> review phase; recording/import slot remains open after ending.
  await page.getByRole("button", { name: "End call" }).click();
  await page.getByText("Reviewing call", { exact: true }).waitFor();
  await page.getByText("Import recording or transcript (open after call)").waitFor();

  // Simulate late import after ending.
  f.setState((current) => ({
    ...current,
    call: { ...current.call, revision: current.call.revision + 1 },
    inputs: [
      ...current.inputs,
      {
        id: INPUT_LATE,
        source_kind: "text",
        status: "sealed",
        processing_state: "ready",
        consented_by: "dell",
        expires_at: "2026-12-21T16:00:00Z",
        label: "Late pasted transcript",
        failure_reason: null,
      },
    ],
  }));
  await page.evaluate(() => {
    const fn: unknown = Reflect.get(window, "triggerLateImport");
    if (typeof fn === "function") fn();
  });
  await page.getByText("Pasted transcript · Dell").waitFor();

  // Prepare updates is blocked while excerpts remain unresolved.
  await page.getByRole("tab", { name: "Prepare updates" }).click();
  assert.equal(await page.getByRole("button", { name: "Prepare updates" }).isDisabled(), true);
  await page.getByText(/Resolve 2 excerpts/).waitFor();

  // Open Review excerpts tab.
  await page.getByRole("tab", { name: /Review excerpts/ }).click();

  // Removed/parked deal cannot be selected for attribution.
  const firstSelectOptions = await page.locator(`[data-excerpt-id="${EXCERPT_AMBIG}"] select option`).allTextContents();
  assert.equal(
    firstSelectOptions.some((label) => label.includes("Demo Riverbend Ortho")),
    false,
  );

  // Resolve ambiguous excerpt by choosing its deal + Confirm.
  const ambigCard = page.locator(`[data-excerpt-id="${EXCERPT_AMBIG}"]`);
  await ambigCard.getByLabel("Assign to deal").selectOption(DEAL_JOE);
  await ambigCard.getByRole("button", { name: "Confirm" }).click();
  await page.getByText("Excerpt confirmed and filed as a shared deal note.").waitFor();

  // Split multi-deal excerpt, then confirm first half and exclude second half.
  const splitCard = page.locator(`[data-excerpt-id="${EXCERPT_SPLIT}"]`);
  await splitCard.getByRole("button", { name: "Split" }).click();
  await splitCard.getByRole("button", { name: "Apply split" }).click();
  await page.locator(`[data-excerpt-id="${EXCERPT_SPLIT_A}"]`).getByRole("button", { name: "Confirm" }).click();
  await page.locator(`[data-excerpt-id="${EXCERPT_SPLIT_B}"]`).getByRole("button", { name: "Exclude" }).click();

  // Switch to Filed filter and correct a wrong deal on EXCERPT_FILED.
  await page.getByRole("button", { name: /Filed \(/ }).click();
  const filedCard = page.locator(`[data-excerpt-id="${EXCERPT_FILED}"]`);
  await filedCard.getByRole("button", { name: "Move" }).click();
  await filedCard.getByLabel("Correct deal").selectOption(DEAL_DELL);
  await filedCard.getByRole("button", { name: "Save correction" }).click();
  await filedCard.getByText(/Filed on Demo Oakridge Dental/).waitFor();

  // Now Prepare updates is enabled! Joe prepares his own rows.
  await page.getByRole("tab", { name: "Prepare updates" }).click();
  const prepareBtn = page.getByRole("button", { name: "Prepare updates" });
  assert.equal(await prepareBtn.isDisabled(), false);
  await prepareBtn.click();
  await page.getByText("Weekly updates prepared.").waitFor();

  // Joe sees Joe's private draft and opens the injected emailSlot.
  const joeCard = page.locator(`[data-coverage-deal="${DEAL_JOE}"]`);
  await joeCard.getByText("Alex Rivera · demo-client@example.test").waitFor();
  await joeCard.getByRole("button", { name: "Open draft" }).click();
  await joeCard
    .getByText(`Injected SavedEmail for joe: Alex Rivera <demo-client@example.test> (${TURN_JOE})`)
    .waitFor();

  // Quiet undiscussed active deal is still listed with explicit quiet status.
  const quietCard = page.locator(`[data-coverage-deal="${DEAL_QUIET}"]`);
  await quietCard.getByText("Undiscussed").waitFor();
  await quietCard.getByText("No verified change", { exact: true }).first().waitFor();

  // Joe MUST NOT see any private content for Dell's deal.
  const dellCardAsJoe = page.locator(`[data-coverage-deal="${DEAL_DELL}"]`);
  await dellCardAsJoe.getByText("Owned by Dell · Coverage only").waitFor();
  const dellCardTextAsJoe = (await dellCardAsJoe.textContent()) ?? "";
  assert.equal(dellCardTextAsJoe.includes("demo-contractor@example.test"), false);
  assert.equal(dellCardTextAsJoe.includes("Dell private fact"), false);
  assert.equal(dellCardTextAsJoe.includes(TURN_DELL), false);

  // Switch to Dell: Dell sees Dell's contractor draft and ZERO Joe private content.
  f.setViewer("dell");
  await page.evaluate(() => {
    const h: unknown = Reflect.get(window, "weeklyHarness");
    if (typeof h === "object" && h !== null && "switchViewer" in h && typeof h.switchViewer === "function") {
      h.switchViewer("dell");
    }
  });

  const dellCardAsDell = page.locator(`[data-coverage-deal="${DEAL_DELL}"]`);
  await dellCardAsDell.getByText("Morgan Chen · demo-contractor@example.test").waitFor();
  await dellCardAsDell.getByRole("button", { name: "Open draft" }).click();
  await dellCardAsDell
    .getByText(`Injected SavedEmail for dell: Morgan Chen <demo-contractor@example.test> (${TURN_DELL})`)
    .waitFor();

  const joeCardAsDell = page.locator(`[data-coverage-deal="${DEAL_JOE}"]`);
  await joeCardAsDell.getByText("Owned by Joe · Coverage only").waitFor();
  const joeCardTextAsDell = (await joeCardAsDell.textContent()) ?? "";
  assert.equal(joeCardTextAsDell.includes("demo-client@example.test"), false);
  assert.equal(joeCardTextAsDell.includes("Joe private fact"), false);
  assert.equal(joeCardTextAsDell.includes(TURN_JOE), false);
});

test("filtered peer focus reveals row on demand and keyboard-only navigation operates without pointer", async (t) => {
  const f = await mountFixture(t);
  const { page } = f;

  await page.getByRole("heading", { name: "Weekly call" }).waitFor();

  // Filter to Joe only -> Dell's focused deal (Demo Oakridge Dental) is filtered out.
  await page.getByRole("group", { name: "Filter by owner" }).getByRole("button", { name: "Joe" }).click();
  await page.locator('[data-peer-filtered="true"]').waitFor();
  await page.getByText(/Dell on Demo Oakridge Dental.*Filtered out/).waitFor();
  await page.getByRole("button", { name: "Show row" }).click();
  assert.equal(await page.locator(`#deal-${DEAL_DELL}`).getAttribute("data-selected"), "true");

  // Keyboard-only walk: Home, ArrowDown, Enter to open note, type 'j' (must not navigate), Escape back to row, End.
  await page.locator(`#deal-${DEAL_DELL}`).focus();
  await page.keyboard.press("Home");
  assert.equal(await page.locator(`#deal-${DEAL_JOE}`).getAttribute("data-selected"), "true");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator(`#deal-${DEAL_DELL}`).getAttribute("data-selected"), "true");
  await page.keyboard.press("Enter");
  const noteFocused = await page.evaluate(
    (id) => document.activeElement?.getAttribute("data-note-input") === id,
    DEAL_DELL,
  );
  assert.equal(noteFocused, true);
  await page.keyboard.type("j");
  assert.equal(await page.locator(`#deal-${DEAL_DELL}`).getAttribute("data-selected"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate((id) => document.activeElement?.id === id, `deal-${DEAL_DELL}`), true);
  await page.keyboard.press("End");
  assert.equal(await page.locator(`#deal-${DEAL_PARKED}`).getAttribute("data-selected"), "true");
});

test("phone 390px layout has 0px overflow, passes 200% text zoom, and handles a 30+ deal long list", async (t) => {
  const screenshotDir = process.env.WEEKLY_WORKSPACE_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  // Desktop long list screenshot & check.
  const desktop = await mountFixture(t, {
    viewport: { width: 1440, height: 900 },
    initialState: makeLongRosterSnapshot(),
  });
  await desktop.page.getByText("33 active deals").waitFor();
  assert.equal(await desktop.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  if (screenshotDir) {
    await animationsSettled(desktop.page);
    await desktop.page.screenshot({ path: join(screenshotDir, "weekly-workspace-desktop-deals.png") });
    await desktop.page.getByRole("tab", { name: /Review excerpts/ }).click();
    await desktop.page.getByRole("heading", { name: "Review excerpts" }).waitFor();
    await animationsSettled(desktop.page);
    await desktop.page.screenshot({ path: join(screenshotDir, "weekly-workspace-desktop-excerpts.png") });
    await desktop.page.getByRole("tab", { name: "Prepare updates" }).click();
    await desktop.page.getByRole("heading", { name: "Prepare updates" }).waitFor();
    await animationsSettled(desktop.page);
    await desktop.page.screenshot({ path: join(screenshotDir, "weekly-workspace-desktop-updates.png") });
  }

  // Phone 390px layout check + 0px overflow across all three tabs + 44px touch targets + 200% text zoom.
  const phone = await mountFixture(t, {
    viewport: { width: 390, height: 844 },
    initialState: makeLongRosterSnapshot(),
  });
  await phone.page.getByText("33 active deals").waitFor();

  for (const tabName of [/Deals/, /Review excerpts/, /Prepare updates/]) {
    await phone.page.getByRole("tab", { name: tabName }).click();
    const overflow = await phone.page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.equal(
      overflow.scrollWidth <= overflow.innerWidth,
      true,
      `Phone overflow on tab ${String(tabName)}: ${overflow.scrollWidth} > ${overflow.innerWidth}`,
    );
  }

  // Verify touch target heights on phone (>= 44px).
  await phone.page.getByRole("tab", { name: /Deals/ }).click();
  const minButtonHeight = await phone.page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".wc-workspace button")];
    return Math.min(...buttons.map((button) => button.getBoundingClientRect().height));
  });
  assert.ok(minButtonHeight >= 44, `Expected >=44px touch target on phone, got ${minButtonHeight}px`);

  if (screenshotDir) {
    await animationsSettled(phone.page);
    await phone.page.screenshot({ path: join(screenshotDir, "weekly-workspace-phone-deals.png") });
    await phone.page.getByRole("tab", { name: "Prepare updates" }).click();
    await phone.page.getByRole("heading", { name: "Prepare updates" }).waitFor();
    await animationsSettled(phone.page);
    await phone.page.screenshot({ path: join(screenshotDir, "weekly-workspace-phone-updates.png") });
  }

  // 200% text zoom check at desktop width.
  await desktop.page.getByRole("tab", { name: /Deals/ }).click();
  await desktop.page.addStyleTag({ content: "html { font-size: 200%; }" });
  const zoomOverflow = await desktop.page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.equal(
    zoomOverflow.scrollWidth <= zoomOverflow.innerWidth,
    true,
    `200% zoom overflow: ${zoomOverflow.scrollWidth} > ${zoomOverflow.innerWidth}`,
  );
});
