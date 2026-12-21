import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { after, before } from "node:test";
import type { Page } from "playwright";
import type { DraftText } from "../../shared/doc.ts";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { returnToTab } from "./browser-harness.ts";
import { scenario } from "./browser-scenario.ts";

type FilingChoice = { kind: string; label: string };
type Suggestion = { id: string; routing_revision?: string; [field: string]: unknown };
type FilingMember = {
  proposal_id: string;
  subject?: string;
  routing_revision?: string;
  filing_choices?: FilingChoice[];
  [field: string]: unknown;
};
type Proposal = { filing_choices?: FilingChoice[]; routing_revision?: string; [field: string]: unknown };
export type Card = {
  item_id: string;
  title: string;
  source_version: string;
  base_version: string;
  snoozed_until: string | null;
  open_url: string | null;
  section?: string;
  action_id?: string | null;
  card_id?: string;
  reply_draft_id?: string;
  suggestions?: Suggestion[];
  filing_members?: FilingMember[];
  [field: string]: unknown;
};
type Draft = DraftText & { draft_id: string; version: number; status?: string };
type DashboardState = {
  items: Card[];
  dashboardReads: number;
  draft: Draft;
  thread: unknown;
  draftThread?: unknown;
  proposalEvidence?: string | undefined;
  draftWrites: (DraftText & { idempotency_key: string; version: number })[];
  cardDrops: Record<string, unknown>[];
  filingChecks: unknown[];
  unavailable: boolean;
  filingDeals?: { id: string; name: string; [field: string]: unknown }[];
  readFilingOptions?: (params: URLSearchParams) => unknown;
  proposals?: Record<string, Proposal>;
  filingChoices?: FilingChoice[];
  waitForFilingCheck?: Promise<unknown>;
  failFirstFilingCheck?: boolean;
  filingReasonHint?: string;
  linkedDisposition?: Record<string, unknown>;
  proposalInstruction?: string;
  filingWrites?: Record<string, unknown>[];
  filingReasonRequired?: boolean;
  filingConflict?: boolean;
  otherDraft?: Draft;
  draftSource?: unknown;
};

// Below three columns an opened item covers the list and its close button reads Back.
const closeReview = /^(Close review|Back)$/;
const snoozedToast = (title: string) => new RegExp(`Snoozed until \\w{3}, \\w{3} \\d+: ${title}\\.`);

async function refreshOnReturn(page: Page) {
  // The schedule can render before the inbox read that blocks return refreshes finishes.
  await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
  await page.clock.fastForward(1000);
  await returnToTab(page);
}
const NOW = new Date("2026-11-03T10:00:00-06:00");
let outDir: string;
function useHomeSectionsArtifact() {
  before(async () => {
    outDir = temporaryDirectory("home-sections-");
    await buildArtifact({ root: process.cwd(), outDir });
  });
  after(async () => {
    await rm(outDir, { recursive: true, force: true });
  });
}

const now = NOW;
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
type StepCard = Card & {
  source_type: string;
  source_id: string;
  source_state: string;
  activity_at: string;
  completed_at: string | null;
  due_on: string | null;
  hold_until: string | null;
  disposition: string;
  section: string;
  unseen: boolean;
  context_label: string;
  deal_id: string | null;
  kind_label: string;
  action_id: string | null;
  action_version: number | null;
  merged_source_ids: string[];
  waiting_version: number;
  waiting_on: unknown;
};
function step(number: number, title: string): StepCard;
function step<Fields extends Partial<StepCard>>(number: number, title: string, fields: Fields): StepCard & Fields;
function step(number: number, title: string, fields: Partial<StepCard> = {}): StepCard {
  const dealId = number === 1 ? id(99) : id(9000 + number);
  return {
    item_id: `next_action:${id(number)}`,
    source_type: "next_action",
    source_id: id(number),
    source_version: "1",
    base_version: "1:0:inbox",
    source_state: "needs_attention",
    title,
    activity_at: now.toISOString(),
    completed_at: null,
    due_on: null,
    hold_until: null,
    snoozed_until: null,
    disposition: "inbox",
    section: "inbox",
    unseen: false,
    context_label: "Example Dental",
    open_url: `/deals?deal=${dealId}&focus=next-step&step=${id(number)}`,
    deal_id: dealId,
    kind_label: "Task",
    action_id: id(number),
    action_version: 1,
    merged_source_ids: [id(number)],
    waiting_version: 0,
    waiting_on: null,
    ...fields,
  };
}
const dashboardAnswer = (reminders: Card[], waiting: Card[]) => {
  const group = (items: Card[]) => ({ count: items.length, items });
  return {
    ok: true,
    schema_version: "home-inbox.v6",
    home_mark_drop: true,
    home_proposal_drop: true,
    reminders: group(reminders.filter((item) => item.action_id)),
    inbox: group(reminders.filter((item) => !item.action_id)),
    waiting: group(waiting),
  };
};
const waitingSections: (string | undefined)[] = ["working", "held", "snoozed"];
const dashboardOf = (items: Card[]) => {
  const cards = items
    .filter((item) => item.section !== "done")
    .map((item) => ({
      card_id: item.item_id,
      why: "The practice requested an update.",
      primary_action: item.section === "inbox" ? "Mark done" : null,
      source_activity: null,
      undo_completion: false,
      returns_at: item.snoozed_until,
      waiting_reason: item.section === "snoozed" ? "Snoozed" : null,
      days_late: null,
      late_label: null,
      ...item,
    }));
  return dashboardAnswer(
    cards.filter((item) => item.section === "inbox"),
    cards.filter((item) => waitingSections.includes(item.section)),
  );
};
const snapshot = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v5",
  truncated: false,
  limit: 1000,
  working_collapsed: true,
  engine_marks: true,
  items,
});
async function dashboard(t: TestContext, width: number, theme: "light" | "dark", timezone?: string) {
  const { page, open } = await scenario(t, {
    root: join(outDir, "site"),
    now,
    timezone,
    page: { viewport: { width, height: 760 } },
  });
  page.setDefaultTimeout(4000);
  await page.addInitScript(
    (theme) =>
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
      ),
    theme,
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(
    (url) => url.pathname === "/api/engine/doc/handled",
    (route) =>
      route.fulfill({
        json: { day: new URL(route.request().url()).searchParams.get("day") ?? "2026-11-03", count: 0, items: [] },
      }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
      });
    },
  );

  const state: DashboardState = {
    items: [
      step(1, "Send the signed lease", { due_on: "2026-10-31", days_late: 3 }),
      step(2, "Call the practice manager", { due_on: "2026-11-03" }),
      step(3, "Ask the surveyor for pricing"),
      step(4, "Send the sample floor plan"),
      step(5, "Call the new prospect", { deal_id: null, open_url: `/leads?lead=${id(55)}`, due_on: "2026-10-31" }),
      step(6, "Follow up next week", { due_on: "2026-11-09" }),
      step(7, "Check the lease comments", {
        section: "snoozed",
        disposition: "snoozed",
        snoozed_until: "2026-11-04T16:00:00Z",
      }),
      step(8, "Send the earlier note", { section: "done", source_state: "done", completed_at: now.toISOString() }),
      step(9, "Call the snoozed prospect", {
        deal_id: null,
        open_url: `/deals?prospect=${id(55)}&focus=follow-up`,
        section: "snoozed",
        disposition: "snoozed",
      }),
    ],
    dashboardReads: 0,
    draft: { draft_id: id(20), version: 1, status: "pending", subject: "Sample reply", body: "First draft." },
    thread: mailThread,
    draftThread: undefined,
    proposalEvidence: undefined,
    draftWrites: [],
    cardDrops: [],
    filingChecks: [],
    unavailable: false,
  };
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) => {
    state.dashboardReads++;
    if (state.unavailable)
      return route.fulfill({ status: 400, json: { error: "unregistered_operation_fields", fields: ["other"] } });
    return route.fulfill({ json: dashboardOf(state.items) });
  });
  await page.route("**/api/engine/home/cards/drop", (route) => {
    const body = route.request().postDataJSON();
    state.cardDrops.push(body);
    state.items = state.items.filter((item) => item.item_id !== body.item_id && item.card_id !== body.card_id);
    return route.fulfill({
      json: {
        ok: true,
        card_id: body.card_id,
        item_id: body.item_id,
        dropped: { draft_id: body.draft?.id ?? null, proposal_ids: body.proposals.map(({ id }: { id: string }) => id) },
      },
    });
  });
  await page.route("**/api/engine/deals/filing-options", (route) =>
    route.fulfill({ json: { deals: state.filingDeals ?? [{ id: id(61), name: "Sample clinic" }] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/engine/home/filing-options",
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const proposalId = params.get("proposal_id");
      const activityId = params.get("activity_id");
      if (state.readFilingOptions) {
        const result = await state.readFilingOptions(params);
        if (!result) return route.fulfill({ status: 503 });
        return route.fulfill({ json: result });
      }
      const proposal = state.proposals?.[String(proposalId)];
      const member = state.items
        .flatMap((item) => item.filing_members ?? [])
        .find((row) => row.proposal_id === proposalId);
      const ref = state.items.flatMap((item) => item.suggestions ?? []).find((row) => row.id === proposalId);
      const choices = proposal?.filing_choices ?? member?.filing_choices ?? state.filingChoices ?? [dealChoice];
      const allowed = [
        ...(choices.some(({ kind }) => kind === "deal") ? ["deal", "client", "lead"] : []),
        ...(choices.some(({ kind }) => kind === "vendor") ? ["vendor"] : []),
      ];
      const directory = allowed.includes("deal")
        ? (state.filingDeals ?? [{ id: id(61), name: "Sample clinic" }]).map((row) => ({
            client: null,
            stage: "pending",
            parked: false,
            fileable: true,
            ...row,
          }))
        : [];
      return route.fulfill({
        json: {
          proposal_id: proposalId,
          activity_id: activityId,
          routing_revision: member?.routing_revision ?? proposal?.routing_revision ?? ref?.routing_revision ?? "1",
          allowed,
          filed_deals: [],
          suggested: [],
          directory: params.has("q") || params.has("kind") ? [] : directory,
          matches: allowed.includes("vendor")
            ? [{ id: id(62), kind: "vendor", name: "Sample surveyors", context: "Austin" }]
            : [],
          next: null,
        },
      });
    },
  );
  await page.route(
    (url) => /^\/api\/engine\/proposals\/[^/]+$/.test(url.pathname) && url.searchParams.has("deal_id"),
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      state.filingChecks.push({ id: pathname.split("/").at(-1), deal_id: searchParams.get("deal_id") });
      await state.waitForFilingCheck;
      if (state.failFirstFilingCheck && state.filingChecks.length === 1) return route.fulfill({ status: 503 });
      return route.fulfill({
        json: { reason_required: Boolean(state.filingReasonHint), hint: state.filingReasonHint ?? null },
      });
    },
  );
  await page.route("**/mcp", async (route) => {
    const request = route.request().postDataJSON();
    const { name, arguments: args } = request.params;
    let result: unknown = { ok: true, items: [], deals: [] };
    if (name === "read-home-inbox-v5") result = snapshot(state.items.map(({ card_id, ...item }) => item));
    if (name === "read-engine-home-card") result = { item_id: args.item_id, ...state.linkedDisposition };
    if (name === "read-engine-home-proposal" && args.deal_id) {
      state.filingChecks.push(args);
      await state.waitForFilingCheck;
      result = {
        reason_required:
          Boolean(state.filingReasonHint) || (state.failFirstFilingCheck === true && state.filingChecks.length === 1),
        hint: state.filingReasonHint ?? null,
      };
    } else if (name === "read-engine-home-proposal")
      result = {
        proposal_id: args.id,
        kind: args.id === id(41) ? (state.filingChoices ? "possible_new_deal" : "file_to_deal") : "next_step",
        target_name: state.filingChoices && args.id === id(41) ? null : "Example Dental",
        evidence:
          state.proposalEvidence ??
          (args.id === id(41) ? "The email names the suite." : "The manager needs the floor plan."),
        reason: args.id === id(41) ? "The email names the suite." : "The manager needs the floor plan.",
        what: args.id === id(42) ? (state.proposalInstruction ?? "Send the floor plan") : null,
        source_activity: mailSource,
        thread: state.thread,
        ...(args.id === id(41) && state.filingChoices && { filing_choices: state.filingChoices }),
        ...state.proposals?.[args.id],
      };
    if (name === "decide-engine-home-proposal" && state.filingWrites) {
      state.filingWrites.push(args);
      if (state.filingReasonRequired && !args.reason)
        return route.fulfill({
          status: 422,
          json: { error: "database_refused_the_statement", rule: "proposal_filing_reason" },
        });
      state.items = state.items.flatMap((item) => {
        const present =
          item.suggestions?.some(({ id }) => id === args.id) ||
          item.filing_members?.some(({ proposal_id }) => proposal_id === args.id);
        if (!present) return [item];
        const suggestions = (item.suggestions ?? []).filter(({ id }) => id !== args.id);
        const filing_members = item.filing_members?.filter(({ proposal_id }) => proposal_id !== args.id);
        const anchor = filing_members?.[0]?.proposal_id ?? suggestions[0]?.id;
        if (!anchor && !item.reply_draft_id) return [];
        return [
          {
            ...item,
            suggestions,
            ...(filing_members && { filing_members, base_version: `${item.base_version}:saved` }),
            ...(anchor &&
              !item.reply_draft_id && {
                source_id: anchor,
                item_id: `suggestion:${anchor}`,
                title: filing_members?.[0]?.subject ?? item.title,
              }),
          },
        ];
      });
      if (state.filingConflict) return route.fulfill({ status: 409, json: { error: "already_decided" } });
      result = { proposal_id: args.id, status: args.decision === "accept" ? "accepted" : "dismissed" };
    }
    if (name === "read-engine-home-draft")
      result = {
        managed_sender: { state: "ready", sender: "reply@example.test" },
        ...(args.id === state.otherDraft?.draft_id ? state.otherDraft : state.draft),
        to: "sender@example.test",
        cc: "partner@example.test",
        attachments: [],
        source_activity: state.draftSource ?? mailSource,
        thread: state.draftThread ?? state.thread,
      };
    if (name === "edit-engine-home-draft") {
      state.draftWrites.push(args);
      assert.equal(args.id, state.draft.draft_id);
      if (args.version !== state.draft.version) result = { error: "version_conflict", http_status: 409 };
      else {
        state.draft = { ...state.draft, version: args.version + 1, body: args.body, subject: args.subject };
        state.items = state.items.map((item) =>
          item.reply_draft_id === args.id ? { ...item, source_version: String(state.draft.version) } : item,
        );
        result = state.draft;
      }
    }
    if (name === "dismiss-engine-home-draft") {
      assert.equal(args.id, state.draft.draft_id);
      state.items = state.items.filter((item) => item.reply_draft_id !== args.id);
      state.draft = { ...state.draft, version: args.version + 1, status: "dismissed" };
      result = state.draft;
    }
    if (name === "save-engine-home-mark") {
      assert.equal(args.action, "snooze");
      state.items = state.items.map((item) =>
        item.item_id === args.item_id
          ? {
              ...item,
              base_version: "1:1:snoozed",
              section: "snoozed",
              disposition: "snoozed",
              snoozed_until: args.until,
            }
          : item,
      );
      result = {
        ok: true,
        item_id: args.item_id,
        base_version: "1:1:snoozed",
        previous: { disposition: null, snoozed_until: null },
      };
    }
    if (name === "end-engine-home-step") {
      state.items = state.items.map((item) =>
        item.action_id === args.id
          ? { ...item, section: "done", source_state: "done", completed_at: now.toISOString(), action_version: 2 }
          : item,
      );
      result = { next_step_id: args.id, status: "done", change_id: 2 };
    }
    if (name === "reopen-engine-home-step") {
      state.items = state.items.map((item) =>
        item.action_id === args.id
          ? { ...item, section: "inbox", source_state: "needs_attention", completed_at: null, action_version: 2 }
          : item,
      );
      result = { next_step_id: args.id, status: "open", change_id: 3 };
    }
    return route.fulfill({
      json: { jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  return { page, open, state };
}

const mailSource = {
  kind: "email",
  id: id(40),
  sender: "sender@example.test",
  subject: "Sample email",
  body: "Quoted text outside the returned thread.",
  happened_at: "2026-11-03T02:00:00Z",
};
const mailThread = [
  {
    activity_id: id(40),
    sender_name: "Maya Example",
    happened_at: mailSource.happened_at,
    body: "Can you send the plan?",
  },
  {
    activity_id: id(41),
    sender_name: "Pat Example",
    happened_at: "2026-11-03T16:00:00Z",
    body: "The east suite also works.",
  },
];
const mailSuggestions = [
  { id: id(41), kind: "file_to_deal", activity_kind: "email", activity_id: id(40), routing_revision: "0" },
  { id: id(42), kind: "next_step", activity_kind: "email", activity_id: id(40), routing_revision: "0" },
];
const mailCard = {
  ...step(40, "Review the floor plan request"),
  item_id: `suggestion:${id(40)}`,
  source_type: "email_proposal",
  kind_label: "Suggestion",
  suggestions: mailSuggestions,
  card_id: "conversation:2",
  action_id: null,
  action_version: null,
  open_url: null,
  deal_id: null,
  primary_action: null,
};

const dealChoice = { kind: "deal", label: "Choose deal" };
const vendorChoice = { kind: "vendor", label: "Choose vendor" };
const draftCard = () => ({
  ...step(20, "Reply to the practice manager"),
  item_id: `reply_draft:${id(20)}`,
  source_type: "email_proposal",
  reply_draft_id: id(20),
  reply_draft_status: "pending",
  kind_label: "Reply draft",
  action_id: null,
  action_version: null,
  due_on: null,
  open_url: null,
  deal_id: null,
  card_id: "conversation:1",
  primary_action: null,
  source_activity: { ...mailSource, id: id(40) },
});

export {
  closeReview,
  dashboard,
  dashboardOf,
  dealChoice,
  draftCard,
  id,
  mailCard,
  mailSource,
  mailSuggestions,
  mailThread,
  NOW,
  now,
  outDir,
  refreshOnReturn,
  snapshot,
  snoozedToast,
  step,
  useHomeSectionsArtifact,
  vendorChoice,
};
