import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import type { DocConversationDetail, DocPresentationEditProposal } from "../../shared/doc.ts";
import type { Candidate, PresentationDraft, Stop } from "../../shared/presentation-wire.ts";
import { presentationDocFocus } from "../src/ui/doc-companion.ts";
import { mountPresentationDocPanel } from "../src/ui/presentation/doc-panel.ts";
import { mountPresentationDraft } from "../src/ui/presentation/draft.ts";
import { renderTourPreview } from "../src/ui/presentation/tour-preview.ts";
import { mountWebsitePreview } from "../src/ui/presentation/website-preview.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";

const dealA = "11111111-1111-4111-8111-111111111111";
const dealB = "22222222-2222-4222-8222-222222222222";
const chatA = "33333333-3333-4333-8333-333333333333";
const turn1 = "44444444-4444-4444-8444-444444444444";
const turn2 = "55555555-5555-4555-8555-555555555555";
const c1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const c2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const c3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const s1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const s3 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const shaA = "a".repeat(64);
const shaB = "b".repeat(64);

function makeCandidate(id: string, street: string, suite: string): Candidate {
  return {
    id,
    source: { kind: "partner", rowKey: id, attestation: `Entered ${street}` },
    identity: { address: { street, city: "Example City", region: "TX" }, suite },
    offering: "lease",
    facts: {},
    media: [],
  };
}

function makeDraft(revision: number, order: string[] = [c1, c2, c3]): PresentationDraft {
  const all: Record<string, Candidate> = {
    [c1]: makeCandidate(c1, "100 North Oak Plaza", "100"),
    [c2]: makeCandidate(c2, "200 Cedar Medical Park", "200"),
    [c3]: makeCandidate(c3, "300 South River Office", "300"),
  };
  const candidates: Record<string, Candidate> = {};
  for (const id of order) {
    const entry = all[id];
    if (entry) candidates[id] = entry;
  }
  const stops: Stop[] = [];
  if (candidates[c1]) {
    stops.push({
      id: s1,
      candidateId: c1,
      destination: {
        state: "reviewed",
        point: [-97.74, 30.35],
        address: "100 North Oak Plaza",
        source: { kind: "partner", rowKey: "s1", attestation: "Verified" },
      },
    });
  }
  if (candidates[c3]) {
    stops.push({
      id: s3,
      candidateId: c3,
      destination: {
        state: "reviewed",
        point: [-97.76, 30.21],
        address: "300 South River Office",
        source: { kind: "partner", rowKey: "s3", attestation: "Verified" },
      },
    });
  }
  return {
    revision,
    presentation: {
      candidates,
      websiteOrder: order,
      tour: { target: { date: "2026-12-20", timeZone: "America/Chicago" }, stops },
      brand: { kind: "practice" },
    },
    properties: [],
  };
}

test("presentation Doc focus binds the companion URL to the deal presentation skill", () => {
  const focus = presentationDocFocus(dealA, "Example Deal");
  assert.equal(focus.key, `presentation:${dealA}`);
  assert.equal(focus.href, `/doc-chats?deal=${dealA}&skill=presentation`);
  assert.ok(focus.suggestions.length >= 4);
});

test("Doc panel renders structured proposal IDs and fields, applies through confirmation, and refreshes stage and preview immediately", async () => {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  let currentDraft = makeDraft(2);
  let confirmed = false;
  const confirmedRequests: unknown[] = [];

  const proposal: DocPresentationEditProposal = {
    kind: "presentation_edit",
    deal_id: dealA,
    sha256: shaA,
    preview_href: `/api/engine/doc/turns/${turn1}/skill-artifact/${shaA}`,
    base_revision: 2,
    summary: "Drop property #3 (300 South River Office) and remove its staged stop",
    changes: [
      {
        op: "dropCandidate",
        candidateId: c3,
        label: "300 South River Office, Suite 300",
        displayNumber: 3,
        removedStopIds: [s3],
      },
    ],
    guidance_refs: [],
  };

  const conversationDetail = (): DocConversationDetail => ({
    conversation: { id: chatA, title: "Edit presentation for Example Deal", created_at: "2026-12-17T10:00:00Z" },
    turns: [
      {
        id: turn1,
        position: 1,
        created_at: "2026-12-17T10:00:00Z",
        question: "Drop property 3",
        idempotency_key: "66666666-6666-4666-8666-666666666666",
        context: { kind: "deal", id: dealA, skill: "presentation" },
        draft_review: null,
        state: "answered",
        answer: {
          kind: "answer",
          text: "Ready to drop property #3 and its staged tour stop.",
          sources: [{ ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` }],
          proposal,
        },
        confirmation: confirmed
          ? { kind: "presentation_edit", deal_id: dealA, sha256: shaA, base_revision: 2, revision: 3 }
          : null,
        waiting_reason: null,
      },
    ],
    child_jobs: [],
  });

  const workspace = createPresentationWorkspace(dealA, async () => Response.json(currentDraft));
  const draftHost = window.document.createElement("div");
  const websiteHost = window.document.createElement("div");
  const docHost = window.document.createElement("div");
  window.document.body.append(draftHost, websiteHost, docHost);

  mountPresentationDraft(draftHost, workspace);
  const disposeWebsite = mountWebsitePreview(websiteHost, workspace, {
    title: "Example Presentation",
    brand: { practiceName: "Example Brokerage", disclosure: "For review." },
    assets: new Map(),
  });
  await workspace.load();
  assert.match(websiteHost.textContent ?? "", /300 South River Office/);

  const panel = mountPresentationDocPanel(docHost, workspace, {
    fetchDoc: async (path, init) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation for Example Deal",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: chatA,
          state: confirmed ? "done" : "waiting_on_you",
          completed_at: null,
        });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        return Response.json(conversationDetail());
      }
      if (path === `/api/engine/doc/turns/${turn1}/confirmation` && init?.method === "POST") {
        confirmedRequests.push(JSON.parse(String(init.body)));
        confirmed = true;
        currentDraft = makeDraft(3, [c1, c2]);
        return Response.json({
          result: {
            kind: "presentation_edit",
            deal_id: dealA,
            sha256: shaA,
            base_revision: 2,
            revision: 3,
          },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  await panel.ready;
  assert.match(docHost.textContent ?? "", new RegExp(c3));
  assert.match(docHost.textContent ?? "", new RegExp(s3));
  assert.match(docHost.textContent ?? "", /300 South River Office/);

  const applyButton = docHost.querySelector<HTMLButtonElement>('button[data-action="apply-presentation-edit"]');
  assert.ok(applyButton);
  applyButton.click();
  await panel.flush();

  assert.equal(confirmedRequests.length, 1);
  assert.equal(workspace.draft?.revision, 3);
  assert.doesNotMatch(websiteHost.textContent ?? "", /300 South River Office/);
  assert.doesNotMatch(draftHost.textContent ?? "", /300 South River Office/);
  assert.match(docHost.textContent ?? "", /Applied to draft revision 3/);

  // Reloading returns to the exact scoped conversation with confirmed receipt
  panel.dispose();
  const reloaded = mountPresentationDocPanel(docHost, workspace, {
    fetchDoc: async (path) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation for Example Deal",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: chatA,
          state: "done",
          completed_at: "2026-12-17T10:05:00Z",
        });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        return Response.json(conversationDetail());
      }
      return new Response("not found", { status: 404 });
    },
  });
  await reloaded.ready;
  assert.equal(docHost.querySelector('button[data-action="apply-presentation-edit"]'), null);
  assert.match(docHost.textContent ?? "", /Applied to draft revision 3/);

  reloaded.dispose();
  disposeWebsite();
  workspace.close();
});

test("Doc panel surfaces clarification, handles stale 409 conflicts without mutating draft, and clears proposals when switching deals", async () => {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  const draftA = makeDraft(2);
  const workspaceA = createPresentationWorkspace(dealA, async () => Response.json(draftA));
  await workspaceA.load();
  const host = window.document.createElement("div");

  const staleProposal: DocPresentationEditProposal = {
    kind: "presentation_edit",
    deal_id: dealA,
    sha256: shaB,
    preview_href: `/api/engine/doc/turns/${turn2}/skill-artifact/${shaB}`,
    base_revision: 2,
    summary: "Reorder tour stops south to north",
    changes: [
      {
        op: "setTourOrder",
        stopIds: [s3, s1],
        labels: ["300 South River Office", "100 North Oak Plaza"],
        infeasibleWarnings: ["Stop 2 appointment 09:00 conflicts with arrival time."],
      },
    ],
    guidance_refs: [],
  };

  const panelA = mountPresentationDocPanel(host, workspaceA, {
    fetchDoc: async (path, init) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: chatA,
          state: "waiting_on_you",
          completed_at: null,
        });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        return Response.json({
          conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
          turns: [
            {
              id: turn1,
              position: 1,
              created_at: "2026-12-17T10:00:00Z",
              question: "Lead with the medical park",
              idempotency_key: "77777777-7777-4777-8777-777777777777",
              context: { kind: "deal", id: dealA, skill: "presentation" },
              draft_review: null,
              state: "answered",
              answer: {
                kind: "clarification",
                text: "Two staged properties match medical park. Which one should move first?",
                sources: [],
                proposal: null,
              },
              confirmation: null,
              waiting_reason: null,
            },
            {
              id: turn2,
              position: 2,
              created_at: "2026-12-17T10:01:00Z",
              question: "Reorder stops south to north",
              idempotency_key: "88888888-8888-4888-8888-888888888888",
              context: { kind: "deal", id: dealA, skill: "presentation" },
              draft_review: null,
              state: "answered",
              answer: {
                kind: "answer",
                text: "Proposed south-to-north stop order with timing warning.",
                sources: [],
                proposal: staleProposal,
              },
              confirmation: null,
              waiting_reason: null,
            },
          ],
          child_jobs: [],
        } satisfies DocConversationDetail);
      }
      if (path === `/api/engine/doc/turns/${turn2}/confirmation` && init?.method === "POST") {
        return Response.json({ error: "version_conflict", latestRevision: 3 }, { status: 409 });
      }
      return new Response("not found", { status: 404 });
    },
  });

  await panelA.ready;
  assert.match(host.textContent ?? "", /Two staged properties match medical park/);
  assert.match(host.textContent ?? "", /Stop 2 appointment 09:00 conflicts with arrival time/);

  const applyButton = host.querySelector<HTMLButtonElement>('button[data-action="apply-presentation-edit"]');
  assert.ok(applyButton);
  applyButton.click();
  await panelA.flush();
  assert.match(host.textContent ?? "", /changed|fresh proposal/i);
  assert.equal(workspaceA.draft?.revision, 2);

  // Switching deals cancels reads and removes the old proposal from the screen
  panelA.dispose();
  assert.equal(host.textContent?.trim(), "");

  const workspaceB = createPresentationWorkspace(dealB, async () => Response.json(makeDraft(0, [])));
  await workspaceB.load();
  const panelB = mountPresentationDocPanel(host, workspaceB, {
    fetchDoc: async (path) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealB}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation",
          record: { ref: { kind: "deal", id: dealB }, label: "Other Deal", href: `/deals?deal=${dealB}` },
          conversation_id: null,
          state: "not_started",
          completed_at: null,
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  await panelB.ready;
  assert.doesNotMatch(host.textContent ?? "", /south-to-north/i);
  assert.doesNotMatch(host.textContent ?? "", new RegExp(s3));

  panelB.dispose();
  workspaceA.close();
  workspaceB.close();
});

test("Doc panel composer sends scoped turns, dismiss leaves draft intact, stale revisions disable apply, and tour preview refreshes on apply", async () => {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  let currentDraft = makeDraft(1);
  const postedTurnSchema = z.object({
    question: z.string(),
    context: z.unknown().optional(),
    conversation_id: z.string().optional(),
  });
  const postedTurns: z.infer<typeof postedTurnSchema>[] = [];
  let confirmCalls = 0;
  let turns: DocConversationDetail["turns"] = [];

  const workspace = createPresentationWorkspace(dealA, async () => Response.json(currentDraft));
  const tourHost = window.document.createElement("div");
  const docHost = window.document.createElement("div");
  window.document.body.append(tourHost, docHost);

  const renderTour = (draft: PresentationDraft) => {
    const stops = (draft.presentation.tour?.stops ?? []).map((stop, index) => {
      const candidate = draft.presentation.candidates[stop.candidateId];
      return {
        stop_id: stop.id,
        candidate_id: stop.candidateId,
        property_id: candidate?.propertyId ?? null,
        position: index + 1,
        label: candidate ? candidate.identity.address.street : stop.candidateId,
        address: candidate ? candidate.identity.address.street : stop.candidateId,
        suite: candidate?.identity.suite ?? null,
        appointment_local: stop.appointmentLocal ?? null,
        destination_state: stop.destination.state,
        destination_point: stop.destination.state === "reviewed" ? stop.destination.point : null,
        scheduled_start_local: null,
        scheduled_end_local: null,
        visit_minutes: 30,
        opens_at: null,
        closes_at: null,
        access_note: null,
        directions_url: null,
        fingerprint: stop.id,
      };
    });
    tourHost.replaceChildren(
      renderTourPreview(window.document, {
        schema_version: 1,
        date: "2026-12-20",
        time_zone: "America/Chicago",
        source_plan: null,
        buffer_minutes: 10,
        can_finalize: true,
        issues: [],
        suggested_order: stops.map((_, index) => index + 1),
        route_binding_key: "key",
        route_status: "reordered",
        route_provider: null,
        route_retrieved_at: null,
        route_map_data_version: null,
        stops,
        legs: [],
        map: {
          mode: "no_pin_fallback",
          route_status: "reordered",
          bounds: null,
          route_geometry: null,
          pins: [],
          basemap: {
            kind: "tigerweb_transportation",
            attribution: "U.S. Census Bureau TIGERweb Transportation",
            export_url: null,
          },
        },
        map_sheet: "",
        client_itinerary: "",
      }),
    );
  };
  workspace.subscribe(renderTour);
  await workspace.load();
  assert.match(tourHost.textContent ?? "", /100 North Oak Plaza.*300 South River Office/);

  const panel = mountPresentationDocPanel(docHost, workspace, {
    fetchDoc: async (path, init) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: null,
          state: "not_started",
          completed_at: null,
        });
      }
      if (path === "/api/engine/doc/turns" && init?.method === "POST") {
        const body = postedTurnSchema.parse(JSON.parse(String(init.body)));
        postedTurns.push(body);
        const turnId = postedTurns.length === 1 ? turn1 : turn2;
        turns = [
          ...turns,
          {
            id: turnId,
            position: postedTurns.length,
            created_at: "2026-12-17T10:00:00Z",
            question: body.question,
            idempotency_key: "99999999-9999-4999-8999-999999999999",
            context: { kind: "deal", id: dealA, skill: "presentation" },
            draft_review: null,
            state: "answered",
            answer: {
              kind: "answer",
              text: "Proposed <img src=x onerror=alert(1)> edit.",
              sources: [],
              proposal:
                postedTurns.length === 1
                  ? {
                      kind: "presentation_edit",
                      deal_id: dealA,
                      sha256: shaA,
                      preview_href: `/api/engine/doc/turns/${turn1}/skill-artifact/${shaA}`,
                      base_revision: 1,
                      summary: "Add TI note and lead with medical park",
                      changes: [
                        {
                          op: "setWebsiteOrder",
                          candidateIds: [c2, c1, c3],
                          labels: ["200 Cedar Medical Park", "100 North Oak Plaza", "300 South River Office"],
                          movedCandidateIds: [c2, c1],
                        },
                        {
                          op: "setSourcedFact",
                          candidateId: c2,
                          label: "200 Cedar Medical Park",
                          fields: ["tenantAllowance"],
                          details: [
                            {
                              field: "tenantAllowance",
                              value: "$40/SF",
                              sources: ["Example Survey · p. 4 · TI Allowance row"],
                            },
                          ],
                        },
                        {
                          op: "setWebsiteNote",
                          candidateId: c1,
                          label: "100 North Oak Plaza",
                          fields: ["websiteNote"],
                          note: "TI allowance unconfirmed <img src=x onerror=alert(1)>",
                        },
                      ],
                      guidance_refs: [{ itemId: "99999999-9999-4999-8999-999999999991", version: 1 }],
                    }
                  : {
                      kind: "presentation_edit",
                      deal_id: dealA,
                      sha256: shaB,
                      preview_href: `/api/engine/doc/turns/${turn2}/skill-artifact/${shaB}`,
                      base_revision: 1,
                      summary: "Reorder tour stops south to north",
                      changes: [
                        {
                          op: "setTourOrder",
                          stopIds: [s3, s1],
                          labels: ["300 South River Office", "100 North Oak Plaza"],
                          infeasibleWarnings: [],
                        },
                      ],
                      guidance_refs: [],
                    },
            },
            confirmation: null,
            waiting_reason: null,
          },
        ];
        return Response.json({ conversation_id: chatA, turn_id: turnId }, { status: 202 });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        return Response.json({
          conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
          turns,
          child_jobs: [],
        } satisfies DocConversationDetail);
      }
      if (path === `/api/engine/doc/turns/${turn2}/confirmation` && init?.method === "POST") {
        confirmCalls += 1;
        const existingTour = currentDraft.presentation.tour;
        assert.ok(existingTour);
        currentDraft = {
          ...currentDraft,
          revision: 2,
          presentation: {
            ...currentDraft.presentation,
            tour: {
              ...existingTour,
              stops: [...existingTour.stops].reverse(),
            },
          },
        };
        return Response.json({
          result: { kind: "presentation_edit", deal_id: dealA, sha256: shaB, base_revision: 1, revision: 2 },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  await panel.ready;
  const textarea = docHost.querySelector<HTMLTextAreaElement>('textarea[name="presentationDocQuestion"]');
  const form = docHost.querySelector("form");
  assert.ok(textarea && form);

  // First turn: binds to presentation skill context
  textarea.value = "Lead with the medical park and note TI allowance";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await panel.flush();

  assert.equal(postedTurns.length, 1);
  assert.deepEqual(postedTurns[0]?.context, {
    kind: "deal",
    id: dealA,
    skill: "presentation",
  });
  assert.equal(docHost.querySelector("img"), null, "Reply text must render as plain text without HTML injection");
  assert.match(docHost.textContent ?? "", /tenantAllowance/);
  assert.match(docHost.textContent ?? "", /\$40\/SF/);
  assert.match(docHost.textContent ?? "", /Example Survey · p\. 4 · TI Allowance row/);
  assert.match(docHost.textContent ?? "", /websiteNote/);
  assert.match(docHost.textContent ?? "", /TI allowance unconfirmed/);
  assert.match(docHost.textContent ?? "", /99999999-9999-4999-8999-999999999991 v1/);

  // Dismiss leaves active draft intact with zero confirmation requests
  const dismissButton = docHost.querySelector<HTMLButtonElement>('button[data-action="dismiss-presentation-edit"]');
  assert.ok(dismissButton);
  dismissButton.click();
  assert.equal(confirmCalls, 0);
  assert.equal(workspace.draft?.revision, 1);

  // Second turn: reuses scoped conversation_id and refreshes tour preview on apply
  textarea.value = "Reorder stops south to north";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await panel.flush();
  assert.equal(postedTurns[1]?.conversation_id, chatA);

  const applyButton = docHost.querySelector<HTMLButtonElement>('button[data-action="apply-presentation-edit"]');
  assert.ok(applyButton);
  applyButton.click();
  await panel.flush();
  assert.equal(confirmCalls, 1);
  assert.equal(workspace.draft?.revision, 2);
  assert.match(tourHost.textContent ?? "", /300 South River Office.*100 North Oak Plaza/);

  panel.dispose();
  workspace.close();
});

test("Doc panel follows queued turns to completion automatically and cancels polls on dispose", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  const workspace = createPresentationWorkspace(dealA, async () => Response.json(makeDraft(1)));
  await workspace.load();
  const docHost = window.document.createElement("div");
  window.document.body.append(docHost);

  let readCount = 0;

  const panel = mountPresentationDocPanel(docHost, workspace, {
    pollIntervalMs: 10,
    fetchDoc: async (path, init) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: null,
          state: "not_started",
          completed_at: null,
        });
      }
      if (path === "/api/engine/doc/turns" && init?.method === "POST") {
        return Response.json({ conversation_id: chatA, turn_id: turn1 }, { status: 202 });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        readCount += 1;
        if (readCount === 1) {
          return Response.json({
            conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
            turns: [
              {
                id: turn1,
                position: 1,
                created_at: "2026-12-17T10:00:00Z",
                question: "Add TI note",
                idempotency_key: "66666666-6666-4666-8666-666666666666",
                context: { kind: "deal", id: dealA, skill: "presentation" },
                draft_review: null,
                state: "queued",
                answer: null,
                confirmation: null,
                waiting_reason: null,
              },
            ],
            child_jobs: [],
          } satisfies DocConversationDetail);
        }
        if (readCount === 2) {
          return Response.json({
            conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
            turns: [
              {
                id: turn1,
                position: 1,
                created_at: "2026-12-17T10:00:00Z",
                question: "Add TI note",
                idempotency_key: "66666666-6666-4666-8666-666666666666",
                context: { kind: "deal", id: dealA, skill: "presentation" },
                draft_review: null,
                state: "working",
                answer: null,
                confirmation: null,
                waiting_reason: null,
              },
            ],
            child_jobs: [],
          } satisfies DocConversationDetail);
        }
        return Response.json({
          conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
          turns: [
            {
              id: turn1,
              position: 1,
              created_at: "2026-12-17T10:00:00Z",
              question: "Add TI note",
              idempotency_key: "66666666-6666-4666-8666-666666666666",
              context: { kind: "deal", id: dealA, skill: "presentation" },
              draft_review: null,
              state: "answered",
              answer: {
                kind: "answer",
                text: "Prepared TI commentary proposal.",
                sources: [],
                proposal: {
                  kind: "presentation_edit",
                  deal_id: dealA,
                  sha256: shaA,
                  preview_href: `/api/engine/doc/turns/${turn1}/skill-artifact/${shaA}`,
                  base_revision: 1,
                  summary: "Highlight covered patient parking",
                  changes: [
                    {
                      op: "setWebsiteNote",
                      candidateId: c1,
                      label: "100 North Oak Plaza",
                      fields: ["websiteNote"],
                      note: "Highlight covered patient parking and strong corner visibility",
                    },
                  ],
                  guidance_refs: [],
                },
              },
              confirmation: null,
              waiting_reason: null,
            },
          ],
          child_jobs: [],
        } satisfies DocConversationDetail);
      }
      return new Response("not found", { status: 404 });
    },
  });

  await panel.ready;
  const textarea = docHost.querySelector<HTMLTextAreaElement>('textarea[name="presentationDocQuestion"]');
  const form = docHost.querySelector("form");
  assert.ok(textarea && form);
  textarea.value = "Add TI note";
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await panel.flush();

  assert.equal(readCount, 1);
  assert.match(docHost.textContent ?? "", /Doc is working/);
  assert.equal(docHost.querySelector('button[data-action="apply-presentation-edit"]'), null);

  t.mock.timers.tick(10);
  await panel.flush();
  assert.equal(readCount, 2);
  assert.match(docHost.textContent ?? "", /Doc is working/);

  t.mock.timers.tick(10);
  await panel.flush();
  assert.equal(readCount, 3);
  assert.match(docHost.textContent ?? "", /Highlight covered patient parking and strong corner visibility/);
  assert.ok(docHost.querySelector('button[data-action="apply-presentation-edit"]'));

  // No additional poll fires after completion
  t.mock.timers.tick(50);
  await panel.flush();
  assert.equal(readCount, 3);

  panel.dispose();

  // Verify disposing while still queued stops further polls
  let disposedReads = 0;
  const queuedPanel = mountPresentationDocPanel(docHost, workspace, {
    pollIntervalMs: 10,
    fetchDoc: async (path) => {
      if (path === `/api/engine/doc/skill-sessions/deal/${dealA}/presentation`) {
        return Response.json({
          skill: "presentation",
          title: "Edit presentation",
          record: { ref: { kind: "deal", id: dealA }, label: "Example Deal", href: `/deals?deal=${dealA}` },
          conversation_id: chatA,
          state: "working",
          completed_at: null,
        });
      }
      if (path === `/api/engine/doc/conversations/${chatA}`) {
        disposedReads += 1;
        return Response.json({
          conversation: { id: chatA, title: "Edit presentation", created_at: "2026-12-17T10:00:00Z" },
          turns: [
            {
              id: turn1,
              position: 1,
              created_at: "2026-12-17T10:00:00Z",
              question: "Still working",
              idempotency_key: "66666666-6666-4666-8666-666666666666",
              context: { kind: "deal", id: dealA, skill: "presentation" },
              draft_review: null,
              state: "queued",
              answer: null,
              confirmation: null,
              waiting_reason: null,
            },
          ],
          child_jobs: [],
        } satisfies DocConversationDetail);
      }
      return new Response("not found", { status: 404 });
    },
  });
  await queuedPanel.ready;
  queuedPanel.dispose();
  const countAtDispose = disposedReads;
  t.mock.timers.tick(50);
  await queuedPanel.flush();
  assert.equal(disposedReads, countAtDispose);
  workspace.close();
});

test("Full Doc chat renders websiteNote text, setSourcedFact values and source citations, and escapes HTML", async () => {
  const docChatPath = fileURLToPath(new URL("../src/ui/doc-chat.tsx", import.meta.url));
  const bundle = await build({
    entryPoints: [docChatPath],
    bundle: true,
    write: false,
    format: "esm",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "doc-presentation-change",
        setup(builder) {
          builder.onLoad({ filter: /\/doc-chat\.tsx$/ }, async ({ path }) => ({
            contents: `${await readFile(path, "utf8")}\nexport { PresentationEditChangeItem } from "./doc-chat-skill-results.tsx";\nexport { presentationEditChange } from "./doc-chat-schemas.ts";\n`,
            loader: "tsx",
          }));
        },
      },
    ],
  });
  const dom = new JSDOM();
  const originalDocument = globalThis.document;
  globalThis.document = dom.window.document;
  const code = bundle.outputFiles[0]?.contents;
  assert.ok(code);
  // esbuild adds the test exports at runtime, so the data URL has no static module type.
  const { presentationEditChange, PresentationEditChangeItem } = (await import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  )) as {
    presentationEditChange: { parse(value: unknown): unknown };
    PresentationEditChangeItem: ComponentType<{ change: unknown }>;
  };
  globalThis.document = originalDocument;

  const factChange = presentationEditChange.parse({
    op: "setSourcedFact",
    candidateId: c2,
    label: "200 Cedar Medical Park",
    fields: ["tenantAllowance"],
    details: [
      {
        field: "tenantAllowance",
        value: "$40/SF",
        sources: ["Example Survey · p. 4 · TI Allowance row <img src=x onerror=alert(1)>"],
      },
    ],
  });
  const noteChange = presentationEditChange.parse({
    op: "setWebsiteNote",
    candidateId: c1,
    label: "100 North Oak Plaza",
    fields: ["websiteNote"],
    note: "Highlight covered patient parking <script>alert(1)</script>",
  });

  const markup = renderToStaticMarkup(
    createElement(
      "ul",
      null,
      createElement("li", null, createElement(PresentationEditChangeItem, { change: factChange })),
      createElement("li", null, createElement(PresentationEditChangeItem, { change: noteChange })),
    ),
  );
  dom.window.document.body.innerHTML = markup;
  const text = dom.window.document.body.textContent ?? "";
  assert.match(text, /\$40\/SF/);
  assert.match(text, /Example Survey · p\. 4 · TI Allowance row/);
  assert.match(text, /Highlight covered patient parking/);
  assert.equal(dom.window.document.querySelector("img"), null);
  assert.equal(dom.window.document.querySelector("script"), null);
});
