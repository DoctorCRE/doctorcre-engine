/**
 * Fixture client: full WO-1 contract against in-memory state seeded from
 * data/board-seed.json. Zero network. Live and fixture share one interface.
 */

import type { PartnerSplit, SplitSaveBody } from "../commission-split-model.ts";
import type { createDealDocumentsFixture } from "../fixtures/deal-documents.ts";
import type { practiceOriginationFixture } from "../fixtures/practice-origination.ts";
import { centralMinutes, localToday } from "./calendar-model.ts";
import { compareInstants } from "./change-receipts.ts";
import { PHASES } from "./client.ts";
import { isClosedDeal } from "./deal-review-model.ts";
import { observeDocClient } from "./doc-context.ts";
import type { createEmailProposalsFixture } from "./email-proposals-fixture.ts";
import {
  type CallOutcomeEntry,
  createFixtureCallNational,
  type FixtureAccount,
  type FixtureAddDealArgs,
  type FixtureEvent,
  type FixtureLocation,
  type ReviewSession,
} from "./fixture-call-national.ts";
import { createFixtureDocRoom } from "./fixture-doc-room.ts";
import { fixtureKnowledge } from "./fixture-knowledge.ts";
import {
  createFixtureSearchNotifications,
  type FixtureNotification,
  type FixtureNotificationPreferenceSeed,
} from "./fixture-search-notifications.ts";
import { createInvoiceFixture, type InvoiceEntry } from "./invoice-tracker-fixture.ts";
import { type DealStepVersion, dealStepVersion, partnerDealStep } from "./local-deals-model.ts";
import { relationshipNetworkFixture } from "./relationship-network-fixture.ts";
import { uuidv4 } from "./uuid.ts";

export type { FixtureEvent } from "./fixture-call-national.ts";

type FixtureError = Error & { status?: number; payload?: Record<string, unknown> };
type EmailProposalsFixture = ReturnType<typeof createEmailProposalsFixture>;
type DealDocumentsFixture = ReturnType<typeof createDealDocumentsFixture>;

function empty<T = unknown>(): T[] {
  return [];
}
function nullable<T>(value: T | null = null): T | null {
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const IDEM_TTL_MS = 60 * 60 * 1000;
/** The cells patch-deal-field bases on; mirrors the record layer's DEAL_ROOM_FIELDS. */
const BASED_FIELDS: readonly string[] = ["phase", "owner", "next_date", "operating_state"];

export type FixtureEmailAction = {
  id: string;
  description: string;
  due_on: string | null;
  owner: string;
  status: string;
  hold_until: string | null;
  completed_at?: string;
  outcome?: string;
};

export type FixtureDealItemBullet = {
  date: string;
  kind: string;
  text: string;
};

export type FixtureDealItem = {
  id: string;
  title: string;
  due_on: string | null;
  status: string;
  bullets: FixtureDealItemBullet[];
  source_ref: string;
};

export type FixtureDeal = {
  id: string;
  name: string;
  phase: string;
  owner: string | null;
  next_step: string | null;
  next_date: string | null;
  version: number;
  operating_state?: string;
  parking_reason?: string | null;
  parking_note?: string | null;
  parked_at?: string | null;
  parked_by?: string | null;
  prospect_engagement_status?: string;
  client_version?: number;
  outcome?: string | null;
  closed_on?: string | null;
  invoiced_on?: string | null;
  won_value?: number | null;
  closed_value?: number | null;
  phase_started_on?: Record<string, string>;
  last_touch?: string | null;
  workspace_kind?: string;
  account_client_id?: string | null;
  account_client_ref?: string | null;
  account_name?: string | null;
  account_owner?: string | null;
  client_id?: string | null;
  client_kind?: FixtureLocation["kind"];
  client_ref?: string | null;
  client_name?: string | null;
  client_status?: string | null;
  market?: string | null;
  market_agent?: string | null;
  reason?: string;
  segment?: string | null;
  type?: string | null;
  attention?: unknown;
  client_portal_url?: string | null;
  items?: FixtureDealItem[];
  email_actions?: FixtureEmailAction[];
  [field: string]: unknown;
};

type FixtureNextStep = {
  id: string;
  owner: string | null;
  description: string;
  due_on: string | null;
  status: "open";
  change_id: number;
};

type ThreadEntry = {
  id: string;
  kind?: string;
  actor?: string;
  text?: string;
  at?: string;
  created_at?: string;
  recorded_at?: string;
  [field: string]: unknown;
};

type HistoryEntry = {
  id: string;
  actor: string;
  summary: string;
  kind?: string;
  recorded_at: string;
  [field: string]: unknown;
};

type LeaseEntry = {
  actor: string;
  deal_id: string;
  field: string;
  expires_at: string;
};

type IdemEntry = {
  at: number;
  result: unknown;
};

type ConflictSide = {
  actor: string;
  value: unknown;
  event_id: string | null;
};

type ConflictEntry = {
  conflict_id: string;
  deal: string;
  field: string;
  a: ConflictSide;
  b: ConflictSide;
  pending_value: unknown;
  pending_actor: string;
  verb?: string | undefined;
};

type CriticalDateEntry = {
  id: string;
  kind: string;
  label?: string;
  due_on: string;
  date?: string;
  source?: string;
  [field: string]: unknown;
};

export type FixtureSeed = {
  deals: Record<string, unknown>[];
  seed_events?: FixtureEvent[];
  threads?: Record<string, ThreadEntry[]>;
  history?: Record<string, HistoryEntry[]>;
  critical_dates?: Record<string, CriticalDateEntry[]>;
  actors?: { self?: string; partner?: string };
  last_call_at?: string;
  as_of?: string;
  notifications?: FixtureNotification[];
  notification_preference?: FixtureNotificationPreferenceSeed;
  ranked_home?: { items?: unknown[] };
  calendar?: { state: string; [key: string]: unknown };
  [field: string]: unknown;
};

export type FixtureDealStore = {
  deals: Map<string, FixtureDeal>;
  accounts: Map<string, FixtureAccount>;
  nextSteps: Map<string, FixtureNextStep[]>;
  threads: Map<string, ThreadEntry[]>;
  history: Map<string, HistoryEntry[]>;
  events: FixtureEvent[];
  leases: Map<string, LeaseEntry>;
  idem: Map<string, IdemEntry>;
  conflicts: Map<string, ConflictEntry>;
  criticalDates: Map<string, CriticalDateEntry[]>;
  lastFieldEvent: Map<string, string>;
  seq: number;
  conflictSeq: number;
  noteSeq: number;
  criticalDateSeq: number;
  histSeq: number;
};

export function createFixtureDealStore(seed: FixtureSeed): FixtureDealStore {
  const events: FixtureEvent[] = structuredClone(seed.seed_events || []).sort((a, b) =>
    a.recorded_at.localeCompare(b.recorded_at),
  );
  return {
    accounts: new Map(),
    nextSteps: new Map(),
    deals: new Map(
      seed.deals.map((raw) => {
        const cloned = structuredClone(raw);
        const deal: FixtureDeal = {
          id: String(cloned.id ?? ""),
          name: String(cloned.name ?? ""),
          phase: String(cloned.phase ?? "On Deck"),
          owner: typeof cloned.owner === "string" ? cloned.owner : null,
          next_step: typeof cloned.next_step === "string" ? cloned.next_step : null,
          next_date: typeof cloned.next_date === "string" ? cloned.next_date : null,
          operating_state: "active",
          parking_reason: null,
          parking_note: null,
          parked_at: null,
          parked_by: null,
          version: 1,
          prospect_engagement_status: "active",
          client_version: 1,
          outcome: null,
          closed_on: null,
          won_value: null,
          phase_started_on: {},
          ...cloned,
        };
        return [deal.id, deal];
      }),
    ),
    threads: new Map(Object.entries(structuredClone(seed.threads || {}))),
    history: new Map(Object.entries(structuredClone(seed.history || {}))),
    events,
    leases: new Map(),
    idem: new Map(),
    conflicts: new Map(),
    criticalDates: new Map(Object.entries(structuredClone(seed.critical_dates || {}))),
    lastFieldEvent: new Map(events.filter((e) => e.field).map((e) => [`${e.subject_id}|${e.field}`, e.id])),
    seq: events.length + 1,
    conflictSeq: 1,
    noteSeq: 1,
    criticalDateSeq: 1,
    histSeq: 1,
  };
}

const VERSION_CONFLICT = "version_conflict";

export type FixtureClientOptions = {
  seedUrl?: string | undefined;
  emailReplyDrafts?: boolean | undefined;
  emailFilingProposals?: boolean | undefined;
  emailNonDealProposals?: boolean | undefined;
  selfActor?: string | undefined;
  scheduleNow?: number | undefined;
  dealStore?: FixtureDealStore | undefined;
  today?: (() => string) | undefined;
  outage?: string | undefined;
  callOutcomes?: CallOutcomeEntry[] | undefined;
  invoiceEntries?: readonly InvoiceEntry[] | undefined;
  docContext?: boolean | undefined;
};

type FixtureLoop = {
  kind: string;
  domain: string;
  status: string;
  owner: string;
  marker: string;
  number: string;
  title: string;
  due_on: string | null;
  blocker_class: string | null;
  blocker_detail: string | null;
  joint_owner: boolean;
  version: number;
  since_text: string;
};

type CommissionShare = {
  id?: string;
  party_id: string;
  name?: string;
  kind: string;
  share: string | number;
};

type CommissionRecord = {
  base_version: number;
  fee_rate: string | number | null;
  expected: string | null;
  gross?: string | number | null;
  shares: CommissionShare[];
  [field: string]: unknown;
};

type OperatingStateValue = {
  state: string;
  reason?: string | null;
  note?: string | null;
};

function isOperatingStateValue(value: unknown): value is OperatingStateValue {
  return (
    typeof value === "object" && value !== null && "state" in value && typeof Reflect.get(value, "state") === "string"
  );
}

export async function createFixtureClient(opts: FixtureClientOptions = {}) {
  let dealDocuments: Promise<DealDocumentsFixture> | undefined;
  const dealDocumentsFixture = () =>
    (dealDocuments ||= import("../fixtures/deal-documents.ts").then((module) => module.createDealDocumentsFixture()));
  const seedUrl =
    opts.seedUrl ||
    new URL(
      import.meta.url.includes("/src/ui/js/") ? "../../../data/board-seed.json" : "../data/board-seed.json",
      import.meta.url,
    ).href;
  const seed = await fetch(seedUrl).then(async (r): Promise<FixtureSeed> => {
    if (!r.ok) throw new Error(`fixture seed failed: ${r.status}`);
    const body: unknown = await r.json();
    if (!isRecord(body) || !Array.isArray(body.deals)) throw new Error("fixture seed missing deals");
    // Seed JSON is validated above to hold a deals array matching FixtureSeed.
    return body as FixtureSeed;
  });

  const selfActor = opts.selfActor || seed.actors?.self || "joe";
  const partnerActor = seed.actors?.partner || "dell";

  const splitStorageKey = "doctorcre.fixture.commission-splits";
  let splitPlans: PartnerSplit[] | undefined;
  function commissionSplitPlans() {
    splitPlans ??= loadCommissionSplitPlans();
    return splitPlans;
  }

  function loadCommissionSplitPlans(): PartnerSplit[] {
    const exampleBrokerage = { party_id: "00000000-0000-4000-8000-000000000011", name: "Example Grove Realty" };
    const rawSplits: unknown = JSON.parse(globalThis.sessionStorage?.getItem(splitStorageKey) ?? "null");
    // Persisted fixture splits in sessionStorage come from saveCommissionSplits().
    const storedSplits = (Array.isArray(rawSplits) ? rawSplits : null) as PartnerSplit[] | null;
    return (
      storedSplits ?? [
        {
          user: "joe",
          partner_user: "dell",
          partner_share: "0.25",
          brokerage: exampleBrokerage,
          tiers: [
            { from_volume: "0", agent_share: "0.55" },
            { from_volume: null, agent_share: "0.65" },
          ],
          closed_volume: "1234.50",
          next_agent_share: "0.55",
          base_version: 1,
        },
        {
          user: "dell",
          partner_user: "joe",
          partner_share: "0.25",
          brokerage: exampleBrokerage,
          tiers: [{ from_volume: "0", agent_share: "0.65" }],
          closed_volume: "0.00",
          next_agent_share: "0.65",
          base_version: 1,
        },
      ]
    );
  }

  const dealStore = opts.dealStore || createFixtureDealStore(seed);
  const {
    deals,
    accounts,
    nextSteps,
    threads,
    history,
    events,
    leases,
    idem,
    conflicts,
    criticalDates,
    lastFieldEvent,
  } = dealStore;
  const callNational = createFixtureCallNational({
    selfActor,
    partnerActor,
    deals,
    accounts,
    leases,
    lastFieldEvent,
    seedDemoDeals: !opts.dealStore,
    seedLastCallAt: seed.last_call_at,
    seedAsOf: seed.as_of,
    callOutcomes: opts.callOutcomes,
    nowIso,
    getDealOrThrow,
    withIdem,
    refuse,
    guardVersion,
    guardSeen,
    guardDealSeen,
    addDeal,
    createDeal,
    applyFieldWrite,
    pushEvent,
    pushHistory,
    archiveNextStep,
  });

  const loop = (row: Partial<FixtureLoop> & { number: string; title: string }): FixtureLoop => ({
    kind: "open_loop",
    domain: "business",
    status: "open",
    owner: "joe",
    marker: "none",
    due_on: null,
    blocker_class: null,
    blocker_detail: null,
    joint_owner: false,
    version: 1,
    since_text: "open 3 days",
    ...row,
  });
  const loops: FixtureLoop[] = [
    loop({
      number: "201",
      title: "Demo Gulf Breeze Dental: send the LOI redline to landlord counsel",
      owner: "joe",
      blocker_class: "human_only",
      blocker_detail: "Joe does this personally: send the LOI redline to landlord counsel",
    }),
    loop({
      number: "202",
      title: "Demo Navarre Ortho: assemble the information request for the practice CPA",
      owner: "joe",
      marker: "dated",
      due_on: "2026-09-15",
      blocker_class: "human_only",
      blocker_detail: "Joe does this personally: assemble the information request",
    }),
    loop({
      number: "203",
      title: "Demo Milton Family Care: refresh the property search",
      owner: "dell",
      marker: "bell",
      blocker_class: "human_only",
      blocker_detail: "Dell does this personally: refresh the property search",
    }),
    loop({
      number: "204",
      title: "Demo Pace Pediatrics: confirm the survey window",
      owner: "dell",
      blocker_class: "counterparty",
      blocker_detail: "Demo Coastal Surveying has not offered a window since Monday",
    }),
    loop({
      number: "205",
      title: "Demo Crestview Derm: read the landlord counter when it lands",
      owner: "joe",
      blocker_class: "external_event",
      blocker_detail: "The landlord counter has not been delivered yet",
    }),
    loop({
      number: "206",
      title: "Demo tenant-rep packet: regenerate the market comparison",
      owner: "claude",
      blocker_class: "capability",
      blocker_detail: "The comparison rebuild is queued behind the market refresh",
    }),
    loop({
      kind: "team_loop",
      number: "207",
      title: "Demo Regional Health Summit: research the exhibitor list and pricing",
      owner: "dell",
    }),
    loop({
      kind: "team_loop",
      number: "201",
      title: "Demo Gulf Breeze Dental: agree the shared close checklist",
      owner: "joe",
    }),
    loop({
      kind: "team_loop",
      number: "208",
      title: "Demo partnership: reconcile the quarterly referral list",
      owner: "joe",
      joint_owner: true,
    }),
  ];

  const partnerLabel = (owner: string) => (owner === "joe" ? "Joe" : owner === "dell" ? "Dell" : String(owner));
  const boardRow = (row: FixtureLoop) => ({
    number: row.number,
    kind: row.kind,
    domain: row.domain,
    status: row.status,
    owner: row.owner,
    marker: row.marker,
    title: row.title,
    label: row.owner === "claude" ? "system" : partnerLabel(row.owner),
    joint_owner: row.joint_owner === true,
    blocker_class: row.blocker_class,
    blocker_detail: row.blocker_detail,
    since_text: row.since_text,
    due_on: row.due_on,
    version: row.version,
  });

  function guardVersion(row: { version: number }, baseVersion: unknown) {
    if (baseVersion === undefined || baseVersion === null) {
      const error: FixtureError = new Error("fixture update-loop refused: missing_base_version");
      error.payload = { error: "missing_base_version", hint: "Re-read the record and send the version it holds now." };
      throw error;
    }
    if (Number(baseVersion) !== Number(row.version)) {
      const error: FixtureError = new Error("fixture update-loop refused: version_conflict");
      error.payload = {
        error: VERSION_CONFLICT,
        hint: "The record changed since you read it. Re-open it and decide from what it holds now.",
      };
      throw error;
    }
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function nextEventId() {
    return `e-${String(dealStore.seq++).padStart(4, "0")}`;
  }

  function actorLabel(a: string | null | undefined) {
    if (a === "joe") return "Joe";
    if (a === "dell") return "Dell";
    return a ?? "";
  }

  function ensureThread(dealId: string): ThreadEntry[] {
    let list = threads.get(dealId);
    if (!list) {
      list = [];
      threads.set(dealId, list);
    }
    return list;
  }

  function archiveNextStep(deal: string, actor: string, old: string | null | undefined) {
    if (old?.trim()) {
      ensureThread(deal).unshift({
        id: `n-${dealStore.noteSeq++}`,
        kind: "archived_step",
        actor,
        text: old,
        recorded_at: nowIso(),
      });
    }
  }

  function ensureHistory(dealId: string): HistoryEntry[] {
    let list = history.get(dealId);
    if (!list) {
      list = [];
      history.set(dealId, list);
    }
    return list;
  }

  function pushHistory(dealId: string, actor: string, summary: string, at?: string, kind = "note") {
    const h: HistoryEntry = {
      id: `h-${dealStore.histSeq++}`,
      actor,
      summary,
      kind,
      recorded_at: at || nowIso(),
    };
    ensureHistory(dealId).unshift(h);
    return h;
  }

  function pushEvent(partial: {
    actor?: string;
    verb: string;
    subject_type?: string;
    subject_id: string;
    field?: string | null;
    old_value?: unknown;
    new_value?: unknown;
    change_reason?: string | null;
    automatic?: boolean;
    evidence_date?: string | null;
  }): FixtureEvent {
    const e: FixtureEvent = {
      id: nextEventId(),
      recorded_at: nowIso(),
      actor: partial.actor || selfActor,
      verb: partial.verb,
      subject_type: partial.subject_type || "deal",
      subject_id: partial.subject_id,
      field: partial.field ?? null,
      old_value: partial.old_value ?? null,
      new_value: partial.new_value ?? null,
      change_reason: partial.change_reason ?? null,
      automatic: partial.automatic ?? false,
      evidence_date: partial.evidence_date ?? null,
    };
    events.push(e);
    if (e.field) lastFieldEvent.set(`${e.subject_id}|${e.field}`, e.id);
    return e;
  }

  function phaseChangeFor(id: string) {
    const e = [...events].reverse().find((ev) => ev.subject_id === id && ev.field === "phase");
    return e
      ? {
          event_id: e.id,
          prior_phase: e.old_value,
          phase: e.new_value,
          automatic: e.automatic === true && e.verb !== "revert-deal-field",
          reason: e.change_reason,
          evidence_date: e.evidence_date,
          recorded_at: e.recorded_at,
        }
      : null;
  }

  /**
   * The latest committed event for each editable cell of one deal, as the board
   * read returns it. Built from the same event log the conflict check consults,
   * so what a caller sends back as base_event_id is what this client will compare.
   */
  function fieldBaseFor(dealId: string) {
    const base: Record<string, { id: string; recorded_at: string }> = {};
    for (const e of events) {
      if (e.subject_type !== "deal" || e.subject_id !== dealId || !e.field) continue;
      if (!BASED_FIELDS.includes(e.field)) continue;
      base[e.field] = { id: e.id, recorded_at: e.recorded_at };
    }
    return base;
  }

  function cursorOf(list: FixtureEvent[]) {
    const last = list.at(-1);
    return last ? last.id : "0";
  }

  function eventsAfter(cursor: string | null | undefined) {
    if (!cursor || cursor === "0") return events.slice();
    const idx = events.findIndex((e) => e.id === cursor);
    if (idx < 0) return events.slice(); // unknown cursor: full replay (safe)
    return events.slice(idx + 1);
  }

  function pruneLeases() {
    const t = Date.now();
    for (const [k, v] of leases) {
      if (new Date(v.expires_at).getTime() <= t) leases.delete(k);
    }
  }

  function withIdem<T>(key: string | null | undefined, fn: () => T): T {
    if (!key) throw new Error("idempotency_key required");
    const hit = idem.get(key);
    // Cached results were stored by this exact withIdem call site for the same key.
    if (hit && Date.now() - hit.at < IDEM_TTL_MS) return structuredClone(hit.result) as T;
    const result = fn();
    idem.set(key, { at: Date.now(), result: structuredClone(result) });
    return result;
  }

  function getDealOrThrow(id: string): FixtureDeal {
    const d = deals.get(id);
    if (!d) throw new Error(`unknown deal ${id}`);
    return d;
  }

  const carriesSeen = (deal: Pick<FixtureDeal, "account_client_id">) => Boolean(deal.account_client_id);
  const dealSnapshot = (deal: FixtureDeal) => ({ ...deal, ...(carriesSeen(deal) && { seen: deal.version }) });

  function addDeal(
    { name, client: clientName, deal_type, phase, segment, market, lane, owner, notes, reason }: FixtureAddDealArgs,
    account?: FixtureAccount,
    location?: FixtureLocation,
    agent?: string,
  ) {
    const n = String(name || "").trim();
    if (!n) throw new Error("empty name");
    const initialPhase = phase || "On Deck";
    if (!PHASES.includes(initialPhase)) refuse("new-deal", "unknown_phase");
    const id = `d-new-${dealStore.seq++}`;
    const national = account ?? (lane === "national" ? callNational.defaultNationalAccount() : undefined);
    const d: FixtureDeal = {
      id,
      version: 1,
      operating_state: "active",
      name: n,
      type: deal_type || "Other",
      phase: initialPhase,
      owner: owner || selfActor,
      attention: null,
      last_touch: nowIso().slice(0, 10),
      next_step: "",
      next_date: null,
      segment: segment || null,
      market: market || null,
      client_ref: location?.id ?? (clientName || "C-demo"),
      client_name: location?.name ?? (clientName || n),
      workspace_kind: national ? "national_account" : "team",
      account_client_id: national?.id ?? null,
      account_name: national?.name ?? null,
      ...(national && { account_owner: national.owner, account_client_ref: national.ref }),
      ...(location && { client_id: location.id, client_kind: location.kind, market_agent: agent ?? null }),
      ...(reason && { reason }),
    };
    deals.set(id, d);
    if (notes) {
      threads.set(id, [{ id: `note-${dealStore.seq++}`, kind: "note", actor: selfActor, text: notes, at: nowIso() }]);
    }
    const e = pushEvent({
      actor: selfActor,
      verb: "create-deal",
      subject_id: id,
      field: null,
      old_value: null,
      new_value: n,
    });
    pushHistory(id, selfActor, "created from the board", e.recorded_at);
    return { status: "ok", event: e, deal: dealSnapshot(d) };
  }

  async function createDeal({ idempotency_key, ...args }: Parameters<typeof addDeal>[0] & { idempotency_key: string }) {
    return withIdem(idempotency_key, () => addDeal(args));
  }

  function applyFieldWrite({
    deal,
    field,
    value,
    base_event_id,
    actor,
    verb,
    change_reason,
  }: {
    deal: string;
    field: string;
    value: unknown;
    base_event_id?: string | null | undefined;
    actor: string;
    verb?: string;
    change_reason?: string | null | undefined;
  }) {
    const d = getDealOrThrow(deal);
    const key = `${deal}|${field}`;
    const last = lastFieldEvent.get(key) || null;
    const base = base_event_id === undefined ? null : base_event_id;
    if (last !== base) {
      const conflict_id = `c-${dealStore.conflictSeq++}`;
      const payload = {
        conflict_id,
        deal,
        field,
        a: { actor: "server", value: d[field], event_id: last },
        b: { actor, value, event_id: null },
      };
      conflicts.set(conflict_id, { ...payload, pending_value: value, pending_actor: actor, verb });
      return { status: "conflict" as const, conflict: payload };
    }

    const old =
      field === "operating_state"
        ? { state: d.operating_state, reason: d.parking_reason, note: d.parking_note }
        : d[field];
    if (field === "owner") d.owner = typeof value === "string" && value ? value : null;
    else if (field === "phase") {
      if (typeof value !== "string" || !PHASES.includes(value)) throw new Error(`bad phase ${String(value)}`);
      d.phase = value;
    } else if (field === "next_date") d.next_date = typeof value === "string" && value ? value : null;
    else if (field === "next_step") d.next_step = typeof value === "string" ? value : "";
    else if (field === "operating_state") {
      if (!isOperatingStateValue(value) || !["active", "parked"].includes(value.state)) {
        throw new Error("bad operating state");
      }
      if (
        value.state === "parked" &&
        (!value.reason || !["prospect_never_active", "client_paused", "other"].includes(value.reason))
      ) {
        throw new Error("parking reason required");
      }
      d.operating_state = value.state;
      d.parking_reason = value.state === "parked" ? (value.reason ?? null) : null;
      d.parking_note = value.state === "parked" ? String(value.note || "").trim() || null : null;
      d.parked_at = value.state === "parked" ? nowIso() : null;
      d.parked_by = value.state === "parked" ? actor : null;
    } else throw new Error(`unknown field ${field}`);

    if (d.account_client_id || verb === "set-lead") d.version += 1;
    if (field !== "operating_state") d.last_touch = nowIso().slice(0, 10);
    const e = pushEvent({
      actor,
      verb: verb || "patch-deal-field",
      subject_id: deal,
      field,
      old_value: old ?? null,
      new_value: value ?? null,
      change_reason: change_reason ?? null,
    });
    pushHistory(
      deal,
      actor,
      `${field} ${String(old ?? "(empty)")} to ${String(value ?? "(empty)")}`,
      e.recorded_at,
      "field_edit",
    );
    return { status: "ok" as const, event: e, event_id: e.id, event_recorded_at: e.recorded_at };
  }

  /** `deal_outcome_check`, spelled the way the database spells it. */
  const DEAL_OUTCOMES: readonly string[] = ["won", "lost", "paused"];
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  function refuse(verb: string, code: string, extra: Record<string, unknown> = {}, status?: number): never {
    const error: FixtureError = new Error(`fixture ${verb} refused: ${code}`);
    if (status !== undefined) error.status = status;
    error.payload = { error: code, ...extra };
    throw error;
  }
  function guardSeen(verb: string, row: { version: number }, seen: number | undefined) {
    if (seen !== row.version) refuse(verb, VERSION_CONFLICT, { current_version: row.version }, 409);
  }
  function guardDealSeen(verb: string, deal: Pick<FixtureDeal, "account_client_id" | "version">, seen: number) {
    if (carriesSeen(deal)) guardSeen(verb, deal, seen);
  }

  const outage = opts.outage || null;
  const refuseIfOutage = (read: string, verb: string) => {
    if (outage !== read) return;
    const error: FixtureError = new Error(`fixture outage: ${verb} is unreachable`);
    error.status = 503;
    throw error;
  };

  const commissions = new Map<string, CommissionRecord>();
  const invoices = createInvoiceFixture({ actor: selfActor, entries: opts.invoiceEntries, today: opts.today });
  function actionsFor(deal: FixtureDeal) {
    return [
      ...(deal.email_actions || []).map((action) => ({ ...action, change_id: deal.version })),
      ...ordinaryFixtureSteps(deal).map((step) => ({ ...step })),
    ];
  }

  function ordinaryFixtureSteps(deal: FixtureDeal): FixtureNextStep[] {
    return (
      nextSteps.get(deal.id) ??
      (deal.next_step
        ? [
            {
              id: `a-${deal.id}`,
              owner: deal.owner,
              description: deal.next_step,
              due_on: deal.next_date,
              status: "open",
              change_id: 1,
            },
          ]
        : [])
    );
  }

  function activitiesFor(dealId: string) {
    return (history.get(dealId) || [])
      .filter((h) => h.kind !== "field_edit")
      .map((h) => ({ id: h.id, actor: h.actor, occurred_at: h.recorded_at, kind: "note", summary: h.summary }))
      .sort((a, b) => compareInstants(a.occurred_at, b.occurred_at) || b.id.localeCompare(a.id));
  }

  function boardSteps(deal: FixtureDeal) {
    const open_actions = actionsFor(deal)
      .filter((action) => action.status === "open")
      .sort((a, b) => (a.due_on || "9999").localeCompare(b.due_on || "9999") || a.id.localeCompare(b.id))
      .slice(0, 3)
      .map(({ id, owner, description, due_on }) => ({ id, item_id: `next_action:${id}`, owner, description, due_on }));
    const completed = (deal.email_actions || [])
      .filter(
        (action): action is FixtureEmailAction & { completed_at: string } =>
          action.status === "done" && typeof action.completed_at === "string",
      )
      .map((action) => ({
        id: action.id,
        kind: "completed_action",
        summary: action.outcome || action.description,
        occurred_at: action.completed_at,
      }));
    const last = [...activitiesFor(deal.id), ...completed].sort(
      (a, b) => compareInstants(a.occurred_at, b.occurred_at) || b.id.localeCompare(a.id),
    )[0];
    return {
      open_actions,
      last_step: last ? { kind: last.kind, summary: last.summary, occurred_at: last.occurred_at } : null,
    };
  }

  const boardDeals = () =>
    [...deals.values()].filter(
      (d) => !d.invoiced_on && (d.client_status !== "prospect" || d.prospect_engagement_status === "active"),
    );
  const emailSeedDeals = [...deals.values()].map(({ id, name, phase }) => ({ id, name, phase }));
  const { workflowDeal, client: knowledge } = fixtureKnowledge(selfActor);
  const docRoom = createFixtureDocRoom({
    selfActor,
    partnerActor,
    seedSelfActor: seed.actors?.self || "joe",
    refuse,
    refuseIfOutage,
    nowIso,
    withIdem,
  });
  const searchNotifications = createFixtureSearchNotifications({
    selfActor,
    seedNotifications: seed.notifications,
    seedNotificationPreference: seed.notification_preference,
    seedCalendar: seed.calendar,
    refuse,
    refuseIfOutage,
    nowIso,
    withIdem,
    getDeals: () => deals.values(),
    getCriticalDates: (dealId) => criticalDates.get(dealId) || [],
    getBoard: () => client.getBoard(),
    loopBoard: () => client.loopBoard(),
  });
  let emailFixture: Promise<EmailProposalsFixture> | undefined;
  const emails = (): Promise<EmailProposalsFixture> =>
    (emailFixture ||= import("./email-proposals-fixture.ts").then(({ createEmailProposalsFixture }) =>
      createEmailProposalsFixture({
        // FixtureDeal satisfies email-proposals-fixture's narrower internal deal map shape.
        deals: deals as unknown as Parameters<typeof createEmailProposalsFixture>[0]["deals"],
        seedDeals: emailSeedDeals,
        actor: selfActor,
        client,
        pushEvent: (event) => {
          pushEvent({
            verb: String(event.verb ?? "email-proposal"),
            subject_id: String(event.subject_id ?? ""),
            ...event,
          });
        },
        replyDrafts: opts.emailReplyDrafts === true,
        filingProposals: opts.emailFilingProposals === true,
        nonDealProposals: opts.emailNonDealProposals === true,
      }),
    ));

  const client = {
    ...knowledge,
    ...invoices,
    ...docRoom,
    ...searchNotifications,
    ...callNational.client,
    createDeal,
    async saveDealCommission(
      deal: string,
      body: {
        base_version: number | null;
        fee_rate?: string | number | null;
        expected?: string | null;
        gross?: string | number | null;
        shares?: CommissionShare[];
        [field: string]: unknown;
      },
    ) {
      const record = getDealOrThrow(deal);
      const prior = commissions.get(deal);
      const version = prior?.base_version ?? null;
      if (body.base_version !== version) return { ok: false as const, problem: { error: "version_conflict" } };
      const { fee_rate = prior?.fee_rate ?? null, shares, ...amounts } = body;
      const names = new Map(
        [...(prior?.shares ?? []), ...callNational.participantsFor(deal)].map(({ party_id, name }) => [
          party_id,
          name ?? "",
        ]),
      );
      if (shares?.some(({ party_id }) => !names.has(party_id))) {
        return { ok: false as const, problem: { error: "invalid_field_value", fields: ["shares"] } };
      }
      if (shares && shares.reduce((sum, part) => sum + Math.round(Number(part.share) * 100000), 0) > 100000) {
        return { ok: false as const, problem: { rule: "commission_shares_within_whole" } };
      }
      const base_version = (version ?? 0) + 1;
      const closedValue = typeof record.closed_value === "number" ? record.closed_value : 0;
      const expected =
        amounts.expected ??
        (body.fee_rate && closedValue > 0 ? (closedValue * Number(body.fee_rate)).toFixed(2) : null);
      commissions.set(deal, {
        ...amounts,
        expected,
        fee_rate,
        base_version,
        shares:
          shares?.map((part) => ({ ...part, id: uuidv4(), name: names.get(part.party_id) ?? "" })) ??
          prior?.shares ??
          [],
      });
      return { ok: true as const, data: { ok: true as const, base_version } };
    },
    async getRelationshipNetwork({ step, activity }: { signal?: AbortSignal; step?: string; activity?: string } = {}) {
      return {
        ...relationshipNetworkFixture(),
        ...(step ? { focused_step: null } : activity ? { focused_activity: null } : {}),
      };
    },
    mode: "fixture" as const,
    selfActor,

    async setProspectEngagementStatus(args: {
      client_id: string;
      status: string;
      reason?: string | null | undefined;
      base_version: number;
      expected_actor?: string | null | undefined;
      idempotency_key: string;
    }) {
      return withIdem(args.idempotency_key, () => {
        const rows = [...deals.values()].filter((d) => d.client_id === args.client_id);
        if (!rows.length || rows.some((d) => d.client_status !== "prospect") || !rows.some((d) => !isClosedDeal(d))) {
          refuse("set-prospect-engagement-status", "not_a_prospect");
        }
        if (args.expected_actor && args.expected_actor !== selfActor) {
          refuse("set-prospect-engagement-status", "account_changed");
        }
        if (!["active", "inactive"].includes(args.status) || !args.reason?.trim()) {
          refuse("set-prospect-engagement-status", "invalid_engagement_status");
        }
        if (rows.some((d) => d.client_version !== args.base_version)) {
          refuse("set-prospect-engagement-status", VERSION_CONFLICT);
        }
        const client_version = args.base_version + 1;
        for (const d of rows) {
          Object.assign(d, { prospect_engagement_status: args.status, client_version });
        }
        return { ok: true, client_id: args.client_id, prospect_engagement_status: args.status, client_version };
      });
    },

    async getFilingDeals() {
      return { deals: boardDeals().map(({ id, name }) => ({ id, name })) };
    },

    async getBoard(
      options: { workspace?: string | null; account_client_id?: string | null; include?: string | null } = {},
    ) {
      const today = (opts.today || localToday)();
      const include = options.include ?? "all";
      const { open_session, as_of, last_call_at } = callNational.reviewState();
      const inWorkspace = (deal: FixtureDeal) => {
        if (options.workspace === "team") return !deal.account_client_id;
        if (options.workspace === "national_account") return Boolean(deal.account_client_id);
        return true;
      };
      const inAccount = (deal: FixtureDeal) =>
        !options.account_client_id || deal.account_client_id === options.account_client_id;
      const matchesScope = (deal: FixtureDeal) => inWorkspace(deal) && inAccount(deal);
      const lostRows = [...deals.values()].filter((d) => d.outcome === "lost" && matchesScope(d)).map(dealSnapshot);
      const closedRows = [...deals.values()]
        .filter((d) => (d.outcome === "won" || (!d.outcome && (d.closed_on || d.invoiced_on))) && matchesScope(d))
        .map(dealSnapshot);
      if (include === "closed" || include === "lost") {
        return {
          schema_version: "local-deals-board.v2",
          actor: selfActor,
          deals: empty<
            FixtureDeal &
              ReturnType<typeof boardSteps> & {
                phase_change: ReturnType<typeof phaseChangeFor>;
                field_base: ReturnType<typeof fieldBaseFor>;
              }
          >(),
          ...(include === "closed" ? { closed_deals: closedRows } : { lost_deals: lostRows }),
          accounts: empty<ReturnType<typeof callNational.accountSummaries>[number]>(),
          open_session: nullable<ReviewSession>(),
          as_of,
          last_call_at,
        };
      }
      const eligible = boardDeals();
      const byOwner: Record<string, number> = {};
      for (const row of closedRows) {
        if (row.owner) byOwner[row.owner] = (byOwner[row.owner] ?? 0) + 1;
      }
      return {
        schema_version: "local-deals-board.v2",
        actor: selfActor,
        deals: eligible.map((d) => ({
          ...dealSnapshot(d),
          ...boardSteps(d),
          phase_change: phaseChangeFor(d.id),
          field_base: fieldBaseFor(d.id),
        })),
        ...(include === "open"
          ? { closed_counts: { all: closedRows.length, by_owner: byOwner } }
          : { lost_deals: lostRows, closed_deals: closedRows }),
        accounts: callNational.accountSummaries(eligible, today),
        open_session,
        as_of,
        last_call_at,
      };
    },

    /** Sample meetings on today, in Central time, two of them overlapping. */
    async getCalendarMeetings({ from, to }: { from: string; to: string }) {
      const today = (opts.today || localToday)();
      const at = (minutes: number) => {
        const guess = Date.parse(`${today}T00:00:00Z`) + (minutes + 360) * 60_000;
        return new Date(guess + (minutes - centralMinutes(guess)) * 60_000).toISOString();
      };
      const meeting = (title: string, start: number, end: number) => ({
        title,
        start: at(start),
        end: at(end),
        open_url: null,
      });
      const items =
        today < from || today > to
          ? []
          : [
              meeting("Demo standup", 540, 570),
              meeting("Demo lease review", 630, 720),
              meeting("Demo lender call", 660, 690),
              meeting("Demo site walk", 840, 930),
            ];
      return {
        ok: true,
        schema_version: "calendar-meetings.v1",
        from,
        to,
        tours: { state: "empty", reason: null, items: [] },
        meetings: [
          {
            partner: selfActor,
            name: actorLabel(selfActor),
            state: items.length ? "ready" : "empty",
            reason: null,
            observed_at: new Date().toISOString(),
            window_end: at(14 * 1440),
            stale: false,
            notes: [],
            items,
          },
        ],
      };
    },

    async getPostCallFollowups() {
      return { schema_version: "post-call-followups.v1", candidates: [], send: false };
    },

    async listPracticeOrigination(args: Parameters<typeof practiceOriginationFixture>[0] = {}) {
      const { practiceOriginationFixture: runFixture } = await import("../fixtures/practice-origination.ts");
      return runFixture(args);
    },

    async getHomeAgenda() {
      const board = await this.getBoard();
      const missing = new Map<string | null, string[]>();
      for (const deal of board.deals.filter(
        (deal) => deal.phase !== "On Deck" && !actionsFor(deal).some((action) => action.status === "open"),
      )) {
        missing.set(deal.owner, [...(missing.get(deal.owner) || []), deal.id]);
      }
      return {
        ...board,
        schema_version: "home-agenda.v1",
        missing_next_action: [...missing]
          .map(([owner, deal_ids]) => ({ owner, deal_ids }))
          .sort((a, b) => (a.owner === null ? 1 : b.owner === null ? -1 : a.owner.localeCompare(b.owner))),
        deals: board.deals.map((deal) => ({
          ...deal,
          critical_dates: (criticalDates.get(deal.id) || []).map((row) => ({ ...row })),
          next_actions: actionsFor(deal),
        })),
      };
    },

    async listDealDocuments(args: { deal_id: string }) {
      return (await dealDocumentsFixture()).listDealDocuments(args);
    },

    async getDeal(dealId: string, _options?: { signal?: AbortSignal }) {
      const workflow = workflowDeal(dealId);
      if (workflow) return workflow;
      const deal = dealSnapshot(getDealOrThrow(dealId));
      const thread = (threads.get(dealId) || [])
        .slice()
        .sort((a, b) => compareInstants(a.at || a.created_at || a.recorded_at, b.at || b.created_at || b.recorded_at));
      const hist = (history.get(dealId) || []).slice().sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
      const critical_dates = (criticalDates.get(dealId) || []).map((row) => ({ ...row }));
      const commission = commissions.get(dealId) ?? null;
      const basis = commission?.gross ?? commission?.expected;
      let allocated = 0;
      const commission_split =
        commission?.shares.map(({ party_id, name, kind, share }) => {
          const before = Math.round(Number(basis) * allocated * 100);
          allocated += Number(share);
          const amount =
            basis == null ? null : ((Math.round(Number(basis) * allocated * 100) - before) / 100).toFixed(2);
          return { party_id, name, kind, share, amount };
        }) ?? [];
      return {
        items: structuredClone(deal.items || []),
        item_schema_version: "deal-items.v1",
        deal: { ...deal, phase_change: phaseChangeFor(dealId) },
        thread,
        critical_dates,
        history: hist,
        commission: structuredClone(commission),
        commission_split,
        next_actions: actionsFor(deal),
        activities: activitiesFor(dealId).slice(0, 4),
        participants: [
          { role: "lead", name: actorLabel(deal.owner), actor: deal.owner },
          ...callNational.participantsFor(dealId),
        ],
        premises: empty(),
        negotiation_rounds: empty(),
        attachments: (await dealDocumentsFixture()).attachments(dealId),
        documents: empty(),
        lease: null,
        schema_version: "deal-timeline.v1",
      };
    },

    async readAssuranceHealth(args?: unknown) {
      const { assuranceHealthRequest, ASSURANCE_LAYERS } = await import("./assurance-health-model.ts");
      const { scope } = assuranceHealthRequest(args);
      refuseIfOutage("assurance", "read-assurance-health");
      const evidence = Object.fromEntries(
        ASSURANCE_LAYERS.map((layer) => [
          layer,
          {
            layer,
            state: layer === "actual_business_outcome" && !scope.work_request_id ? "unbindable" : "missing",
            present: false,
            scope: { ...scope },
          },
        ]),
      );
      return {
        schema_version: "assurance-health.v1",
        scope,
        state: "unknown",
        green: false,
        state_reason: "Demo fixture: authoritative workflow truth is unavailable.",
        capability_stage: "unavailable",
        capability_stage_attributable_to_findings: "unavailable",
        workflow_truth: {
          available: false,
          source: "V5-F09 workflow census",
          reason: "Demo workflow truth is unavailable.",
        },
        owner: { kind: "record_layer", ref: "ops.assurance_health_evidence" },
        evidence,
        failing_layers: empty<string>(),
        indeterminate_layers: empty<string>(),
        missing_layers: ASSURANCE_LAYERS.filter((layer) => evidence[layer]?.state === "missing"),
        unbindable_layers: ASSURANCE_LAYERS.filter((layer) => evidence[layer]?.state === "unbindable"),
        reasons: empty<string>(),
        impact: { scope_limited_to: { ...scope }, withdrawn_stages: ["act", "draft", "read"] },
        recovery: { required_evidence: [...ASSURANCE_LAYERS] },
      };
    },
    async getChanges(cursor: string | null = null, { since }: { since?: string } = {}) {
      pruneLeases();
      const fresh = eventsAfter(cursor).filter(
        (event) => cursor || !since || Date.parse(event.recorded_at) >= Date.parse(since),
      );
      return {
        events: fresh.map((e) => ({ ...e })),
        presence: [...leases.values()].map((p) => ({ ...p })),
        capture_sessions: empty(),
        cursor: cursorOf(events),
      };
    },

    async patchDealField({
      deal,
      field,
      value,
      base_event_id,
      seen_change_id,
      idempotency_key,
      change_reason,
    }: {
      deal: string;
      field: string;
      value: unknown;
      base_event_id?: string | null;
      seen_change_id?: number;
      idempotency_key: string;
      change_reason?: string | null;
    }) {
      return withIdem(idempotency_key, () => {
        if (seen_change_id !== undefined) guardDealSeen("patch-deal-field", getDealOrThrow(deal), seen_change_id);
        return applyFieldWrite({
          deal,
          field,
          value,
          base_event_id: base_event_id ?? null,
          actor: selfActor,
          verb: "patch-deal-field",
          change_reason,
        });
      });
    },

    /**
     * The deal-row write, guarded by the row's own version.
     *
     * It refuses exactly what the record layer refuses: a missing or wrong
     * `base_version`, and an outcome outside `deal_outcome_check`. A fixture
     * that took a fourth outcome, or took a stale base quietly, would let this
     * app ship a dialog the live verb bounces after the phase already moved.
     */
    async updateDeal({
      deal,
      base_version,
      fields,
      idempotency_key,
    }: {
      deal: string;
      base_version?: unknown;
      fields?: Record<string, unknown>;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const row = getDealOrThrow(deal);
        const patch = fields && typeof fields === "object" ? fields : {};
        if (!Number.isInteger(base_version)) {
          refuse("update-deal", "missing_base_version", {
            hint: "Re-read the deal and send the version it holds now.",
          });
        }
        if (Number(base_version) !== Number(row.version)) {
          refuse("update-deal", VERSION_CONFLICT, {
            deal,
            resolution: "re-read the deal and decide from what it holds now",
          });
        }
        if ("outcome" in patch) {
          if (typeof patch.outcome !== "string" || !DEAL_OUTCOMES.includes(patch.outcome)) {
            refuse("update-deal", "deal_outcome_check", { hint: "outcome is one of won, lost or paused" });
          }
          row.outcome = patch.outcome;
        }
        if ("closed_on" in patch) {
          const day = String(patch.closed_on || "").trim();
          if (!DAY.test(day)) refuse("update-deal", "invalid_closed_on", { hint: "closed_on is a calendar date" });
          row.closed_on = day;
        }
        if ("won_value" in patch) {
          const amount = Number(patch.won_value);
          if (!Number.isFinite(amount)) refuse("update-deal", "invalid_won_value", { hint: "won_value is a number" });
          row.won_value = amount;
        }
        row.version = Number(row.version) + 1;
        row.last_touch = nowIso().slice(0, 10);
        const e = pushEvent({
          actor: selfActor,
          verb: "update-deal",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: { ...patch },
        });
        pushHistory(deal, selfActor, "updated the deal record", e.recorded_at);
        return { ok: true, status: "ok", deal_id: deal, version: row.version, event: e };
      });
    },

    async setLead({
      deal,
      new_lead,
      base_version,
      idempotency_key,
    }: {
      deal: string;
      new_lead: string;
      base_version: number;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const row = getDealOrThrow(deal);
        guardVersion(row, base_version);
        if (!["joe", "dell"].includes(new_lead)) refuse("set-lead", "unknown_actor");
        const result = applyFieldWrite({
          deal,
          field: "owner",
          value: new_lead,
          base_event_id: lastFieldEvent.get(`${deal}|owner`) || null,
          actor: selfActor,
          verb: "set-lead",
        });
        return { ...result, ok: true, version: row.version };
      });
    },

    async resolveConflict({
      conflict_id,
      winner,
      idempotency_key,
    }: {
      conflict_id: string;
      winner: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const c = conflicts.get(conflict_id);
        if (!c) throw new Error(`unknown conflict ${conflict_id}`);
        const d = getDealOrThrow(c.deal);
        const chosen = winner === "a" ? c.a.value : c.pending_value;
        const actor = winner === "a" ? selfActor : c.pending_actor;
        const old =
          c.field === "operating_state"
            ? { state: d.operating_state, reason: d.parking_reason, note: d.parking_note }
            : d[c.field];
        if (c.field === "operating_state" && isOperatingStateValue(chosen)) {
          d.operating_state = chosen.state;
          d.parking_reason = chosen.state === "parked" ? (chosen.reason ?? null) : null;
          d.parking_note = chosen.state === "parked" ? chosen.note || null : null;
          d.parked_at = chosen.state === "parked" ? nowIso() : null;
          d.parked_by = chosen.state === "parked" ? actor : null;
        } else {
          d[c.field] = chosen;
        }
        if (d.account_client_id) d.version += 1;
        if (c.field !== "operating_state") d.last_touch = nowIso().slice(0, 10);
        const e = pushEvent({
          actor,
          verb: "resolve-conflict",
          subject_id: c.deal,
          field: c.field,
          old_value: old ?? null,
          new_value: chosen ?? null,
        });
        pushHistory(c.deal, actor, `resolved conflict on ${c.field}`, e.recorded_at);
        conflicts.delete(conflict_id);
        return { status: "ok", event: e };
      });
    },

    async recordDealItem({
      deal,
      title,
      due_on,
      bullets,
      source_ref,
      idempotency_key,
    }: {
      deal: string;
      title: string;
      due_on?: string | null;
      bullets: FixtureDealItemBullet[];
      source_ref?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const d = getDealOrThrow(deal);
        const source = source_ref || `app:deal-item:${idempotency_key}`;
        const existing = d.items?.find((item) => item.title === title && item.source_ref === source);
        const item: FixtureDealItem = existing || {
          id: uuidv4(),
          title,
          due_on: due_on || null,
          status: "open",
          bullets: structuredClone(bullets),
          source_ref: source,
        };
        if (!existing) {
          if (!d.items) d.items = [];
          d.items.push(item);
        }
        return { status: "ok", ok: true, item: structuredClone(item), rows_changed: existing ? 0 : 1 };
      });
    },
    async instructDealItem({
      deal,
      item_id,
      text,
      idempotency_key,
    }: {
      deal: string;
      item_id: string;
      text?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const item = getDealOrThrow(deal).items?.find((row) => row.id === item_id);
        if (!item || !text?.trim()) throw new Error("Item or instruction unavailable");
        item.bullets.push({ date: nowIso().slice(0, 10), kind: "status", text: text.trim() });
        return { ok: true, item: structuredClone(item) };
      });
    },
    async completeDealItem({
      deal,
      item_id,
      idempotency_key,
    }: {
      deal: string;
      item_id: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const item = getDealOrThrow(deal).items?.find((row) => row.id === item_id);
        if (!item) throw new Error("Item unavailable");
        item.status = "done";
        return { ok: true, item: structuredClone(item) };
      });
    },

    async answerBoardQuestion({
      board_id,
      question_id,
      base_version,
      answer_text,
      idempotency_key,
    }: {
      board_id: string;
      question_id: string;
      base_version: number;
      answer_text: string;
      idempotency_key: string;
    }) {
      if (
        board_id !== "calendar-agenda" ||
        !/^[0-9a-f]{16}$/.test(question_id) ||
        base_version !== 1 ||
        answer_text !== "Dismiss"
      ) {
        throw new Error("Invalid calendar answer");
      }
      return withIdem(idempotency_key, () => ({ ok: true, answer: { question_id, answer_text } }));
    },

    async logActivity({
      ref,
      kind,
      summary,
      occurred_at,
      idempotency_key,
    }: {
      ref: string;
      kind: string;
      summary?: string | null;
      occurred_at: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(ref);
        if (kind !== "meeting" || !String(summary || "").trim() || !Number.isFinite(Date.parse(occurred_at))) {
          throw new Error("Invalid activity");
        }
        pushHistory(ref, selfActor, `logged meeting: ${String(summary).trim()}`, nowIso());
        return { ok: true, activity_id: `a-${dealStore.noteSeq++}`, subject: { type: "deal", id: ref } };
      });
    },

    async addDealNote({
      deal,
      text,
      idempotency_key,
    }: {
      deal: string;
      text?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(deal);
        const t = String(text || "").trim();
        if (!t) throw new Error("empty note");
        const entry: ThreadEntry = {
          id: `n-${dealStore.noteSeq++}`,
          kind: "note",
          actor: selfActor,
          text: t,
          recorded_at: nowIso(),
        };
        ensureThread(deal).unshift(entry);
        const e = pushEvent({
          actor: selfActor,
          verb: "add-deal-note",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: t,
        });
        pushHistory(deal, selfActor, "added note", e.recorded_at);
        return { status: "ok", event: e };
      });
    },

    async addCriticalDate({
      deal,
      kind,
      due_on,
      source,
      idempotency_key,
    }: {
      deal: string;
      kind?: string | null;
      due_on?: string | null;
      source?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(deal);
        const k = String(kind || "").trim();
        const day = String(due_on || "").trim();
        const from = String(source || "").trim();
        if (!k) throw new Error("critical date kind required");
        if (!day) throw new Error("critical date due_on required");
        if (!from) throw new Error("critical date source required");
        const entry: CriticalDateEntry = {
          id: `cd-${dealStore.criticalDateSeq++}`,
          kind: k,
          label: k,
          due_on: day,
          date: day,
          source: from,
        };
        criticalDates.set(deal, [...(criticalDates.get(deal) || []), entry]);
        const e = pushEvent({
          actor: selfActor,
          verb: "add-critical-date",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: day,
        });
        pushHistory(deal, selfActor, `added critical date ${k}`, e.recorded_at);
        return { status: "ok", event: e, critical_date: entry };
      });
    },

    async setNextStep({
      deal,
      text,
      next_date,
      base_version,
      seen_change_id,
      seen_current_step,
      idempotency_key,
    }: {
      deal: string;
      text?: string | null;
      next_date?: string | null | undefined;
      base_version?: unknown;
      seen_change_id?: number;
      seen_current_step?: DealStepVersion | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const d = getDealOrThrow(deal);
        const engine = seen_change_id !== undefined;
        const owner = engine ? selfActor : d.owner;
        const steps = ordinaryFixtureSteps(d);
        const current = owner ? partnerDealStep({ next_actions: engine ? actionsFor(d) : steps }, owner) : null;
        if (engine) {
          guardDealSeen("set-next-step", d, seen_change_id);
          const proof = dealStepVersion(current);
          if (
            seen_current_step === undefined ||
            proof === undefined ||
            seen_current_step?.next_step_id !== proof?.next_step_id ||
            seen_current_step?.change_id !== proof?.change_id
          ) {
            refuse("set-next-step", VERSION_CONFLICT, { current_version: d.version }, 409);
          }
        } else guardVersion(d, base_version);
        const t = String(text || "").trim();
        if (!t) throw new Error("empty next step");
        const old = engine ? current?.description : d.next_step;
        archiveNextStep(deal, selfActor, old);
        const due_on = next_date === undefined ? (current?.due_on ?? null) : next_date;
        if (owner === d.owner) {
          d.next_step = t;
          if (next_date !== undefined) d.next_date = next_date || null;
        }
        d.last_touch = nowIso().slice(0, 10);
        d.version += 1;
        if (engine || nextSteps.has(deal)) {
          if (engine && current && d.email_actions) {
            d.email_actions = d.email_actions.filter((action) => action.id !== current.id);
          }
          const otherSteps = steps.filter((step) => step.owner !== owner);
          nextSteps.set(deal, [
            { id: `a-${deal}-${owner}`, owner, description: t, due_on, status: "open", change_id: d.version },
            ...otherSteps,
          ]);
        }
        const e = pushEvent({
          actor: selfActor,
          verb: "set-next-step",
          subject_id: deal,
          field: "next_step",
          old_value: old ?? null,
          new_value: t,
        });
        if (next_date !== undefined) {
          pushEvent({
            actor: selfActor,
            verb: "patch-deal-field",
            subject_id: deal,
            field: "next_date",
            old_value: null,
            new_value: next_date,
          });
        }
        pushHistory(deal, selfActor, `set next step to "${t}"`, e.recorded_at);
        return { status: "ok", event: e };
      });
    },

    async loopBoard({
      kind = "open_loop",
      status = "open",
      domain,
      blocker,
      owner,
      search,
      limit = 300,
    }: {
      kind?: string;
      status?: string | null;
      domain?: string | null;
      blocker?: string | null;
      owner?: string | null;
      search?: string | null;
      limit?: number;
    } = {}) {
      const rows = loops
        .filter(
          (row) =>
            row.kind === kind &&
            (!status || row.status === status) &&
            (!domain || row.domain === domain) &&
            (!blocker || row.blocker_class === blocker) &&
            (!owner || row.owner === owner) &&
            (!search || row.title.toLowerCase().includes(String(search).toLowerCase())),
        )
        .slice(0, Math.min(Number(limit) || 300, 300))
        .map(boardRow);
      return { count: rows.length, loops: rows };
    },

    ...(Array.isArray(seed.ranked_home?.items)
      ? {
          async rankedHomeCount() {
            return seed.ranked_home?.items?.length ?? 0;
          },
        }
      : {}),

    // Scenario totals are independent of the page limit.
    async sessionIdentity({
      query = null,
      limit = null,
      include_closed = false,
    }: {
      query?: string | null;
      limit?: number | null;
      include_closed?: boolean;
    } = {}) {
      refuseIfOutage("sessions", "read-session-identity");
      const text = typeof query === "string" ? query.trim().toLowerCase() : "";
      // No fixture session is closed.
      void include_closed;
      const { EXAMPLE_SESSION_ROWS, BRANCH_SESSION_ROWS } = await import("./example-sessions.ts");
      const rows = [...EXAMPLE_SESSION_ROWS, ...BRANCH_SESSION_ROWS];
      const matched =
        text.length === 0
          ? rows
          : rows.filter(
              (row) =>
                String(row.display_name).toLowerCase().includes(text) ||
                String(row.canonical_session_id).toLowerCase().includes(text),
            );
      if (text === "reverent") {
        return {
          ok: true,
          permission_filtered: true,
          total_seen: 4,
          total_returned: 0,
          sessions: empty<(typeof rows)[number]>(),
        };
      }
      if (matched.length === 0) {
        return {
          ok: true,
          permission_filtered: false,
          total_seen: 0,
          total_returned: 0,
          sessions: empty<(typeof rows)[number]>(),
        };
      }
      const capped = typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : 25;
      const page = matched.slice(0, capped);
      const seen = text.length === 0 ? 603 : matched.length;
      const visible = text.length === 0 ? 124 : matched.length;
      return {
        ok: true,
        permission_filtered: text.length === 0,
        total_seen: seen,
        total_returned: visible,
        sessions: page.map((row) => ({ ...row })),
      };
    },

    async commissionSplits() {
      return { partners: structuredClone(commissionSplitPlans()) };
    },

    async saveCommissionSplits(user: string, body: SplitSaveBody) {
      return withIdem(body.idempotency_key, () => {
        const splitPlans = commissionSplitPlans();
        const plan = splitPlans.find((candidate) => candidate.user === user);
        if (!plan) throw new Error("Unknown partner");
        if (body.base_version !== plan.base_version) {
          throw Object.assign(new Error("version_conflict"), { status: 409 });
        }
        const requested = body.brokerage;
        const brokerage =
          "name" in requested
            ? { party_id: uuidv4(), name: requested.name }
            : splitPlans.find((candidate) => candidate.brokerage?.party_id === requested.party_id)?.brokerage;
        if (!brokerage) throw new Error("Unknown brokerage");
        const { partner_user, partner_share, tiers } = body;
        const next = [...tiers]
          .reverse()
          .find((tier) => tier.from_volume !== null && Number(tier.from_volume) <= Number(plan.closed_volume));
        const base_version = (plan.base_version ?? 0) + 1;
        Object.assign(plan, {
          brokerage,
          partner_user,
          partner_share,
          tiers,
          next_agent_share: next?.agent_share ?? null,
          base_version,
        });
        globalThis.sessionStorage?.setItem(splitStorageKey, JSON.stringify(splitPlans));
        return { ok: true as const, base_version };
      });
    },

    // Revert requires the latest event for a BASED_FIELDS cell; otherwise refuse event_not_revertible
    // or newer_change_exists. Append a correction event and advance lastFieldEvent, preserving history.
    async revertDealField({ event_id, idempotency_key }: { event_id: string; idempotency_key: string }) {
      return withIdem(idempotency_key, () => {
        const event = events.find((e) => e.id === event_id);
        if (event?.subject_type !== "deal" || !event.field || !BASED_FIELDS.includes(event.field)) {
          const error: FixtureError = new Error("fixture revert-deal-field refused: event_not_revertible");
          error.payload = { error: "event_not_revertible", hint: "The server does not undo this kind of change." };
          throw error;
        }
        const latestId = lastFieldEvent.get(`${event.subject_id}|${event.field}`) || null;
        if (latestId !== event.id) {
          const error: FixtureError = new Error("fixture revert-deal-field refused: newer_change_exists");
          error.payload = {
            error: "newer_change_exists",
            hint: "Open the deal and review the newer value before changing it.",
          };
          throw error;
        }
        const d = getDealOrThrow(event.subject_id);
        if (event.field === "operating_state" && isOperatingStateValue(event.old_value)) {
          const prior = event.old_value;
          d.operating_state = prior.state;
          d.parking_reason = prior.reason || null;
          d.parking_note = prior.note || null;
          d.parked_at = prior.state === "parked" ? nowIso() : null;
          d.parked_by = prior.state === "parked" ? selfActor : null;
        } else {
          d[event.field] = event.old_value;
        }
        if (d.account_client_id) d.version += 1;
        const applied = pushEvent({
          actor: selfActor,
          verb: "revert-deal-field",
          subject_id: d.id,
          field: event.field,
          old_value: event.new_value,
          new_value: event.old_value,
        });
        return {
          ok: true,
          deal_id: d.id,
          field: event.field,
          reverted_event_id: event.id,
          old_value: event.new_value,
          new_value: event.old_value,
          event_id: applied.id,
          event_recorded_at: applied.recorded_at,
        };
      });
    },

    async listEmailProposals(args?: Parameters<EmailProposalsFixture["listEmailProposals"]>[0]) {
      return (await emails()).listEmailProposals(args);
    },
    async previewEmailNextStep(args: Parameters<EmailProposalsFixture["previewEmailNextStep"]>[0]) {
      return (await emails()).previewEmailNextStep(args);
    },
    async previewEmailDealProgress(args: Parameters<EmailProposalsFixture["previewEmailDealProgress"]>[0]) {
      return (await emails()).previewEmailDealProgress(args);
    },
    async previewEmailFiling(args: Parameters<EmailProposalsFixture["previewEmailFiling"]>[0]) {
      return (await emails()).previewEmailFiling(args);
    },
    async snoozeEmailProposal(args: Parameters<EmailProposalsFixture["snoozeEmailProposal"]>[0]) {
      return (await emails()).snoozeEmailProposal(args);
    },
    async handleEmailProposal(args: Parameters<EmailProposalsFixture["handleEmailProposal"]>[0]) {
      return (await emails()).handleEmailProposal(args);
    },
    async confirmEmailFiling(args: Parameters<EmailProposalsFixture["confirmEmailFiling"]>[0]) {
      return (await emails()).confirmEmailFiling(args);
    },
    async confirmEmailNextStep(args: Parameters<EmailProposalsFixture["confirmEmailNextStep"]>[0]) {
      return (await emails()).confirmEmailNextStep(args);
    },
    async confirmEmailDealProgress(args: Parameters<EmailProposalsFixture["confirmEmailDealProgress"]>[0]) {
      return (await emails()).confirmEmailDealProgress(args);
    },
    async dismissEmailProposal(args: Parameters<EmailProposalsFixture["dismissEmailProposal"]>[0]) {
      return (await emails()).dismissEmailProposal(args);
    },
    async editEmailDraft(args: Parameters<EmailProposalsFixture["editEmailDraft"]>[0]) {
      return (await emails()).editEmailDraft(args);
    },
    async submitEmailDraft(args: Parameters<EmailProposalsFixture["submitEmailDraft"]>[0]) {
      return (await emails()).submitEmailDraft(args);
    },
  };

  return opts.docContext === false ? client : observeDocClient(client);
}

export type FixtureClient = Awaited<ReturnType<typeof createFixtureClient>>;
