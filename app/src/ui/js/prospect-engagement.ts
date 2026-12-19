import { unknownMcpOutcome } from "./mcp-requests.ts";
import { uuidv4 } from "./uuid.ts";

const refusals = new Set([
  "human_confirmation_required",
  "unauthorized",
  "not_authenticated",
  "forbidden",
  "invalid_engagement_status",
  "engagement_reason_required",
  "version_conflict",
  "not_found",
  "client_merged_away",
  "not_a_prospect",
  "prospect_party_protected",
  "prospect_lead_protected",
  "missing_required",
  "value_not_in_declared_vocabulary",
]);

export type EngagementRequest = {
  client_id: string;
  status: string;
  base_version: number;
  reason?: string | null | undefined;
  expected_actor?: string | null | undefined;
  idempotency_key?: string | undefined;
  [key: string]: unknown;
};

export type StoredEngagementRequest = EngagementRequest & { idempotency_key: string };

export type EngagementRow = {
  client_id?: string | undefined;
  status?: string | undefined;
  version?: number | undefined;
};

export type EngagementEntry = {
  request: Readonly<StoredEngagementRequest>;
  attempted: boolean;
  sending: boolean;
  flight?: Promise<unknown> | undefined;
};

export type EngagementStorageLike = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type EngagementWriteOptions = {
  readBack?: ((request: Readonly<StoredEngagementRequest>) => Promise<EngagementRow | null | undefined>) | undefined;
  beforeSend?: ((request: Readonly<StoredEngagementRequest>) => Promise<unknown> | unknown) | undefined;
};

export type EngagementWriter = {
  (args: EngagementRequest, options?: EngagementWriteOptions): Promise<unknown>;
  get(clientId: string, actor?: string | null): EngagementEntry | undefined;
  values(actor?: string | null): EngagementEntry[];
  confirm(row: EngagementRow | null | undefined, actor?: string | null): boolean;
};

export type EngagementClient = {
  setProspectEngagementStatus: EngagementWriter | ((args: Readonly<StoredEngagementRequest>) => Promise<unknown>);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const errorName = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.name === "string" ? error.name : undefined;

export function confirmedEngagementRefusal(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const status = typeof error.status === "number" ? error.status : undefined;
  const payloadError =
    isRecord(error.payload) && typeof error.payload.error === "string" ? error.payload.error : undefined;
  const code = typeof error.code === "string" ? error.code : undefined;
  const reason = payloadError || code;
  return (status !== undefined && [401, 403].includes(status)) || (reason !== undefined && refusals.has(reason));
}

const writers = new WeakMap<object, EngagementWriter>();
const stores = new WeakMap<EngagementStorageLike, Map<string, EngagementEntry>>();
const prefix = "doctorcre:prospect-write:";

const keyFor = (args: { expected_actor?: string | null | undefined; client_id?: string | undefined }) =>
  JSON.stringify([args.expected_actor || null, args.client_id]);

const matches = (request: Readonly<StoredEngagementRequest>, row: EngagementRow | null | undefined): boolean =>
  row?.client_id === request.client_id &&
  row.status === request.status &&
  typeof row.version === "number" &&
  row.version > request.base_version;

function reportTabStorageFailure(operation: string, error: unknown): void {
  const name = errorName(error);
  if (name === "SecurityError" || name === "QuotaExceededError") return;
  console.warn("Prospect recovery storage failed", { operation, name });
}

export function engagementStorage(
  win: { sessionStorage?: EngagementStorageLike } | undefined = globalThis.window,
): EngagementStorageLike | undefined {
  try {
    return win?.sessionStorage;
  } catch (error) {
    reportTabStorageFailure("open", error);
    return undefined;
  }
}

function parseStoredRequest(raw: string | null): StoredEngagementRequest | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.client_id !== "string" ||
    !parsed.client_id ||
    typeof parsed.idempotency_key !== "string" ||
    !parsed.idempotency_key ||
    typeof parsed.status !== "string" ||
    typeof parsed.base_version !== "number"
  ) {
    return null;
  }
  return {
    ...parsed,
    client_id: parsed.client_id,
    idempotency_key: parsed.idempotency_key,
    status: parsed.status,
    base_version: parsed.base_version,
    expected_actor:
      typeof parsed.expected_actor === "string" || parsed.expected_actor === null ? parsed.expected_actor : undefined,
  };
}

function hydrateEntries(
  storage: EngagementStorageLike | undefined,
  entries: Map<string, EngagementEntry>,
  loaded: boolean,
) {
  if (!storage || loaded) return;
  try {
    // eslint-disable-next-line no-restricted-syntax -- Loads saved requests once, visiting at most storage.length keys; 0 network reads.
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(prefix)) continue;
      const request = parseStoredRequest(storage.getItem(name));
      if (request && name === prefix + keyFor(request)) {
        entries.set(keyFor(request), { request: Object.freeze(request), attempted: true, sending: false });
      }
    }
  } catch (error) {
    reportTabStorageFailure("read", error);
  }
}

export function createEngagementWriter(
  send: (request: Readonly<StoredEngagementRequest>) => Promise<unknown>,
  {
    storage = engagementStorage(),
    uuid = uuidv4,
  }: { storage?: EngagementStorageLike | undefined; uuid?: (() => string) | undefined } = {},
): EngagementWriter {
  const entries = (storage && stores.get(storage)) || new Map<string, EngagementEntry>();
  const loaded = Boolean(storage && stores.has(storage));
  if (storage) stores.set(storage, entries);
  hydrateEntries(storage, entries, loaded);

  function save(entry: EngagementEntry): void {
    try {
      storage?.setItem(prefix + keyFor(entry.request), JSON.stringify(entry.request));
    } catch (error) {
      reportTabStorageFailure("save", error);
    }
  }
  function clear(entry: EngagementEntry): void {
    if (entries.get(keyFor(entry.request)) !== entry) return;
    entries.delete(keyFor(entry.request));
    try {
      storage?.removeItem(prefix + keyFor(entry.request));
    } catch (error) {
      reportTabStorageFailure("clear", error);
    }
  }
  function confirm(row: EngagementRow | null | undefined, actor?: string | null): boolean {
    if (!row?.client_id) return false;
    const entry = write.get(row.client_id, actor);
    if (!entry || !matches(entry.request, row)) return false;
    clear(entry);
    return true;
  }
  async function write(
    args: EngagementRequest,
    { readBack, beforeSend }: EngagementWriteOptions = {},
  ): Promise<unknown> {
    const identity = keyFor(args);
    let entry = entries.get(identity);
    if (!entry) {
      const stored: StoredEngagementRequest = { ...args, idempotency_key: args.idempotency_key || uuid() };
      entry = { request: Object.freeze(stored), attempted: false, sending: false };
      entries.set(identity, entry);
      save(entry);
    }
    if (entry.sending) return entry.flight;
    entry.sending = true;
    const activeEntry = entry;
    const reached = async (): Promise<boolean> => {
      try {
        if (!matches(activeEntry.request, await readBack?.(activeEntry.request))) return false;
        clear(activeEntry);
        return true;
      } catch (error) {
        if (errorName(error) !== "AbortError" && !confirmedEngagementRefusal(error ?? {})) {
          console.warn("Prospect request read-back failed", { name: errorName(error) });
        }
        return false;
      }
    };
    activeEntry.flight = (async () => {
      try {
        if (activeEntry.attempted && (await reached())) return { ok: true };
        try {
          await beforeSend?.(activeEntry.request);
        } catch (error) {
          throw unknownMcpOutcome(error);
        }
        activeEntry.attempted = true;
        const result = await send(activeEntry.request);
        if (!isRecord(result) || result.ok !== true) throw unknownMcpOutcome(result);
        clear(activeEntry);
        return result;
      } catch (error) {
        if (confirmedEngagementRefusal(error)) {
          clear(activeEntry);
          throw error;
        }
        if (await reached()) return { ok: true };
        throw unknownMcpOutcome(error);
      } finally {
        activeEntry.sending = false;
      }
    })();
    return activeEntry.flight;
  }
  write.get = (clientId: string, actor?: string | null) =>
    entries.get(keyFor({ client_id: clientId, expected_actor: actor }));
  write.values = (actor?: string | null) =>
    [...entries.values()].filter((entry) => (entry.request.expected_actor || null) === (actor || null));
  write.confirm = confirm;
  return write;
}

function isEngagementWriter(value: unknown): value is EngagementWriter {
  return typeof value === "function" && "confirm" in value && typeof value.confirm === "function";
}

export function engagementWriterFor(client: EngagementClient, storage?: EngagementStorageLike): EngagementWriter {
  if (isEngagementWriter(client.setProspectEngagementStatus)) return client.setProspectEngagementStatus;
  const existing = writers.get(client);
  if (existing) return existing;
  const created = createEngagementWriter((args) => client.setProspectEngagementStatus(args), { storage });
  writers.set(client, created);
  return created;
}
