import { businessDay } from "../src/ui/js/business-date.ts";
import { PHASES } from "../src/ui/js/client.ts";
import { createFixtureClient, createFixtureDealStore, type FixtureClient } from "../src/ui/js/fixture-client.ts";
import { createInvoiceFixture, invoiceTrackerFixture } from "../src/ui/js/invoice-tracker-fixture.ts";
import { PAGE_SIZE, parseViewState } from "../src/ui/js/workspace-business-model.ts";
import worker from "../src/worker.ts";
import { homeReminder, homeReminderDashboard } from "../test/fixtures/home-reminder.ts";
import { relationshipsAnswer } from "../test/fixtures/relationships.synthetic.ts";
import { directoryFixture } from "../test/fixtures/vendor-directory.synthetic.ts";
import {
  emptyQuietFollowUps,
  detail as leadDetail,
  id as leadId,
  workspace as leadWorkspace,
} from "../test/leads-workspace-fixture.ts";

type Identity = { namespace: string; viewer: string };
type ToolArguments = Record<string, unknown>;
type ToolCall = { id?: unknown; method?: unknown; params: { name: string; arguments?: ToolArguments } };
type SeedRequest = { namespace?: unknown; variant?: string; viewer?: string; reset?: boolean };
type Asset = { body: BodyInit | null; status?: number; headers?: Record<string, string>; contentType: string };
type Side = { actor: string; value: unknown };
type Conflict = { conflict_id: string; deal: string; field: string; a: Side; b: Side };
type WriteResult = { ok?: unknown; status?: unknown; conflict?: Conflict; [field: string]: unknown };
type DirectoryRow = { id: string; name: string; owner_label: string; [field: string]: unknown };
type DirectoryRead = {
  rows: DirectoryRow[];
  record: DirectoryRow;
  source: { correlation_id: string };
  [field: string]: unknown;
};
type State = ReturnType<typeof makeState>;
type InvoicePayment = Parameters<State["invoices"]["markInvoicePaid"]>[0];

const cookieName = "doctorcre_qa";
const now = () => new Date().toISOString();
const phases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
function refusal(code: string): never {
  throw Object.assign(new Error(code), { payload: { error: code } });
}
const namespaceValid = (name: unknown): name is string =>
  typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(name);
// directoryFixture answers the engine's directory read for the URL it is given.
const directoryPayload = (url: string) => directoryFixture(url) as DirectoryRead;
const phaseLabel = (value: unknown) => (typeof value === "string" ? PHASES[phases.indexOf(value)] || value : value);
function cycled<Row>(rows: readonly Row[], index: number): Row {
  const row = rows[index % rows.length];
  if (row === undefined) throw new Error("fixture template is empty");
  return row;
}
// Fixture operations are looked up by the tool name the App sends.
async function perform<Result>(client: FixtureClient, method: string, input: unknown): Promise<Result> {
  const operation: unknown = Reflect.get(client, method);
  if (typeof operation !== "function") refusal("fixture_operation_unavailable");
  return Reflect.apply(operation, client, [input]);
}

function directoryRead(url: URL, state: State, viewer: string, namespace: string) {
  const match = url.pathname.match(/^\/api\/v1\/business\/(clients|vendors)(?:\/([^/]+))?$/);
  if (!match) return null;
  const [, dataset, id] = match;
  if (!dataset) return null;
  if (dataset === "vendors" && id === "summary") return json(directoryFixture(url.href));
  const fixtureUrl = new URL(`/api/v1/business/${dataset}`, url);
  // Like the engine, a vendor category or a markets read answers every vendor in one page.
  const whole =
    dataset === "vendors" && !id && ["category", "no_category", "markets"].some((key) => url.searchParams.get(key));
  if (whole) fixtureUrl.searchParams.set("markets", "true");
  const all =
    state.variant === "empty"
      ? []
      : Array.from(
          { length: 3 },
          (_, i) => directoryPayload(`${fixtureUrl}${whole ? "&" : "?"}page=${i + 1}`).rows,
        ).flat();
  if (id) {
    if (!all.some((row) => row.id === id)) return json({ error: "record_not_found" }, 404);
    const payload = directoryPayload(url.href);
    payload.viewer = viewer;
    payload.record.owned_by_viewer = payload.record.owner_label.toLowerCase() === viewer;
    payload.source.correlation_id = `synthetic-${namespace}-${dataset}`;
    return json(payload);
  }
  const view = parseViewState(`/${dataset}`, url.search);
  if (!view) throw new Error(`no directory view for ${dataset}`);
  const { query } = view;
  const payload = directoryPayload(url.href);
  const rows = all.filter(
    (row) =>
      (query.scope !== "mine" || row.owner_label.toLowerCase() === viewer) &&
      (query.owner === "all" || row.owner_label.toLowerCase() === query.owner) &&
      (!query.q || row.name.toLowerCase().includes(query.q.toLowerCase())) &&
      (!query.territory || row.territory === query.territory) &&
      (dataset === "clients"
        ? !query.status || row.recorded_status === query.status
        : (!query.category || row.recorded_category === query.category) &&
          (!query.stage || row.recorded_stage === query.stage) &&
          (!query.disposition || row.recorded_disposition === query.disposition)),
  );
  const sortField =
    query.sort === "recent" ? "updated_at" : query.sort.startsWith("last_deal") ? "last_deal_at" : query.sort;
  const descending = query.sort === "recent" || query.sort === "last_deal_desc";
  rows.sort(
    (a, b) =>
      (descending ? -1 : 1) * String(a[sortField] || "").localeCompare(String(b[sortField] || "")) ||
      a.name.localeCompare(b.name),
  );
  const size = whole ? Math.max(rows.length, 1) : PAGE_SIZE;
  payload.viewer = viewer;
  payload.total = rows.length;
  payload.page_size = size;
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  payload.page_count = pageCount;
  payload.out_of_range = query.page > pageCount;
  payload.rows = rows
    .slice((query.page - 1) * size, query.page * size)
    .map((row) => ({ ...row, owned_by_viewer: row.owner_label.toLowerCase() === viewer }));
  payload.facets =
    dataset === "clients"
      ? { statuses: [{ slug: "active", label: "Active" }], types: [{ slug: "practice", label: "Practice" }] }
      : {
          categories: [
            { slug: "banker", label: "Banking" },
            { slug: "architect", label: "Architecture" },
          ],
          stages: [{ slug: "warm", label: "Warm" }],
          dispositions: [{ slug: "active", label: "Active" }],
          territories: [
            { slug: "Demo North", label: "Demo North" },
            { slug: "Demo South", label: "Demo South" },
          ],
        };
  payload.source.correlation_id = `synthetic-${namespace}-${dataset}`;
  return json(payload);
}

function makeState(variant: string) {
  const count = variant === "empty" ? 0 : variant === "large" ? 160 : 16;
  const today = new Date().toISOString().slice(0, 10);
  const deals = Array.from({ length: count }, (_, i) => ({
    id: `qa-deal-${i + 1}`,
    name: `Demo ${i % 2 ? "Owner Two" : "Owner One"} ${["Dental Relocation", "Primary Care Renewal", "Ortho Expansion", "Surgical Purchase"][i % 4]} ${String(i + 1).padStart(3, "0")}`,
    type: ["relocation", "renewal", "expansion", "purchase"][i % 4],
    phase: phases[i % phases.length],
    owner: i % 2 ? "dell" : "joe",
    attention: i < 8 || i % 5 === 0 ? { reason: "A next step is late.", since: today } : null,
    last_touch: today,
    next_step: `Review synthetic ${i % 2 ? "lease terms" : "property shortlist"}`,
    next_date: today,
    segment: "Dental",
    market: ["Pensacola", "Mobile", "Gulf Breeze", "Destin"][i % 4],
    lane: "territory",
    workspace_kind: "team",
    operating_state: "active",
    parking_reason: null,
    parking_note: null,
    version: 1,
    field_base: {},
    invoiced_on: null,
    client_name: `Demo Practice ${i + 1}`,
  }));
  const template = leadWorkspace().leads;
  const leads = Array.from(
    { length: variant === "empty" ? 0 : variant === "large" ? 180 : template.length },
    (_, i) => ({
      ...structuredClone(cycled(template, i)),
      id: leadId(i + 1),
      party_id: leadId(i + 1000),
      registry_ref: `L-${i + 1}`,
      name: `Demo Lead ${String(i + 1).padStart(3, "0")}`,
      doctor_name: `Dr. Demo ${i + 1}`,
      owner: i % 3 === 0 ? "joe" : i % 3 === 1 ? "dell" : null,
      created_at: now(),
      first_seen_at: now(),
      score: 95 - (i % 70),
    }),
  );
  const invoiceRows = invoiceTrackerFixture(today).entries;
  const entries =
    variant === "empty"
      ? []
      : variant === "large"
        ? Array.from({ length: 120 }, (_, i) => ({
            ...structuredClone(cycled(invoiceRows, i)),
            deal_id: `qa-invoice-deal-${i + 1}`,
            name: `Demo Invoice Practice ${i + 1}`,
            commission_id:
              cycled(invoiceRows, i).commission_id === null
                ? null
                : `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
            owner: i % 2 ? "dell" : "joe",
          }))
        : invoiceRows;
  return {
    variant,
    dealStore: createFixtureDealStore({ deals }),
    leads,
    invoices: createInvoiceFixture({ entries }),
    clients: new Map<string, FixtureClient>(),
  };
}

export function createQaDispatcher({
  seed,
  assets: snapshot,
}: {
  seed: unknown;
  assets: Map<string, Asset>;
}): (request: Request) => Promise<Response> {
  const namespaces = new Map<string, State>();
  const identities = new Map<string | undefined, Identity>();
  const stateFor = (namespace: string) => {
    const state = namespaces.get(namespace) ?? makeState("realistic");
    namespaces.set(namespace, state);
    return state;
  };
  const sessionKey = (request: Request) => {
    const cookie = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`));
    return cookie?.slice(cookieName.length + 1);
  };
  const identify = (request: Request) => identities.get(sessionKey(request));
  async function fallback(state: State, viewer: string) {
    let client = state.clients.get(viewer);
    if (!client) {
      client = await createFixtureClient({
        selfActor: viewer,
        dealStore: state.dealStore,
        seedUrl: `data:application/json,${encodeURIComponent(JSON.stringify(seed))}`,
      });
      state.clients.set(viewer, client);
    }
    return client;
  }
  async function call(state: State, viewer: string, name: string, args: ToolArguments): Promise<unknown> {
    const client = await fallback(state, viewer);
    if (name === "deal-room-board")
      return { ...(await client.getBoard()), schema_version: "local-deals-board.v2", accounts: [], as_of: now() };
    if (name === "read-home-agenda")
      return {
        schema_version: "home-agenda.v1",
        actor: viewer,
        deals: structuredClone([...state.dealStore.deals.values()]).map((deal) => ({
          ...deal,
          critical_dates: structuredClone(state.dealStore.criticalDates.get(deal.id) || []),
          next_actions: [
            {
              id: `action-${deal.id}`,
              owner: deal.owner,
              description: deal.next_step,
              due_on: deal.next_date,
              status: "open",
              hold_until: null,
            },
          ],
        })),
      };
    if (name === "read-post-call-followups")
      return { schema_version: "post-call-followups.v1", candidates: [], send: false };

    if (name === "get-deal-room") {
      const { deal, history, ...detail } = await client.getDeal(typeof args.deal === "string" ? args.deal : "");
      const changes = await client.getChanges(null);
      return {
        ...deal,
        ...detail,
        deal_id: deal.id,
        base_version: deal.version,
        critical_dates: structuredClone(state.dealStore.criticalDates.get(deal.id) || []),
        events: changes.events.filter((event) => event.subject_id === deal.id),
      };
    }
    if (name === "new-deal") {
      const strOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
      const rawPhase = phaseLabel(args.phase);
      const result = await client.createDeal({
        name: strOrNull(args.name),
        client: strOrNull(args.client),
        deal_type: strOrNull(args.deal_type),
        phase: typeof rawPhase === "string" ? rawPhase : null,
        segment: strOrNull(args.segment),
        market: strOrNull(args.city),
        lane: strOrNull(args.lane),
        owner: strOrNull(args.owner),
        notes: strOrNull(args.notes),
        idempotency_key: typeof args.idempotency_key === "string" ? args.idempotency_key : "",
      });
      return { deal_id: result.deal.id };
    }
    if (
      [
        "patch-deal-field",
        "set-next-step",
        "add-deal-note",
        "add-critical-date",
        "update-deal",
        "set-lead",
        "resolve-conflict",
        "presence-lease",
      ].includes(name)
    ) {
      const method = name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      const result = await perform<WriteResult>(
        client,
        method,
        name === "patch-deal-field" && args.field === "phase" ? { ...args, value: phaseLabel(args.value) } : args,
      );
      const { conflict } = result;
      if (result.status === "conflict" && conflict) {
        return {
          ok: false,
          conflict: {
            id: conflict.conflict_id,
            deal_id: conflict.deal,
            field: conflict.field,
            actor_a: conflict.a.actor,
            value_a: conflict.a.value,
            actor_b: conflict.b.actor,
            value_b: conflict.b.value,
          },
        };
      }
      return { ...result, ok: result.ok === true || result.status === "ok" };
    }
    if (name === "read-invoice-tracker") return { ...(await state.invoices.getInvoiceTracker()), actor: viewer };
    if (name === "record-commission-receipt") {
      // The App's invoice tracker sends this tool the commission payment to record.
      return state.invoices.markInvoicePaid(args as InvoicePayment);
    }
    if (name === "lead-board")
      return {
        schema_version: "lead-workspace.v1",
        generated_at: now(),
        last_search_at: null,
        leads: structuredClone(state.leads),
        detail: args.lead_id ? leadDetail(state.leads.find((row) => row.id === args.lead_id)) : null,
      };
    if (name === "quiet-follow-ups") return emptyQuietFollowUps();
    if (name === "capture-queue") return { candidates: [] };
    if (["claim-lead", "update-lead"].includes(name)) refusal("fixture_operation_unavailable");
    const overrides: Record<string, string> = {
      "read-session-identity": "sessionIdentity",
      "read-dispatch-history": "dispatchHistory",
      "read-room": "roomTurns",
      "read-room-queue": "roomQueue",
      "read-notification-preferences": "notificationPreferences",
      "read-doc-outcome-cards": "docOutcomeCards",
      "list-my-codex-sessions": "codexSessions",
      "start-deal-review": "startReview",
      "end-deal-review": "endReview",
      "review-deal": "reviewDeal",
    };
    const method = overrides[name] || name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    return perform(client, method, args);
  }
  async function fixtureBackend(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const identity = identify(request);
    if (url.pathname === "/auth/signout") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      if (!identity) return json({ error: "not_authenticated" }, 401);
      if (
        request.headers.get("origin") !== url.origin ||
        request.headers.get("sec-fetch-site") !== "same-origin" ||
        request.headers.get("x-carr-csrf") !== `synthetic-qa-${identity.viewer}`
      )
        return json({ error: "forbidden", reason: "csrf_mismatch" }, 403);
      identities.delete(sessionKey(request));
      return new Response(null, {
        status: 302,
        headers: {
          location: `${url.origin}/`,
          "set-cookie": `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
        },
      });
    }
    if (url.pathname === "/auth/logout")
      return new Response(null, {
        status: 302,
        headers: { location: "/auth/login", "set-cookie": `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` },
      });
    if (url.pathname === "/auth/login")
      return new Response(
        "<!doctype html><title>Fixture sign in</title><h1>Fixture sign in required</h1><p>Synthetic identities are created by the QA setup fixture.</p>",
        { headers: { "content-type": "text/html" } },
      );
    if (!identity)
      return url.pathname === "/mcp" ||
        url.pathname === "/auth/session" ||
        url.pathname.startsWith("/api/") ||
        url.pathname === "/pipeline/changes"
        ? json({ error: "not_authenticated" }, 401)
        : new Response(null, {
            status: 302,
            headers: { location: `/auth/login?return_to=${encodeURIComponent(url.pathname + url.search)}` },
          });
    const { viewer, namespace } = identity;
    const state = stateFor(namespace);
    if (url.pathname === "/api/system-work/session")
      return request.method === "GET"
        ? json({ actor: { slug: viewer } })
        : json({ error: "fixture_method_unavailable" }, 405);
    if (url.pathname === "/mcp") {
      let input: ToolCall;
      try {
        input = await request.json();
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      if (input.method !== "tools/call")
        return json({ jsonrpc: "2.0", id: input.id, error: { code: -32601, message: "Method not found" } });
      try {
        return json({
          jsonrpc: "2.0",
          id: input.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(await call(state, viewer, input.params.name, input.params.arguments || {})),
              },
            ],
          },
        });
      } catch (error) {
        return json({
          jsonrpc: "2.0",
          id: input.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  (error instanceof Error && "payload" in error ? error.payload : undefined) || {
                    error: error instanceof Error ? error.message : undefined,
                  },
                ),
              },
            ],
          },
        });
      }
    }
    if (url.pathname === "/api/engine/deals/filing-options" && request.method === "GET")
      return json(await (await fallback(state, viewer)).getFilingDeals());
    if (url.pathname === "/pipeline/changes")
      return json(await (await fallback(state, viewer)).getChanges(url.searchParams.get("cursor")));
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return json({ actor: { slug: viewer }, csrf_token: `synthetic-qa-${viewer}` });
    const directory = directoryRead(url, state, viewer, namespace);
    if (directory) return request.method === "GET" ? directory : json({ error: "fixture_method_unavailable" }, 405);
    const relationships = relationshipsAnswer(url.href, state.variant === "empty" ? [] : undefined);
    if (relationships) return json(relationships.json, relationships.status);
    if (url.pathname.startsWith("/api/")) return json({ error: "fixture_endpoint_unavailable" }, 404);
    return new Response(null, { status: 200 });
  }
  async function assets(request: Request) {
    const asset = snapshot.get(new URL(request.url).pathname);
    return asset
      ? new Response(request.method === "HEAD" ? null : asset.body, {
          status: asset.status || 200,
          headers: { ...asset.headers, "content-type": asset.contentType },
        })
      : new Response("Not found", { status: 404 });
  }
  async function dispatch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/test/health") return json({ ok: true, synthetic: true });
    if (url.pathname === "/api/test/seed" && request.method === "POST") {
      const { namespace, variant = "realistic", viewer = "joe", reset = false }: SeedRequest = await request.json();
      if (
        !namespaceValid(namespace) ||
        !["empty", "large", "realistic"].includes(variant) ||
        !["joe", "dell"].includes(viewer)
      )
        return json({ error: "invalid_fixture_request" }, 400);
      if (reset || !namespaces.has(namespace) || stateFor(namespace).variant !== variant)
        namespaces.set(namespace, makeState(variant));
      const value = `fixture.${namespace}.${viewer}`;
      identities.set(value, { namespace, viewer });
      const state = stateFor(namespace);
      return json(
        {
          synthetic: true,
          namespace,
          viewer,
          variant,
          counts: {
            deals: state.dealStore.deals.size,
            leads: state.leads.length,
            invoices: (await state.invoices.getInvoiceTracker()).entries.length,
          },
          cookie: { name: cookieName, value, url: url.origin, httpOnly: true, sameSite: "Lax" },
        },
        200,
        { "set-cookie": `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax` },
      );
    }
    if (url.pathname === "/api/test/identity")
      return identify(request)
        ? json({ synthetic: true, ...identify(request) })
        : json({ error: "not_authenticated" }, 401);
    const docPath = "/api/engine/doc/conversations";
    if (request.method === "GET" && (url.pathname === docPath || url.pathname.startsWith(`${docPath}/`))) {
      if (!identify(request)) return json({ error: "not_authenticated" }, 401);
      const conversations = ["Sample lease chat", "Sample timing chat"].map((title, index) => ({
        id: `11111111-1111-4111-8111-11111111111${index}`,
        title,
        created_at: "2026-11-15T18:00:00Z",
      }));
      if (url.pathname === docPath) return json({ conversations, next_before: null });
      const conversation = conversations.find((chat) => url.pathname === `${docPath}/${chat.id}`);
      return conversation ? json({ conversation, turns: [] }) : json({ error: "not_found" }, 404);
    }
    const homeReads: Record<string, unknown> = {
      "/api/engine/updates/count": { unread_count: 0 },
      "/api/engine/leads/call-list": { schema_version: "lead-call-list.v1", items: [] },
      "/api/engine/lease-date-proposals": { schema_version: "lease-date-proposals.v1", items: [] },
      "/api/engine/leads/counts": {
        schema_version: "lead-counts.v1",
        new_from_email: 0,
        follow_ups_late: 0,
        outreach_active: 0,
        hot_leads: 0,
        engaged: 0,
        etl_sent: 0,
      },
      "/api/engine/home/held-steps": { automatic_resolutions: [] },
      "/api/engine/home/drop-reasons": { category: url.searchParams.get("category"), reasons: [] },
      "/api/engine/doc/deal-decisions": { decisions: [], withdrawn: [], handled: [] },
      "/api/engine/doc/watches": { items: [], choices: [] },
      "/api/engine/doc/handled": { day: url.searchParams.get("day") ?? businessDay(), count: 0, items: [] },
      "/api/engine/home/first-time-senders": { day: businessDay(), count: 0, items: [] },
      "/api/engine/home/vendor-focus": { active: false, day: businessDay(), now: now(), disposition: null },
      "/api/engine/home/partner-activity": { total: 0, items: [] },
      "/api/engine/doc/work": {
        items: [],
        strip: { working_count: 0, waiting_count: 0, waiting_since: null, failed_count: 0, failed_items: [] },
      },
      "/api/engine/doc/work/ranked": { items: [], older_suggestions: [], unavailable_sources: [] },
      "/api/engine/doc/work/ready": { items: [] },
      "/api/engine/doc/work/pause-offers": { offers: [] },
      "/api/engine/calendar/critical-dates": { schema_version: "calendar-critical-dates.v1", critical_dates: [] },
      "/api/engine/weekly-reviews": { items: [] },
      "/api/engine/deals/home-context": { deals: [] },
      "/api/engine/calendar/meetings": {
        ok: true,
        schema_version: "calendar-meetings.v1",
        meetings: [],
        tours: { state: "empty", reason: null, items: [] },
      },
      "/api/engine/lead-management/outreach/daily-batch": {
        schema_version: "lead-daily-outreach.v1",
        date: businessDay(),
        state: "settled",
        preview_fingerprint: null,
        approved: 0,
        drafts: [],
      },
      "/api/engine/territory-radar": {
        schema_version: "territory-radar-feed.v1",
        items: [],
        next_before: null,
        sources: { enabled: 0, ok_last_run: 0, failed_last_run: 0, last_run_finished_at: null },
      },
    };
    if (request.method === "GET" && Object.hasOwn(homeReads, url.pathname))
      return identify(request) ? json(homeReads[url.pathname]) : json({ error: "not_authenticated" }, 401);
    if (url.pathname === "/api/engine/territory-radar/snapshot" && request.method === "GET")
      return identify(request)
        ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
        : json({ error: "not_authenticated" }, 401);
    if (url.pathname === "/api/engine/home/inbox" && request.method === "GET") {
      const identity = identify(request);
      if (!identity) return json({ error: "not_authenticated" }, 401);
      const items = stateFor(identity.namespace).variant === "empty" ? [] : [{ ...homeReminder, due_on: null }];
      return json({ ...homeReminderDashboard, reminders: { count: items.length, items } });
    }
    if (url.pathname === "/api/engine/home/today" && request.method === "GET") {
      const identity = identify(request);
      if (!identity) return json({ error: "not_authenticated" }, 401);
      return json({
        ok: true,
        schema_version: "home-today.v1",
        today: businessDay(),
        viewer: identity.viewer,
        meetings: { state: "empty", items: [] },
        reminders: { state: "empty", late: [], upcoming: [] },
      });
    }
    if (
      url.pathname === "/mcp" ||
      url.pathname === "/pipeline/changes" ||
      url.pathname.startsWith("/api/v1/") ||
      url.pathname.startsWith("/auth/")
    )
      return fixtureBackend(request);
    const PARTNER_APP = {
      fetch: (input: Request) => {
        const headers = new Headers(input.headers);
        const cookie = request.headers.get("cookie");
        if (cookie) headers.set("cookie", cookie);
        return fixtureBackend(new Request(input, { headers }));
      },
    };
    const env = {
      ASSETS: { fetch: assets },
      PARTNER_APP,
      APP_ENV: "fixture",
      GIT_SHA: "0".repeat(40),
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    };
    return worker.fetch(request, env);
  }
  return dispatch;
}
