import { build } from "esbuild";

export function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function moduleExports<T>(value: unknown, exports: { [K in keyof T]: "function" | "object" }): T {
  function hasExports(candidate: unknown): candidate is T {
    return (
      record(candidate) &&
      Object.entries(exports).every(
        ([name, type]) => Object.hasOwn(candidate, name) && typeof candidate[name] === type && candidate[name] !== null,
      )
    );
  }
  if (!hasExports(value)) throw new Error(`Missing expected exports: ${Object.keys(exports).join(", ")}`);
  return value;
}

export async function buildModule(entry: string): Promise<unknown> {
  const bundle = await build({ entryPoints: [entry], bundle: true, write: false, platform: "node", format: "esm" });
  return import(
    `data:text/javascript;base64,${Buffer.from(required(bundle.outputFiles?.[0]).contents).toString("base64")}`
  );
}

type Inbox = Pick<
  typeof import("../src/ui/home/inbox.tsx"),
  | "command"
  | "coverCommand"
  | "createInboxClient"
  | "parseItem"
  | "parseResults"
  | "parseSnapshot"
  | "shelves"
  | "taskCommand"
>;
export async function loadInbox() {
  return moduleExports<Inbox>(await buildModule("src/ui/home/inbox.tsx"), {
    command: "function",
    coverCommand: "function",
    createInboxClient: "function",
    parseItem: "function",
    parseResults: "function",
    parseSnapshot: "function",
    shelves: "function",
    taskCommand: "function",
  });
}

export type Scope = "team" | "mine";
type Detail = { critical_dates: unknown[]; next_actions: unknown[] };
type Deal = Detail & { id: string };
type Board = { actor: string; deals: Deal[] };
export type ReadOptions = { signal: AbortSignal };
type HomeClient = {
  getHomeAgenda(options: ReadOptions): Promise<unknown>;
  getInvoiceTracker?(options: ReadOptions): Promise<unknown>;
  getLeadBoard?(options: ReadOptions): Promise<unknown>;
  getRelationshipNetwork?(options: ReadOptions): Promise<unknown>;
  getPostCallFollowups?(options: ReadOptions): Promise<unknown>;
};
type ReadState = { state: string; code?: string };
type HomeRead = {
  board: Board | null;
  details: Map<string, Deal>;
  leads: unknown;
  invoices: unknown;
  relationships: unknown;
  callTasks: unknown;
  unauthorized: boolean;
  updatedAt: string | null;
  loading: boolean;
  reads: Record<"board" | "invoices" | "leads" | "relationships" | "callTasks", ReadState>;
};
type ReadHome = (
  client: HomeClient,
  options: {
    now(): number;
    onUpdate?(result: HomeRead): void;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
) => Promise<HomeRead>;
type AgendaRow = {
  key: string;
  action_id?: string;
  deal_id: string;
  day: string | null;
  owner?: string;
  type: string;
  deal_name: string;
  label: string;
};
type Agenda = {
  entries: AgendaRow[];
  briefTasks: AgendaRow[];
  failed: string[];
  undated: unknown[];
  upcoming: AgendaRow[];
  dueToday: AgendaRow[];
  overdue: AgendaRow[];
};
type HomeDashboard = {
  agendaSnapshot(
    board: unknown,
    details: ReadonlyMap<string, { critical_dates?: unknown; next_actions?: unknown }>,
    options: { scope?: Scope; today: string },
  ): Agenda | null;
  dealHref(id: string): string;
  dealSnapshot(
    board: unknown,
    scope?: Scope,
    agenda?: Agenda | null,
  ): {
    active: number;
    national: number;
    inMarket: number | null;
    flagged: { id: string; overdue_since: string }[] | null;
  } | null;
  createHomeReadQueue(): { request(read: ReadHome): void; take(): ReadHome };
  HIDDEN_HOME_WIDGETS: Record<string, string>;
  readHomeAgenda: ReadHome;
  readHomeDashboard: ReadHome;
  topNewLeads(
    payload: unknown,
    options: { scope?: Scope; actor?: string; now: number },
  ): { id: string; score: number }[];
};
export async function loadHomeDashboard() {
  return moduleExports<HomeDashboard>(await import(import.meta.resolve("../js/home-dashboard-model.js")), {
    agendaSnapshot: "function",
    dealHref: "function",
    dealSnapshot: "function",
    createHomeReadQueue: "function",
    HIDDEN_HOME_WIDGETS: "object",
    readHomeAgenda: "function",
    readHomeDashboard: "function",
    topNewLeads: "function",
  });
}

type FixtureClient = HomeClient & {
  getBoard(): Promise<Board>;
  getHomeAgenda(): Promise<Board>;
  getDeal(id: string): Promise<{ deal: { id: string } } & Detail>;
  getRelationshipNetwork(): Promise<{ valid_until: string; observed_at: string }>;
  logActivity(args: MeetingActivity): Promise<{ ok: boolean }>;
};
export type MeetingActivity = {
  ref: string;
  kind: string;
  summary: string;
  occurred_at: string;
  idempotency_key: string;
};
export async function loadFixtureClient() {
  return moduleExports<{ createFixtureClient(options: { seedUrl: string }): Promise<FixtureClient> }>(
    await import(import.meta.resolve("../js/fixture-client.js")),
    { createFixtureClient: "function" },
  );
}

type LiveClient = HomeClient & {
  getRelationshipNetwork(options?: ReadOptions): Promise<unknown>;
  getDeal(id: string): Promise<unknown>;
};
export async function loadLiveClient() {
  return moduleExports<{
    createLiveClient(options: {
      fetchImpl(path: string, init: RequestInit): Promise<Response>;
      docContext?: false;
    }): LiveClient;
  }>(await import(import.meta.resolve("../js/live-client.js")), { createLiveClient: "function" });
}

export function rpcRequest(init: RequestInit): { id: unknown; params: { name: string; arguments: unknown } } {
  if (typeof init.body !== "string") throw new Error("Expected a JSON RPC request");
  const request: unknown = JSON.parse(init.body);
  if (!record(request) || !record(request.params) || typeof request.params.name !== "string") {
    throw new Error("Expected a named RPC request");
  }
  return { id: request.id, params: { name: request.params.name, arguments: request.params.arguments } };
}

export async function loadIntroductionSuggestions() {
  return moduleExports<{
    introductionSuggestions(
      network: ReturnType<typeof import("../js/relationship-network-fixture.js").relationshipNetworkFixture>,
      options?: { scope?: Scope; actor?: string; now?: number },
    ): { reason: string; path: { kind: string; name: string }[] }[];
  }>(await import(import.meta.resolve("../js/relationship-network-model.js")), { introductionSuggestions: "function" });
}

export function rpcArgs(value: unknown): Record<string, unknown> {
  if (!record(value)) throw new Error("Expected RPC arguments");
  return value;
}

export type InboxRpc = Parameters<Inbox["createInboxClient"]>[0];
export type RpcCall = { name: string; args: unknown };
