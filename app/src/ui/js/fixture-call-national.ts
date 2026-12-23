import { addDays } from "./calendar-model.ts";
import { columnBySlug } from "./pipeline-model.ts";
import { uuidv4 } from "./uuid.ts";

type CallNationalDeal = {
  id: string;
  name: string;
  owner: string | null;
  next_step: string | null;
  next_date: string | null;
  version: number;
  operating_state?: string;
  last_touch?: string | null;
  account_client_id?: string | null;
  account_owner?: string | null;
  client_id?: string | null;
  client_kind?: FixtureLocation["kind"];
  client_ref?: string | null;
  client_name?: string | null;
  market?: string | null;
  market_agent?: string | null;
  attention?: unknown;
};

export type FixtureAccount = { id: string; ref: string; name: string; owner: string; version: number };
export type FixtureLocation = { id: string; name: string; kind: "company" | "person" };

export type FixtureEvent = {
  id: string;
  recorded_at: string;
  actor: string;
  verb: string;
  subject_type: string;
  subject_id: string;
  field: string | null;
  old_value: unknown;
  new_value: unknown;
  change_reason: string | null;
  automatic: boolean;
  evidence_date: string | null;
  [field: string]: unknown;
};

export type CallOutcomeEntry = {
  session_id: string;
  reviewed?: boolean;
  applied: { candidate_id: string; undone_at?: string | null; [field: string]: unknown }[];
  [field: string]: unknown;
};

type ConfirmProposal = {
  id: string;
  label: string;
  deal_id: string;
  verb: string;
  args: Record<string, unknown>;
};

type ReviewSessionItem = {
  deal: string;
  disposition: string;
  note: string | null;
};

export type ReviewSession = {
  session_id: string;
  workspace_kind: string;
  account_client_id: string | null;
  started_at: string;
  ended_at?: string;
  status: string;
  items: ReviewSessionItem[];
};

export type FixtureAddDealArgs = {
  name?: string | null;
  client?: string | null;
  deal_type?: string | null;
  phase?: string | null;
  segment?: string | null;
  market?: string | null;
  lane?: string | null;
  owner?: string | null;
  notes?: string | null;
  reason?: string;
};

type FixtureCallNationalDeps<WriteResult, CreateResult> = {
  selfActor: string;
  partnerActor: string;
  deals: ReadonlyMap<string, CallNationalDeal>;
  accounts: Map<string, FixtureAccount>;
  leases: Map<string, { actor: string; deal_id: string; field: string; expires_at: string }>;
  lastFieldEvent: ReadonlyMap<string, string>;
  seedDemoDeals: boolean;
  seedLastCallAt?: string | undefined;
  seedAsOf?: string | undefined;
  callOutcomes?: CallOutcomeEntry[] | undefined;
  nowIso: () => string;
  getDealOrThrow: (id: string) => CallNationalDeal;
  withIdem: <T>(key: string | null | undefined, fn: () => T) => T;
  refuse: (verb: string, code: string, extra?: Record<string, unknown>, status?: number) => never;
  guardVersion: (row: { version: number }, baseVersion: unknown) => void;
  guardSeen: (verb: string, row: { version: number }, seen: number | undefined) => void;
  guardDealSeen: (verb: string, deal: CallNationalDeal, seen: number) => void;
  addDeal: (
    args: FixtureAddDealArgs,
    account: FixtureAccount,
    location?: FixtureLocation,
    agent?: string,
  ) => { deal: Pick<CallNationalDeal, "id" | "client_ref"> };
  createDeal: (args: { name: string; idempotency_key: string }) => Promise<CreateResult>;
  applyFieldWrite: (args: {
    deal: string;
    field: string;
    value: unknown;
    base_event_id: string | null;
    actor: string;
    verb: string;
  }) => WriteResult;
  pushEvent: (
    event: Pick<FixtureEvent, "actor" | "verb" | "subject_id" | "field" | "old_value" | "new_value">,
  ) => FixtureEvent;
  pushHistory: (deal: string, actor: string, summary: string, at?: string) => void;
  archiveNextStep: (deal: string, actor: string, old: string | null | undefined) => void;
};

const fixtureAccountId = "demo-account-001";

function empty<T = unknown>(): T[] {
  return [];
}

export function createFixtureCallNational<WriteResult, CreateResult>(
  deps: FixtureCallNationalDeps<WriteResult, CreateResult>,
) {
  const {
    selfActor,
    partnerActor,
    deals,
    accounts,
    leases,
    lastFieldEvent,
    seedDemoDeals,
    seedLastCallAt,
    seedAsOf,
    nowIso,
    getDealOrThrow,
    withIdem,
    guardVersion,
    guardSeen,
    guardDealSeen,
    addDeal,
    createDeal,
    applyFieldWrite,
    pushEvent,
    pushHistory,
    archiveNextStep,
  } = deps;
  const refuse: FixtureCallNationalDeps<WriteResult, CreateResult>["refuse"] = deps.refuse;
  if (!accounts.has(fixtureAccountId)) {
    accounts.set(fixtureAccountId, {
      id: fixtureAccountId,
      ref: "DEMO-ACCOUNT-001",
      name: "Demo National Practice",
      owner: "dell",
      version: 1,
    });
  }
  const marketAgents = ["Alex Morgan", "Taylor Reed", "Jordan Lee"];
  if (seedDemoDeals) {
    // Demonstrate that Salesforce-shaped records are not automatically active
    // transactions. These are fixture-only examples; production is never
    // changed from a name match.
    for (const id of ["d06", "d07", "d08"]) {
      const deal = deals.get(id);
      if (deal) {
        Object.assign(deal, {
          operating_state: "parked",
          parking_reason: "other",
          parking_note: "No reason given yet",
          parked_at: "2026-08-10T12:00:00Z",
          parked_by: "joe",
        });
      }
    }
    // Keep the local demo representative of the production information model:
    // one national-account portfolio, many market deals, no duplicate deal rows.
    [...deals.values()].slice(0, 5).forEach((d, index) => {
      Object.assign(d, {
        workspace_kind: "national_account",
        account_client_id: fixtureAccountId,
        account_client_ref: "DEMO-ACCOUNT-001",
        account_name: "Demo National Practice",
        account_owner: "dell",
        client_id: d.client_id || `demo-location-${d.id}`,
        client_ref: `DEMO-CLIENT-${String(index + 1).padStart(3, "0")}`,
        client_name: d.name,
        market_agent: index < 3 ? (marketAgents[index] ?? null) : null,
      });
    });
    [...deals.values()].slice(5).forEach((d) => {
      Object.assign(d, {
        workspace_kind: "team",
        account_client_id: null,
        account_name: null,
        client_ref: d.client_ref || null,
        client_name: d.client_name || d.name,
      });
    });
  }

  const extraParticipants = new Map<string, { role: string; name: string; party_id: string }[]>([
    [
      "d01",
      [
        { role: "client_contact", name: "Dr. Dana Ortiz", party_id: "demo-party-101" },
        { role: "referring_agent", name: "Sam Rivera", party_id: "demo-party-102" },
        { role: "listing_side", name: "Casey Nguyen · Demo Realty", party_id: "demo-party-103" },
      ],
    ],
  ]);
  const people = new Map<string, string>([
    ...marketAgents.map((name, index): [string, string] => [`demo-agent-${index + 1}`, name]),
    ...[...extraParticipants.values()].flat().map(({ party_id, name }): [string, string] => [party_id, name]),
  ]);
  const marketNames = new Set([...deals.values()].flatMap(({ market }) => (market ? [market] : [])));
  const markets = new Map([...marketNames].map((name, index): [string, string] => [`demo-market-${index + 1}`, name]));
  function fixtureLocations(accountId?: string): Map<string, FixtureLocation> {
    const locations = new Map<string, FixtureLocation>();
    for (const deal of deals.values()) {
      if (deal.client_id && deal.client_name && (!accountId || deal.account_client_id === accountId)) {
        locations.set(deal.client_id, {
          id: deal.client_id,
          name: deal.client_name,
          kind: deal.client_kind ?? "company",
        });
      }
    }
    return locations;
  }

  let pendingConfirms: ConfirmProposal[] = [];
  const callOutcomes: CallOutcomeEntry[] = structuredClone(deps.callOutcomes || []);

  let lastCallAt = seedLastCallAt || "2026-08-07T16:00:00Z";
  const asOf = seedAsOf || "2026-08-08";
  let confirmSeq = 1;
  let reviewSeq = 1;
  const reviewSessions = new Map<string, ReviewSession>();

  function reviewState() {
    return {
      open_session: [...reviewSessions.values()].find((s) => s.status === "open") || null,
      as_of: asOf,
      last_call_at: lastCallAt,
    };
  }

  function accountSummaries(eligible: CallNationalDeal[], today: string) {
    return [...accounts.values()].map(({ id, ref, name, owner, version }) => {
      const national = eligible.filter((d) => d.account_client_id === id);
      const activeNational = national.filter((d) => d.operating_state === "active");
      return {
        account_client_id: id,
        account_client_ref: ref,
        account_name: name,
        account_owner: owner,
        base_version: version,
        client_version: version,
        open_deals: activeNational.length,
        attention_deals: activeNational.filter((d) => d.attention).length,
        overdue_deals: activeNational.filter((d) => d.next_date && d.next_date < today).length,
        stale_deals: activeNational.filter((d) => !d.last_touch || d.last_touch <= addDays(today, -14)).length,
        parked_deals: national.length - activeNational.length,
        last_review_at: lastCallAt,
      };
    });
  }

  function participantsFor(deal: string) {
    return extraParticipants.get(deal) ?? [];
  }

  function defaultNationalAccount() {
    return accounts.get(fixtureAccountId);
  }

  async function resolveConfirm({
    proposal_id,
    accept,
    idempotency_key,
  }: {
    proposal_id: string;
    accept: boolean;
    idempotency_key: string;
  }) {
    return withIdem(idempotency_key, () => {
      const idx = pendingConfirms.findIndex((p) => p.id === proposal_id);
      if (idx < 0) return { status: "ok", event: null };
      const p = pendingConfirms[idx];
      if (!p) return { status: "ok", event: null };
      pendingConfirms.splice(idx, 1);
      if (!accept) {
        return {
          status: "ok",
          event: pushEvent({
            actor: selfActor,
            verb: "skip-confirm",
            subject_id: p.deal_id,
            field: null,
            old_value: null,
            new_value: p.id,
          }),
        };
      }
      if (p.verb === "patch-deal-field") {
        const deal = String(p.args.deal ?? "");
        const field = String(p.args.field ?? "");
        return applyFieldWrite({
          deal,
          field,
          value: p.args.value,
          base_event_id: lastFieldEvent.get(`${deal}|${field}`) || null,
          actor: selfActor,
          verb: "patch-deal-field",
        });
      }
      if (p.verb === "set-next-step") {
        const deal = String(p.args.deal ?? "");
        const text = String(p.args.text ?? "");
        const d = getDealOrThrow(deal);
        const old = d.next_step;
        archiveNextStep(deal, selfActor, old);
        d.next_step = text;
        d.last_touch = nowIso().slice(0, 10);
        const e = pushEvent({
          actor: selfActor,
          verb: "set-next-step",
          subject_id: deal,
          field: "next_step",
          old_value: old,
          new_value: text,
        });
        pushHistory(deal, selfActor, `set next step to "${text}"`, e.recorded_at);
        return { status: "ok", event: e };
      }
      if (p.verb === "create-deal") {
        return createDeal({
          name: String(p.args.name ?? ""),
          idempotency_key: uuidv4(),
        });
      }
      return { status: "ok", event: null };
    });
  }

  const client = {
    async startReview({
      workspace_kind,
      account_client_id,
      idempotency_key,
    }: {
      workspace_kind: string;
      account_client_id?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session: ReviewSession = {
          session_id: `review-${reviewSeq++}`,
          workspace_kind,
          account_client_id: account_client_id || null,
          started_at: nowIso(),
          status: "open",
          items: [],
        };
        reviewSessions.set(session.session_id, session);
        return { ok: true, ...session };
      });
    },

    async reviewDeal({
      session_id,
      deal,
      disposition,
      note,
      idempotency_key,
    }: {
      session_id: string;
      deal: string;
      disposition: string;
      note?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session = reviewSessions.get(session_id);
        if (session?.status !== "open") throw new Error("review session is not open");
        session.items = session.items.filter((i) => i.deal !== deal);
        session.items.push({ deal, disposition, note: note || null });
        return { ok: true, session_id, deal_id: deal, disposition };
      });
    },

    async endReview({
      session_id,
      status = "completed",
      idempotency_key,
    }: {
      session_id: string;
      status?: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session = reviewSessions.get(session_id);
        if (!session) throw new Error(`unknown review session ${session_id}`);
        session.status = status;
        session.ended_at = nowIso();
        lastCallAt = session.ended_at;
        return {
          ok: true,
          session_id,
          status,
          reviewed: session.items.filter((i) => i.disposition === "reviewed").length,
          skipped: session.items.filter((i) => i.disposition === "skipped").length,
        };
      });
    },

    async getMarketDealChoices(accountId: string) {
      return {
        markets: [...markets],
        locations: [...fixtureLocations(accountId).values()].map(({ id, name }): [string, string] => [id, name]),
      };
    },

    async searchPeople(query: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const needle = query.trim().toLowerCase();
      return needle ? [...people].filter(([, name]) => name.toLowerCase().includes(needle)) : [];
    },

    async setMarketAgent(
      args: { deal: string; idempotency_key?: string } & (
        | { agent_party_id: string | null; seen_change_id: number }
        | { agent_name?: string | null; market?: string | null; base_version?: unknown }
      ),
    ) {
      return withIdem(args.idempotency_key ?? uuidv4(), () => {
        const d = getDealOrThrow(args.deal);
        if ("agent_party_id" in args) {
          guardDealSeen("set-market-agent", d, args.seen_change_id);
          const name = args.agent_party_id === null ? null : people.get(args.agent_party_id);
          if (name === undefined) refuse("set-market-agent", "not_found", {}, 404);
          d.market_agent = name;
        } else {
          guardVersion(d, args.base_version);
          d.market_agent = args.agent_name ?? null;
          if (args.market) d.market = args.market;
        }
        d.version += 1;
        return { ok: true, deal_id: d.id, market_agent: d.market_agent };
      });
    },

    async setNationalAccountOwner({
      account_client_id,
      owner,
      base_version,
      idempotency_key,
    }: {
      account_client_id: string;
      owner: string;
      base_version: number;
      idempotency_key?: string;
      next_deal_save?: boolean;
    }) {
      return withIdem(idempotency_key ?? uuidv4(), () => {
        const account = accounts.get(account_client_id);
        if (!account) refuse("set-national-account-owner", "not_found", {}, 404);
        guardSeen("set-national-account-owner", account, base_version);
        if (account.owner === owner) return { ok: true, account_client_id, owner };
        account.owner = owner;
        account.version += 1;
        for (const d of deals.values()) if (d.account_client_id === account_client_id) d.account_owner = owner;
        return { ok: true, account_client_id, owner };
      });
    },

    async createNationalAccount({
      name,
      owner,
      company_id,
      force_new,
      idempotency_key,
    }: {
      name: string;
      owner: string;
      company_id?: string;
      force_new?: boolean;
      idempotency_key?: string;
      next_deal_save?: boolean;
    }) {
      return withIdem(idempotency_key ?? uuidv4(), () => {
        const locations = fixtureLocations();
        const label = name.trim();
        if (company_id && accounts.has(company_id)) {
          refuse("create-national-account", "already_national_account", {}, 409);
        }
        const company = company_id ? locations.get(company_id) : undefined;
        if (company_id && company?.kind !== "company") refuse("create-national-account", "not_found", {}, 404);
        if (!company_id && !force_new) {
          const companies = new Map(
            [...locations.values()]
              .filter((location) => location.kind === "company")
              .map(({ id, name }) => [id, { id, name, is_national_account: false }]),
          );
          for (const { id, name } of accounts.values()) companies.set(id, { id, name, is_national_account: true });
          const candidates = [...companies.values()].filter(({ name }) => name.toLowerCase() === label.toLowerCase());
          if (candidates.length) return { needs_confirm: true, candidates };
        }
        const id = company?.id ?? `demo-account-${uuidv4()}`;
        const accountName = company?.name ?? label;
        accounts.set(id, { id, ref: id, name: accountName, owner, version: 1 });
        return { ok: true, account_client_id: id, account_client_ref: id, name: accountName, owner };
      });
    },

    async createNationalMarketDeal(
      args: { account_client_id?: string; phase?: string | null; idempotency_key?: string } & (
        | ({
            next_deal_save?: boolean;
            name: string;
            market_id: string;
            owner: string | null;
            reason?: string;
            market_agent_id?: string;
          } & ({ client_id: string } | { new_location: Omit<FixtureLocation, "id"> }))
        | {
            deal_name?: string | null;
            client_name?: string | null;
            deal_type?: string | null;
            segment?: string | null;
            market?: string | null;
          }
      ),
    ) {
      return withIdem(args.idempotency_key ?? uuidv4(), () => {
        const account = accounts.get(args.account_client_id ?? fixtureAccountId);
        if (!account) refuse("create-national-market-deal", "not_found", {}, 404);
        let result: ReturnType<typeof addDeal>;
        if ("market_id" in args) {
          const market = markets.get(args.market_id);
          const agent = args.market_agent_id ? people.get(args.market_agent_id) : undefined;
          const location =
            "client_id" in args
              ? fixtureLocations(account.id).get(args.client_id)
              : { ...args.new_location, id: `demo-location-${uuidv4()}`, name: args.new_location.name.trim() };
          if (!market || !location?.name || (args.market_agent_id && !agent)) {
            refuse("create-national-market-deal", "not_found", {}, 404);
          }
          result = addDeal(
            {
              name: args.name,
              phase: columnBySlug(args.phase)?.value ?? args.phase ?? null,
              owner: args.owner,
              deal_type: "Startup",
              market,
              ...(args.reason && { reason: args.reason }),
            },
            account,
            location,
            agent,
          );
        } else {
          result = addDeal(
            {
              name: args.deal_name ?? null,
              client: args.client_name ?? null,
              deal_type: args.deal_type || "Startup",
              phase: args.phase || "On Deck",
              segment: args.segment ?? null,
              market: args.market ?? null,
            },
            account,
          );
        }
        return { ok: true, deal_id: result.deal.id, client_ref: result.deal.client_ref, account_client_id: account.id };
      });
    },

    async getPendingConfirms() {
      return { proposals: pendingConfirms.map((p) => ({ ...p })) };
    },

    async getCallContext({ deal_ids }: { deal_ids?: string[] }) {
      const wanted = new Set(deal_ids || []);
      return {
        deals: [...deals.values()]
          .filter((deal) => wanted.has(deal.id) && (deal.operating_state || "active") === "active")
          .map((deal) => ({
            id: deal.id,
            name: deal.name,
            owner: deal.owner || null,
            operating_state: "active",
            participants: empty(),
          })),
      };
    },

    async resolvePostCallCandidate({
      candidate_id,
      accept,
      idempotency_key,
    }: {
      candidate_id: string;
      accept: boolean;
      idempotency_key: string;
    }) {
      return resolveConfirm({ proposal_id: candidate_id, accept, idempotency_key });
    },

    async readCallOutcomes() {
      return {
        schema_version: "call-outcomes.v1",
        send: false,
        calls: callOutcomes.filter((call) => !call.reviewed).map((call) => structuredClone(call)),
      };
    },

    async undoCallChange({ candidate_id }: { candidate_id: string }) {
      const change = callOutcomes.flatMap((call) => call.applied).find((item) => item.candidate_id === candidate_id);
      if (!change) throw Object.assign(new Error("Unknown call change."), { payload: { error: "not_found" } });
      change.undone_at ||= new Date().toISOString();
      return { ok: true, candidate_id, undone: true };
    },

    async reviewCallOutcome({ session_id }: { session_id: string }) {
      const call = callOutcomes.find((item) => item.session_id === session_id);
      if (call) call.reviewed = true;
      return { ok: true, session_id, reviewed: true };
    },

    resolveConfirm,

    async simulatePartnerCall() {
      const steps: { at: number; run: () => void }[] = [];
      const closingDemo = getDealOrThrow("d05");
      const diligenceDemo = getDealOrThrow("d20");

      steps.push({
        at: 400,
        run: () => {
          const expires = new Date(Date.now() + 12000).toISOString();
          leases.set(`${partnerActor}|d05|next_step`, {
            actor: partnerActor,
            deal_id: "d05",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      steps.push({
        at: 1500,
        run: () => {
          const expires = new Date(Date.now() + 10000).toISOString();
          leases.set(`${partnerActor}|d05|next_step`, {
            actor: partnerActor,
            deal_id: "d05",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      steps.push({
        at: 3300,
        run: () => {
          const old = closingDemo.next_step;
          archiveNextStep("d05", partnerActor, old);
          closingDemo.next_step = "Synthetic signature received";
          closingDemo.next_date = "2026-02-01";
          closingDemo.last_touch = nowIso().slice(0, 10);
          pushEvent({
            actor: partnerActor,
            verb: "set-next-step",
            subject_id: "d05",
            field: "next_step",
            old_value: old,
            new_value: closingDemo.next_step,
          });
          pushEvent({
            actor: partnerActor,
            verb: "patch-deal-field",
            subject_id: "d05",
            field: "next_date",
            old_value: "2026-08-09",
            new_value: "2026-02-01",
          });
          pushHistory("d05", partnerActor, "set synthetic next step");
          leases.delete(`${partnerActor}|d05|next_step`);
        },
      });

      steps.push({
        at: 5000,
        run: () => {
          void diligenceDemo;
          const expires = new Date(Date.now() + 8000).toISOString();
          leases.set(`${partnerActor}|d20|next_step`, {
            actor: partnerActor,
            deal_id: "d20",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      // call ended: distill proposals (nothing writes without a tap)
      steps.push({
        at: 7200,
        run: () => {
          pendingConfirms = [
            {
              id: `p-${confirmSeq++}`,
              label: "Demo Family Clinic → phase Closed?",
              deal_id: "d05",
              verb: "patch-deal-field",
              args: { deal: "d05", field: "phase", value: "Closed" },
            },
            {
              id: `p-${confirmSeq++}`,
              label: 'Demo Specialty Clinic → next step "accept the sample term"?',
              deal_id: "d23",
              verb: "set-next-step",
              args: { deal: "d23", text: "accept the sample term" },
            },
            {
              id: `p-${confirmSeq++}`,
              label: 'New deal "Demo Wellness Practice" - create?',
              deal_id: "",
              verb: "create-deal",
              args: { name: "Demo Wellness Practice" },
            },
          ];
        },
      });

      steps.push({
        at: 12500,
        run: () => {
          for (const k of [...leases.keys()]) {
            if (k.startsWith(`${partnerActor}|`)) leases.delete(k);
          }
        },
      });

      return { steps };
    },

    async readDealUpdateReviews() {
      return { schema_version: "deal-update-reviews.v1", proposals: empty() };
    },
    async reviewDealUpdate() {
      throw Object.assign(new Error("Assessment not found"), { payload: { error: "assessment_not_found" } });
    },
  };

  return { client, accountSummaries, reviewState, participantsFor, defaultNationalAccount };
}
