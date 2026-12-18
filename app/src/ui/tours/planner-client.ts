import { readWithDeadline } from "../../../js/auto-refresh.mjs";
import { type SessionFetch, sessionFetch } from "../../../js/private-session.js";

const recordId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Text = string | null | undefined;
export type TourPosition = {
  latitude: number;
  longitude: number;
  precision_class?: string;
  source_ref?: string | null;
};
// Checked fields are strings; the rest follow the Engine tour detail contract.
export type TourStop = {
  id: string;
  property_id: string;
  stop_state?: Text;
  property_name?: Text;
  name?: Text;
  property_address?: Text;
  address?: Text;
  appointment_start?: Text;
  appointment_end?: Text;
  route_sequence: number | null;
  route_label: string | null;
  locked_appointment: boolean;
  dwell_minutes: number | null;
  buffer_minutes: number | null;
  position?: TourPosition | null;
  source_ref?: string | null;
  coordinate_review?: unknown;
  contact_name?: Text;
  contact_phone?: Text;
  access_notes?: Text;
  label?: unknown;
};
export type TourRoute = {
  id: string;
  accepted: boolean;
  route_version: number;
  stops: TourStop[];
  navigation?: unknown;
  acceptance_digest?: string | null;
  start_point?: unknown;
  end_point?: unknown;
};
export type TourSummary = {
  id: string;
  name?: Text;
  status?: Text;
  deal_id?: string | null;
  deal_name?: Text;
  client_name?: Text;
  market?: Text;
  updated_at?: Text;
  subject_type?: Text;
  subject_id?: Text;
};
export type CheatSheet = { revision_number?: number; revision_label?: Text; content?: unknown };
export type TourDetail = TourSummary & {
  stops: TourStop[];
  routes?: TourRoute[] | null;
  cheat_sheet?: CheatSheet | undefined;
  route_version_id?: string;
  route_version_state?: string;
  accepted_route_version?: number;
  projection_id?: string | null;
  canonical_dataset_version?: string | null;
  component_registry_version?: string | null;
};
type ClientRecord = {
  id: string;
  name?: Text;
  status?: Text;
  city?: Text;
  state?: Text;
  vertical?: Text;
  specialty?: Text;
  notes?: Text;
};

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: Record<string, unknown>, fields: string[]) =>
  fields.every((field) => value[field] == null || typeof value[field] === "string");
const validRow = (row: unknown): row is TourSummary =>
  object(row) && typeof row.id === "string" && recordId.test(row.id) && strings(row, ["name", "status"]);
const validBinding = (row: TourSummary) =>
  (row.deal_id == null || (typeof row.deal_id === "string" && recordId.test(row.deal_id))) &&
  strings(row, ["deal_name"]);
const validStop = (stop: unknown): stop is TourStop =>
  object(stop) &&
  strings(stop, ["stop_state", "property_name", "name", "property_address", "address", "appointment_start"]);
const validStops = (stops: unknown): stops is TourStop[] => Array.isArray(stops) && stops.every(validStop);
export function validateTourList(rows: unknown): TourSummary[] {
  if (!Array.isArray(rows) || !rows.every((row) => validRow(row) && validBinding(row)))
    throw new Error("Invalid tour list");
  return rows;
}
function validateClientRecord(record: unknown): asserts record is ClientRecord {
  if (!validRow(record) || !strings(record, ["city", "state", "vertical", "specialty", "notes"]))
    throw new Error("Invalid client record");
}
function validateClientList(rows: unknown): ClientRecord[] {
  if (!Array.isArray(rows)) throw new Error("Invalid client list");
  rows.forEach((row) => {
    validateClientRecord(row);
  });
  return rows;
}
const validRoutes = (routes: unknown): routes is TourRoute[] | null | undefined =>
  routes == null || (Array.isArray(routes) && routes.every((route) => object(route) && validStops(route.stops)));
const validDetail = (tour: unknown, id: unknown): tour is TourDetail =>
  object(tour) &&
  validStops(tour.stops) &&
  validRoutes(tour.routes) &&
  validRow(tour) &&
  validBinding(tour) &&
  tour.id === id;
export function validateTourDetail(tour: unknown, id: unknown = object(tour) ? tour.id : undefined): TourDetail {
  if (!validDetail(tour, id)) throw new Error("Invalid tour detail");
  return tour;
}

type ReadOptions = { signal?: AbortSignal | undefined };
export type PlannerClient = ReturnType<typeof createPlannerClient>;
export function createPlannerClient({
  fetchImpl = sessionFetch,
  timeoutMs = 10_000,
}: {
  fetchImpl?: SessionFetch;
  timeoutMs?: number;
} = {}) {
  let scope: string | null = null,
    scopeRevision = 0;
  const listeners = new Set<() => void>();
  function setScope(next: string | null) {
    if (scope === next) return;
    ++scopeRevision;
    scope = next;
    for (const listener of listeners) listener();
  }
  const read = (path: string, { signal: parentSignal }: ReadOptions = {}): Promise<Record<string, unknown>> => {
    const revision = scopeRevision;
    return readWithDeadline(
      async (signal) => {
        const response = await fetchImpl(path, {
          signal,
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        if (signal.aborted) throw new Error("Read cancelled");
        if (revision !== scopeRevision && !response.ok) throw new Error("Session superseded");
        if ([401, 403].includes(response.status)) {
          setScope(null);
          throw Object.assign(new Error("Sign in required"), { code: "authentication_required" });
        }
        if (!response.ok) throw new Error("Unavailable");
        const payload: unknown = await response.json();
        const body = object(payload) ? payload : {};
        if (body.csrf_token) {
          const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(body.csrf_token)));
          if (signal.aborted) throw new Error("Read cancelled");
          const nextScope = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          if (revision !== scopeRevision && nextScope !== scope) throw new Error("Session superseded");
          setScope(nextScope);
        }
        if (signal.aborted) throw new Error("Session superseded");
        if (revision !== scopeRevision && !body.csrf_token) {
          if (revision === 0 && scopeRevision === 1 && scope !== null) return read(path, { signal });
          throw new Error("Session superseded");
        }
        const data = body.data || payload;
        return object(data) ? data : {};
      },
      { timeoutMs, signal: parentSignal },
    );
  };
  return {
    get scope() {
      return scope;
    },
    onScopeChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async library(options?: ReadOptions) {
      const data = await read("/api/tours/library", options);
      return validateTourList(data.tours);
    },
    async clients({ query = "", signal }: { query?: string; signal?: AbortSignal } = {}) {
      const params = new URLSearchParams({ scope: "team", sort: "name", page: "1", q: query });
      const data = await read(`/api/v1/business/clients?${params}`, { signal });
      if (
        !Array.isArray(data.rows) ||
        data.rows.length > 25 ||
        !Number.isInteger(data.page_count) ||
        Number(data.page_count) < 0 ||
        data.page !== 1
      )
        throw new Error("Invalid client list");
      return validateClientList(data.rows);
    },
    async tour(id: string, options?: ReadOptions) {
      if (!recordId.test(id)) throw new Error("Invalid tour");
      const data = await read(`/api/tours/detail?tour_id=${encodeURIComponent(id)}`, options);
      if (data.id !== id) throw new Error("Tour mismatch");
      return validateTourDetail(data, id);
    },
    // The deployed registry has no authorized raw-file compiler or MLS query.
    // The reviewed property register is deliberately not offered as an MLS feed.
    capabilities: Object.freeze({ compile: false, mls: false }),
  };
}
